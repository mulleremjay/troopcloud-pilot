import webpush from 'web-push';
import { AsyncLocalStorage } from 'node:async_hooks';
import { escalateIncidents, incidentTablesReady, routeIncidents } from './incidents.js';

// TroopCloud Worker: staffing API, event chat Durable Object and scheduled jobs.
// Performance notes:
//  - D1 schema changes live in numbered migrations, never request-time DDL
//  - emails and push notifications are sent after the response is returned (see defer)
//  - push delivery is batched (see pushMany) instead of several queries per recipient

const encoder = new TextEncoder();
const requestContext = new AsyncLocalStorage();
const DUMMY_SALT = 'AAAAAAAAAAAAAAAAAAAAAA==';
const MAX_STAFF_TIER = 4;
const SESSION_MAX_AGE_SECONDS = 14 * 24 * 60 * 60;
const incidentServices = { respond, tooMany, defer, email, emailNow, emailReady, pushMany, eventSupervisors };

function parseStaffTier(value){
  if(typeof value!=='number'&&typeof value!=='string')return null;
  const tier=Number(value);
  return Number.isInteger(tier)&&tier>=1&&tier<=MAX_STAFF_TIER?tier:null;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const devSetupPage = url.pathname === '/dev/setup';
    const devSetupApi = url.pathname === '/api/dev/setup';
    if (url.pathname === '/api/setup' ||
      ((devSetupPage || devSetupApi) && (env.DEV_SETUP_ORIGIN !== url.origin || !env.BOOTSTRAP_KEY))) {
      return respond({error:'Not found.'},404);
    }
    if (devSetupPage) {
      if (!env.ASSETS || !['GET','HEAD'].includes(request.method)) return respond({error:'Not found.'},404);
      return serveAsset(new Request(new URL('/',url),request),env);
    }
    if (!url.pathname.startsWith('/api/')) {
      if (url.pathname === '/schema.sql' || url.pathname === '/wrangler.jsonc' || url.pathname === '/worker.js' || url.pathname.startsWith('/src/') || url.pathname === '/.git' || url.pathname.startsWith('/.git/') || url.pathname === '/.wrangler' || url.pathname.startsWith('/.wrangler/') || url.pathname.endsWith('.zip')) return new Response('Not found', { status: 404 });
      return env.ASSETS ? serveAsset(request, env) : new Response('Not found', { status: 404 });
    }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
      const origin = request.headers.get('Origin');
      if (origin && origin !== url.origin) return respond({ error: 'Cross-site requests are not allowed.' }, 403);
    }
    try { return await requestContext.run(ctx, () => api(request, env, url, ctx)); }
    catch (error) {
      console.error({ path: url.pathname, error: String(error) });
      return respond({ error: 'Something went wrong. Please try again.' }, 500);
    }
  },
  async scheduled(controller,env,ctx) {
    if(controller.cron==='*/5 * * * *'){
      ctx.waitUntil(Promise.all([expireChatBreaks(env),sendScheduledEventReminders(env),escalateIncidents(env,incidentServices),expireSecureDocuments(env),deliverStaffAnnouncements(env)]));
      return;
    }
    if(controller.cron==='0 2 * * *'){
      ctx.waitUntil(purgeExpired(env));
    }
  }
};

async function serveAsset(request, env) {
  const asset=await env.ASSETS.fetch(request),headers=new Headers(asset.headers),url=new URL(request.url);
  const shell=url.pathname==='/'||url.pathname==='/index.html'||url.pathname==='/sw.js'||url.pathname==='/manifest.webmanifest';
  const immutableBundle=/^\/assets\/app\.[a-f0-9]{16}\.(?:js|css)$/.test(url.pathname);
  headers.set('Cache-Control',shell?'no-store, max-age=0, must-revalidate':immutableBundle?'public, max-age=31536000, immutable':'no-cache, max-age=0, must-revalidate');
  headers.set('X-Content-Type-Options','nosniff');
  headers.set('Content-Security-Policy',"default-src 'self'; script-src 'self' 'sha256-QQn5Twud7KVdI3ISLhkVEv1ood0bms2W3vBDfqQ5zhw=' https://challenges.cloudflare.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-src https://www.google.com https://challenges.cloudflare.com; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
  headers.set('X-Frame-Options','DENY');
  headers.set('Referrer-Policy','strict-origin-when-cross-origin');
  headers.set('Permissions-Policy','camera=(), microphone=(), geolocation=(self), payment=()');
  return new Response(asset.body,{status:asset.status,statusText:asset.statusText,headers});
}

async function api(request, env, url, ctx) {
  const path = url.pathname, method = request.method;
  if (method === 'POST' && path === '/api/register/otp') return registrationOtp(request, env);
  if (method === 'POST' && path === '/api/register') return register(request, env);
  if (method === 'POST' && path === '/api/login') return login(request, env);
  if (method === 'POST' && path === '/api/password-reset/request') return requestPasswordReset(request, env);
  if (method === 'POST' && path === '/api/password-reset/confirm') return confirmPasswordReset(request, env);
  if (method === 'POST' && path === '/api/logout') return logout(request, env);
  if (method === 'POST' && path === '/api/dev/setup') return setup(request, env);
  if (method === 'GET' && path === '/api/privacy-contact') return privacyContact(env);
  const user = await me(request, env);
  if (!user) return respond({ error: 'Please sign in.' }, 401);
  if (/^\/api\/(?:supervisor\/)?incidents(?:\/|$)/.test(path)) {
    return routeIncidents(request,env,user,url,incidentServices);
  }
  if (method === 'GET' && path === '/api/me') return respond({ user });
  if (method === 'GET' && path === '/api/mfa/status') return mfaStatus(env,user);
  if (method === 'POST' && path === '/api/mfa/setup') return beginMfaSetup(request,env,user);
  if (method === 'POST' && path === '/api/mfa/confirm') return confirmMfaSetup(request,env,user);
  if (method === 'POST' && path === '/api/mfa/recovery-codes') return regenerateMfaRecoveryCodes(request,env,user);
  if (method === 'GET' && path === '/api/notifications') return notifications(env,user,url);
  if ((method === 'GET' || method === 'POST') && path === '/api/push/status') return pushStatus(request,env,user);
  if (method === 'POST' && path === '/api/push/test') return testPush(request,env,user);
  if (method === 'POST' && path === '/api/push/subscribe') return subscribePush(request, env, user);
  if (method === 'POST' && path === '/api/push/unsubscribe') return unsubscribePush(request, env, user);
  if (method === 'GET' && path === '/api/profile') return profile(env, user);
  if (method === 'POST' && path === '/api/profile') return saveProfile(request, env, user);
  if (method === 'POST' && path === '/api/profile/photo') return uploadProfilePhoto(request,env,user);
  if (method === 'DELETE' && path === '/api/profile/photo') return deleteProfilePhoto(env,user);
  if (method === 'GET' && path === '/api/profile/photo') return profilePhoto(env,user,user.id);
  if (method === 'GET' && path === '/api/availability') return availability(env,user);
  if (method === 'POST' && path === '/api/availability') return saveAvailability(request,env,user);
  if (method === 'GET' && path === '/api/calendar') return calendar(env,user,url.searchParams.get('view')==='today');
  if (method === 'GET' && path === '/api/documents') return myDocuments(env,user);
  if (method === 'POST' && path === '/api/documents/bank-confirmation') return uploadBankConfirmation(request,env,user);
  if (method === 'GET' && path === '/api/events') return events(env, user);
  if (method === 'GET' && path === '/api/my-shifts') return shifts(env, user);
  const eventId = numberIn(path);
  if (method === 'GET' && /\/api\/events\/\d+$/.test(path)) return eventDetails(env,user,eventId);
  if (method === 'GET' && /\/api\/events\/\d+\/image$/.test(path)) return eventImage(env,user,eventId);
  if (method === 'POST' && /\/api\/events\/\d+\/join$/.test(path)) return join(request, env, user, eventId);
  if (method === 'POST' && /\/api\/events\/\d+\/cancel$/.test(path)) return cancel(request, env, user, eventId);
  if (method === 'GET' && /\/api\/events\/\d+\/chat\/live$/.test(path)) return connectEventChat(request,env,user,eventId);
  if (method === 'POST' && /\/api\/events\/\d+\/chat\/status$/.test(path)) return setChatStatus(request,env,user,eventId);
  if (method === 'GET' && /\/api\/events\/\d+\/messages$/.test(path)) return messages(env, user, eventId, url);
  if (method === 'POST' && /\/api\/events\/\d+\/check-in$/.test(path)) return staffCheckIn(request,env,user,eventId);
  if (method === 'POST' && /\/api\/events\/\d+\/check-out$/.test(path)) return staffCheckOut(env,user,eventId);
  if (method === 'POST' && /\/api\/events\/\d+\/messages$/.test(path)) return message(request, env, user, eventId, ctx);
  if (method === 'POST' && /\/api\/events\/\d+\/messages\/photo$/.test(path)) return messagePhoto(request,env,user,eventId,ctx);
  if (method === 'GET' && /\/api\/events\/\d+\/messages\/\d+\/photo$/.test(path)) return messagePhotoFile(env,user,eventId,lastNumber(path));
  if (method === 'POST' && /\/api\/events\/\d+\/messages\/\d+\/delete$/.test(path)) return deleteChatMessage(env,user,eventId,lastNumber(path));
  if (method === 'POST' && /\/api\/events\/\d+\/messages\/\d+\/reaction$/.test(path)) return reactToMessage(request,env,user,eventId,lastNumber(path));
  if (method === 'GET' && /\/api\/events\/\d+\/members\/\d+\/photo$/.test(path)) return chatMemberPhoto(env,user,eventId,lastNumber(path));
  if (method === 'GET' && /\/api\/events\/\d+\/crew$/.test(path)) return crew(env, user, eventId);
  if (method === 'POST' && /\/api\/events\/\d+\/peer-feedback$/.test(path)) return peer(request, env, user, eventId);
  if (method === 'POST' && /\/api\/events\/\d+\/supervisor-feedback$/.test(path)) return supervisorFeedback(request,env,user,eventId);
  if (method === 'POST' && path === '/api/supervisor/staff-announcements') {
    return user.role === 'supervisor' ? queueStaffAnnouncement(request,env,user) : respond({error:'Supervisor access is required.'},403);
  }
  if (method === 'GET' && /^\/api\/supervisor\/events\/\d+\/attendance\.csv$/.test(path)) return attendanceCsv(env,user,eventId);
  if (method === 'POST' && /^\/api\/supervisor\/events\/\d+\/attendance\/times$/.test(path)) return correctAttendanceTimes(request,env,user,eventId);
  if (user.role === 'supervisor') {
    const eventManagementRoute=/^\/api\/supervisor\/events\/\d+(?:\/(?:roster|crew-contacts|supervisor|update|roles|assign|checkin-location|image|remind|status|complete|ratings|attendance|chat-mute))?$/.test(path);
    const assignmentManagementRoute=/^\/api\/supervisor\/assignments\/\d+\/(?:approve|decline|standby|promote|remove)$/.test(path);
    if(eventManagementRoute&&!await canManageEvent(env,user,eventId))return respond({error:'Only assigned event supervisors or an Owner/Co-owner can manage this event.'},403);
    if(assignmentManagementRoute&&!await canManageAssignment(env,user,lastNumber(path)))return respond({error:'Only assigned event supervisors or an Owner/Co-owner can manage this assignment.'},403);
    if (method === 'GET' && path === '/api/supervisor/accounts') return supervisorAccounts(env,user);
    if (method === 'POST' && path === '/api/supervisor/accounts') return createSupervisor(request,env,user);
    if (method === 'POST' && /\/api\/supervisor\/accounts\/\d+\/promote$/.test(path)) return promoteSupervisor(request,env,user,numberIn(path));
    if (method === 'POST' && /\/api\/supervisor\/accounts\/\d+\/demote$/.test(path)) return demoteSupervisor(env,user,numberIn(path));
    if (method === 'POST' && path === '/api/supervisor/ownership/code') return createCoOwnerCode(request,env,user);
    if (method === 'POST' && path === '/api/supervisor/ownership/claim') return claimCoOwnerCode(request,env,user);
    if (method === 'POST' && path === '/api/supervisor/ownership/recovery-codes') return createRecoveryCodes(env,user);
    if (method === 'POST' && path === '/api/supervisor/ownership/recover') return recoverCoOwnerAccess(request,env,user);
    if (method === 'GET' && path === '/api/supervisor/email-status') return emailStatus(env);
    if (method === 'GET' && path === '/api/supervisor/operations') return operations(env,user);
    if (method === 'GET' && path === '/api/supervisor/reports') return reports(env,user);
    if (method === 'GET' && path === '/api/supervisor/audit') return auditTrail(env,url);
    if (method === 'GET' && path === '/api/supervisor/documents') return documents(env,user);
    if (method === 'GET' && path === '/api/supervisor/finance-document-access') return financeDocumentAccess(env,user);
    if (method === 'POST' && /\/api\/supervisor\/finance-document-access\/\d+$/.test(path)) return grantFinanceDocumentAccess(env,user,numberIn(path));
    if (method === 'DELETE' && /\/api\/supervisor\/finance-document-access\/\d+$/.test(path)) return revokeFinanceDocumentAccess(env,user,numberIn(path));
    if (method === 'GET' && /\/api\/supervisor\/documents\/\d+\/download$/.test(path)) return downloadDocument(request,env,user,numberIn(path));
    if (method === 'GET' && path === '/api/supervisor/pending') return pending(env,user);
    if (method === 'GET' && path === '/api/supervisor/staff') return staffDirectory(env);
    if (method === 'GET' && /\/api\/supervisor\/users\/\d+\/history$/.test(path)) return staffHistory(env,user,numberIn(path));
    if (method === 'POST' && /\/api\/supervisor\/users\/\d+\/approve$/.test(path)) return approve(env,user, numberIn(path));
    if (method === 'POST' && /\/api\/supervisor\/users\/\d+\/decline$/.test(path)) return declinePendingStaff(env,user, numberIn(path));
    if (method === 'POST' && /\/api\/supervisor\/users\/\d+\/status$/.test(path)) return staffStatus(request, env,user, numberIn(path));
    if (method === 'DELETE' && /\/api\/supervisor\/users\/\d+$/.test(path)) return deleteStaff(request,env,user,numberIn(path));
    if (method === 'POST' && /\/api\/supervisor\/users\/\d+\/tier$/.test(path)) return staffTier(request, env,user, numberIn(path));
    if (method === 'POST' && /\/api\/supervisor\/assignments\/\d+\/approve$/.test(path)) return approveAssignment(env,user, numberIn(path));
    if (method === 'POST' && /\/api\/supervisor\/assignments\/\d+\/decline$/.test(path)) return declineAssignment(env,user, numberIn(path));
    if (method === 'POST' && /\/api\/supervisor\/assignments\/\d+\/standby$/.test(path)) return standbyAssignment(env,user,numberIn(path));
    if (method === 'POST' && /\/api\/supervisor\/assignments\/\d+\/promote$/.test(path)) return promoteStandbyAssignment(env,user,numberIn(path));
    if (method === 'POST' && /\/api\/supervisor\/assignments\/\d+\/remove$/.test(path)) return removeAssignment(request,env,user,numberIn(path));
    if (method === 'POST' && path === '/api/supervisor/events') return createEvent(request, env, user);
    if (method === 'GET' && /\/api\/supervisor\/events\/\d+\/roster$/.test(path)) return roster(env, user, eventId);
    if (method === 'POST' && /\/api\/supervisor\/events\/\d+\/assign$/.test(path)) return assignCrew(request,env,user,eventId);
    if (method === 'GET' && /\/api\/supervisor\/events\/\d+\/crew-contacts$/.test(path)) return crewContacts(env,user,eventId);
    if (method === 'POST' && /^\/api\/supervisor\/events\/\d+\/additional-supervisors$/.test(path)) return changeAdditionalSupervisor(request,env,user,eventId);
    if (method === 'POST' && /\/api\/supervisor\/events\/\d+\/supervisor$/.test(path)) return assignSupervisor(request,env,user,eventId);
    if (method === 'POST' && /\/api\/supervisor\/events\/\d+\/update$/.test(path)) return updateEvent(request, env, user, eventId);
    if (method === 'POST' && /\/api\/supervisor\/events\/\d+\/roles$/.test(path)) return updateEventRoles(request,env,user,eventId);
    if (method === 'POST' && /\/api\/supervisor\/events\/\d+\/checkin-location$/.test(path)) return updateCheckinLocation(request,env,user,eventId);
    if (method === 'POST' && /\/api\/supervisor\/events\/\d+\/image$/.test(path)) return uploadEventImage(request,env,user,eventId);
    if (method === 'POST' && /\/api\/supervisor\/events\/\d+\/remind$/.test(path)) return sendEventReminder(request,env,user,eventId);
    if (method === 'POST' && /\/api\/supervisor\/events\/\d+\/status$/.test(path)) return eventStatus(request, env, user, eventId);
    if (method === 'DELETE' && /\/api\/supervisor\/events\/\d+$/.test(path)) return deleteEvent(env,user,eventId);
    if (method === 'POST' && /\/api\/supervisor\/events\/\d+\/complete$/.test(path)) return complete(env, user, eventId);
    if (method === 'POST' && /\/api\/supervisor\/events\/\d+\/ratings$/.test(path)) return rating(request, env, user, eventId);
    if (method === 'POST' && /\/api\/supervisor\/events\/\d+\/attendance$/.test(path)) return recordAttendance(request,env,user,eventId);
    if (method === 'POST' && /\/api\/supervisor\/events\/\d+\/chat-mute$/.test(path)) return muteChatMember(request,env,user,eventId);
  }
  return respond({ error: 'Not found.' }, 404);
}

// ---------- Input validation helpers ----------
// Text that the front end may render as HTML must never contain markup characters.
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
async function privacyContact(env){const configured=normalEmail(env.PRIVACY_EMAIL||'info@troopcloud.co.za');if(configured)return respond({name:'TroopCloud Privacy Contact',email:configured});const owner=await env.DB.prepare("SELECT name,surname,email FROM users WHERE role='supervisor' AND status='active' ORDER BY id LIMIT 1").first();return respond({name:owner?(owner.name+' '+owner.surname).trim():'TroopCloud Owner',email:owner?.email||''})}
function safeText(value, max) {
  const text = String(value ?? '').trim();
  if (text.length > max || CONTROL_CHARS.test(text) || /[<>]/.test(text)) return null;
  return text;
}
function strictText(value, max) {
  const text = safeText(value, max);
  if (text === null || /["`\n\r\t]/.test(text)) return null;
  return text;
}
function phoneText(value) {
  const text = String(value ?? '').trim();
  return /^\+?[0-9][0-9 ()\-]{5,29}$/.test(text) ? text : null;
}
function normalEmail(value) {
  const text = String(value ?? '').trim().toLowerCase();
  return text.length <= 254 && /^[^\s@<>",;`]+@[^\s@<>",;`]+\.[^\s@<>",;`]+$/.test(text) ? text : null;
}
function personFields(body) {
  const name = strictText(body.name, 60), surname = strictText(body.surname, 60), mobile = phoneText(body.mobile), email = normalEmail(body.email);
  if (!name || !surname) return { error: 'Enter your name and surname without special characters such as < or >.' };
  if (!mobile) return { error: 'Enter a valid mobile number (digits, spaces, + and - only).' };
  if (!email) return { error: 'Enter a valid email address.' };
  return { name, surname, mobile, email };
}
function eventFields(body,requireFutureStart=false) {
  const title = safeText(body.title, 150), venue = safeText(body.venue, 150), city = safeText(body.city || '', 100), map = safeText(body.mapLocation || '', 500), notes = safeText(body.notes || '', 2000), startsAt = String(body.startsAt || ''), callTime = String(body.callTime || ''), endsAt = String(body.endsAt || ''), startsAtMillis = new Date(startsAt).getTime(), callTimeMillis = callTime ? new Date(callTime).getTime() : null;
  if (!title || !venue) return { error: 'Event title, venue and date are required (no < or > characters).' };
  if (city === null || map === null || notes === null) return { error: 'Event details are too long or contain characters that are not allowed.' };
  if (Number.isNaN(startsAtMillis)) return { error: 'Choose a valid event start date and time.' };
  if (requireFutureStart && startsAtMillis < Date.now()-5*60*1000) return { error: 'Event start cannot be more than 5 minutes in the past.' };
  const endsAtMillis=new Date(endsAt).getTime();
  if (!Number.isFinite(endsAtMillis)) return {error:'Choose a valid event end date and time.'};
  if (endsAtMillis<=startsAtMillis) return {error:'Event end must be after the start.'};
  if (callTime && Number.isNaN(callTimeMillis)) return { error: 'Choose a valid staff call time.' };
  if (callTime && callTimeMillis > startsAtMillis) return { error: 'Staff call time must be at or before the event start.' };
  return { title, venue, city, map, notes, startsAt, endsAt:new Date(endsAtMillis).toISOString(), callTime };
}
function checkinLocationFields(value){
  if(!value||value.enabled!==true)return {latitude:null,longitude:null,radius:null};
  const latitude=Number(value.latitude),longitude=Number(value.longitude),radius=Math.round(Number(value.radiusM||150));
  if(!Number.isFinite(latitude)||latitude<-90||latitude>90||!Number.isFinite(longitude)||longitude<-180||longitude>180)return {error:'Set a valid venue location before requiring location-verified check-in.'};
  if(!Number.isInteger(radius)||radius<50||radius>1000)return {error:'Choose a check-in radius between 50 m and 1 000 m.'};
  return {latitude,longitude,radius};
}
function distanceMetres(latitudeA,longitudeA,latitudeB,longitudeB){const radians=value=>value*Math.PI/180,deltaLatitude=radians(latitudeB-latitudeA),deltaLongitude=radians(longitudeB-longitudeA),a=Math.sin(deltaLatitude/2)**2+Math.cos(radians(latitudeA))*Math.cos(radians(latitudeB))*Math.sin(deltaLongitude/2)**2;return 6371000*2*Math.atan2(Math.sqrt(a),Math.sqrt(1-a));}

// ---------- Rate limiting (D1 backed, fixed window) ----------
async function tooMany(env, request, bucket, max, windowSeconds, extra = '') {
  try {
    
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    const key = bucket + ':' + (extra || ip); // per-account limits must not depend on the caller's IP
    const windowId = Math.floor(Date.now() / 1000 / windowSeconds);
    const result = await env.DB.prepare("INSERT INTO rate_limits (key,window,hits,expires) VALUES (?,?,1,?) ON CONFLICT(key) DO UPDATE SET hits=CASE WHEN rate_limits.window=excluded.window THEN rate_limits.hits+1 ELSE 1 END,window=excluded.window,expires=excluded.expires RETURNING hits").bind(key, windowId, (windowId + 1) * windowSeconds).all();
    return Number(result.results?.[0]?.hits || 0) > max;
  } catch (error) {
    console.error('Rate limit check failed', String(error));
    return false;
  }
}
function tooManyResponse() { return respond({ error: 'Too many attempts. Please wait a few minutes and try again.' }, 429, { 'Retry-After': '300' }); }
async function loginFailureSnapshot(env,request,emailAddress){
  const ip=request.headers.get('CF-Connecting-IP')||'unknown',now=Math.floor(Date.now()/1000),emailKey='login-failed-email:'+(emailAddress||'unknown'),ipKey='login-failed-ip:'+ip;
  try{
    const rows=await env.DB.prepare('SELECT key,hits,expires FROM rate_limits WHERE key IN (?,?)').bind(emailKey,ipKey).all(),values=new Map((rows.results||[]).filter(row=>Number(row.expires)>now).map(row=>[row.key,Number(row.hits)||0]));
    const emailFailures=values.get(emailKey)||0,ipFailures=values.get(ipKey)||0;
    return {emailFailures,ipFailures,required:emailFailures>=5||ipFailures>=60};
  }catch(error){console.error('Could not read failed login attempts',String(error));return {emailFailures:0,ipFailures:0,required:false}}
}
async function recordLoginFailure(env,request,emailAddress){
  await Promise.all([
    tooMany(env,request,'login-failed-ip',60,300),
    tooMany(env,request,'login-failed-email',5,900,emailAddress||'unknown')
  ]);
  return loginFailureSnapshot(env,request,emailAddress);
}
async function clearLoginFailures(env,request,emailAddress){
  const ip=request.headers.get('CF-Connecting-IP')||'unknown';
  await env.DB.prepare('DELETE FROM rate_limits WHERE key IN (?,?)').bind('login-failed-email:'+(emailAddress||'unknown'),'login-failed-ip:'+ip).run().catch(error=>console.error('Could not clear failed login attempts',String(error)));
}
function turnstileKeys(env){
  return {
    secret:String(env.TURNSTILE_SECRET_KEY||'').trim(),
    siteKey:String(env.TURNSTILE_SITE_KEY||'').trim()
  };
}

async function validateTurnstile(request,token,keys){
  if(!keys.secret||!keys.siteKey)return 'unavailable';
  if(!token)return 'required';
  try{
    const form=new FormData();
    form.set('secret',keys.secret);
    form.set('response',String(token));
    const response=await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify',{method:'POST',body:form});
    const result=await response.json().catch(()=>({}));
    const hostname=new URL(request.url).hostname;
    if(response.ok&&result.success&&result.hostname===hostname)return 'verified';

    const configErrors=['missing-input-secret','invalid-input-secret'];
    const tokenErrors=['missing-input-response','invalid-input-response','timeout-or-duplicate'];
    const errors=Array.isArray(result['error-codes'])?result['error-codes']:[];
    const configurationError=errors.find(code=>configErrors.includes(code));
    const tokenError=errors.find(code=>tokenErrors.includes(code));
    const reason=configurationError||(result.success?'hostname-mismatch':tokenError||'upstream-error');
    console.warn('Turnstile sign-in validation rejected',{reason,status:response.status});
    return configurationError||result.success||!tokenError?'unavailable':'retry';
  }catch{
    console.warn('Turnstile sign-in validation failed to reach Siteverify');
    return 'unavailable';
  }
}

function turnstileRequiredResponse(keys,state='required'){
  if(!keys.secret||!keys.siteKey||state==='unavailable'){
    return respond({error:'Sign-in verification is unavailable. Ask the Owner to check the Turnstile settings.',turnstileRequired:true},503);
  }
  const message=state==='credentials'?'Incorrect email or password. Check your details before retrying.':
    state==='retry'?'Cloudflare did not accept the verification. Complete the new check and try again.':
    'Complete the security verification, then select Sign in.';
  return respond({error:message,turnstileRequired:true,turnstileSiteKey:keys.siteKey},state==='credentials'?401:403);
}

// ---------- Background work ----------// ---------- Background work ----------
// Sends the work after the response when a request context exists (so users never wait for
// Brevo or push services); otherwise (cron) the caller simply awaits it.
function defer(promise) {
  const ctx = requestContext.getStore();
  const guarded = Promise.resolve(promise).catch(error => console.error('Background work failed', String(error)));
  if (ctx && typeof ctx.waitUntil === 'function') { ctx.waitUntil(guarded); return Promise.resolve(); }
  return guarded;
}

async function emailStatus(env){
  const recent=await env.DB.prepare("SELECT status,created_at FROM notification_log WHERE channel='email' ORDER BY id DESC LIMIT 1").first();
  return respond({
    brevoApiKeyPresent:Boolean(env.BREVO_API_KEY),
    brevoSenderPresent:Boolean(env.BREVO_FROM_EMAIL),
    brevoReady:Boolean(env.BREVO_API_KEY&&env.BREVO_FROM_EMAIL),
    lastNotification:recent?{status:recent.status,createdAt:recent.created_at}:null
  });
}
const EVENT_NOTIFICATION_VIEWS=new Map([
  ['event',['new shifts available','shift confirmed','event details updated','shift updated','event cancelled','event reminder','one week to go','two days to go','two hours to go','role updated']],
  ['roster',['new shift request','shift cancelled','late cancellation','crew check-in','crew check-out','you are assigned','event supervisor assignment']],
  ['chat',['new crew message','new event-day photo','crew status','break exceeded','chat message removed']]
].flatMap(([view,topics])=>topics.map(topic=>[topic,view])));

function notificationTopic(subject,role){
  const chatModeration=subject.match(/^You were (?:un)?muted in (.+)$/i);
  if(chatModeration)return {view:'chat',fallback:role==='supervisor'?'manage':'shifts',title:chatModeration[1]};
  const colon=subject.indexOf(': '),topic=(colon<0?subject:subject.slice(0,colon)).toLowerCase();
  const view=EVENT_NOTIFICATION_VIEWS.get(topic);
  if(view&&colon>=0){
    const fallback=topic==='new shifts available'?'home':role==='supervisor'?'manage':'shifts';
    return {view,fallback,title:subject.slice(colon+2)};
  }
  if(/^new (staff registration|troopcloud registration)$|^event supervisor handoff$/.test(topic))return {view:role==='supervisor'?'manage':'profile'};
  if(topic==='finance document access granted'&&role==='supervisor')return {view:'operations'};
  if(topic.includes('bank confirmation'))return {view:'documents'};
  if(/^(shift |event |standby |you are on standby|feedback is open|attendance updated)/.test(topic))return {view:role==='supervisor'?'manage':'shifts'};
  return {view:'profile'};
}

function notificationContent(body){
  // Existing logs have plain text. Event and incident notifications can store their target ID.
  if(body.startsWith('{"eventId":')||body.startsWith('{"incidentId":')){
    try{
      const value=JSON.parse(body);
      const id=value.eventId??value.incidentId;
      if(Number.isSafeInteger(id)&&id>0&&typeof value.text==='string')return value;
    }catch{}
  }
  return {text:body};
}

async function notifications(env,user,url){
  const mode=url.searchParams.get('mode')??'recent',cursor=url.searchParams.get('before');
  if(!['recent','all'].includes(mode)||(cursor!==null&&(!/^[1-9]\d*$/.test(cursor)||!Number.isSafeInteger(Number(cursor))||mode!=='all'))){
    return respond({error:'Invalid notifications filter.'},400);
  }
  const limit=mode==='all'?50:20;
  const where=cursor===null?'':' AND id<?';
  const params=cursor===null?[user.id,limit+1]:[user.id,Number(cursor),limit+1];
  const {results}=await env.DB.prepare("SELECT id,subject,body,status,created_at FROM notification_log WHERE user_id=?"+where+" ORDER BY id DESC LIMIT ?").bind(...params).all();
  const page=results.slice(0,limit).map(row=>{
    const {text,eventId,incidentId}=notificationContent(row.body);
    return {...row,body:text,eventId,incidentId,topic:notificationTopic(row.subject,user.role)};
  });

  const eventRows=page.filter(row=>row.topic.title);
  const ids=[...new Set(eventRows.map(row=>row.eventId).filter(Boolean))];
  const titles=[...new Set(eventRows.filter(row=>!row.eventId).map(row=>row.topic.title))];
  const conditions=[],bindings=[user.id];
  if(ids.length){conditions.push('e.id IN ('+ids.map(()=>'?').join(',')+')');bindings.push(...ids);}
  if(titles.length){conditions.push('e.title IN ('+titles.map(()=>'?').join(',')+')');bindings.push(...titles);}
  const supervisorIds=eventSupervisorIds('e',conditions.length>0&&user.role==='supervisor'&&await eventSupervisorTableReady(env));
  const candidates=conditions.length?(await env.DB.prepare("SELECT e.id,e.title,e.starts_at,e.status,(?1 IN ("+supervisorIds+")) assigned_supervisor,a.status assignment_status FROM events e LEFT JOIN shift_assignments a ON a.event_id=e.id AND a.user_id=?1 WHERE "+conditions.join(' OR ')).bind(...bindings).all()).results:[];
  const ownerAccess=candidates.length>0&&user.role==='supervisor'&&await hasOwnerAccess(env,user);

  const items=page.map(({topic,eventId,incidentId,...row})=>{
    if(incidentId)return {...row,target:{view:'incident',incidentId}};
    if(!topic.fallback)return {...row,target:{view:topic.view}};
    const matches=candidates.filter(event=>eventId?event.id===eventId:event.title===topic.title);
    const event=matches.length===1?matches[0]:null;
    if(event){
      const manages=ownerAccess||(user.role==='supervisor'&&Boolean(event.assigned_supervisor));
      const confirmed=event.assignment_status==='confirmed';
      const open=event.status==='open'&&new Date(event.starts_at).getTime()>Date.now();
      const allowed=topic.view==='roster'?manages:topic.view==='chat'?(manages||confirmed):(manages||confirmed||open);
      if(allowed)return {...row,target:{view:topic.view,eventId:event.id}};
    }
    return {...row,target:{view:topic.fallback}};
  });
  return respond({notifications:items,nextBefore:mode==='all'&&results.length>limit?page.at(-1).id:null});
}

function pushReady(env){return Boolean(env.VAPID_PUBLIC_KEY&&env.VAPID_PRIVATE_KEY&&env.VAPID_SUBJECT)}
async function pushStatus(request,env,user){
  const device=request.method==='POST'?await request.json().catch(()=>null):null;
  const endpoint=String(device?.endpoint||'');
  const [subscriptions,preference]=await Promise.all([
    env.DB.prepare('SELECT COUNT(*) AS total, COUNT(CASE WHEN endpoint=? THEN 1 END) AS current FROM push_subscriptions WHERE user_id=?').bind(endpoint,user.id).first(),
    env.DB.prepare('SELECT enabled FROM push_preferences WHERE user_id=?').bind(user.id).first()
  ]);
  const configured=pushReady(env);
  return respond({
    configured,
    publicKey:configured?env.VAPID_PUBLIC_KEY:null,
    subscribed:Boolean(request.method==='POST'?subscriptions.current:subscriptions.total),
    otherDevices:subscriptions.total-subscriptions.current,
    preferenceEnabled:Boolean(preference?.enabled)
  });
}

async function testPush(request,env,user){
  if(!pushReady(env))return respond({error:'Push notifications are not configured yet.'},503);
  const subscribed=await env.DB.prepare('SELECT 1 FROM push_subscriptions WHERE user_id=? LIMIT 1').bind(user.id).first();
  if(!subscribed)return respond({error:'Turn on notifications on a device first.'},409);
  if(await tooMany(env,request,'push-test',3,600,String(user.id))){
    return respond({error:'You can send up to three test notifications every ten minutes.'},429);
  }
  await push(env,user.id,'TroopCloud test notification','Your TroopCloud notifications are working.');
  await audit(env,user,'push.test_requested','user',user.id,'');
  return respond({ok:true});
}
async function subscribePush(request,env,user){
  if(!pushReady(env))return respond({error:'Push notifications are not configured yet.'},503);
  const sub=await request.json(),endpoint=String(sub?.endpoint||''),p256dh=String(sub?.keys?.p256dh||''),auth=String(sub?.keys?.auth||'');
  if(!/^https:\/\//.test(endpoint)||!p256dh||!auth)return respond({error:'This device did not provide a valid push subscription.'},400);

  const oldEndpoint=String(sub?.oldEndpoint||'');
  const statements=[
    env.DB.prepare("INSERT INTO push_subscriptions (user_id,endpoint,p256dh,auth,updated_at) VALUES (?,?,?,?,CURRENT_TIMESTAMP) ON CONFLICT(endpoint) DO UPDATE SET user_id=excluded.user_id,p256dh=excluded.p256dh,auth=excluded.auth,updated_at=CURRENT_TIMESTAMP").bind(user.id,endpoint,p256dh,auth),
    env.DB.prepare("INSERT INTO push_preferences (user_id,enabled,updated_at) VALUES (?,1,CURRENT_TIMESTAMP) ON CONFLICT(user_id) DO UPDATE SET enabled=1,updated_at=CURRENT_TIMESTAMP").bind(user.id)
  ];
  if(oldEndpoint&&oldEndpoint!==endpoint){
    statements.push(env.DB.prepare('DELETE FROM push_subscriptions WHERE user_id=? AND endpoint=?').bind(user.id,oldEndpoint));
  }
  await env.DB.batch(statements);
  return respond({ok:true});
}
async function unsubscribePush(request,env,user){
  const body=await request.json().catch(()=>({}));
  
  if(body.endpoint)await env.DB.prepare('DELETE FROM push_subscriptions WHERE user_id=? AND endpoint=?').bind(user.id,String(body.endpoint)).run();
  else await env.DB.prepare('DELETE FROM push_subscriptions WHERE user_id=?').bind(user.id).run();
  await env.DB.prepare("INSERT INTO push_preferences (user_id,enabled,updated_at) VALUES (?,EXISTS(SELECT 1 FROM push_subscriptions WHERE user_id=?),CURRENT_TIMESTAMP) ON CONFLICT(user_id) DO UPDATE SET enabled=excluded.enabled,updated_at=CURRENT_TIMESTAMP").bind(user.id,user.id).run();
  return respond({ok:true});
}
// One query to find every subscription, parallel delivery, one batch to log results.
async function pushMany(env,userIds,title,body,url='/',options={}){
  const ids=[...new Set((userIds||[]).map(Number).filter(Boolean))];
  if(!pushReady(env)||!ids.length)return 0;
  let accepted=0;
  try{
    
    const subs=[];
    for(let i=0;i<ids.length;i+=50){
      const chunk=ids.slice(i,i+50);
      const rows=await env.DB.prepare('SELECT id,user_id,endpoint,p256dh,auth FROM push_subscriptions WHERE user_id IN ('+chunk.map(()=>'?').join(',')+')').bind(...chunk).all();
      subs.push(...rows.results);
    }
    if(!subs.length)return 0;
    webpush.setVapidDetails(env.VAPID_SUBJECT,env.VAPID_PUBLIC_KEY,env.VAPID_PRIVATE_KEY);
    const payload=JSON.stringify({title,body,url,icon:'/icons/troopcloud-icon-192-v2.png'});
    const results=await Promise.all(subs.map(async sub=>{
      try{
        const deliveryOptions=options.timeout?{TTL:86400,timeout:options.timeout}:{TTL:86400};
        const delivered=await webpush.sendNotification({endpoint:sub.endpoint,keys:{p256dh:sub.p256dh,auth:sub.auth}},payload,deliveryOptions);
        return {sub,status:delivered.statusCode>=200&&delivered.statusCode<300?'sent':'failed',gone:false};
      }catch(error){
        const code=Number(error?.statusCode||0);
        console.error('Push notification failed',String(error));
        return {sub,status:'failed',gone:code===404||code===410};
      }
    }));
    accepted=results.filter(result=>result.status==='sent').length;
    const statements=[];
    for(const result of results){
      if(options.logDelivery!==false&&(options.logSuccess!==false||result.status==='failed'))statements.push(env.DB.prepare('INSERT INTO notification_log (user_id,channel,subject,body,status) VALUES (?,?,?,?,?)').bind(result.sub.user_id,'push',redactNotificationLog(title),notificationLogBody(body,options.eventId,options.incidentId),result.status));
      if(result.gone)statements.push(env.DB.prepare('DELETE FROM push_subscriptions WHERE id=?').bind(result.sub.id));
    }
    for(let i=0;i<statements.length;i+=50)await env.DB.batch(statements.slice(i,i+50));
  }catch(error){console.error('Push notification setup failed',String(error))}
  return accepted;
}

async function queueStaffAnnouncement(request,env,user){
  const data=await request.json().catch(()=>null);
  const title=typeof data?.title==='string'&&strictText(data.title,80);
  const message=typeof data?.message==='string'&&safeText(data.message,500);
  const key=data?.requestKey;
  if(!title||!message||typeof key!=='string'||!/^[A-Za-z0-9_-]{16,128}$/.test(key)||
    (data.email!==undefined&&typeof data.email!=='boolean')){
    return respond({error:'Enter a title up to 80 characters and a message up to 500 characters.'},400);
  }
  if(!pushReady(env))return respond({error:'Push notifications are not configured.'},503);
  if(data.email&&!emailReady(env))return respond({error:'Email delivery is not configured.'},503);
  const now=Math.floor(Date.now()/1000),claim='staff-announcement:'+user.id+':'+key;
  const subject='Staff announcement: '+title;
  // Claim a submission key and insert one durable job per recipient and selected channel.
  const [claimed,queued]=await env.DB.batch([
    env.DB.prepare('INSERT OR IGNORE INTO rate_limits (key,window,hits,expires) VALUES (?,?,1,?)').bind(claim,now,now+86400),
    env.DB.prepare("INSERT INTO notification_log (user_id,channel,subject,body,status)"+
      " SELECT id,channel,?,?,'staff_queued' FROM ("+
      " SELECT u.id,'push' AS channel FROM users u WHERE u.role='staff' AND u.status='active'"+
      " AND EXISTS(SELECT 1 FROM push_subscriptions p WHERE p.user_id=u.id)"+
      " UNION ALL SELECT id,'email' FROM users WHERE role='staff' AND status='active' AND ?=1 AND email<>''"+
      ") WHERE changes()=1").bind(subject,message,data.email?1:0)
  ]);
  if(!claimed.meta.changes)return respond({ok:true,duplicate:true},202);
  if(!queued.meta.changes){
    await env.DB.prepare('DELETE FROM rate_limits WHERE key=?').bind(claim).run();
    return respond({error:'There are no active staff who can receive the selected channels.'},409);
  }
  await audit(env,user,'staff.announcement_queued','staff',null,queued.meta.changes+' deliveries queued');
  await defer(deliverStaffAnnouncements(env));
  return respond({ok:true,queued:queued.meta.changes},202);
}

const staffAnnouncementDue = "(status='staff_queued' OR (status LIKE 'staff_sending:%'"+
  " AND CAST(substr(status,15) AS INTEGER)<=unixepoch()-120))";
async function deliverStaffAnnouncements(env){
  const deadline=Date.now()+20000;
  while(Date.now()<deadline){
    const {results:jobs}=await env.DB.prepare('SELECT id,user_id,channel,subject,body FROM notification_log WHERE '+
      staffAnnouncementDue+' ORDER BY id LIMIT 3').all();
    if(!jobs.length)return;
    const attempts=await Promise.allSettled(jobs.map(async job=>{
      const claim=await env.DB.prepare("UPDATE notification_log SET status='staff_sending:'||unixepoch() WHERE id=? AND "+
        staffAnnouncementDue+' RETURNING status').bind(job.id).first();
      if(!claim)return;
      const staff=await env.DB.prepare("SELECT name,email FROM users WHERE id=? AND role='staff' AND status='active'").bind(job.user_id).first();
      let status='cancelled';
      if(staff){
        const delivered=job.channel==='push'
          ? await pushMany(env,[job.user_id],job.subject,job.body,'/',{timeout:5000,logDelivery:false})
          : await sendEmail(env,job.user_id,job.subject,job.body,staff.email,staff.name,null,5000);
        status=delivered?'sent':'failed';
      }
      await env.DB.prepare('UPDATE notification_log SET status=?,subject=?,body=? WHERE id=? AND status=?')
        .bind(status,redactNotificationLog(job.subject),redactNotificationLog(job.body),job.id,claim.status).run();
    }));
    if(attempts.some(attempt=>attempt.status==='rejected')){
      console.error('Staff announcement processing interrupted. Pending deliveries will be retried.');
      return;
    }
  }
}
function push(env,userId,title,body,url='/',eventId=null){return userId?defer(pushMany(env,[userId],title,body,url,{eventId})):Promise.resolve()}
async function pushSupervisors(env,title,body,url='/'){
  const supervisors=await env.DB.prepare("SELECT id FROM users WHERE role='supervisor' AND status='active'").all();
  return defer(pushMany(env,supervisors.results.map(u=>u.id),title,body,url));
}
async function notifyEventLeadership(env,eventId,subject,body,pushBody,url='/'){
  const [supervisors,owner]=await Promise.all([
    eventSupervisors(env,eventId),
    env.DB.prepare("SELECT id,email,name FROM users WHERE role='supervisor' AND status='active' ORDER BY id LIMIT 1").first()
  ]);
  const recipients=new Map();
  for(const person of [...supervisors,owner])if(person?.id)recipients.set(Number(person.id),person);
  for(const person of recipients.values()){
    await email(env,person.id,subject,body,person.email,person.name);
    await push(env,person.id,subject,pushBody,url,eventId);
  }
}

async function pushConfirmedCrew(env,eventId,title,body,url='/',excludeUserId=null){
  const crew=await env.DB.prepare("SELECT DISTINCT a.user_id FROM shift_assignments a JOIN users u ON u.id=a.user_id WHERE a.event_id=? AND a.status='confirmed' AND u.status='active'").bind(eventId).all();
  return defer(pushMany(env,crew.results.filter(u=>u.user_id!==excludeUserId).map(u=>u.user_id),title,body,url,{eventId}));
}
async function openChatUsers(env,eventId,userIds){
  const ids=[...new Set((userIds||[]).map(Number).filter(Boolean))];
  if(!env.EVENT_CHAT||!ids.length)return new Set();
  try{
    const stub=env.EVENT_CHAT.get(env.EVENT_CHAT.idFromName('event-'+eventId));
    const response=await stub.fetch('https://chat/connected',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({userIds:ids})});
    if(!response.ok)return new Set();
    const data=await response.json();
    return new Set((data.connected||[]).map(Number));
  }catch{return new Set()}
}
async function allowChatPush(env,eventId,userId){
  
  const windowId=Math.floor(Date.now()/1000/120),key='chat-push:'+eventId+':'+userId;
  const result=await env.DB.prepare("INSERT INTO rate_limits (key,window,hits,expires) VALUES (?,?,1,?) ON CONFLICT(key) DO UPDATE SET hits=CASE WHEN rate_limits.window=excluded.window THEN rate_limits.hits+1 ELSE 1 END,window=excluded.window,expires=excluded.expires RETURNING hits").bind(key,windowId,(windowId+1)*120).first();
  return Number(result?.hits)===1;
}

async function pushEventChatAudience(env,eventId,title,body,url='/',excludeUserId=null){
  const [crew,supervisors]=await Promise.all([
    env.DB.prepare("SELECT DISTINCT a.user_id FROM shift_assignments a JOIN users u ON u.id=a.user_id WHERE a.event_id=? AND a.status='confirmed' AND u.status='active'").bind(eventId).all(),
    eventSupervisors(env,eventId)
  ]);
  const recipients=new Set(crew.results.map(user=>Number(user.user_id)));
  for(const supervisor of supervisors)recipients.add(Number(supervisor.id));
  if(excludeUserId)recipients.delete(Number(excludeUserId));
  const online=await openChatUsers(env,eventId,[...recipients]),deliver=[];
  for(const userId of recipients)if(!online.has(userId)&&await allowChatPush(env,eventId,userId))deliver.push(userId);
  return defer(pushMany(env,deliver,title,body,url,{logSuccess:false,eventId}));
}
async function pushEligibleStaff(env,eventId,title,body){
  
  const event=await env.DB.prepare('SELECT city,starts_at FROM events WHERE id=?').bind(eventId).first();
  if(!event)return;
  const weekday=eventWeekday(event.starts_at);
  const staff=await env.DB.prepare("SELECT DISTINCT u.id FROM users u JOIN events e ON e.id=? WHERE u.role='staff' AND u.status='active' AND EXISTS (SELECT 1 FROM event_roles r WHERE r.event_id=? AND u.tier>=r.tier) AND (trim(COALESCE(e.city,''))='' OR lower(trim(COALESCE(u.region,'')))=lower(trim(e.city))) AND NOT EXISTS (SELECT 1 FROM staff_availability a WHERE a.user_id=u.id AND a.day_of_week=? AND a.available=0)").bind(eventId,eventId,weekday).all();
  return defer(pushMany(env,staff.results.map(user=>user.id),title,body,'/',{eventId}));
}

async function purgeCompletedEventChat(env){
  const rows=await env.DB.prepare("SELECT m.id,m.image_key FROM event_messages m JOIN events e ON e.id=m.event_id WHERE e.status='completed' AND EXISTS (SELECT 1 FROM audit_log a WHERE a.action='event.completed' AND a.target_type='event' AND a.target_id=e.id AND datetime(a.created_at)<datetime('now','-30 days')) ORDER BY m.id LIMIT 250").all();
  const removable=[];
  for(const message of rows.results||[]){
    if(message.image_key&&env.DOCUMENTS){try{await env.DOCUMENTS.delete(message.image_key)}catch(error){console.error('Completed chat photo cleanup failed',String(error));continue}}
    removable.push(message.id);
  }
  for(let index=0;index<removable.length;index+=50){
    const ids=removable.slice(index,index+50),marks=ids.map(()=>'?').join(',');
    await env.DB.batch([
      env.DB.prepare('DELETE FROM event_message_reactions WHERE message_id IN ('+marks+')').bind(...ids),
      env.DB.prepare('DELETE FROM event_messages WHERE id IN ('+marks+')').bind(...ids)
    ]);
  }
}
async function purgeExpired(env){
  try{
    
    await purgeCompletedEventChat(env);
    await env.DB.batch([
      env.DB.prepare("DELETE FROM sessions WHERE datetime(expires_at)<=datetime('now') OR length(token)<>44"),
      env.DB.prepare("DELETE FROM registration_otps WHERE datetime(expires_at)<=datetime('now')"),
      env.DB.prepare("DELETE FROM password_resets WHERE datetime(expires_at)<=datetime('now') OR used_at IS NOT NULL"),
      env.DB.prepare("DELETE FROM owner_access_codes WHERE datetime(expires_at)<=datetime('now') OR used_at IS NOT NULL"),
      env.DB.prepare("DELETE FROM rate_limits WHERE expires<?").bind(Math.floor(Date.now()/1000)),
      env.DB.prepare("DELETE FROM event_creation_requests WHERE datetime(created_at)<datetime('now','-1 day')"),
      env.DB.prepare("DELETE FROM notification_log WHERE datetime(created_at)<datetime('now','-90 days')")
    ]);
  }catch(error){console.error('Expired data cleanup failed',String(error))}
}
async function audit(env,actor,action,targetType='',targetId=null,detail=''){try{await env.DB.prepare("INSERT INTO audit_log (actor_user_id,action,target_type,target_id,detail) VALUES (?,?,?,?,?)").bind(actor?.id||null,action,targetType,targetId,detail.slice(0,1000)).run()}catch(error){console.error('Audit write failed',String(error))}}
async function isOwner(env,user){const owner=await env.DB.prepare("SELECT id FROM users WHERE role='supervisor' ORDER BY id LIMIT 1").first();return Boolean(owner&&Number(owner.id)===Number(user.id))}
async function hasOwnerAccess(env,user){if(await isOwner(env,user))return true;return Boolean(await env.DB.prepare("SELECT 1 FROM owner_access WHERE user_id=? AND role='co_owner'").bind(user.id).first())}
async function hasFinanceDocumentAccess(env,user){if(!user||user.role!=='supervisor')return false;if(await hasOwnerAccess(env,user))return true;return Boolean(await env.DB.prepare('SELECT 1 FROM finance_document_access WHERE user_id=?').bind(user.id).first())}

async function mfaRoleRequired(env,user){
  if(!user||user.role!=='supervisor')return false;
  if(await hasOwnerAccess(env,user))return true;
  return Boolean(await env.DB.prepare('SELECT 1 FROM finance_document_access WHERE user_id=?').bind(user.id).first());
}
function base32Encode(input){
  const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';let value=0,bits=0,output='';
  for(const byte of input){value=(value<<8)|byte;bits+=8;while(bits>=5){output+=alphabet[(value>>>(bits-5))&31];bits-=5}}
  if(bits>0)output+=alphabet[(value<<(5-bits))&31];
  return output;
}
function base32Decode(input){
  const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567',value=String(input||'').replace(/[\s=]/g,'').toUpperCase();let buffer=0,bits=0,bytes=[];
  if(!/^[A-Z2-7]{16,128}$/.test(value))throw new Error('Invalid authenticator secret.');
  for(const character of value){const index=alphabet.indexOf(character);if(index<0)throw new Error('Invalid authenticator secret.');buffer=(buffer<<5)|index;bits+=5;if(bits>=8){bytes.push((buffer>>>(bits-8))&255);bits-=8}}
  return new Uint8Array(bytes);
}
function base64UrlBytes(value){
  const normalized=String(value||'').trim().replace(/-/g,'+').replace(/_/g,'/'),padded=normalized+'='.repeat((4-normalized.length%4)%4);
  return Uint8Array.from(atob(padded),character=>character.charCodeAt(0));
}
async function mfaEncryptionKey(env){
  try{
    const material=base64UrlBytes(env.MFA_ENCRYPTION_KEY);
    if(material.byteLength!==32)return null;
    return crypto.subtle.importKey('raw',material,{name:'AES-GCM'},false,['encrypt','decrypt']);
  }catch{return null}
}
async function encryptMfaSecret(env,secret){
  const key=await mfaEncryptionKey(env);if(!key)throw new Error('MFA encryption is not configured.');
  const iv=crypto.getRandomValues(new Uint8Array(12)),ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv},key,encoder.encode(secret));
  return base64(iv)+'.'+base64(ciphertext);
}
async function decryptMfaSecret(env,value){
  const [ivText,ciphertextText,...extra]=String(value||'').split('.');
  if(!ivText||!ciphertextText||extra.length)throw new Error('Stored MFA secret is invalid.');
  const key=await mfaEncryptionKey(env);if(!key)throw new Error('MFA encryption is not configured.');
  const plaintext=await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes(ivText)},key,bytes(ciphertextText));
  return new TextDecoder().decode(plaintext);
}
async function totpCode(secret,counter){
  const key=await crypto.subtle.importKey('raw',base32Decode(secret),{name:'HMAC',hash:'SHA-1'},false,['sign']);
  const data=new Uint8Array(8),view=new DataView(data.buffer),high=Math.floor(counter/4294967296),low=counter>>>0;
  view.setUint32(0,high);view.setUint32(4,low);
  const digest=new Uint8Array(await crypto.subtle.sign('HMAC',key,data)),offset=digest[digest.length-1]&15;
  const value=((digest[offset]&127)<<24)|(digest[offset+1]<<16)|(digest[offset+2]<<8)|digest[offset+3];
  return String(value%1000000).padStart(6,'0');
}
async function validTotp(secret,code){
  const supplied=String(code||'').replace(/\s/g,'');
  if(!/^\d{6}$/.test(supplied))return false;
  const step=Math.floor(Date.now()/30000);
  for(let offset=-1;offset<=1;offset++)if(timingSafeEqualText(await totpCode(secret,step+offset),supplied))return true;
  return false;
}
function newRecoveryCode(){
  const alphabet='ABCDEFGHJKLMNPQRSTUVWXYZ23456789',random=crypto.getRandomValues(new Uint8Array(8));
  return Array.from(random,byte=>alphabet[byte%alphabet.length]).join('').replace(/^(.{4})(.{4})$/,'$1-$2');
}
async function createMfaRecoveryCodes(env,userId,count=10){
  const codes=new Set();while(codes.size<count)codes.add(newRecoveryCode());
  const values=[...codes],statements=[env.DB.prepare('DELETE FROM mfa_recovery_codes WHERE user_id=?').bind(userId)];
  for(const code of values)statements.push(env.DB.prepare('INSERT INTO mfa_recovery_codes (user_id,code_hash) VALUES (?,?)').bind(userId,await tokenHash(code.replace(/-/g,''))));
  await env.DB.batch(statements);
  return values;
}
async function mfaStatus(env,user){
  const required=await mfaRoleRequired(env,user),record=await env.DB.prepare('SELECT enabled FROM user_mfa WHERE user_id=?').bind(user.id).first();
  return respond({required,enabled:Boolean(record?.enabled),configured:Boolean(await mfaEncryptionKey(env))});
}
async function recordMfaFailure(env,request,user,action){
  const blocked=await tooMany(env,request,'mfa-failed',10,300,String(user.id));
  await audit(env,user,'mfa.failed',action,null,'');
  return blocked;
}
async function verifyMfaAction(request,env,user,code,action){
  if(!await mfaRoleRequired(env,user))return respond({error:'Multi-factor authentication is required for this privileged action.'},403);
  const record=await env.DB.prepare('SELECT secret_ciphertext,enabled FROM user_mfa WHERE user_id=?').bind(user.id).first();
  if(!record?.enabled)return respond({error:'Set up your authenticator security code before continuing.',mfaSetupRequired:true},403);
  const supplied=String(code||'').trim(),normalized=supplied.replace(/[\s-]/g,'').toUpperCase();
  let valid=false;
  if(/^\d{6}$/.test(normalized)){
    try{valid=await validTotp(await decryptMfaSecret(env,record.secret_ciphertext),normalized)}catch(error){console.error('MFA verification failed',String(error))}
  }else if(/^[A-Z2-9]{8}$/.test(normalized)){
    const used=await env.DB.prepare("UPDATE mfa_recovery_codes SET used_at=CURRENT_TIMESTAMP WHERE user_id=? AND code_hash=? AND used_at IS NULL").bind(user.id,await tokenHash(normalized)).run();
    valid=Number(used.meta?.changes||0)===1;
  }
  if(valid)return null;
  if(await recordMfaFailure(env,request,user,action))return respond({error:'Too many incorrect security codes. Please wait five minutes and try again.'},429,{'Retry-After':'300'});
  return respond({error:'Enter a valid six-digit authenticator code or unused recovery code.',mfaRequired:true},403);
}
async function beginMfaSetup(request,env,user){
  if(!await mfaRoleRequired(env,user))return respond({error:'MFA setup is available only to Owner, Co-owner and finance-document administrator accounts.'},403);
  if(!await mfaEncryptionKey(env))return respond({error:'MFA is not configured yet. Ask the Owner to add the MFA encryption secret.'},503);
  const existing=await env.DB.prepare('SELECT enabled FROM user_mfa WHERE user_id=?').bind(user.id).first();
  if(existing?.enabled){
    const body=await request.json().catch(()=>({}));
    const verified=await verifyMfaAction(request,env,user,body.mfaCode,'mfa.setup_replace');
    if(verified)return verified;
  }
  const secret=base32Encode(crypto.getRandomValues(new Uint8Array(20))),ciphertext=await encryptMfaSecret(env,secret);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO user_mfa (user_id,secret_ciphertext,enabled,updated_at) VALUES (?,?,0,CURRENT_TIMESTAMP) ON CONFLICT(user_id) DO UPDATE SET secret_ciphertext=excluded.secret_ciphertext,enabled=0,enrolled_at=NULL,updated_at=CURRENT_TIMESTAMP").bind(user.id,ciphertext),
    env.DB.prepare('DELETE FROM mfa_recovery_codes WHERE user_id=?').bind(user.id)
  ]);
  await audit(env,user,'mfa.setup_started','user',user.id,'');
  await email(env,user.id,'TroopCloud MFA setup started','A multi-factor authenticator setup was started for your privileged TroopCloud account. If this was not you, sign in and contact the Owner immediately.',user.email,user.name);
  return respond({secret,issuer:'TroopCloud',account:user.email,otpauthUri:'otpauth://totp/'+encodeURIComponent('TroopCloud:'+user.email)+'?secret='+secret+'&issuer=TroopCloud&period=30&digits=6'});
}
async function confirmMfaSetup(request,env,user){
  if(!await mfaRoleRequired(env,user))return respond({error:'MFA setup is available only to privileged accounts.'},403);
  const body=await request.json().catch(()=>({})),record=await env.DB.prepare('SELECT secret_ciphertext,enabled FROM user_mfa WHERE user_id=?').bind(user.id).first();
  if(!record||record.enabled)return respond({error:'Start a new MFA setup before confirming it.'},400);
  let valid=false;try{valid=await validTotp(await decryptMfaSecret(env,record.secret_ciphertext),body.code)}catch(error){console.error('MFA setup confirmation failed',String(error))}
  if(!valid){if(await recordMfaFailure(env,request,user,'mfa.setup'))return respond({error:'Too many incorrect security codes. Please wait five minutes and try again.'},429,{'Retry-After':'300'});return respond({error:'Enter the current six-digit authenticator code.'},400)}
  const recoveryCodes=await createMfaRecoveryCodes(env,user.id);
  await env.DB.prepare("UPDATE user_mfa SET enabled=1,enrolled_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE user_id=?").bind(user.id).run();
  await audit(env,user,'mfa.enabled','user',user.id,'');
  await email(env,user.id,'TroopCloud MFA enabled','Multi-factor authentication is now enabled for your privileged TroopCloud account. Keep your recovery codes offline and do not share them.',user.email,user.name);
  await push(env,user.id,'TroopCloud MFA enabled','Your privileged account now requires a security code for sensitive actions.','/');
  return respond({ok:true,recoveryCodes});
}
async function regenerateMfaRecoveryCodes(request,env,user){
  if(!await mfaRoleRequired(env,user))return respond({error:'MFA recovery codes are available only to privileged accounts.'},403);
  const body=await request.json().catch(()=>({})),verified=await verifyMfaAction(request,env,user,body.mfaCode,'mfa.recovery_codes');
  if(verified)return verified;
  const recoveryCodes=await createMfaRecoveryCodes(env,user.id);
  await audit(env,user,'mfa.recovery_codes_regenerated','user',user.id,'');
  await email(env,user.id,'TroopCloud MFA recovery codes replaced','Your previous unused MFA recovery codes were replaced. Store the new codes offline and do not share them.',user.email,user.name);
  await push(env,user.id,'MFA recovery codes replaced','Store your new recovery codes offline.','/');
  return respond({ok:true,recoveryCodes});
}

async function financeDocumentAccess(env,user){if(!await hasOwnerAccess(env,user))return respond({error:'Owner or Co-owner access is required to manage finance-document permissions.'},403);const owner=await env.DB.prepare("SELECT id FROM users WHERE role='supervisor' ORDER BY id LIMIT 1").first(),rows=await env.DB.prepare("SELECT u.id,u.name,u.surname,u.email,CASE WHEN u.id=? THEN 'owner' WHEN o.role='co_owner' THEN 'co_owner' WHEN f.user_id IS NOT NULL THEN 'finance_admin' ELSE 'supervisor' END access_role FROM users u LEFT JOIN owner_access o ON o.user_id=u.id LEFT JOIN finance_document_access f ON f.user_id=u.id WHERE u.role='supervisor' AND u.status='active' ORDER BY u.name,u.surname").bind(owner?.id||0).all();return respond({canManage:true,supervisors:rows.results||[]})}
async function grantFinanceDocumentAccess(env,actor,id){if(!await hasOwnerAccess(env,actor))return respond({error:'Owner or Co-owner access is required to manage finance-document permissions.'},403);const target=await env.DB.prepare("SELECT u.id,u.name,u.email,CASE WHEN o.role='co_owner' THEN 1 ELSE 0 END is_co_owner FROM users u LEFT JOIN owner_access o ON o.user_id=u.id WHERE u.id=? AND u.role='supervisor' AND u.status='active'").bind(id).first();if(!target)return respond({error:'Choose an active supervisor.'},404);if(await isOwner(env,target)||target.is_co_owner)return respond({error:'The Owner and Co-owner already have finance-document access.'},400);await env.DB.prepare("INSERT INTO finance_document_access (user_id,granted_by,granted_at) VALUES (?,?,CURRENT_TIMESTAMP) ON CONFLICT(user_id) DO UPDATE SET granted_by=excluded.granted_by,granted_at=CURRENT_TIMESTAMP").bind(target.id,actor.id).run();await audit(env,actor,'finance_document_access.granted','user',target.id,'Finance-document administrator granted');await email(env,target.id,'Finance document access granted','You have been authorised to process secure bank confirmation documents in TroopCloud. This access is limited to the document workflow: each download is recorded and removes the stored original.',target.email,target.name);await push(env,target.id,'Finance document access granted','You can now process secure bank confirmation documents.','/');return respond({ok:true})}
async function revokeFinanceDocumentAccess(env,actor,id){if(!await hasOwnerAccess(env,actor))return respond({error:'Owner or Co-owner access is required to manage finance-document permissions.'},403);const target=await env.DB.prepare("SELECT u.id,u.name,u.email,CASE WHEN o.role='co_owner' THEN 1 ELSE 0 END is_co_owner FROM users u LEFT JOIN owner_access o ON o.user_id=u.id WHERE u.id=? AND u.role='supervisor'").bind(id).first();if(!target)return respond({error:'Supervisor account not found.'},404);if(await isOwner(env,target)||target.is_co_owner)return respond({error:'Owner and Co-owner access is managed separately and cannot be removed here.'},400);await env.DB.prepare('DELETE FROM finance_document_access WHERE user_id=?').bind(target.id).run();await audit(env,actor,'finance_document_access.revoked','user',target.id,'Finance-document administrator removed');await email(env,target.id,'Finance document access removed','Your secure bank-confirmation document access has been removed. You can continue using your Supervisor Level operational tools, but bank confirmation documents are no longer available to your account.',target.email,target.name);return respond({ok:true})}
async function supervisorAccounts(env,user){const [owner,co,supervisors,staff]=await Promise.all([isOwner(env,user),hasOwnerAccess(env,user),env.DB.prepare("SELECT u.id,u.name,u.surname,u.email,u.status,u.created_at,CASE WHEN u.status='active' THEN u.mobile END AS mobile,CASE WHEN o.role='co_owner' THEN 'co_owner' ELSE 'supervisor' END access_role FROM users u LEFT JOIN owner_access o ON o.user_id=u.id WHERE u.role='supervisor' ORDER BY u.id").all(),env.DB.prepare("SELECT id,name,surname,email,tier FROM users WHERE role='staff' AND status='active' ORDER BY name,surname").all()]);const first=await env.DB.prepare("SELECT id FROM users WHERE role='supervisor' ORDER BY id LIMIT 1").first();return respond({ownerId:Number(first.id),isOwner:owner,canManage:co,supervisors:supervisors.results,staff:staff.results})}
async function createSupervisor(request,env,actor){
  if(!await isOwner(env,actor))return respond({error:'Only the Owner can create supervisor accounts.'},403);
  const body=await request.json().catch(()=>({}));
  const verified=await verifyMfaAction(request,env,actor,body.mfaCode,'supervisor.create');
  if(verified)return verified;
  const name=strictText(body.name,60),surname=strictText(body.surname,60),address=normalEmail(body.email);
  if(!name||!surname||!address)return respond({error:'Enter a valid name, surname and email address.'},400);
  if(await env.DB.prepare('SELECT id FROM users WHERE email=?').bind(address).first())return respond({error:'This email address is already registered. Promote the active staff account instead.'},409);
  // The account has an unshared random password; the recipient chooses their own via password reset.
  const pass=await passwordHash(crypto.randomUUID()+crypto.randomUUID());
  let created;
  try{
    created=await env.DB.prepare("INSERT INTO users (name,surname,mobile,email,password_hash,password_salt,role,status,tier) VALUES (?,?,'',?,?,?,'supervisor','active',3)").bind(name,surname,address,pass.hash,pass.salt).run();
  }catch(error){
    if(await env.DB.prepare('SELECT id FROM users WHERE email=?').bind(address).first())return respond({error:'This email address is already registered. Promote the active staff account instead.'},409);
    throw error;
  }
  await audit(env,actor,'supervisor.created','user',created.meta.last_row_id,'');
  return respond({ok:true},201);
}
async function promoteSupervisor(request,env,actor,id){
  if(!await hasOwnerAccess(env,actor))return respond({error:'Owner or Co-owner access is required.'},403);
  const body=await request.json().catch(()=>({})),verified=await verifyMfaAction(request,env,actor,body.mfaCode,'supervisor.promote');
  if(verified)return verified;
  const staff=await env.DB.prepare("SELECT id,name,email FROM users WHERE id=? AND role='staff' AND status='active'").bind(id).first();
  if(!staff)return respond({error:'Choose an active staff account to promote.'},404);
  await env.DB.prepare("UPDATE users SET role='supervisor' WHERE id=?").bind(id).run();
  await email(env,id,'You are now a TroopCloud supervisor','Your account has been granted Supervisor Level access. You can now manage events, rosters, staffing requests and staff workflows in TroopCloud. This access change was made by an authorised account owner.',staff.email);await push(env,id,'Supervisor Level access granted','You can now manage events and staff in TroopCloud.','/');await audit(env,actor,'supervisor.promoted','user',id,staff.email);return respond({ok:true});
}
async function demoteSupervisor(env,actor,id){if(!await hasOwnerAccess(env,actor))return respond({error:'Owner or Co-owner access is required.'},403);const owner=await env.DB.prepare("SELECT id FROM users WHERE role='supervisor' ORDER BY id LIMIT 1").first();if(!owner||Number(owner.id)===Number(id))return respond({error:'The Owner account cannot be demoted.'},400);const supervisor=await env.DB.prepare("SELECT id,email FROM users WHERE id=? AND role='supervisor'").bind(id).first();if(!supervisor)return respond({error:'Supervisor account not found.'},404);const additional=await eventSupervisorTableReady(env);await revokeUserEventChats(env,id,'Supervisor access removed');await env.DB.batch([...(additional?[env.DB.prepare('DELETE FROM event_supervisors WHERE user_id=?').bind(id)]:[]),env.DB.prepare("UPDATE events SET supervisor_id=? WHERE supervisor_id=? AND status IN ('open','closed') AND datetime(starts_at)>datetime('now')").bind(owner.id,id),env.DB.prepare("UPDATE users SET role='staff',tier=? WHERE id=?").bind(MAX_STAFF_TIER,id),env.DB.prepare("DELETE FROM owner_access WHERE user_id=?").bind(id),env.DB.prepare("DELETE FROM finance_document_access WHERE user_id=?").bind(id)]);await email(env,id,'Your TroopCloud access changed','Your Supervisor Level access has been removed by an authorised account owner. Your account is now a Tier 4 staff account (Box Office Lead), so you can view and request roles that match your tier but cannot manage events or staff.',supervisor.email);await audit(env,actor,'supervisor.demoted','user',id,supervisor.email);return respond({ok:true})}
async function createCoOwnerCode(request,env,actor){if(!await isOwner(env,actor))return respond({error:'Only the Owner can create a Co-owner access code.'},403);const body=await request.json(),candidateId=Number(body.supervisorId),candidate=await env.DB.prepare("SELECT id,email FROM users WHERE id=? AND role='supervisor' AND status='active'").bind(candidateId).first();if(!candidate||candidateId===actor.id)return respond({error:'Choose another active supervisor.'},400);const code=String(crypto.getRandomValues(new Uint32Array(1))[0]%100000).padStart(5,'0'),hash=await tokenHash(code),expires=new Date(Date.now()+10*60*1000).toISOString();await env.DB.prepare("DELETE FROM owner_access_codes WHERE candidate_user_id=? OR datetime(expires_at) < datetime('now')").bind(candidateId).run();await env.DB.prepare("INSERT INTO owner_access_codes (candidate_user_id,code_hash,created_by,expires_at) VALUES (?,?,?,?)").bind(candidateId,hash,actor.id,expires).run();await audit(env,actor,'co_owner.code_created','user',candidateId,'10 minute code created');return respond({code,expiresAt:expires})}
async function claimCoOwnerCode(request,env,user){if(await tooMany(env,request,'coowner-claim',5,600,String(user.id)))return tooManyResponse();const body=await request.json(),code=String(body.code||'').replace(/\D/g,'');if(!/^\d{5}$/.test(code))return respond({error:'Enter the 5-digit access code.'},400);const record=await env.DB.prepare("SELECT * FROM owner_access_codes WHERE candidate_user_id=? AND code_hash=? AND used_at IS NULL AND datetime(expires_at) > datetime('now') ORDER BY id DESC LIMIT 1").bind(user.id,await tokenHash(code)).first();if(!record)return respond({error:'This access code is invalid or has expired.'},400);await env.DB.batch([env.DB.prepare("UPDATE owner_access_codes SET used_at=CURRENT_TIMESTAMP WHERE id=?").bind(record.id),env.DB.prepare("INSERT INTO owner_access (user_id,role,granted_by) VALUES (?,'co_owner',?) ON CONFLICT(user_id) DO UPDATE SET role='co_owner',granted_by=excluded.granted_by,granted_at=CURRENT_TIMESTAMP").bind(user.id,record.created_by)]);await audit(env,user,'co_owner.access_claimed','user',user.id,'');return respond({ok:true})}
function recoveryCode(){const chars='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';const values=crypto.getRandomValues(new Uint8Array(12));return [...values].map(v=>chars[v%chars.length]).join('')}
async function createRecoveryCodes(env,actor){if(!await isOwner(env,actor))return respond({error:'Only the Owner can generate emergency recovery codes.'},403);const codes=Array.from({length:6},recoveryCode),hashes=await Promise.all(codes.map(tokenHash));await env.DB.prepare("DELETE FROM emergency_recovery_codes WHERE used_at IS NULL").run();await env.DB.batch(hashes.map(hash=>env.DB.prepare("INSERT INTO emergency_recovery_codes (code_hash,created_by) VALUES (?,?)").bind(hash,actor.id)));await audit(env,actor,'co_owner.recovery_codes_generated','owner',actor.id,'Six emergency codes generated');return respond({codes})}
async function recoverCoOwnerAccess(request,env,user){if(await tooMany(env,request,'coowner-recover',5,600,String(user.id)))return tooManyResponse();const body=await request.json(),code=String(body.code||'').trim().toUpperCase();if(code.length<10)return respond({error:'Enter a valid emergency recovery code.'},400);const record=await env.DB.prepare("SELECT * FROM emergency_recovery_codes WHERE code_hash=? AND used_at IS NULL").bind(await tokenHash(code)).first();if(!record)return respond({error:'This recovery code is invalid or has already been used.'},400);await env.DB.batch([env.DB.prepare("UPDATE emergency_recovery_codes SET used_at=CURRENT_TIMESTAMP,used_by=? WHERE id=?").bind(user.id,record.id),env.DB.prepare("INSERT INTO owner_access (user_id,role,granted_by) VALUES (?,'co_owner',?) ON CONFLICT(user_id) DO UPDATE SET role='co_owner',granted_by=excluded.granted_by,granted_at=CURRENT_TIMESTAMP").bind(user.id,record.created_by)]);await audit(env,user,'co_owner.recovery_code_claimed','user',user.id,'');return respond({ok:true})}
async function availability(env,user){const rows=await env.DB.prepare("SELECT day_of_week,available,note FROM staff_availability WHERE user_id=? ORDER BY day_of_week").bind(user.id).all();return respond({availability:rows.results})}
async function saveAvailability(request,env,user){const body=await request.json(),days=Array.isArray(body.days)?body.days:[];if(days.some(d=>!Number.isInteger(Number(d.day))||Number(d.day)<0||Number(d.day)>6))return respond({error:'Availability contains an invalid day.'},400);await env.DB.batch(days.map(d=>env.DB.prepare("INSERT INTO staff_availability (user_id,day_of_week,available,note,updated_at) VALUES (?,?,?,?,CURRENT_TIMESTAMP) ON CONFLICT(user_id,day_of_week) DO UPDATE SET available=excluded.available,note=excluded.note,updated_at=CURRENT_TIMESTAMP").bind(user.id,Number(d.day),d.available?1:0,String(d.note||'').slice(0,200))));await audit(env,user,'availability.updated','user',user.id,'Weekly availability updated');return respond({ok:true})}
async function calendar(env,user,today=false){
  const supervisorIds=eventSupervisorIds('e',user.role==='supervisor'&&await eventSupervisorTableReady(env));
  const eventEnd=eventEndSql('e',await eventsHaveEndsAt(env));
  const staffEvents=today
    ? "a.status='confirmed' AND (e.status IN ('open','closed') OR (e.status='completed' AND t.checked_in_at IS NOT NULL AND t.checked_out_at IS NULL))"
    : "a.status IN ('requested','confirmed') AND e.status NOT IN ('cancelled','completed')";
  const todayFields=today?', e.checkin_lat,e.checkin_lng,e.checkin_radius_m,s.name supervisor_name,s.mobile supervisor_mobile':'';
  const rows=await env.DB.prepare(`SELECT e.id,e.title,e.venue,e.city,e.map_location,e.call_time,e.starts_at,${eventEnd} ends_at,e.status,
      CASE WHEN a.status='requested' AND w.assignment_id IS NOT NULL THEN 'standby' ELSE a.status END assignment_status,r.title role_title,
      t.status attendance_status,t.checked_in_at,t.checked_out_at,0 is_supervisor,NULL crew_checked_in,NULL crew_confirmed,
      (COALESCE(e.image_key,'')<>'' AND (a.status='confirmed' OR (e.status='open' AND datetime(e.starts_at)>datetime('now')))) hasImage${todayFields}
    FROM shift_assignments a JOIN events e ON e.id=a.event_id JOIN event_roles r ON r.id=a.role_id
    LEFT JOIN attendance t ON t.event_id=a.event_id AND t.user_id=a.user_id LEFT JOIN assignment_waitlist w ON w.assignment_id=a.id
    ${today?"LEFT JOIN users s ON s.id=e.supervisor_id AND s.status='active'":''}
    WHERE a.user_id=?1 AND ${staffEvents} AND NOT (?2='supervisor' AND COALESCE(?1 IN (${supervisorIds}),0))
    UNION ALL
    SELECT e.id,e.title,e.venue,e.city,e.map_location,e.call_time,e.starts_at,${eventEnd} ends_at,e.status,'confirmed',CASE WHEN e.supervisor_id=?1 THEN 'Lead supervisor' ELSE 'Additional supervisor' END,
      NULL,NULL,NULL,1,(SELECT COUNT(*) FROM attendance t WHERE t.event_id=e.id AND t.status IN ('checked_in','late')),
      (SELECT COUNT(*) FROM shift_assignments a WHERE a.event_id=e.id AND a.status='confirmed'),
      (COALESCE(e.image_key,'')<>'')${today?',NULL,NULL,NULL,NULL,NULL':''}
    FROM events e WHERE ?2='supervisor' AND ?1 IN (${supervisorIds}) AND e.status NOT IN ('cancelled','completed')
    ORDER BY starts_at`).bind(user.id,user.role).all();
  const shifts=today?rows.results.map(({checkin_lat,checkin_lng,checkin_radius_m,...shift})=>({
    ...shift,checkin_required:hasCheckinLocation({checkin_lat,checkin_lng,checkin_radius_m})
  })):rows.results;
  return respond({shifts});
}
async function myDocuments(env,user){const rows=await env.DB.prepare("SELECT id,kind,original_name,status,uploaded_at,downloaded_at,deleted_at FROM staff_documents WHERE user_id=? ORDER BY id DESC").bind(user.id).all();return respond({configured:Boolean(env.DOCUMENTS),documents:rows.results})}
async function uploadBankConfirmation(request,env,user){if(!env.DOCUMENTS)return respond({error:'Secure document storage is not connected yet.'},503);const form=await request.formData(),file=form.get('file');if(form.get('privacyAcknowledged')!=='on')return respond({error:'Confirm that this is your own bank confirmation and that it may be processed for payment purposes.'},400);if(!(file instanceof File))return respond({error:'Choose a bank confirmation file.'},400);if(file.size>8*1024*1024)return respond({error:'File must be 8 MB or smaller.'},400);const allowed=['application/pdf','image/jpeg','image/png'];if(!allowed.includes(file.type))return respond({error:'Upload a PDF, JPG or PNG bank confirmation.'},400);const previous=await env.DB.prepare("SELECT id,object_key FROM staff_documents WHERE user_id=? AND kind='bank_confirmation' AND status IN ('stored','downloaded')").bind(user.id).all(),key='bank-confirmations/'+user.id+'/'+crypto.randomUUID();await env.DOCUMENTS.put(key,file.stream(),{httpMetadata:{contentType:file.type,contentDisposition:'attachment; filename="'+safeFileName(file.name)+'"'}});await env.DB.batch([env.DB.prepare("UPDATE staff_documents SET status='superseded' WHERE user_id=? AND kind='bank_confirmation' AND status IN ('stored','downloaded')").bind(user.id),env.DB.prepare("INSERT INTO staff_documents (user_id,kind,object_key,original_name,content_type,size_bytes,privacy_acknowledged_at) VALUES (?,?,?,?,?,?,CURRENT_TIMESTAMP)").bind(user.id,'bank_confirmation',key,safeFileName(file.name),file.type,file.size)]);await Promise.all((previous.results||[]).map(async document=>{try{await env.DOCUMENTS.delete(document.object_key);await env.DB.prepare("UPDATE staff_documents SET status='superseded_deleted',deleted_at=CURRENT_TIMESTAMP WHERE id=? AND status='superseded'").bind(document.id).run()}catch(error){console.error('Superseded document cleanup failed',String(error))}}));await audit(env,user,'document.uploaded','user',user.id,'Bank confirmation uploaded with privacy acknowledgement');return respond({ok:true})}
async function documents(env,user){if(!await hasFinanceDocumentAccess(env,user))return respond({error:'Finance-document access is required.'},403);const rows=await env.DB.prepare("SELECT d.id,d.kind,d.original_name,d.size_bytes,d.status,d.uploaded_at,d.downloaded_at,u.name,u.surname,u.email FROM staff_documents d JOIN users u ON u.id=d.user_id WHERE (d.status='stored' AND datetime(d.uploaded_at)>datetime('now','-30 days')) OR (d.status='downloaded' AND datetime(d.downloaded_at)>datetime('now','-24 hours')) ORDER BY d.uploaded_at DESC").all();return respond({configured:Boolean(env.DOCUMENTS),documents:rows.results})}
// The file is read fully into memory (8 MB maximum) before its 24-hour retry window begins, so a
// failed read can no longer lose the only copy of a payroll document.
async function downloadDocument(request,env,user,id){
  if(!env.DOCUMENTS)return respond({error:'Secure document storage is not connected yet.'},503);
  
  if(!await hasFinanceDocumentAccess(env,user))return respond({error:'Finance-document access is required.'},403);
  const verified=await verifyMfaAction(request,env,user,request.headers.get('X-TroopCloud-MFA'),'document.download');if(verified)return verified;
  const reason=safeText(request.headers.get('X-Document-Download-Reason'),250);
  if(!reason||reason.length<8)return respond({error:'Enter a short processing reason before downloading this document.'},400);
  const doc=await env.DB.prepare("UPDATE staff_documents SET status='downloading',download_claimed_at=CURRENT_TIMESTAMP,downloaded_by=?,download_reason=? WHERE id=? AND ((status='stored' AND datetime(uploaded_at)>datetime('now','-30 days')) OR (status='downloaded' AND datetime(downloaded_at)>datetime('now','-24 hours'))) RETURNING *").bind(user.id,reason,id).first();
  if(!doc)return respond({error:'Document is unavailable or its 24-hour retry window has ended.'},404);
  try{
    const object=await env.DOCUMENTS.get(doc.object_key);
    if(!object){await env.DB.prepare("UPDATE staff_documents SET status='missing_deleted',deleted_at=CURRENT_TIMESTAMP WHERE id=?").bind(id).run();return respond({error:'Document no longer exists.'},404)}
    const data=await object.arrayBuffer(),retry=Boolean(doc.downloaded_at);
    await env.DB.prepare("UPDATE staff_documents SET status='downloaded',downloaded_at=COALESCE(downloaded_at,CURRENT_TIMESTAMP),download_claimed_at=NULL WHERE id=? AND status='downloading'").bind(id).run();
    const owner=await env.DB.prepare('SELECT name,email FROM users WHERE id=?').bind(doc.user_id).first();
    await audit(env,user,retry?'document.download_retried':'document.downloaded','document',id,reason);
    if(owner?.email){
      await email(env,doc.user_id,'Your bank confirmation was accessed','An authorised finance administrator accessed your bank confirmation for payment processing. The encrypted file stays available for a 24-hour retry window and is then queued for automatic deletion.',owner.email,owner.name);
      await push(env,doc.user_id,'Bank confirmation accessed','An authorised administrator downloaded your bank confirmation for payment processing.','/');
    }
    return new Response(data,{headers:{'Content-Type':doc.content_type,'Content-Disposition':'attachment; filename="'+safeFileName(doc.original_name)+'"','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
  }catch(error){
    await env.DB.prepare("UPDATE staff_documents SET status=CASE WHEN downloaded_at IS NULL THEN 'stored' ELSE 'downloaded' END,download_claimed_at=NULL,downloaded_by=NULL WHERE id=? AND status='downloading'").bind(id).run().catch(()=>{});
    throw error;
  }
}
async function expireSecureDocuments(env){
  if(!env.DOCUMENTS)return;
  try{
    await env.DB.prepare("UPDATE staff_documents SET status=CASE WHEN downloaded_at IS NULL THEN 'stored' ELSE 'downloaded' END,download_claimed_at=NULL,downloaded_by=NULL WHERE status='downloading' AND datetime(download_claimed_at)<datetime('now','-15 minutes')").run();
    const stale=await env.DB.prepare("SELECT id,object_key,status FROM staff_documents WHERE status='superseded' OR (status='stored' AND datetime(uploaded_at)<=datetime('now','-30 days')) OR (status='downloaded' AND datetime(downloaded_at)<=datetime('now','-24 hours')) ORDER BY uploaded_at,id LIMIT 50").all();
    await Promise.all((stale.results||[]).map(async doc=>{
      try{
        await env.DOCUMENTS.delete(doc.object_key);
        const status=doc.status==='superseded'?'superseded_deleted':doc.status==='downloaded'?'downloaded_deleted':'expired_deleted';
        const result=await env.DB.prepare("UPDATE staff_documents SET status=?,deleted_at=CURRENT_TIMESTAMP WHERE id=? AND status=?").bind(status,doc.id,doc.status).run();
        if(result.meta.changes)await audit(env,null,'document.'+status,'document',doc.id,doc.status==='downloaded'?'24 hour retry window ended':doc.status==='superseded'?'Replacement uploaded':'30 day retention reached');
      }catch(error){console.error('Secure document cleanup failed for document',doc.id,String(error))}
    }));
  }catch(error){console.error('Secure document cleanup failed',String(error))}
}
function safeFileName(value){return String(value||'document').replace(/[^a-zA-Z0-9._ -]/g,'_').slice(0,120)}
async function requestPasswordReset(request,env){const body=await request.json(),emailAddress=normalEmail(body.email);if(!emailAddress)return respond({error:'Enter your email address.'},400);if(await tooMany(env,request,'reset-ip',8,900)||await tooMany(env,request,'reset-email',3,900,emailAddress))return tooManyResponse();const user=await env.DB.prepare("SELECT id,email FROM users WHERE email=? AND status='active'").bind(emailAddress).first();if(user){const token=crypto.randomUUID()+crypto.randomUUID(),hash=await tokenHash(token),expires=new Date(Date.now()+30*60*1000).toISOString();await env.DB.prepare("DELETE FROM password_resets WHERE user_id=? OR datetime(expires_at) < datetime('now')").bind(user.id).run();await env.DB.prepare("INSERT INTO password_resets (user_id,token_hash,expires_at) VALUES (?,?,?)").bind(user.id,hash,expires).run();const link=new URL('/?reset='+encodeURIComponent(token),new URL(request.url).origin).toString();await passwordResetEmail(env,user.id,user.email,link);await audit(env,null,'password_reset.requested','user',user.id,'')};return respond({ok:true,message:'If that account exists, a password-reset email has been sent.'})}
async function confirmPasswordReset(request,env){const body=await request.json(),token=String(body.token||''),password=String(body.password||'');if(await tooMany(env,request,'reset-confirm',10,900))return tooManyResponse();if(!token||password.length<10||password.length>200)return respond({error:'Use a valid reset link and a password of 10 to 200 characters.'},400);const row=await env.DB.prepare("SELECT password_resets.*,users.email user_email FROM password_resets JOIN users ON users.id=password_resets.user_id WHERE token_hash=? AND used_at IS NULL AND datetime(expires_at) > datetime('now')").bind(await tokenHash(token)).first();if(!row)return respond({error:'This reset link is invalid or has expired.'},400);const pass=await passwordHash(password);await env.DB.batch([env.DB.prepare("UPDATE users SET password_hash=?,password_salt=? WHERE id=?").bind(pass.hash,pass.salt,row.user_id),env.DB.prepare("UPDATE password_resets SET used_at=CURRENT_TIMESTAMP WHERE id=?").bind(row.id),env.DB.prepare("DELETE FROM sessions WHERE user_id=?").bind(row.user_id),env.DB.prepare('DELETE FROM rate_limits WHERE key IN (?,?)').bind('login-email:'+row.user_email,'login-failed-email:'+normalEmail(row.user_email))]);await audit(env,{id:row.user_id},'password_reset.completed','user',row.user_id,'');return respond({ok:true})}
async function tokenHash(value){const digest=await crypto.subtle.digest('SHA-256',encoder.encode(value));return base64(digest)}
function passwordResetEmail(env,userId,to,link){return email(env,userId,'Reset your TroopCloud password','A request was made to reset your TroopCloud password. Use the button below within 30 minutes to choose a new password. This link can only be used once. If you did not request this reset, you can safely ignore this email.',to,'',{label:'Reset password',url:link})}

async function registrationOtp(request,env){const body=await request.json(),address=normalEmail(body.email),firstName=String(body.name||'').trim().replace(/[<>\n\r]/g,'').slice(0,60);if(!address)return respond({error:'Enter a valid email address.'},400);if(!firstName)return respond({error:'Enter your name before requesting a verification code.'},400);if(await tooMany(env,request,'otp-ip',30,900)||await tooMany(env,request,'otp-email',3,900,address))return tooManyResponse();const existing=await env.DB.prepare('SELECT id FROM users WHERE email=?').bind(address).first();if(existing)return respond({error:'This email address is already registered. Ask a supervisor to remove the old account if it should be replaced.'},409);const code=String(crypto.getRandomValues(new Uint32Array(1))[0]%1000000).padStart(6,'0'),expires=new Date(Date.now()+10*60*1000).toISOString();await env.DB.prepare("INSERT INTO registration_otps (email,code_hash,expires_at,attempts,verified_at) VALUES (?,?,?,?,NULL) ON CONFLICT(email) DO UPDATE SET code_hash=excluded.code_hash,expires_at=excluded.expires_at,attempts=0,verified_at=NULL,created_at=CURRENT_TIMESTAMP").bind(address,await tokenHash(code),expires,0).run();await email(env,null,'Verify your TroopCloud email','Use this verification code to continue your TroopCloud registration: '+code+'. The code expires in 10 minutes. Do not share it with anyone.',address,firstName);return respond({ok:true,message:'A 6-digit verification code was sent to your email.'})}
async function register(request, env) {
  const body = await request.json(), fields = ['name','surname','mobile','email','password','otp'];
  if (!fields.every(k => typeof body[k] === 'string' && body[k].trim())) return respond({ error: 'Complete every field.' }, 400);
  if (body.privacyAccepted !== 'yes') return respond({ error: 'Please read and accept the TroopCloud Privacy Notice before registering.' }, 400);
  if (await tooMany(env, request, 'register', 40, 900)) return tooManyResponse();
  if (body.password.length < 10 || body.password.length > 200) return respond({ error: 'Use a password between 10 and 200 characters.' }, 400);
  const person = personFields(body);
  if (person.error) return respond({ error: person.error }, 400);
  const emailAddress=person.email,otp=String(body.otp).replace(/\D/g,'');if(!/^\d{6}$/.test(otp))return respond({error:'Enter the 6-digit email verification code.'},400);const verification=await env.DB.prepare("SELECT * FROM registration_otps WHERE email=? AND datetime(expires_at) > datetime('now') AND attempts<5").bind(emailAddress).first();if(!verification||verification.code_hash!==await tokenHash(otp)){if(verification)await env.DB.prepare('UPDATE registration_otps SET attempts=attempts+1 WHERE email=?').bind(emailAddress).run();return respond({error:'That verification code is invalid or has expired. Request a new code.'},400)}
  const pass = await passwordHash(body.password);
  try {
    const created=await env.DB.prepare('INSERT INTO users (name,surname,mobile,email,password_hash,password_salt,terms_accepted_at) VALUES (?,?,?,?,?,?,CURRENT_TIMESTAMP)').bind(person.name,person.surname,person.mobile,emailAddress,pass.hash,pass.salt).run();await env.DB.prepare('DELETE FROM registration_otps WHERE email=?').bind(emailAddress).run();
    await env.DB.prepare('DELETE FROM rate_limits WHERE key=?').bind('login-email:'+emailAddress).run();
    await email(env, null, 'New TroopCloud registration', person.name+' '+person.surname+' has verified their email and is waiting for approval. Please review the registration in TroopCloud and activate the account when the staff member is ready to join the crew.', env.SUPERVISOR_EMAIL);
    await email(env, created.meta.last_row_id, 'Welcome to TroopCloud', 'Welcome to TroopCloud. Your email has been verified and your registration has been sent to the supervisor team for approval.\n\nWhat happens next:\n• A supervisor reviews and activates your account.\n• Once approved, sign in, complete your profile and choose whether this device receives notifications.\n• Browse Upcoming Events and request roles that match your tier and availability.\n• When you are confirmed, My shifts will show your call time, event details and crew updates.\n\nYou will receive a separate email as soon as your account is active.', emailAddress, person.name);
    await pushSupervisors(env,'New staff registration',person.name+' '+person.surname+' is waiting for approval.','/');
    return respond({ ok:true, message:'Registration received. A supervisor will approve your account.' }, 201);
  } catch { return respond({ error:'This email address is already registered.' },409); }
}

async function setup(request, env) {
  if (await tooMany(env, request, 'setup', 5, 900)) return tooManyResponse();
  const body = await request.json().catch(()=>null);
  if (!body || body.bootstrapKey !== env.BOOTSTRAP_KEY ||
    await env.DB.prepare("SELECT 1 FROM users WHERE role='supervisor' LIMIT 1").first()) {
    return respond({error:'Setup is unavailable.'},403);
  }
  const fields = ['name','surname','mobile','email','password'];
  if (!fields.every(k => typeof body[k] === 'string' && body[k].trim())) return respond({ error:'Complete every field.' },400);
  if (body.password.length < 10 || body.password.length > 200) return respond({ error: 'Use a password between 10 and 200 characters.' }, 400);
  const person = personFields(body);
  if (person.error) return respond({ error: person.error }, 400);
  const pass = await passwordHash(body.password);
  const result = await env.DB.prepare('INSERT INTO users (name,surname,mobile,email,password_hash,password_salt,role,status,tier)'+
    " SELECT ?,?,?,?,?,?, 'supervisor','active',3 WHERE NOT EXISTS(SELECT 1 FROM users WHERE role='supervisor')")
    .bind(person.name,person.surname,person.mobile,person.email,pass.hash,pass.salt).run();
  if (result.meta.changes !== 1) return respond({error:'Setup is unavailable.'},403);
  return respond({ ok:true, message:'Supervisor account created. You can now sign in.' },201);
}

async function login(request, env) {
  const body=await request.json().catch(()=>({})),emailAddress=String(body.email||'').trim().toLowerCase().slice(0,254),password=String(body.password||'');
  const failureState=await loginFailureSnapshot(env,request,emailAddress),keys=turnstileKeys(env);
  if(failureState.required){
    const verification=await validateTurnstile(request,body.turnstileToken,keys);
    if(verification!=='verified')return turnstileRequiredResponse(keys,verification);
  }
  if(password.length>200){
    const next=await recordLoginFailure(env,request,emailAddress);
    return next.required?turnstileRequiredResponse(keys,failureState.required?'credentials':'required'):respond({error:'Incorrect email or password.'},401);
  }
  const user=await env.DB.prepare('SELECT * FROM users WHERE email=?').bind(emailAddress).first();
  // Unknown emails still pay the hashing cost so response time does not reveal which accounts exist.
  let matches=false;
  if(user)matches=await passwordMatch(password,user.password_salt,user.password_hash);
  else await passwordHash(password,DUMMY_SALT);
  if(!matches){
    const next=await recordLoginFailure(env,request,emailAddress);
    return next.required?turnstileRequiredResponse(keys,failureState.required?'credentials':'required'):respond({error:'Incorrect email or password.'},401);
  }
  if(user.status==='pending')return respond({error:'Your registration is awaiting supervisor approval.'},403);
  if(user.status!=='active')return respond({error:'This account is unavailable.'},403);
  await clearLoginFailures(env,request,emailAddress);
  try{
    const previous=await me(request,env);
    if(previous){
      if(previous.id!==user.id){
        const endpoint=String(body.pushEndpoint||'');
        if(endpoint)await env.DB.prepare('DELETE FROM push_subscriptions WHERE user_id=? AND endpoint=?').bind(previous.id,endpoint).run();
        else if(!Object.hasOwn(body,'pushEndpoint'))await env.DB.prepare('DELETE FROM push_subscriptions WHERE user_id=?').bind(previous.id).run();
      }
      const oldToken=cookie(request,'tc_session');
      if(oldToken)await env.DB.prepare('DELETE FROM sessions WHERE token=?').bind(await tokenHash(oldToken)).run();
    }
  }catch(error){console.error('Previous session cleanup failed',String(error));}
  const token=crypto.randomUUID()+crypto.randomUUID(),expires=new Date(Date.now()+SESSION_MAX_AGE_SECONDS*1000);
  await env.DB.prepare('INSERT INTO sessions (token,user_id,expires_at) VALUES (?,?,?)').bind(await tokenHash(token),user.id,expires.toISOString()).run();
  return respond({user:clean(user)},200,{'Set-Cookie':sessionCookieHeader(token,SESSION_MAX_AGE_SECONDS,expires)});
}
function sessionCookieHeader(token,maxAge,expires) {
  return 'tc_session='+token+'; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age='+maxAge+'; Expires='+expires.toUTCString();
}
async function logout(request,env) {
  const user=await me(request,env),token=cookie(request,'tc_session'),body=await request.json().catch(()=>({}));
  if(user){
    
    const endpoint=String(body.pushEndpoint||'');
    // Newer clients send this device's endpoint so signing out here keeps notifications on other devices.
    if(endpoint)await env.DB.prepare('DELETE FROM push_subscriptions WHERE user_id=? AND endpoint=?').bind(user.id,endpoint).run();
    else if(!Object.hasOwn(body,'pushEndpoint'))await env.DB.prepare('DELETE FROM push_subscriptions WHERE user_id=?').bind(user.id).run();
  }
  if(token) await env.DB.prepare('DELETE FROM sessions WHERE token=?').bind(await tokenHash(token)).run();
  return respond({ok:true},200,{'Set-Cookie':sessionCookieHeader('',0,new Date(0))});
}
async function me(request,env) { const token=cookie(request,'tc_session'); if(!token)return null; const user=await env.DB.prepare("SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND datetime(s.expires_at) > datetime('now') AND u.status='active'").bind(await tokenHash(token)).first(); return user?clean(user):null; }

async function events(env,user) {
  
  const supervisorIds=eventSupervisorIds('e',user.role==='supervisor'&&await eventSupervisorTableReady(env));
  // Staff only browse shifts which can still be requested. Confirmed work remains in My shifts.
  const result=await env.DB.prepare("SELECT e.id,e.title,e.venue,e.starts_at,e.status,e.city,e.map_location,e.call_time,e.event_notes,e.image_key,e.supervisor_id,(?1 IN ("+supervisorIds+")) assigned_supervisor,CASE WHEN EXISTS(SELECT 1 FROM shift_assignments c WHERE c.event_id=e.id AND c.status='confirmed' AND c.user_id<>COALESCE(e.supervisor_id,0)) AND NOT EXISTS(SELECT 1 FROM shift_assignments c WHERE c.event_id=e.id AND c.status='confirmed' AND c.user_id<>COALESCE(e.supervisor_id,0) AND NOT EXISTS(SELECT 1 FROM supervisor_ratings sr WHERE sr.event_id=e.id AND sr.staff_user_id=c.user_id)) THEN 1 ELSE 0 END assessment_complete,r.id role_id,r.title role_title,r.tier,r.capacity,(SELECT COUNT(*) FROM shift_assignments a WHERE a.role_id=r.id AND a.status='confirmed') assigned,(SELECT status FROM shift_assignments a WHERE a.event_id=e.id AND a.user_id=?1 LIMIT 1) my_status,(SELECT cancel_reason FROM shift_assignments a WHERE a.event_id=e.id AND a.user_id=? LIMIT 1) my_cancel_reason FROM events e JOIN event_roles r ON r.event_id=e.id WHERE (?='supervisor' OR ((e.status='open' AND datetime(e.starts_at)>datetime('now')) OR (e.status IN ('open','closed') AND datetime(e.starts_at)>=datetime('now','-48 hours') AND EXISTS (SELECT 1 FROM shift_assignments confirmed_assignment WHERE confirmed_assignment.event_id=e.id AND confirmed_assignment.user_id=? AND confirmed_assignment.status='confirmed')))) ORDER BY e.starts_at,r.tier DESC").bind(user.id,user.id,user.role,user.id).all();
  const ownerAccess=user.role==='supervisor'&&await hasOwnerAccess(env,user),grouped=new Map();
  for(const row of result.results){
    const managesEvent=ownerAccess||(user.role==='supervisor'&&Boolean(row.assigned_supervisor));
    const privateBrief=managesEvent||row.my_status==='confirmed';
    const canViewImage=managesEvent||row.my_status==='confirmed'||(row.status==='open'&&Date.parse(row.starts_at)>Date.now());
    if(!grouped.has(row.id))grouped.set(row.id,{id:row.id,title:row.title,venue:row.venue,startsAt:row.starts_at,status:row.status,city:row.city,mapLocation:row.map_location,callTime:privateBrief?row.call_time:null,notes:privateBrief?row.event_notes:'',hasImage:canViewImage&&Boolean(row.image_key),supervisorId:row.supervisor_id,isAssignedSupervisor:user.role==='supervisor'&&Boolean(row.assigned_supervisor),assessmentComplete:managesEvent&&Boolean(row.assessment_complete),myStatus:row.my_status,canRejoin:row.my_status==='cancelled'&&!/^(Removed by supervisor|Account deactivated)/.test(String(row.my_cancel_reason||'')),roles:[]});
    grouped.get(row.id).roles.push({id:row.role_id,title:row.role_title,tier:row.tier,capacity:row.capacity,assigned:row.assigned});
  }
  return respond({events:[...grouped.values()]});
}
async function shifts(env,user) {
  
  const supervisorIds=eventSupervisorIds('e',user.role==='supervisor'&&await eventSupervisorTableReady(env));
  const result=await env.DB.prepare(`SELECT e.id event_id,e.title,e.venue,e.starts_at,e.call_time,e.status,CASE WHEN a.status='requested' AND w.assignment_id IS NOT NULL THEN 'standby' ELSE a.status END assignment_status,a.cancel_reason,r.title role_title,r.tier,t.status attendance_status,t.checked_in_at,t.checked_out_at,0 is_supervisor,NULL crew_checked_in,NULL crew_confirmed,e.supervisor_id,
      (SELECT COUNT(*) FROM shift_assignments c WHERE c.event_id=e.id AND c.status='confirmed' AND c.user_id<>a.user_id) crew_peer_total,
      (COALESCE(e.image_key,'')<>'' AND (a.status='confirmed' OR (e.status='open' AND datetime(e.starts_at)>datetime('now')))) hasImage,
      CASE WHEN EXISTS(SELECT 1 FROM shift_assignments c WHERE c.event_id=e.id AND c.status='confirmed' AND c.user_id<>a.user_id) AND NOT EXISTS(SELECT 1 FROM shift_assignments c WHERE c.event_id=e.id AND c.status='confirmed' AND c.user_id<>a.user_id AND NOT EXISTS(SELECT 1 FROM peer_feedback p WHERE p.event_id=e.id AND p.from_user_id=a.user_id AND p.to_user_id=c.user_id)) THEN 1 ELSE 0 END crew_rating_complete,
      CASE WHEN EXISTS(SELECT 1 FROM supervisor_feedback sf WHERE sf.event_id=e.id AND sf.from_user_id=a.user_id) THEN 1 ELSE 0 END supervisor_rating_complete
    FROM shift_assignments a JOIN events e ON e.id=a.event_id JOIN event_roles r ON r.id=a.role_id LEFT JOIN attendance t ON t.event_id=a.event_id AND t.user_id=a.user_id LEFT JOIN assignment_waitlist w ON w.assignment_id=a.id WHERE a.user_id=?1 AND NOT (?2='supervisor' AND COALESCE(?1 IN (${supervisorIds}),0))
    UNION ALL
    SELECT e.id,e.title,e.venue,e.starts_at,e.call_time,e.status,'confirmed',NULL,CASE WHEN e.supervisor_id=?1 THEN 'Lead supervisor' ELSE 'Additional supervisor' END,NULL,NULL,NULL,NULL,1,(SELECT COUNT(*) FROM attendance t WHERE t.event_id=e.id AND t.status IN ('checked_in','late')),(SELECT COUNT(*) FROM shift_assignments a WHERE a.event_id=e.id AND a.status='confirmed'),e.supervisor_id,0,(COALESCE(e.image_key,'')<>''),0,0
    FROM events e WHERE ?2='supervisor' AND ?1 IN (${supervisorIds})
    ORDER BY starts_at`).bind(user.id,user.role).all();
  const shifts=result.results.map(({call_time,...shift})=>({
    ...shift,
    lateCancelFrom:shift.assignment_status==='confirmed'&&user.role==='staff'&&!shift.is_supervisor?
      lateCancellationStarts({call_time,starts_at:shift.starts_at}):null
  }));
  return respond({shifts});
}
async function profile(env,user) {
  
  const supervisor=user.role==='supervisor';
  const [result,shifts,rating,recognition,supervisorFeedback]=await Promise.all([
    env.DB.prepare('SELECT region,has_transport,emergency_name,emergency_phone,event_experience,profile_completed,terms_accepted_at FROM users WHERE id=?').bind(user.id).first(),
    env.DB.prepare("SELECT e.id,e.title,e.venue,e.starts_at,e.status,r.title role_title,r.tier,s.name supervisor_name,s.surname supervisor_surname,s.email supervisor_email FROM shift_assignments a JOIN events e ON e.id=a.event_id JOIN event_roles r ON r.id=a.role_id LEFT JOIN users s ON s.id=e.supervisor_id WHERE a.user_id=? AND a.status='confirmed' ORDER BY e.starts_at").bind(user.id).all(),
    supervisor?Promise.resolve(null):env.DB.prepare('SELECT ROUND(AVG(attendance),1) attendance,ROUND(AVG(readiness),1) readiness,ROUND(AVG(service),1) service,COUNT(*) assessments FROM supervisor_ratings WHERE staff_user_id=?').bind(user.id).first(),
    supervisor?Promise.resolve({total:0}):env.DB.prepare("SELECT COUNT(*) total FROM peer_feedback WHERE to_user_id=? AND kind='trooper'").bind(user.id).first(),
    supervisor?env.DB.prepare('SELECT ROUND(AVG(rating),1) average,COUNT(*) responses FROM supervisor_feedback WHERE supervisor_user_id=? AND from_user_id<>?').bind(user.id,user.id).first():Promise.resolve(null)
  ]);
  return respond({profile:result,shifts:shifts.results,rating,recognition:Number(recognition.total||0),supervisorFeedback});
}
async function saveProfile(request,env,user) {
  const body=await request.json();
  const name=strictText(body.name||user.name,60),surname=strictText(body.surname||user.surname,60),mobileInput=body.mobile===undefined?user.mobile:String(body.mobile).trim(),mobile=mobileInput?phoneText(mobileInput):user.role==='supervisor'?'':null,region=strictText(body.region,60),emergencyName=strictText(body.emergencyName,80),emergencyInput=String(body.emergencyPhone||'').trim(),emergencyPhone=emergencyInput?phoneText(emergencyInput):user.role==='supervisor'?'':null,experience=safeText(body.experience||'',1200);
  if(!name||!surname||mobile===null||!region||(user.role!=='supervisor'&&!emergencyName)||emergencyPhone===null||!body.termsAccepted)return respond({error:'Complete the required fields (phone numbers may only contain digits, spaces, + and -) and accept the staffing policy.'},400);
  if(experience===null)return respond({error:'Event experience is too long or contains characters that are not allowed.'},400);
  await env.DB.prepare("UPDATE users SET name=?,surname=?,mobile=?,region=?,has_transport=?,emergency_name=?,emergency_phone=?,event_experience=?,profile_completed=1,terms_accepted_at=COALESCE(terms_accepted_at,CURRENT_TIMESTAMP) WHERE id=?").bind(name,surname,mobile,region,body.hasTransport?1:0,emergencyName,emergencyPhone,experience,user.id).run();
  return respond({ok:true});
}
let eventEndsAtColumn;
async function eventsHaveEndsAt(env){
  if(eventEndsAtColumn!==undefined)return eventEndsAtColumn;
  try{
    const columns=await env.DB.prepare('PRAGMA table_info(events)').all();
    eventEndsAtColumn=(columns.results||[]).some(column=>column.name==='ends_at');
  }catch{eventEndsAtColumn=false}
  return eventEndsAtColumn;
}
function eventEndSql(alias,hasEndsAt){
  const fallback="strftime('%Y-%m-%dT%H:%M:%fZ',"+alias+".starts_at,'+4 hours')";
  return hasEndsAt?"COALESCE(NULLIF("+alias+".ends_at,''),"+fallback+")":fallback;
}
function eventWeekday(value){
  const match=String(value||'').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if(match)return new Date(Date.UTC(Number(match[1]),Number(match[2])-1,Number(match[3]))).getUTCDay();
  return new Date(value).getUTCDay();
}

async function assignmentOverlap(env,userId,eventId){
  const hasEndsAt=await eventsHaveEndsAt(env),targetEnd=eventEndSql('target',hasEndsAt),existingEnd=eventEndSql('e',hasEndsAt);
  return env.DB.prepare("SELECT e.id,e.title,e.starts_at FROM shift_assignments a JOIN events e ON e.id=a.event_id JOIN events target ON target.id=? WHERE a.user_id=? AND a.status='confirmed' AND e.id<>target.id AND e.status IN ('open','closed') AND datetime(e.starts_at)<datetime("+targetEnd+") AND datetime("+existingEnd+")>datetime(target.starts_at) ORDER BY e.starts_at LIMIT 1").bind(eventId,userId).first();
}

async function join(request,env,user,eventId) {
  if(user.role==='supervisor')return respond({error:'Supervisor accounts manage staffing and cannot request staff roles. Assign yourself as the event supervisor from the roster.'},403);
  const body=await request.json().catch(()=>({})),roleId=Number(body.roleId);
  if(!Number.isInteger(roleId)||roleId<1)return respond({error:'Choose a valid event role.'},400);
  
  const role=await env.DB.prepare("SELECT r.*,e.title event_title,e.venue,e.city,e.starts_at,e.call_time FROM event_roles r JOIN events e ON e.id=r.event_id WHERE r.id=? AND r.event_id=? AND e.status='open' AND datetime(e.starts_at)>datetime('now')").bind(roleId,eventId).first();
  if(!role)return respond({error:'This role is unavailable because recruitment has closed or the event has already started.'},400);
  if(user.tier<role.tier)return respond({error:'This role requires Tier '+role.tier+'.'},403);
  const overlap=await assignmentOverlap(env,user.id,eventId);
  if(overlap)return respond({error:'You already have a confirmed shift that overlaps with '+overlap.title+'.'},409);
  const count=await env.DB.prepare("SELECT COUNT(*) AS total FROM shift_assignments WHERE role_id=? AND status='confirmed'").bind(role.id).first();
  if(count.total>=role.capacity)return respond({error:'That role has filled.'},409);
  const unavailable=await env.DB.prepare("SELECT 1 FROM staff_availability WHERE user_id=? AND day_of_week=? AND available=0").bind(user.id,eventWeekday(role.starts_at)).first();
  const existing=await env.DB.prepare('SELECT id,status,cancel_reason FROM shift_assignments WHERE event_id=? AND user_id=?').bind(eventId,user.id).first();
  if(existing){
    if(existing.status!=='cancelled')return respond({error:'You already have an application for this event.'},409);
    if(/^(Removed by supervisor|Account deactivated)/.test(String(existing.cancel_reason||'')))return respond({error:'A supervisor removed you from this event. Please contact them if you would like to return.'},403);
    await env.DB.prepare("UPDATE shift_assignments SET role_id=?,status='requested',cancel_reason=NULL,cancelled_at=NULL,late_cancel=0 WHERE id=?").bind(role.id,existing.id).run();
  }else{
    try{await env.DB.prepare("INSERT INTO shift_assignments (event_id,role_id,user_id,status) VALUES (?,?,?,'requested')").bind(eventId,role.id,user.id).run()}catch{return respond({error:'You already have an application for this event.'},409)}
  }
  const firstRequest=!await env.DB.prepare("SELECT 1 FROM audit_log WHERE actor_user_id=? AND action='assignment.requested' LIMIT 1").bind(user.id).first();
  const warning=unavailable?'You marked yourself unavailable for this weekday. Your request was sent, but please confirm you can attend.':null;
  await email(env,user.id,'Shift request received: '+role.event_title,eventEmailBody('Your request has been received and is waiting for supervisor approval. You will receive another update when a decision has been made.',role,role.title),user.email);
  await notifyEventLeadership(env,eventId,'New shift request: '+role.event_title,eventEmailBody(user.name+' '+user.surname+' has requested the '+role.title+' role (Tier '+user.tier+'). Please review the request and roster availability in TroopCloud.',role,role.title),user.name+' '+user.surname+' requested '+role.title+'.');
  await audit(env,user,'assignment.requested','event',eventId,'Shift request submitted');
  return respond({ok:true,warning,firstRequest});
}
async function notifyStandbyForVacancy(env,eventId,roleId,event){
  
  const waitlist=await env.DB.prepare("SELECT a.user_id,u.email,u.name,r.title role_title FROM assignment_waitlist w JOIN shift_assignments a ON a.id=w.assignment_id JOIN users u ON u.id=a.user_id JOIN event_roles r ON r.id=a.role_id WHERE w.event_id=? AND w.role_id=? AND a.status='requested' AND u.status='active' ORDER BY w.created_at").bind(eventId,roleId).all();
  for(const person of waitlist.results||[]){
    const body=eventEmailBody('An opening is now available for the '+person.role_title+' role. You are on standby, so a supervisor may promote you shortly. Please keep this time free and check TroopCloud for updates.',event,person.role_title);
    await email(env,person.user_id,'Standby opening: '+event.title,body,person.email,person.name);
    await push(env,person.user_id,'Standby opening: '+event.title,'A '+person.role_title+' place may be available. Watch for a promotion.','/');
  }
}

function lateCancellationStarts(event){
  return databaseTimeMillis(event.call_time||event.starts_at)-24*60*60*1000;
}

async function cancel(request,env,user,eventId) {
  const body=await request.json().catch(()=>({})),reason=safeText(body.reason||'',500),assignment=await env.DB.prepare("SELECT a.id,a.status,a.role_id,e.id event_id,e.title,e.venue,e.city,e.call_time,e.status event_status,e.starts_at,r.title role_title FROM shift_assignments a JOIN events e ON e.id=a.event_id JOIN event_roles r ON r.id=a.role_id WHERE a.event_id=? AND a.user_id=? AND a.status IN ('requested','confirmed')").bind(eventId,user.id).first();
  if(reason===null)return respond({error:'Enter a cancellation reason without < or > characters.'},400);
  if(!assignment)return respond({error:'No active shift found.'},404);
  const now=Date.now(),started=databaseTimeMillis(assignment.starts_at)<=now;
  if(['completed','cancelled'].includes(assignment.event_status)||started)return respond({error:'This event has already started. Please contact your supervisor to change your shift.'},409);
  const lateCancel=user.role==='staff'&&assignment.status==='confirmed'&&now>=lateCancellationStarts(assignment);
  const cancelled=await env.DB.prepare("UPDATE shift_assignments SET status='cancelled',cancel_reason=?,cancelled_at=?,late_cancel=? WHERE id=? AND status=?")
    .bind(reason,new Date(now).toISOString(),Number(lateCancel),assignment.id,assignment.status).run();
  if(!Number(cancelled.meta?.changes))return respond({error:'This shift has already changed. Refresh and try again.'},409);
  await audit(env,user,'assignment.cancelled','assignment',assignment.id,lateCancel?'Late cancellation by staff':'Cancelled by staff');
  await revokeEventChat(env,eventId,user.id,'Shift cancelled');
  await env.DB.prepare('DELETE FROM assignment_waitlist WHERE assignment_id=?').bind(assignment.id).run();
  if(assignment.status==='confirmed')await notifyStandbyForVacancy(env,assignment.event_id,assignment.role_id,assignment);
  await notifyEventLeadership(env,assignment.event_id,(lateCancel?'LATE CANCELLATION: ':'Shift cancelled: ')+assignment.title,eventEmailBody(user.name+' '+user.surname+' has cancelled the '+assignment.role_title+' shift. Reason: '+(reason||'No reason was provided.')+' Please review the roster and arrange cover if required.',assignment,assignment.role_title),user.name+' cancelled '+assignment.role_title+'.');
  return respond({ok:true,lateCancel});
}
async function member(env,eventId,userId){return env.DB.prepare("SELECT 1 FROM shift_assignments WHERE event_id=? AND user_id=? AND status='confirmed'").bind(eventId,userId).first();}
// Keep lead-only behavior until D1 maintenance creates the additional supervisor table.
const supervisorSchemaReady = new WeakSet();
async function eventSupervisorTableReady(env){
  if(supervisorSchemaReady.has(env.DB))return true;
  const table=await env.DB.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='event_supervisors'").first();
  if(table)supervisorSchemaReady.add(env.DB);
  return Boolean(table);
}
function eventSupervisorIds(event,additional){
  return `SELECT ${event}.supervisor_id${additional?` UNION ALL SELECT es.user_id FROM event_supervisors es WHERE es.event_id=${event}.id`:''}`;
}
async function eventSupervisors(env,eventId){
  const ids=eventSupervisorIds('e',await eventSupervisorTableReady(env));
  const {results}=await env.DB.prepare(`SELECT u.id,u.name,u.surname,u.email FROM events e JOIN users u ON u.id IN (${ids})
    WHERE e.id=? AND u.role='supervisor' AND u.status='active' ORDER BY u.name,u.surname,u.id`).bind(eventId).all();
  return results;
}
async function isAssignedEventSupervisor(env,user,eventId){
  const ids=eventSupervisorIds('e',await eventSupervisorTableReady(env));
  return Boolean(await env.DB.prepare(`SELECT 1 FROM events e WHERE e.id=? AND ? IN (${ids})`).bind(eventId,user.id).first());
}
async function canManageEvent(env,user,eventId){
  return user.role==='supervisor'&&(await hasOwnerAccess(env,user)||await isAssignedEventSupervisor(env,user,eventId));
}
async function canManageAssignment(env,user,assignmentId){
  if(user.role!=='supervisor')return false;
  if(await hasOwnerAccess(env,user))return true;
  const ids=eventSupervisorIds('e',await eventSupervisorTableReady(env));
  return Boolean(await env.DB.prepare(`SELECT 1 FROM shift_assignments a JOIN events e ON e.id=a.event_id WHERE a.id=? AND ? IN (${ids})`).bind(assignmentId,user.id).first());
}
async function chatMember(env,eventId,user){return Boolean(await member(env,eventId,user.id))||await canManageEvent(env,user,eventId)}
async function canModerateEventChat(env,user,eventId){
  return user.role==='supervisor'&&(await isOwner(env,user)||await isAssignedEventSupervisor(env,user,eventId));
}
async function isChatMuted(env,eventId,userId){
  const row=await env.DB.prepare("SELECT 1 FROM event_chat_presence WHERE event_id=? AND user_id=? AND status='muted'").bind(eventId,userId).first();
  return Boolean(row);
}
async function eventChatReadOnly(env,eventId){
  const eventEnd=eventEndSql('e',await eventsHaveEndsAt(env));
  const event=await env.DB.prepare("SELECT "+eventEnd+" ends_at FROM events e WHERE e.id=?").bind(eventId).first();
  const endAt=databaseTimeMillis(event?.ends_at);
  return Number.isFinite(endAt)&&Date.now()>=endAt+24*60*60*1000;
}
async function reactionsForMessage(env,messageId,viewerId){const rows=await env.DB.prepare("SELECT emoji,COUNT(*) total,MAX(CASE WHEN user_id=? THEN 1 ELSE 0 END) mine FROM event_message_reactions WHERE message_id=? GROUP BY emoji ORDER BY total DESC,emoji").bind(viewerId,messageId).all();return rows.results}
// Only the latest 150 messages are returned (oldest first) so opening or polling a busy chat stays fast.
async function expireChatBreaks(env){try{const due=await env.DB.prepare("SELECT p.event_id,p.user_id,u.name,e.title FROM event_chat_presence p JOIN events e ON e.id=p.event_id JOIN users u ON u.id=p.user_id WHERE p.status='break' AND p.break_until IS NOT NULL AND datetime(p.break_until)<=datetime('now') AND e.status IN ('open','closed')").all();for(const row of due.results||[]){const updated=await env.DB.prepare("UPDATE event_chat_presence SET status='available',break_until=NULL,updated_at=CURRENT_TIMESTAMP WHERE event_id=? AND user_id=? AND status='break' AND break_until IS NOT NULL AND datetime(break_until)<=datetime('now')").bind(row.event_id,row.user_id).run();if(!Number(updated.meta?.changes))continue;await publishChat(env,row.event_id,{type:'presence',presence:{user_id:row.user_id,name:row.name,status:'available',break_until:null}});const alert=await env.DB.prepare("INSERT OR IGNORE INTO event_reminders (event_id,user_id,kind) VALUES (?,?,'break_overdue')").bind(row.event_id,row.user_id).run();if(Number(alert.meta?.changes))for(const supervisor of await eventSupervisors(env,row.event_id))if(Number(supervisor.id)!==Number(row.user_id))await push(env,supervisor.id,'Break exceeded: '+row.title,row.name+' has not returned after their scheduled break. Their crew status is now available; please check in with them.','/',row.event_id)}}catch(error){console.error('Chat break expiry failed',String(error))}}
async function messages(env,user,eventId,url=null){
  
  await expireChatBreaks(env);
  if(!await chatMember(env,eventId,user))return respond({error:'Join this event to view its group.'},403);
  const before=Number(url?.searchParams?.get('before')),older=Number.isInteger(before)&&before>0,where='m.event_id=?'+(older?' AND m.id<?':''),params=older?[eventId,before]:[eventId];
  const result=await env.DB.prepare("SELECT * FROM (SELECT m.id,m.body,m.created_at,m.image_key,u.id user_id,u.name,u.surname FROM event_messages m JOIN users u ON u.id=m.user_id WHERE "+where+" ORDER BY m.id DESC LIMIT 150) ORDER BY id").bind(...params).all();
  const messageIds=(result.results||[]).map(row=>row.id);
  const supervisorIds=eventSupervisorIds('e',await eventSupervisorTableReady(env));
  const [presence,reactionRows,canModerate,muted,readOnly]=await Promise.all([
    env.DB.prepare("SELECT u.id user_id,u.name,u.surname,COALESCE(p.status,'available') status,p.break_until FROM users u LEFT JOIN event_chat_presence p ON p.event_id=? AND p.user_id=u.id WHERE u.id IN (SELECT user_id FROM shift_assignments WHERE event_id=? AND status='confirmed' UNION SELECT u.id FROM events e WHERE e.id=? AND u.role='supervisor' AND u.status='active' AND u.id IN ("+supervisorIds+")) ORDER BY u.name").bind(eventId,eventId,eventId).all(),
    messageIds.length?env.DB.prepare("SELECT r.message_id,r.emoji,COUNT(*) total,MAX(CASE WHEN r.user_id=? THEN 1 ELSE 0 END) mine FROM event_message_reactions r WHERE r.message_id IN ("+messageIds.map(()=>'?').join(",")+") GROUP BY r.message_id,r.emoji ORDER BY r.message_id,r.emoji").bind(user.id,...messageIds).all():Promise.resolve({results:[]}),
    canModerateEventChat(env,user,eventId),
    isChatMuted(env,eventId,user.id),
    eventChatReadOnly(env,eventId)
  ]);
  const reactions=new Map();
  for(const row of reactionRows.results||[]){const set=reactions.get(row.message_id)||[];set.push({emoji:row.emoji,total:row.total,mine:Boolean(row.mine)});reactions.set(row.message_id,set)}
  return respond({messages:(result.results||[]).map(row=>({...row,hasImage:Boolean(row.image_key),reactions:reactions.get(row.id)||[]})),presence:presence.results,hasMore:(result.results||[]).length===150,canModerate:Boolean(canModerate),muted:Boolean(muted),readOnly:Boolean(readOnly)});
}
async function setChatStatus(request,env,user,eventId){await expireChatBreaks(env);if(!await chatMember(env,eventId,user))return respond({error:'Join this event to update your crew status.'},403);if(await isChatMuted(env,eventId,user.id))return respond({error:'You are muted in this event chat.'},403);if(await eventChatReadOnly(env,eventId))return respond({error:'This chat is read-only 24 hours after the event.'},403);const body=await request.json().catch(()=>({})),status=String(body.status||''),minutes=Number(body.minutes||0);if(!['available','break'].includes(status))return respond({error:'Choose Available or On break.'},400);if(status==='break'&&![15,30,45,60].includes(minutes))return respond({error:'Choose a break duration.'},400);const breakUntil=status==='break'?new Date(Date.now()+minutes*60000).toISOString():null;if(status==='break')await env.DB.prepare("DELETE FROM event_reminders WHERE event_id=? AND user_id=? AND kind='break_overdue'").bind(eventId,user.id).run();await env.DB.prepare("INSERT INTO event_chat_presence (event_id,user_id,status,break_until,updated_at) VALUES (?,?,?,?,CURRENT_TIMESTAMP) ON CONFLICT(event_id,user_id) DO UPDATE SET status=excluded.status,break_until=excluded.break_until,updated_at=CURRENT_TIMESTAMP").bind(eventId,user.id,status,breakUntil).run();const presence={user_id:user.id,name:user.name,surname:user.surname,status,break_until:breakUntil};await publishChat(env,eventId,{type:'presence',presence});const event=await env.DB.prepare('SELECT title FROM events WHERE id=?').bind(eventId).first(),detail=status==='break'?user.name+' is now on a '+minutes+' min break.':user.name+' is now available.';await pushEventChatAudience(env,eventId,'Crew status: '+(event?.title||'TroopCloud'),detail,'/',user.id);return respond({ok:true,presence});}
async function publishChat(env,eventId,payload){if(!env.EVENT_CHAT)return;try{const stub=env.EVENT_CHAT.get(env.EVENT_CHAT.idFromName('event-'+eventId));await stub.fetch('https://chat/broadcast',{method:'POST',body:JSON.stringify(payload)})}catch(error){console.error('Chat broadcast failed',String(error))}}
function background(ctx,promise){if(ctx?.waitUntil)ctx.waitUntil(promise);else promise.catch(error=>console.error('Background work failed',String(error)))}
async function message(request,env,user,eventId,ctx){if(!await chatMember(env,eventId,user))return respond({error:'Join this event to post.'},403);if(await isChatMuted(env,eventId,user.id))return respond({error:'You are muted in this event chat.'},403);if(await eventChatReadOnly(env,eventId))return respond({error:'This chat is read-only 24 hours after the event.'},403);if(await tooMany(env,request,'chat-message',20,60,String(user.id)))return respond({error:'You have sent too many chat messages. Please wait a minute and try again.'},429,{'Retry-After':'60'});const body=await request.json(), text=String(body.body||'').trim();if(!text)return respond({error:'Write a message first.'},400);const created=await env.DB.prepare("INSERT INTO event_messages (event_id,user_id,body) VALUES (?,?,?)").bind(eventId,user.id,text.slice(0,1000)).run();const payload={type:'message',message:{id:created.meta.last_row_id,body:text.slice(0,1000),created_at:new Date().toISOString(),user_id:user.id,name:user.name,surname:user.surname,hasImage:false}};await publishChat(env,eventId,payload);background(ctx,(async()=>{const event=await env.DB.prepare('SELECT title FROM events WHERE id=?').bind(eventId).first();await pushEventChatAudience(env,eventId,'New crew message: '+(event?.title||'TroopCloud'),user.name+': '+text.slice(0,110),'/',user.id)})());return respond({ok:true,message:payload.message});}
async function messagePhoto(request,env,user,eventId,ctx){if(!env.DOCUMENTS)return respond({error:'Photo storage is not connected yet.'},503);if(!await chatMember(env,eventId,user))return respond({error:'Join this event to share event-day photos.'},403);if(await isChatMuted(env,eventId,user.id))return respond({error:'You are muted in this event chat.'},403);if(await eventChatReadOnly(env,eventId))return respond({error:'This chat is read-only 24 hours after the event.'},403);if(await tooMany(env,request,'chat-photo',6,600,String(user.id)))return respond({error:'You have shared too many photos. Please wait ten minutes and try again.'},429,{'Retry-After':'600'});const form=await request.formData(),file=form.get('photo'),caption=String(form.get('caption')||'').trim();if(!(file instanceof File)||!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>5*1024*1024)return respond({error:'Use a JPG, PNG or WebP photo up to 5 MB.'},400);const event=await env.DB.prepare("SELECT title,starts_at,status FROM events WHERE id=?").bind(eventId).first();if(!event)return respond({error:'Event not found.'},404);if(!['open','closed'].includes(event.status)||eventDayKey(event.starts_at)!==eventDayKey(new Date().toISOString()))return respond({error:'Event-day photos can only be shared on the event date.'},403);const key='event-chat/'+eventId+'/'+crypto.randomUUID();await env.DOCUMENTS.put(key,file.stream(),{httpMetadata:{contentType:file.type}});const created=await env.DB.prepare('INSERT INTO event_messages (event_id,user_id,body,image_key,image_content_type) VALUES (?,?,?,?,?)').bind(eventId,user.id,caption.slice(0,1000),key,file.type).run();const payload={type:'message',message:{id:created.meta.last_row_id,body:caption.slice(0,1000),created_at:new Date().toISOString(),user_id:user.id,name:user.name,surname:user.surname,hasImage:true}};await publishChat(env,eventId,payload);background(ctx,pushEventChatAudience(env,eventId,'New event-day photo: '+event.title,user.name+' shared a photo in the event group.','/',user.id));return respond({ok:true,message:payload.message})}
async function messagePhotoFile(env,user,eventId,messageId){if(!env.DOCUMENTS||!await chatMember(env,eventId,user))return respond({error:'Photo unavailable.'},403);const message=await env.DB.prepare('SELECT image_key,image_content_type FROM event_messages WHERE id=? AND event_id=?').bind(messageId,eventId).first();if(!message?.image_key)return respond({error:'Photo unavailable.'},404);const object=await env.DOCUMENTS.get(message.image_key);if(!object)return respond({error:'Photo unavailable.'},404);return new Response(object.body,{headers:{'Content-Type':message.image_content_type||'image/jpeg','Cache-Control':'private, max-age=3600','X-Content-Type-Options':'nosniff'}})}
async function chatMemberPhoto(env,user,eventId,userId){if(!await chatMember(env,eventId,user))return respond({error:'Photo unavailable.'},403);const allowed=await member(env,eventId,userId)||(await eventSupervisors(env,eventId)).some(person=>Number(person.id)===Number(userId));if(!allowed)return respond({error:'Photo unavailable.'},404);return profilePhoto(env,user,userId)}
async function reactToMessage(request,env,user,eventId,messageId){if(!await chatMember(env,eventId,user))return respond({error:'Join this event to react.'},403);if(await isChatMuted(env,eventId,user.id))return respond({error:'You are muted in this event chat.'},403);if(await eventChatReadOnly(env,eventId))return respond({error:'This chat is read-only 24 hours after the event.'},403);if(await tooMany(env,request,'chat-reaction',60,60,String(user.id)))return respond({error:'You have sent too many reactions. Please wait a minute and try again.'},429,{'Retry-After':'60'});const emoji=String((await request.json().catch(()=>({}))).emoji||''),allowed=['👍','❤️','😂','😮','😢','🙏'];if(!allowed.includes(emoji))return respond({error:'Choose a valid reaction.'},400);const message=await env.DB.prepare('SELECT id FROM event_messages WHERE id=? AND event_id=?').bind(messageId,eventId).first();if(!message)return respond({error:'Message not found.'},404);const existing=await env.DB.prepare('SELECT 1 FROM event_message_reactions WHERE message_id=? AND user_id=? AND emoji=?').bind(messageId,user.id,emoji).first();if(existing)await env.DB.prepare('DELETE FROM event_message_reactions WHERE message_id=? AND user_id=? AND emoji=?').bind(messageId,user.id,emoji).run();else{await env.DB.prepare('DELETE FROM event_message_reactions WHERE message_id=? AND user_id=?').bind(messageId,user.id).run();await env.DB.prepare('INSERT INTO event_message_reactions (message_id,user_id,emoji) VALUES (?,?,?)').bind(messageId,user.id,emoji).run()}const reactions=await reactionsForMessage(env,messageId,user.id);await publishChat(env,eventId,{type:'reaction',messageId,reactions});return respond({ok:true,messageId,reactions})}
async function revokeEventChat(env,eventId,userId,reason='Access revoked'){
  if(!env.EVENT_CHAT||!Number(eventId)||!Number(userId))return;
  try{
    const stub=env.EVENT_CHAT.get(env.EVENT_CHAT.idFromName('event-'+eventId));
    await stub.fetch('https://chat/revoke',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({userId:Number(userId),reason:String(reason).slice(0,100)})});
  }catch(error){console.error('Chat socket revocation failed',String(error))}
}
async function revokeUserEventChats(env,userId,reason='Access revoked'){
  if(!env.EVENT_CHAT||!Number(userId))return;
  const ids=eventSupervisorIds('e',await eventSupervisorTableReady(env));
  const rows=await env.DB.prepare(`SELECT e.id event_id FROM events e WHERE ?1 IN (${ids}) UNION SELECT event_id FROM shift_assignments WHERE user_id=?1`).bind(userId).all();
  await Promise.all((rows.results||[]).map(row=>revokeEventChat(env,row.event_id,userId,reason)));
}
async function deleteChatMessage(env,user,eventId,messageId){
  
  const [chatAccess,moderator]=await Promise.all([chatMember(env,eventId,user),canModerateEventChat(env,user,eventId)]);
  if(!chatAccess&&!moderator)return respond({error:'Join this event to manage its group chat.'},403);
  const message=await env.DB.prepare("SELECT m.id,m.user_id,m.body,m.image_key,m.created_at,u.email,u.name,e.title event_title FROM event_messages m JOIN users u ON u.id=m.user_id JOIN events e ON e.id=m.event_id WHERE m.id=? AND m.event_id=?").bind(messageId,eventId).first();
  if(!message)return respond({error:'Message not found.'},404);
  const createdAt=Date.parse(String(message.created_at||'').replace(' ','T')+'Z'),age=Date.now()-createdAt;
  const authorCanDelete=Number(message.user_id)===Number(user.id)&&Number.isFinite(createdAt)&&age>=0&&age<=5*60*1000;
  if(!moderator&&!authorCanDelete)return respond({error:'You can only remove your own messages during the first five minutes.'},403);
  if(message.body==='[Message removed]')return respond({error:'This message has already been removed.'},409);
  if(message.image_key&&env.DOCUMENTS)await env.DOCUMENTS.delete(message.image_key);
  const updated=await env.DB.prepare("UPDATE event_messages SET body='[Message removed]',image_key=NULL,image_content_type=NULL WHERE id=? AND event_id=? AND body<>'[Message removed]'").bind(messageId,eventId).run();
  if(!Number(updated.meta?.changes))return respond({error:'This message has already been removed.'},409);
  await env.DB.prepare('DELETE FROM event_message_reactions WHERE message_id=?').bind(messageId).run();
  await publishChat(env,eventId,{type:'message_deleted',messageId});
  if(moderator&&Number(message.user_id)!==Number(user.id)){
    const body='A supervisor removed one of your messages from the '+message.event_title+' crew chat.';
    await email(env,message.user_id,'Chat message removed: '+message.event_title,body,message.email,message.name);
    await push(env,message.user_id,'Chat message removed: '+message.event_title,'A supervisor removed one of your messages from this crew chat.','/',eventId);
  }
  await audit(env,user,moderator?'event_chat.message_moderated':'event_chat.message_deleted','event_message',messageId,moderator?'Moderator removed a message':'Author removed own message');
  return respond({ok:true,messageId});
}
async function muteChatMember(request,env,actor,eventId){
  
  if(!await canModerateEventChat(env,actor,eventId))return respond({error:'Only this event’s supervisor or the Owner can moderate its chat.'},403);
  const body=await request.json().catch(()=>({})),userId=Number(body.userId),muted=body.muted!==false;
  if(!Number.isInteger(userId)||userId<1||userId===Number(actor.id))return respond({error:'Choose another event chat member.'},400);
  const supervisorIds=eventSupervisorIds('e',await eventSupervisorTableReady(env));
  const member=await env.DB.prepare("SELECT u.id,u.email,u.name,u.surname FROM users u WHERE u.id=? AND u.status='active' AND (EXISTS (SELECT 1 FROM shift_assignments a WHERE a.event_id=? AND a.user_id=u.id AND a.status='confirmed') OR EXISTS (SELECT 1 FROM events e WHERE e.id=? AND u.role='supervisor' AND u.id IN ("+supervisorIds+")))").bind(userId,eventId,eventId).first();
  if(!member)return respond({error:'That person is not an active member of this event chat.'},404);
  const status=muted?'muted':'available';
  await env.DB.prepare("INSERT INTO event_chat_presence (event_id,user_id,status,break_until,updated_at) VALUES (?,?,?,?,CURRENT_TIMESTAMP) ON CONFLICT(event_id,user_id) DO UPDATE SET status=excluded.status,break_until=NULL,updated_at=CURRENT_TIMESTAMP").bind(eventId,userId,status,null).run();
  const presence={user_id:member.id,name:member.name,surname:member.surname,status,break_until:null};
  await publishChat(env,eventId,{type:'presence',presence});
  const event=await env.DB.prepare('SELECT title FROM events WHERE id=?').bind(eventId).first(),subject=(muted?'You were muted':'You were unmuted')+' in '+(event?.title||'an event chat'),message=muted?'A supervisor muted you in this event chat. You can still read messages but cannot post, react or update your crew status.':'A supervisor restored your ability to post and react in this event chat.';
  await email(env,userId,subject,{text:message,eventId},member.email,member.name);
  await push(env,userId,subject,message,'/',eventId);
  await audit(env,actor,muted?'event_chat.member_muted':'event_chat.member_unmuted','user',userId,'Event '+eventId);
  return respond({ok:true,presence});
}
async function connectEventChat(request,env,user,eventId){if(!await chatMember(env,eventId,user))return respond({error:'Join this event to enter its group chat.'},403);if(request.headers.get('Upgrade')!=='websocket')return respond({error:'WebSocket upgrade required.'},426);const origin=request.headers.get('Origin');if(origin&&origin!==new URL(request.url).origin)return respond({error:'Cross-site connections are not allowed.'},403);if(!env.EVENT_CHAT)return respond({error:'Live chat is not configured yet.'},503);const stub=env.EVENT_CHAT.get(env.EVENT_CHAT.idFromName('event-'+eventId));return stub.fetch('https://chat/connect',{headers:{Upgrade:'websocket','X-Chat-User-ID':String(user.id)}})}
async function crew(env,user,eventId){const managesEvent=await canManageEvent(env,user,eventId);if(!await member(env,eventId,user.id)&&!managesEvent)return respond({error:'Join this event to view its crew.'},403);const result=await env.DB.prepare("SELECT u.id,u.name,u.surname,u.tier,r.title role_title FROM shift_assignments a JOIN users u ON u.id=a.user_id JOIN event_roles r ON r.id=a.role_id WHERE a.event_id=? AND a.status='confirmed'").bind(eventId).all();if(!managesEvent)return respond({crew:result.results});const ratings=await env.DB.prepare('SELECT staff_user_id FROM supervisor_ratings WHERE event_id=?').bind(eventId).all(),rated=new Set(ratings.results.map(row=>Number(row.staff_user_id)));return respond({crew:result.results.map(person=>({...person,assessment_complete:rated.has(Number(person.id))}))});}
async function peer(request,env,user,eventId){const body=await request.json(),event=await env.DB.prepare("SELECT status FROM events WHERE id=?").bind(eventId).first();if(!event||event.status!=='completed')return respond({error:'Peer feedback opens when an event is completed.'},400);if(!await member(env,eventId,user.id)||!await member(env,eventId,body.toUserId))return respond({error:'Feedback is limited to crew who worked this event.'},403);if(Number(body.toUserId)===user.id||!['trooper','needs_support'].includes(body.kind))return respond({error:'Choose a valid co-worker and feedback type.'},400);await env.DB.prepare("INSERT OR REPLACE INTO peer_feedback (event_id,from_user_id,to_user_id,kind) VALUES (?,?,?,?)").bind(eventId,user.id,body.toUserId,body.kind).run();await audit(env,user,'crew.peer_feedback','user',Number(body.toUserId),'Event '+eventId);return respond({ok:true});}
async function supervisorFeedback(request,env,user,eventId){const body=await request.json(),rating=Number(body.rating),note=String(body.note||'').trim();const event=await env.DB.prepare('SELECT status,supervisor_id FROM events WHERE id=?').bind(eventId).first();if(!event||event.status!=='completed')return respond({error:'Supervisor feedback opens once the event is completed.'},400);if(!event.supervisor_id)return respond({error:'No event supervisor was assigned for this event.'},400);if(Number(event.supervisor_id)===Number(user.id))return respond({error:'You cannot rate yourself as the event supervisor.'},403);const eligible=user.role==='supervisor'||Boolean(await member(env,eventId,user.id));if(!eligible||!Number.isInteger(rating)||rating<1||rating>5)return respond({error:'Choose a rating from 1 to 5.'},400);await env.DB.prepare('INSERT OR REPLACE INTO supervisor_feedback (event_id,from_user_id,supervisor_user_id,rating,note) VALUES (?,?,?,?,?)').bind(eventId,user.id,event.supervisor_id,rating,note.slice(0,1000)).run();await audit(env,user,'supervisor.feedback','user',event.supervisor_id,'Event '+eventId);return respond({ok:true})}
async function pending(env,user){
  const owner=await isOwner(env,user),supervisorIds=eventSupervisorIds('e',await eventSupervisorTableReady(env));
  const [users,request]=await Promise.all([
    env.DB.prepare("SELECT id,name,surname,mobile,email,created_at FROM users WHERE status='pending' ORDER BY created_at").all(),
    env.DB.prepare("SELECT 1 FROM shift_assignments a JOIN events e ON e.id=a.event_id WHERE a.status='requested' AND e.status='open' AND (? IN ("+supervisorIds+") OR ?=1) LIMIT 1").bind(user.id,Number(owner)).first()
  ]);
  return respond({users:users.results,hasShiftRequests:Boolean(request)});
}
async function approve(env,actor,id){const user=await env.DB.prepare("SELECT * FROM users WHERE id=? AND status='pending'").bind(id).first();if(!user)return respond({error:'Staff member not found.'},404);await env.DB.prepare("UPDATE users SET status='active' WHERE id=?").bind(id).run();await email(env,user.id,'Your TroopCloud account is approved','Your registration has been approved and your TroopCloud account is now active. Sign in to complete your profile, set your availability, enable notifications and request suitable roles from Upcoming Events.',user.email);await push(env,user.id,'Your TroopCloud account is approved','You can now sign in and select available event roles.','/');await audit(env,actor,'staff.approved','user',id,user.email);return respond({ok:true});}
async function declinePendingStaff(env,actor,id){const user=await env.DB.prepare("SELECT id,name,email FROM users WHERE id=? AND role='staff' AND status='pending'").bind(id).first();if(!user)return respond({error:'Pending staff member not found.'},404);await env.DB.batch([env.DB.prepare('DELETE FROM notification_log WHERE user_id=?').bind(id),env.DB.prepare('DELETE FROM users WHERE id=?').bind(id)]);await audit(env,actor,'staff.declined','registration',null,'');await email(env,null,'Your TroopCloud registration','Thank you for your interest in TroopCloud. We are unable to approve your registration at this time. If you believe this is an error, please contact the TroopCloud team.',user.email,user.name);return respond({ok:true});}
// Subqueries replace the old multi-way joins, which multiplied rows and were slow on larger directories.
async function staffDirectory(env){const result=await env.DB.prepare("SELECT u.id,u.name,u.surname,u.email,u.mobile,u.role,u.status,u.tier,u.region,u.has_transport,u.profile_completed,u.created_at,(SELECT COUNT(*) FROM shift_assignments a WHERE a.user_id=u.id AND a.status='confirmed') shifts,COALESCE((SELECT ROUND(AVG((r.attendance+r.readiness+r.service)/3.0),1) FROM supervisor_ratings r WHERE r.staff_user_id=u.id),'—') rating,(u.status='active' AND EXISTS(SELECT 1 FROM push_subscriptions p WHERE p.user_id=u.id)) has_push FROM users u WHERE u.role='staff' AND u.status IN ('active','disabled') ORDER BY u.status,u.name,u.surname").all();return respond({staff:result.results});}
async function staffHistory(env,user,id){
  const [staff,shifts]=await Promise.all([
    env.DB.prepare("SELECT u.id,u.name,u.surname,u.email,u.mobile,u.status,u.tier,u.region,(SELECT COUNT(*) FROM audit_log l WHERE l.actor_user_id=u.id AND l.action='assignment.cancelled' AND l.detail='Late cancellation by staff') late_cancellations,(SELECT COUNT(*) FROM shift_assignments a WHERE a.user_id=u.id AND a.status='confirmed') shifts,COALESCE((SELECT ROUND(AVG((r.attendance+r.readiness+r.service)/3.0),1) FROM supervisor_ratings r WHERE r.staff_user_id=u.id),'—') rating FROM users u WHERE u.id=? AND u.role='staff'").bind(id).first(),
    env.DB.prepare(`SELECT e.id event_id,e.title,e.venue,e.starts_at,e.status event_status,
      r.title role_title,a.status assignment_status,t.status attendance_status,
      EXISTS (
        SELECT 1 FROM supervisor_ratings sr
        WHERE sr.event_id=a.event_id AND sr.staff_user_id=a.user_id
      ) assessment_complete
      FROM shift_assignments a
      JOIN events e ON e.id=a.event_id
      JOIN event_roles r ON r.id=a.role_id
      LEFT JOIN attendance t ON t.event_id=a.event_id AND t.user_id=a.user_id
      WHERE a.user_id=? AND a.status='confirmed'
      ORDER BY datetime(e.starts_at) DESC LIMIT 40`).bind(id).all()
  ]);
  if(!staff)return respond({error:'Staff member not found.'},404);
  return respond({staff,shifts:shifts.results,canDeleteStaff:await hasOwnerAccess(env,user)});
}
async function staffStatus(request,env,actor,id){const body=await request.json(),status=body.status;if(!['active','disabled'].includes(status))return respond({error:'Choose a valid account status.'},400);const staff=await env.DB.prepare("SELECT id,email,name FROM users WHERE id=? AND role='staff' AND status IN ('active','disabled')").bind(id).first();if(!staff)return respond({error:'Staff member not found.'},404);if(status==='disabled'){await revokeUserEventChats(env,id,'Account disabled');await env.DB.batch([env.DB.prepare('UPDATE users SET status=? WHERE id=?').bind(status,id),env.DB.prepare("UPDATE shift_assignments SET status='cancelled',cancel_reason='Account deactivated',cancelled_at=CURRENT_TIMESTAMP,late_cancel=0 WHERE user_id=? AND status IN ('requested','confirmed') AND event_id IN (SELECT id FROM events WHERE datetime(starts_at)>datetime('now'))").bind(id),env.DB.prepare('DELETE FROM sessions WHERE user_id=?').bind(id),env.DB.prepare('DELETE FROM push_subscriptions WHERE user_id=?').bind(id)])}else{await env.DB.prepare('UPDATE users SET status=? WHERE id=?').bind(status,id).run();await email(env,id,'Your TroopCloud access is active','Your account has been activated. You can now sign in, update your profile and availability, and request roles that match your tier.',staff.email)}await audit(env,actor,'staff.status_changed','user',id,status);return respond({ok:true});}
async function deleteStaff(request,env,actor,id){
  if(!await hasOwnerAccess(env,actor))return respond({error:'Owner or Co-owner access is required to permanently delete a staff account.'},403);
  const body=await request.json().catch(()=>({}));
  const verified=await verifyMfaAction(request,env,actor,body.mfaCode,'staff.delete');
  if(verified)return verified;
  const staff=await env.DB.prepare("SELECT id,name,surname,email,photo_key FROM users WHERE id=? AND role='staff'").bind(id).first();if(!staff)return respond({error:'Staff member not found.'},404);await revokeUserEventChats(env,id,'Account deleted');const [docs,chatImages]=await Promise.all([env.DB.prepare('SELECT object_key FROM staff_documents WHERE user_id=?').bind(id).all(),env.DB.prepare('SELECT image_key FROM event_messages WHERE user_id=? AND image_key IS NOT NULL').bind(id).all()]);const keys=[staff.photo_key,...docs.results.map(d=>d.object_key),...chatImages.results.map(m=>m.image_key)].filter(Boolean);if(env.DOCUMENTS)await Promise.all(keys.map(key=>env.DOCUMENTS.delete(key).catch(()=>{})));const incidentDeletes=await incidentTablesReady(env)?[
  env.DB.prepare('DELETE FROM incidents WHERE reported_by=? RETURNING photo_key').bind(id)
]:[];
const deleted=await env.DB.batch([...incidentDeletes,env.DB.prepare('DELETE FROM sessions WHERE user_id=?').bind(id),env.DB.prepare('DELETE FROM push_subscriptions WHERE user_id=?').bind(id),env.DB.prepare('DELETE FROM push_preferences WHERE user_id=?').bind(id),env.DB.prepare('DELETE FROM notification_log WHERE user_id=?').bind(id),env.DB.prepare('DELETE FROM staff_documents WHERE user_id=?').bind(id),env.DB.prepare('DELETE FROM staff_availability WHERE user_id=?').bind(id),env.DB.prepare('DELETE FROM attendance WHERE user_id=?').bind(id),env.DB.prepare('DELETE FROM assignment_waitlist WHERE user_id=?').bind(id),env.DB.prepare('DELETE FROM supervisor_ratings WHERE staff_user_id=?').bind(id),env.DB.prepare('DELETE FROM supervisor_feedback WHERE from_user_id=?').bind(id),env.DB.prepare('DELETE FROM peer_feedback WHERE from_user_id=? OR to_user_id=?').bind(id,id),env.DB.prepare('DELETE FROM event_message_reactions WHERE user_id=? OR message_id IN (SELECT id FROM event_messages WHERE user_id=?)').bind(id,id),env.DB.prepare('DELETE FROM event_chat_presence WHERE user_id=?').bind(id),env.DB.prepare('DELETE FROM event_messages WHERE user_id=?').bind(id),env.DB.prepare('DELETE FROM event_reminders WHERE user_id=?').bind(id),env.DB.prepare('DELETE FROM shift_assignments WHERE user_id=?').bind(id),env.DB.prepare('DELETE FROM password_resets WHERE user_id=?').bind(id),env.DB.prepare('DELETE FROM owner_access WHERE user_id=?').bind(id),env.DB.prepare('DELETE FROM finance_document_access WHERE user_id=?').bind(id),env.DB.prepare('UPDATE audit_log SET actor_user_id=NULL WHERE actor_user_id=?').bind(id),env.DB.prepare("UPDATE audit_log SET target_id=NULL,detail='' WHERE target_type='user' AND target_id=?").bind(id),env.DB.prepare('DELETE FROM users WHERE id=?').bind(id)]);
if(incidentDeletes.length&&env.DOCUMENTS){
  const photos=deleted[0].results.filter(row=>row.photo_key);
  await Promise.all(photos.map(row=>env.DOCUMENTS.delete(row.photo_key).catch(error=>console.error('Incident photo cleanup failed',String(error)))));
}
await audit(env,actor,'staff.deleted','user',null,'Permanently deleted staff account #'+id);return respond({ok:true})}
async function staffTier(request,env,actor,id){const body=await request.json(),tier=parseStaffTier(body.tier);if(tier===null)return respond({error:'Tier must be an integer from 1 to 4.'},400);const staff=await env.DB.prepare("SELECT id,email FROM users WHERE id=? AND role='staff'").bind(id).first();if(!staff)return respond({error:'Staff member not found.'},404);await env.DB.prepare('UPDATE users SET tier=? WHERE id=?').bind(tier,id).run();await email(env,id,'Your TroopCloud tier was updated','A supervisor reviewed your profile and updated your role eligibility to Tier '+tier+'. This affects which event roles you can request. Sign in to view the latest opportunities.',staff.email);await push(env,id,'Your TroopCloud tier was updated','A supervisor updated your role eligibility to Tier '+tier+'.','/');await audit(env,actor,'staff.tier_changed','user',id,'Tier '+tier);return respond({ok:true});}
async function operations(env,user){const [upcoming,gaps,pending,noShows]=await Promise.all([env.DB.prepare("SELECT id,title,venue,starts_at FROM events WHERE status='open' AND datetime(starts_at)>=datetime('now') ORDER BY starts_at LIMIT 8").all(),env.DB.prepare("SELECT e.id event_id,e.title,r.id role_id,r.title role_title,r.capacity,COUNT(a.id) confirmed,MAX(r.tier) tier FROM event_roles r JOIN events e ON e.id=r.event_id LEFT JOIN shift_assignments a ON a.role_id=r.id AND a.status='confirmed' WHERE e.status='open' AND datetime(e.starts_at)>=datetime('now') GROUP BY r.id HAVING COUNT(a.id)<r.capacity ORDER BY e.starts_at,r.tier DESC").all(),env.DB.prepare("SELECT COUNT(*) total FROM shift_assignments WHERE status='requested'").first(),env.DB.prepare("SELECT COUNT(*) total FROM shift_assignments a JOIN events e ON e.id=a.event_id LEFT JOIN attendance t ON t.event_id=a.event_id AND t.user_id=a.user_id WHERE a.status='confirmed' AND e.status='completed' AND (t.status IS NULL OR t.status='no_show')").first()]);return respond({upcoming:upcoming.results,gaps:gaps.results,pending:Number(pending.total||0),noShows:Number(noShows.total||0)})}
// Attendance and rating figures are now computed with subqueries. The old three-way join multiplied
// the attended / late / no-show counts by the number of ratings a person had received.
async function reports(env,user){const [staff,event,tier,recognition]=await Promise.all([env.DB.prepare("SELECT u.id,u.name,u.surname,u.tier,(SELECT COUNT(*) FROM shift_assignments a WHERE a.user_id=u.id AND a.status='confirmed') shifts,(SELECT ROUND(AVG((r.attendance+r.readiness+r.service)/3.0),1) FROM supervisor_ratings r WHERE r.staff_user_id=u.id) rating,(SELECT COUNT(*) FROM attendance t WHERE t.user_id=u.id AND t.status='checked_in') attended,(SELECT COUNT(*) FROM attendance t WHERE t.user_id=u.id AND t.status='late') late,(SELECT COUNT(*) FROM attendance t WHERE t.user_id=u.id AND t.status='no_show') no_show,COALESCE(l.total,0) late_cancellations FROM users u LEFT JOIN (SELECT actor_user_id,COUNT(*) total FROM audit_log WHERE action='assignment.cancelled' AND detail='Late cancellation by staff' GROUP BY actor_user_id) l ON l.actor_user_id=u.id WHERE u.role='staff' ORDER BY no_show ASC,rating DESC,u.name,u.surname").all(),env.DB.prepare("SELECT e.id,e.title,e.starts_at,e.status,(SELECT COUNT(*) FROM shift_assignments a WHERE a.event_id=e.id AND a.status='confirmed') crew,(SELECT COUNT(*) FROM attendance t WHERE t.event_id=e.id AND t.status IN ('checked_in','late')) checked_in,(SELECT ROUND(AVG((r.attendance+r.readiness+r.service)/3.0),1) FROM supervisor_ratings r WHERE r.event_id=e.id) crew_rating FROM events e ORDER BY e.starts_at DESC LIMIT 50").all(),env.DB.prepare("SELECT tier,COUNT(*) total FROM users WHERE role='staff' GROUP BY tier ORDER BY tier").all(),env.DB.prepare("SELECT u.name,u.surname,COUNT(p.id) recognition FROM users u LEFT JOIN peer_feedback p ON p.to_user_id=u.id AND p.kind='trooper' WHERE u.role='staff' GROUP BY u.id HAVING COUNT(p.id)>0 ORDER BY recognition DESC LIMIT 10").all()]);return respond({staff:staff.results,events:event.results,tiers:tier.results,recognition:recognition.results})}
async function auditTrail(env,url){
  const parsed=Number(url.searchParams.get('before')||0),before=Number.isInteger(parsed)&&parsed>0?parsed:null,requested=Number(url.searchParams.get('limit')||50),limit=Number.isInteger(requested)?Math.min(100,Math.max(1,requested)):50;
  const query=before
    ?"SELECT a.*,u.name,u.surname FROM audit_log a LEFT JOIN users u ON u.id=a.actor_user_id WHERE a.id<? ORDER BY a.id DESC LIMIT ?"
    :"SELECT a.*,u.name,u.surname FROM audit_log a LEFT JOIN users u ON u.id=a.actor_user_id ORDER BY a.id DESC LIMIT ?";
  const rows=before?await env.DB.prepare(query).bind(before,limit+1).all():await env.DB.prepare(query).bind(limit+1).all();
  const all=rows.results||[],hasMore=all.length>limit,entries=all.slice(0,limit),nextBefore=entries.length?Number(entries[entries.length-1].id):null;
  return respond({entries,hasMore,nextBefore});
}
async function roster(env,user,eventId){
  
  const event=await env.DB.prepare('SELECT e.id,e.title,e.venue,e.city,e.starts_at,e.status,e.supervisor_id,e.checkin_lat,e.checkin_lng,e.checkin_radius_m,s.name supervisor_name,s.surname supervisor_surname FROM events e LEFT JOIN users s ON s.id=e.supervisor_id WHERE e.id=?').bind(eventId).first();
  if(!event)return respond({error:'Event not found.'},404);
  const weekday=eventWeekday(event.starts_at),hasEndsAt=await eventsHaveEndsAt(env),targetEnd=eventEndSql('target_event',hasEndsAt),suggestionEnd=eventEndSql('overlap_event',hasEndsAt);
  const [crew,suggestions,supervisors,team,teamAvailable,ownerAccess]=await Promise.all([
    env.DB.prepare("SELECT a.id,a.status,a.created_at,u.id user_id,u.name,u.surname,u.email,u.mobile,u.tier,r.id role_id,r.title role_title,t.status attendance_status,t.checked_in_at,t.checked_out_at,w.assignment_id standby,(u.status='active' AND EXISTS(SELECT 1 FROM push_subscriptions p WHERE p.user_id=u.id)) has_push FROM shift_assignments a JOIN users u ON u.id=a.user_id JOIN event_roles r ON r.id=a.role_id LEFT JOIN attendance t ON t.event_id=a.event_id AND t.user_id=a.user_id LEFT JOIN assignment_waitlist w ON w.assignment_id=a.id WHERE a.event_id=? ORDER BY CASE a.status WHEN 'requested' THEN 0 WHEN 'confirmed' THEN 1 ELSE 2 END,r.tier DESC,a.created_at ASC").bind(eventId).all(),
    env.DB.prepare("SELECT u.id,u.name,u.surname,u.mobile,u.tier,u.region,r.id role_id,r.title role_title,CASE WHEN COALESCE(availability.available,1)=1 THEN 1 ELSE 0 END available,CASE WHEN trim(COALESCE(u.region,''))<>'' AND lower(trim(u.region))=lower(trim(COALESCE(target_event.city,''))) THEN 1 ELSE 0 END region_match,CASE WHEN EXISTS (SELECT 1 FROM shift_assignments overlap_assignment JOIN events overlap_event ON overlap_event.id=overlap_assignment.event_id WHERE overlap_assignment.user_id=u.id AND overlap_assignment.status='confirmed' AND overlap_event.id<>target_event.id AND overlap_event.status IN ('open','closed') AND datetime(overlap_event.starts_at)<datetime("+targetEnd+") AND datetime("+suggestionEnd+")>datetime(target_event.starts_at)) THEN 1 ELSE 0 END overlap FROM event_roles r JOIN events target_event ON target_event.id=r.event_id JOIN users u ON u.role='staff' AND u.status='active' AND u.tier>=r.tier LEFT JOIN staff_availability availability ON availability.user_id=u.id AND availability.day_of_week=? LEFT JOIN shift_assignments a ON a.event_id=r.event_id AND a.user_id=u.id AND a.status IN ('requested','confirmed') WHERE r.event_id=? AND a.id IS NULL ORDER BY overlap ASC,available DESC,region_match DESC,u.tier DESC,u.name LIMIT 30").bind(weekday,eventId).all(),
    env.DB.prepare("SELECT id,name,surname FROM users WHERE role='supervisor' AND status='active' ORDER BY name,surname").all(),
    eventSupervisors(env,eventId),eventSupervisorTableReady(env),hasOwnerAccess(env,user)
  ]);
  const {checkin_lat,checkin_lng,checkin_radius_m,...rosterEvent}=event;
  return respond({event:{...rosterEvent,checkin_required:hasCheckinLocation({checkin_lat,checkin_lng,checkin_radius_m})},
    crew:crew.results.map(row=>({...row,hours_worked:attendanceHours(row.checked_in_at,row.checked_out_at)})),
    suggestions:suggestions.results,supervisors:supervisors.results,teamAvailable,
    additionalSupervisors:team.filter(person=>Number(person.id)!==Number(event.supervisor_id)).map(({id,name,surname})=>({id,name,surname})),
    canEditSupervisorTeam:['open','closed'].includes(event.status)&&(ownerAccess||Number(event.supervisor_id)===Number(user.id))});
}
async function crewContacts(env,user,eventId){
  if(!await canManageEvent(env,user,eventId))return respond({error:'Only assigned event supervisors or an Owner/Co-owner can view crew contacts.'},403);
  const event=await env.DB.prepare("SELECT id,title,starts_at,CASE WHEN datetime('now')>=datetime(starts_at,'-24 hours') AND datetime('now')<=datetime(starts_at,'+48 hours') THEN 1 ELSE 0 END emergency_contacts_available FROM events WHERE id=?").bind(eventId).first();
  if(!event)return respond({error:'Event not found.'},404);
  const emergencyContactsAvailable=Boolean(Number(event.emergency_contacts_available));
  const contacts=await env.DB.prepare("SELECT u.id,u.name,u.surname,u.mobile,"+(emergencyContactsAvailable?"u.emergency_name,u.emergency_phone":"NULL AS emergency_name,NULL AS emergency_phone")+",r.title role_title FROM shift_assignments a JOIN users u ON u.id=a.user_id JOIN event_roles r ON r.id=a.role_id WHERE a.event_id=? AND a.status='confirmed' ORDER BY u.name,u.surname").bind(eventId).all();
  await audit(env,user,'emergency_contacts.viewed','event',eventId,'');
  return respond({event:{id:event.id,title:event.title,startsAt:event.starts_at},crew:contacts.results||[],emergencyContactsAvailable});
}
async function assignCrew(request,env,actor,eventId){
  const body=await request.json().catch(()=>({})),userId=Number(body.userId),roleId=Number(body.roleId);
  if(!Number.isInteger(userId)||userId<1||!Number.isInteger(roleId)||roleId<1)return respond({error:'Choose a valid staff member and role.'},400);
  
  const role=await env.DB.prepare("SELECT r.id,r.title role_title,r.tier,r.capacity,e.id event_id,e.title event_title,e.venue,e.city,e.starts_at,e.call_time,e.status event_status FROM event_roles r JOIN events e ON e.id=r.event_id WHERE r.id=? AND r.event_id=?").bind(roleId,eventId).first();
  if(!role||!['open','closed'].includes(role.event_status))return respond({error:'Crew can only be assigned to an open or closed event.'},409);
  if(!Number.isNaN(new Date(role.starts_at).getTime())&&new Date(role.starts_at).getTime()<=Date.now())return respond({error:'Crew cannot be assigned after the event has started.'},409);
  const member=await env.DB.prepare("SELECT id,name,surname,email,tier,status FROM users WHERE id=? AND role='staff'").bind(userId).first();
  if(!member||member.status!=='active')return respond({error:'Only active staff can be assigned to this event.'},400);
  if(Number(member.tier)<Number(role.tier))return respond({error:'This staff member does not meet the Tier '+role.tier+' requirement.'},400);
  const overlap=await assignmentOverlap(env,userId,eventId);
  if(overlap)return respond({error:'This staff member already has a confirmed shift that overlaps with '+overlap.title+'.'},409);
  const existing=await env.DB.prepare('SELECT id,status FROM shift_assignments WHERE event_id=? AND user_id=?').bind(eventId,userId).first();
  if(existing?.status==='confirmed')return respond({error:'This staff member is already confirmed for this event.'},409);
  let assigned;
  if(existing){
    assigned=await env.DB.prepare("UPDATE shift_assignments SET role_id=?,status='confirmed',cancel_reason=NULL,cancelled_at=NULL,late_cancel=0 WHERE id=? AND status<>'confirmed' AND (SELECT COUNT(*) FROM shift_assignments WHERE role_id=? AND status='confirmed')<? RETURNING id").bind(roleId,existing.id,roleId,role.capacity).first();
  }else{
    assigned=await env.DB.prepare("INSERT INTO shift_assignments (event_id,role_id,user_id,status) SELECT ?,?,?,'confirmed' WHERE (SELECT COUNT(*) FROM shift_assignments WHERE role_id=? AND status='confirmed')<? RETURNING id").bind(eventId,roleId,userId,roleId,role.capacity).first();
  }
  if(!assigned)return respond({error:'This role is already full or has just been allocated.'},409);
  await env.DB.prepare('DELETE FROM assignment_waitlist WHERE assignment_id=?').bind(assigned.id).run();
  const bodyText=eventEmailBody('A supervisor has confirmed you for this event as '+role.role_title+'. Please review the details below and keep this time available.',role,role.role_title);
  await email(env,userId,'Shift confirmed: '+role.event_title,bodyText,member.email,member.name);
  await push(env,userId,'Shift confirmed: '+role.event_title,'You are confirmed as '+role.role_title+'.','/',eventId);
  await audit(env,actor,'assignment.assigned','assignment',assigned.id,'Direct assignment');
  return respond({ok:true});
}

async function approveAssignment(env,actor,id){
  const assignment=await env.DB.prepare("SELECT a.id,a.event_id,a.role_id,a.user_id,a.status,u.email,u.name,r.title role_title,r.tier,r.capacity,e.title event_title,e.venue,e.city,e.starts_at,e.call_time FROM shift_assignments a JOIN users u ON u.id=a.user_id JOIN event_roles r ON r.id=a.role_id JOIN events e ON e.id=a.event_id WHERE a.id=?").bind(id).first();
  if(!assignment||assignment.status!=='requested')return respond({error:'Application not found.'},404);
  const member=await env.DB.prepare('SELECT tier,status FROM users WHERE id=?').bind(assignment.user_id).first();
  if(!member||member.status!=='active'||member.tier<assignment.tier)return respond({error:'This staff member no longer qualifies for this role.'},400);
  const overlap=await assignmentOverlap(env,assignment.user_id,assignment.event_id);
  if(overlap)return respond({error:'This staff member already has a confirmed shift that overlaps with '+overlap.title+'.'},409);
  const confirmed=await env.DB.prepare("UPDATE shift_assignments SET status='confirmed' WHERE id=? AND status='requested' AND (SELECT COUNT(*) FROM shift_assignments WHERE role_id=? AND status='confirmed')<? RETURNING id").bind(id,assignment.role_id,assignment.capacity).first();
  if(!confirmed)return respond({error:'This role is already full or has just been allocated.'},409);
  await env.DB.prepare('DELETE FROM assignment_waitlist WHERE assignment_id=?').bind(id).run();
  await email(env,assignment.user_id,'Shift confirmed: '+assignment.event_title,eventEmailBody('You are confirmed for this event as '+assignment.role_title+'. Please keep this time available and review the details below. Any future changes will be sent through TroopCloud.',assignment,assignment.role_title),assignment.email,assignment.name);
  await push(env,assignment.user_id,'Shift confirmed: '+assignment.event_title,'You are confirmed as '+assignment.role_title+'.','/',assignment.event_id);
  await audit(env,actor,'assignment.approved','assignment',id,assignment.event_title);
  return respond({ok:true});
}
async function declineAssignment(env,actor,id){
  const assignment=await env.DB.prepare("SELECT a.id,a.status,a.user_id,u.email,u.name,e.title event_title,e.venue,e.city,e.starts_at,e.call_time,r.title role_title FROM shift_assignments a JOIN users u ON u.id=a.user_id JOIN events e ON e.id=a.event_id JOIN event_roles r ON r.id=a.role_id WHERE a.id=?").bind(id).first();
  if(!assignment||assignment.status!=='requested')return respond({error:'Application not found.'},404);
  await env.DB.batch([env.DB.prepare("UPDATE shift_assignments SET status='declined' WHERE id=? AND status='requested'").bind(id),env.DB.prepare('DELETE FROM assignment_waitlist WHERE assignment_id=?').bind(id)]);
  await email(env,assignment.user_id,'Shift request update: '+assignment.event_title,eventEmailBody('Your request was not selected for this event because the available places have been allocated. Please keep checking Upcoming Events for other suitable opportunities.',assignment,assignment.role_title),assignment.email,assignment.name);
  await push(env,assignment.user_id,'Shift request update: '+assignment.event_title,'Your shift request was not selected for this event.','/');
  await audit(env,actor,'assignment.declined','assignment',id,assignment.event_title);
  return respond({ok:true});
}
async function removeAssignment(request,env,actor,id){
  const body=await request.json().catch(()=>({})),reason=safeText(body.reason,200);
  if(!reason)return respond({error:'Enter a removal reason of up to 200 characters.'},400);
  const assignment=await env.DB.prepare("SELECT a.id,a.role_id,a.user_id,a.status,u.email,u.name,e.id event_id,e.status event_status,e.title event_title,e.venue,e.city,e.starts_at,e.call_time,r.title role_title FROM shift_assignments a JOIN users u ON u.id=a.user_id JOIN events e ON e.id=a.event_id JOIN event_roles r ON r.id=a.role_id WHERE a.id=?").bind(id).first();
  if(!assignment||assignment.status!=='confirmed')return respond({error:'Confirmed crew assignment not found.'},404);
  if(!['open','closed'].includes(assignment.event_status))return respond({error:'Crew can only be removed from an open or closed event.'},409);
  const removed=await env.DB.prepare("UPDATE shift_assignments SET status='cancelled',cancel_reason=?,cancelled_at=CURRENT_TIMESTAMP,late_cancel=0 WHERE id=? AND status='confirmed'").bind('Removed by supervisor: '+reason,id).run();
  if(!Number(removed.meta?.changes))return respond({error:'This crew assignment has already changed. Refresh the roster and try again.'},409);await revokeEventChat(env,assignment.event_id,assignment.user_id,'Shift assignment removed');
  await notifyStandbyForVacancy(env,assignment.event_id,assignment.role_id,assignment);
  await email(env,assignment.user_id,'Shift assignment removed: '+assignment.event_title,eventEmailBody('A supervisor has removed you from this event. Reason: '+reason+'. Please contact your supervisor if you have questions.',assignment,assignment.role_title),assignment.email,assignment.name);
  await push(env,assignment.user_id,'Shift assignment removed: '+assignment.event_title,'A supervisor removed you from the '+assignment.role_title+' shift.','/');
  await audit(env,actor,'assignment.removed','assignment',id,'Removed by supervisor');
  return respond({ok:true});
}
async function standbyAssignment(env,actor,id){
  
  if(!await canManageAssignment(env,actor,id))return respond({error:'Only assigned event supervisors or an Owner/Co-owner can manage this assignment.'},403);
  const assignment=await env.DB.prepare("SELECT a.id,a.event_id,a.role_id,a.user_id,a.status,u.email,u.name,e.title event_title,e.venue,e.city,e.starts_at,e.call_time,e.status event_status,r.title role_title FROM shift_assignments a JOIN users u ON u.id=a.user_id JOIN events e ON e.id=a.event_id JOIN event_roles r ON r.id=a.role_id WHERE a.id=?").bind(id).first();
  if(!assignment||assignment.status!=='requested')return respond({error:'Only an active request can be placed on standby.'},404);
  if(!['open','closed'].includes(assignment.event_status)||new Date(assignment.starts_at).getTime()<=Date.now())return respond({error:'Standby is only available before an open or closed event starts.'},409);
  const existing=await env.DB.prepare('SELECT 1 FROM assignment_waitlist WHERE assignment_id=?').bind(id).first();
  if(existing)return respond({error:'This staff member is already on standby.'},409);
  await env.DB.prepare("INSERT INTO assignment_waitlist (assignment_id,event_id,role_id,user_id,added_by) VALUES (?,?,?,?,?)").bind(id,assignment.event_id,assignment.role_id,assignment.user_id,actor.id).run();
  const body=eventEmailBody('You are now on standby for this role. You are not yet confirmed, but we will notify you if a place becomes available.',assignment,assignment.role_title);
  await email(env,assignment.user_id,'You are on standby: '+assignment.event_title,body,assignment.email,assignment.name);
  await push(env,assignment.user_id,'You are on standby: '+assignment.event_title,'We will notify you if a '+assignment.role_title+' place becomes available.','/');
  await audit(env,actor,'assignment.standby','assignment',id,'');
  return respond({ok:true});
}
function databaseTimeMillis(value){
  const text=String(value||'');
  return new Date(text.includes('T')?text:text.replace(' ','T')+'Z').getTime();
}
function attendanceHours(checkedInAt,checkedOutAt){
  const start=databaseTimeMillis(checkedInAt),end=databaseTimeMillis(checkedOutAt);
  return Number.isFinite(start)&&Number.isFinite(end)&&end>=start?Math.round((end-start)/36000)/100:null;
}
function hasCheckinLocation(event){
  const isCoordinateValue=value=>(typeof value==='number'||(typeof value==='string'&&value.trim()!==''))&&Number.isFinite(Number(value));
  return [event.checkin_lat,event.checkin_lng,event.checkin_radius_m].every(isCoordinateValue)
    && Number(event.checkin_radius_m)>0;
}
function csvCell(value){
  const text=String(value??'');
  const safe=/^(?:\s*[=+\-@]|\t)/.test(text)?"'"+text:text;
  return '"'+safe.replace(/"/g,'""')+'"';
}
async function attendanceCsv(env,user,eventId){
  if(user.role!=='supervisor'||(!await canManageEvent(env,user,eventId)&&!await hasFinanceDocumentAccess(env,user))){
    return respond({error:'Only the event supervisor, an Owner/Co-owner or a finance administrator can export attendance.'},403);
  }
  const event=await env.DB.prepare('SELECT title,starts_at FROM events WHERE id=?').bind(eventId).first();
  if(!event)return respond({error:'Event not found.'},404);
  const {results}=await env.DB.prepare("SELECT u.name,u.surname,r.title role_title,u.tier,CASE WHEN a.status='requested' AND w.assignment_id IS NOT NULL THEN 'standby' ELSE a.status END assignment_status,t.status attendance_status,t.checked_in_at,t.checked_out_at FROM shift_assignments a JOIN users u ON u.id=a.user_id JOIN event_roles r ON r.id=a.role_id LEFT JOIN attendance t ON t.event_id=a.event_id AND t.user_id=a.user_id LEFT JOIN assignment_waitlist w ON w.assignment_id=a.id WHERE a.event_id=? ORDER BY u.surname,u.name,u.id").bind(eventId).all();
  const formatter=new Intl.DateTimeFormat('en-ZA',{
    timeZone:'Africa/Johannesburg',year:'numeric',month:'2-digit',day:'2-digit',
    hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'
  });
  const localTime=value=>{
    const time=databaseTimeMillis(value);
    if(!Number.isFinite(time))return '';
    const parts=Object.fromEntries(formatter.formatToParts(time).map(part=>[part.type,part.value]));
    return parts.year+'-'+parts.month+'-'+parts.day+' '+parts.hour+':'+parts.minute+':'+parts.second;
  };
  const header='Name,Surname,Role,Tier,Assignment status,Attendance,Checked in,Checked out,Hours worked';
  const rows=results.map(row=>[
    row.name,row.surname,row.role_title,row.tier,row.assignment_status,row.attendance_status,
    localTime(row.checked_in_at),localTime(row.checked_out_at),attendanceHours(row.checked_in_at,row.checked_out_at)?.toFixed(2)
  ].map(csvCell).join(','));
  const date=eventDayKey(event.starts_at)||'event-'+eventId;
  const filename=safeFileName(event.title)+' - '+date+'.csv';
  const title=event.title.replace(/[\x00-\x1f\x7f/\\]/g,'_');
  const unicodeName=encodeURIComponent(title+' - '+date+'.csv').replace(/['()*]/g,char=>'%'+char.charCodeAt(0).toString(16).toUpperCase());
  await audit(env,user,'attendance.exported','event',eventId,'Attendance CSV');
  return new Response('\uFEFF'+[header,...rows].join('\r\n')+'\r\n',{headers:{
    'Content-Type':'text/csv; charset=utf-8',
    'Content-Disposition':'attachment; filename="'+filename+'"; filename*=UTF-8\'\''+unicodeName,
    'Cache-Control':'no-store',
    'X-Content-Type-Options':'nosniff'
  }});
}
async function staffCheckIn(request,env,user,eventId){
  
  if(user.role!=='staff'||!await member(env,eventId,user.id))return respond({error:'Only confirmed staff can check in to this event.'},403);
  const eventEnd=eventEndSql('e',await eventsHaveEndsAt(env));
  const event=await env.DB.prepare("SELECT e.id,e.title,e.status,e.supervisor_id,e.starts_at,"+eventEnd+" ends_at,e.call_time,e.venue,e.city,e.checkin_lat,e.checkin_lng,e.checkin_radius_m FROM events e WHERE e.id=?").bind(eventId).first();
  if(!event||!['open','closed'].includes(event.status))return respond({error:'Check-in is not available for this event.'},400);
  const callAt=databaseTimeMillis(event.call_time||event.starts_at),endAt=databaseTimeMillis(event.ends_at),now=Date.now();
  if(!Number.isFinite(callAt))return respond({error:'This event has an invalid call time. Please contact your supervisor.'},400);
  if(now<callAt-60*60*1000)return respond({error:'Self check-in opens 60 minutes before your call time.'},400);
  if(!Number.isFinite(endAt)||now>=endAt)return respond({error:'Self check-in closes when the event ends.'},400);
  const late=now>callAt+10*60*1000,status=late?'late':'checked_in';
  const fenced=hasCheckinLocation(event);
  let note='Self check-in';
  if(fenced){
    const body=await request.json().catch(()=>({})),location=body.location||{},latitude=Number(location.latitude),longitude=Number(location.longitude),accuracy=Number(location.accuracy),radius=Number(event.checkin_radius_m),maximumAccuracy=Math.min(100,Math.max(35,Math.round(radius*.65)));
    if(!Number.isFinite(latitude)||latitude<-90||latitude>90||!Number.isFinite(longitude)||longitude<-180||longitude>180)return respond({error:'Allow location access to verify this venue check-in.'},400);
    if(!Number.isFinite(accuracy)||accuracy<=0||accuracy>maximumAccuracy)return respond({error:'Your location is not accurate enough yet. Move outdoors or enable precise location, then try again.'},400);
    const distance=distanceMetres(Number(event.checkin_lat),Number(event.checkin_lng),latitude,longitude);
    if(distance>radius)return respond({error:'You are outside the event check-in area. Please check in once you are at the venue.'},403);
    note='Self check-in · location verified ('+Math.round(distance)+' m from venue; '+Math.round(accuracy)+' m accuracy)';
  }
  const saved=await env.DB.prepare("INSERT OR IGNORE INTO attendance (event_id,user_id,status,note,recorded_by,recorded_at,checked_in_at) VALUES (?,?,?,?,?,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)").bind(eventId,user.id,status,note,user.id).run();
  if(!Number(saved.meta?.changes||0)){
    const attendance=await env.DB.prepare('SELECT status,checked_in_at,checked_out_at FROM attendance WHERE event_id=? AND user_id=?').bind(eventId,user.id).first();
    return respond({ok:true,status:attendance?.status||status,alreadyCheckedIn:true,checkedInAt:attendance?.checked_in_at||null,checkedOutAt:attendance?.checked_out_at||null});
  }
  await audit(env,user,'attendance.self_checked_in','event',eventId,(late?'Late ':'')+(fenced?'location verified self check-in':'self check-in'));
  for(const supervisor of await eventSupervisors(env,eventId)){
    const description=user.name+' '+user.surname+' has checked in'+(late?' late':'')+'.';
    await email(env,supervisor.id,'Crew check-in: '+event.title,eventEmailBody(description,event),supervisor.email,supervisor.name);
    await push(env,supervisor.id,'Crew check-in: '+event.title,description,'/',eventId);
  }
  return respond({ok:true,status,late,locationVerified:fenced,checkedInAt:new Date().toISOString()});
}
async function staffCheckOut(env,user,eventId){
  
  if(user.role!=='staff'||!await member(env,eventId,user.id))return respond({error:'Only confirmed staff can check out of this event.'},403);
  const event=await env.DB.prepare("SELECT e.id,e.title,e.status,e.supervisor_id,e.starts_at,e.call_time,e.venue,e.city,t.status attendance_status,t.checked_in_at,t.checked_out_at FROM events e LEFT JOIN attendance t ON t.event_id=e.id AND t.user_id=? WHERE e.id=?").bind(user.id,eventId).first();
  if(!event||event.status==='cancelled')return respond({error:'Check-out is not available for this event.'},400);
  if(!event.checked_in_at)return respond({error:'Check in before checking out.'},409);
  if(event.checked_out_at)return respond({ok:true,alreadyCheckedOut:true,status:event.attendance_status,hoursWorked:attendanceHours(event.checked_in_at,event.checked_out_at),checkedOutAt:event.checked_out_at});
  const checkout=await env.DB.prepare('UPDATE attendance SET checked_out_at=CURRENT_TIMESTAMP,recorded_by=?,recorded_at=CURRENT_TIMESTAMP WHERE event_id=? AND user_id=? AND checked_in_at IS NOT NULL AND checked_out_at IS NULL RETURNING status,checked_in_at,checked_out_at').bind(user.id,eventId,user.id).first();
  if(!checkout)return respond({error:'Your check-out has already been recorded. Refresh and try again.'},409);
  const hoursWorked=attendanceHours(checkout.checked_in_at,checkout.checked_out_at);
  await audit(env,user,'attendance.self_checked_out','event',eventId,'Self check-out');
  for(const supervisor of await eventSupervisors(env,eventId)){
    const description=user.name+' '+user.surname+' has checked out'+(hoursWorked===null?'': ' after '+hoursWorked.toFixed(2)+' hours')+'.';
    await email(env,supervisor.id,'Crew check-out: '+event.title,eventEmailBody(description,event),supervisor.email,supervisor.name);
    await push(env,supervisor.id,'Crew check-out: '+event.title,description,'/',eventId);
  }
  return respond({ok:true,status:checkout.status,hoursWorked,checkedOutAt:checkout.checked_out_at});
}
async function recordAttendance(request,env,user,eventId){
  
  const body=await request.json(),staffUserId=Number(body.staffUserId),status=String(body.status||''),note=safeText(body.note||'',500);
  if(!['checked_in','late','no_show'].includes(status)||!Number.isInteger(staffUserId)||!await member(env,eventId,staffUserId))return respond({error:'Choose a confirmed crew member and valid attendance status.'},400);
  if(note===null)return respond({error:'Attendance notes may not contain special characters such as < or >.'},400);
  const target=await env.DB.prepare("SELECT u.id,u.name,u.email,e.title,e.venue,e.city,e.starts_at,e.call_time FROM users u JOIN shift_assignments a ON a.user_id=u.id AND a.event_id=? AND a.status='confirmed' JOIN events e ON e.id=a.event_id WHERE u.id=?").bind(eventId,staffUserId).first();
  if(!target)return respond({error:'Confirmed crew member not found.'},404);
  // The status picker fills a missing check-in. Only explicit time corrections change saved times.
  const checkedInAt=['checked_in','late'].includes(status)?new Date().toISOString():null;
  await env.DB.prepare("INSERT INTO attendance (event_id,user_id,status,note,recorded_by,recorded_at,checked_in_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT(event_id,user_id) DO UPDATE SET status=excluded.status,note=excluded.note,recorded_by=excluded.recorded_by,recorded_at=excluded.recorded_at,checked_in_at=COALESCE(attendance.checked_in_at,excluded.checked_in_at)").bind(eventId,staffUserId,status,note,user.id,new Date().toISOString(),checkedInAt).run();
  await audit(env,user,'attendance.recorded','event',eventId,status+' recorded');
  const message='A supervisor recorded your attendance as '+status.replace('_',' ')+'.';
  await email(env,staffUserId,'Attendance updated: '+target.title,eventEmailBody(message,target),target.email,target.name);
  await push(env,staffUserId,'Attendance updated: '+target.title,message,'/');
  return respond({ok:true});
}
function correctionTime(value){
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value))return NaN;
  const day=value.slice(0,10);
  if(new Date(day+'T00:00:00Z').toJSON()?.slice(0,10)!==day||value.slice(11,13)==='24')return NaN;
  return Date.parse(value);
}
async function correctAttendanceTimes(request,env,user,eventId){
  if(!await canManageEvent(env,user,eventId)){
    return respond({error:'Only assigned event supervisors or an Owner/Co-owner can correct attendance times.'},403);
  }
  const body=await request.json().catch(()=>null),staffUserId=Number(body?.staffUserId);
  const undo=body?.undoCheckOut===true;
  const reason=undo?'Checked out by mistake':typeof body?.reason==='string'&&safeText(body.reason,500);
  if(!Number.isSafeInteger(staffUserId)||staffUserId<1||!reason){
    return respond({error:'Choose a confirmed crew member and enter a reason of up to 500 characters.'},400);
  }
  const eventEnd=eventEndSql('e',await eventsHaveEndsAt(env));
  const target=await env.DB.prepare("SELECT e.title,e.starts_at,e.call_time,"+eventEnd+
    " ends_at,u.name,u.email,t.checked_in_at,t.checked_out_at FROM attendance t JOIN events e ON e.id=t.event_id JOIN users u ON u.id=t.user_id"+
    " WHERE t.event_id=? AND t.user_id=? AND t.checked_in_at IS NOT NULL AND EXISTS (SELECT 1 FROM shift_assignments a WHERE a.event_id=t.event_id AND a.user_id=t.user_id AND a.status='confirmed')")
    .bind(eventId,staffUserId).first();
  if(!target)return respond({error:'Only confirmed crew with a recorded check-in can have their times corrected.'},409);
  const previous=body.previousTimes;
  if(previous&&(previous.checkedInAt!==target.checked_in_at||previous.checkedOutAt!==target.checked_out_at)){
    return respond({error:'Attendance times have changed. Refresh the roster and try again.'},409);
  }

  let checkedInAt=target.checked_in_at,checkedOutAt=null;
  if(!undo){
    const start=correctionTime(body.checkedInAt);
    const hasCheckout=body.checkedOutAt!=null&&body.checkedOutAt!=='';
    const end=hasCheckout?correctionTime(body.checkedOutAt):null;
    if(!Number.isFinite(start)||(hasCheckout&&!Number.isFinite(end)))return respond({error:'Enter valid attendance times.'},400);
    if(end!==null&&end<=start)return respond({error:'Check-out must be after check-in.'},400);
    const day=eventDayKey(databaseTimeMillis(target.starts_at));
    const call=databaseTimeMillis(target.call_time||target.starts_at);
    const startOfDay=Date.parse(day+'T00:00:00+02:00');
    const earliest=Number.isFinite(call)?Math.min(startOfDay,call-60*60*1000):startOfDay;
    const latest=databaseTimeMillis(target.ends_at)+12*60*60*1000;
    if(!Number.isFinite(earliest)||!Number.isFinite(latest)||start<earliest||start>latest||(end!==null&&end>latest)){
      return respond({error:'Choose times on the event day or within 12 hours after the event ends.'},400);
    }
    if(start!==databaseTimeMillis(target.checked_in_at))checkedInAt=new Date(start).toISOString();
    if(end!==null)checkedOutAt=end===databaseTimeMillis(target.checked_out_at)?target.checked_out_at:new Date(end).toISOString();
  }
  if(checkedInAt===target.checked_in_at&&checkedOutAt===target.checked_out_at)return respond({ok:true});
  const [updated]=await env.DB.batch([
    env.DB.prepare("UPDATE attendance SET checked_in_at=?,checked_out_at=?,recorded_by=?,recorded_at=CURRENT_TIMESTAMP"+
      " WHERE event_id=? AND user_id=? AND checked_in_at=? AND checked_out_at IS ?"+
      " AND EXISTS (SELECT 1 FROM shift_assignments a WHERE a.event_id=attendance.event_id AND a.user_id=attendance.user_id AND a.status='confirmed')")
      .bind(checkedInAt,checkedOutAt,user.id,eventId,staffUserId,target.checked_in_at,target.checked_out_at),
    env.DB.prepare("INSERT INTO audit_log (actor_user_id,action,target_type,target_id,detail) SELECT ?,'attendance.times_corrected','event',?,? WHERE changes()=1")
      .bind(user.id,eventId,'Staff #'+staffUserId+': '+reason)
  ]);
  if(!updated.meta.changes)return respond({error:'Attendance times have changed. Refresh the roster and try again.'},409);
  const subject='Attendance updated: '+target.title;
  const message='A supervisor corrected your attendance times for '+target.title+'.';
  await Promise.all([
    email(env,staffUserId,subject,message,target.email,target.name),
    push(env,staffUserId,subject,message,'/',eventId)
  ]);
  return respond({ok:true});
}
async function promoteStandbyAssignment(env,actor,id){
  
  if(!await canManageAssignment(env,actor,id))return respond({error:'Only assigned event supervisors or an Owner/Co-owner can manage this assignment.'},403);
  const assignment=await env.DB.prepare("SELECT a.id,a.event_id,a.role_id,a.user_id,a.status,w.assignment_id standby,u.email,u.name,u.tier,u.status user_status,r.title role_title,r.tier role_tier,r.capacity,e.title event_title,e.venue,e.city,e.starts_at,e.call_time,e.status event_status FROM shift_assignments a JOIN users u ON u.id=a.user_id JOIN event_roles r ON r.id=a.role_id JOIN events e ON e.id=a.event_id LEFT JOIN assignment_waitlist w ON w.assignment_id=a.id WHERE a.id=?").bind(id).first();
  if(!assignment||assignment.status!=='requested'||!assignment.standby)return respond({error:'Standby assignment not found.'},404);
  if(!['open','closed'].includes(assignment.event_status)||new Date(assignment.starts_at).getTime()<=Date.now())return respond({error:'Standby can only be promoted before an open or closed event starts.'},409);
  if(assignment.user_status!=='active'||Number(assignment.tier)<Number(assignment.role_tier))return respond({error:'This staff member no longer qualifies for this role.'},400);
  const overlap=await assignmentOverlap(env,assignment.user_id,assignment.event_id);
  if(overlap)return respond({error:'This staff member already has a confirmed shift that overlaps with '+overlap.title+'.'},409);
  const confirmed=await env.DB.prepare("UPDATE shift_assignments SET status='confirmed' WHERE id=? AND status='requested' AND (SELECT COUNT(*) FROM shift_assignments WHERE role_id=? AND status='confirmed')<? RETURNING id").bind(id,assignment.role_id,assignment.capacity).first();
  if(!confirmed)return respond({error:'This role is already full or has just been allocated.'},409);
  await env.DB.prepare('DELETE FROM assignment_waitlist WHERE assignment_id=?').bind(id).run();
  const body=eventEmailBody('You have been promoted from standby and are now confirmed for this event as '+assignment.role_title+'. Please review the details below.',assignment,assignment.role_title);
  await email(env,assignment.user_id,'Shift confirmed: '+assignment.event_title,body,assignment.email,assignment.name);
  await push(env,assignment.user_id,'Shift confirmed: '+assignment.event_title,'You have been promoted from standby as '+assignment.role_title+'.','/',assignment.event_id);
  await audit(env,actor,'assignment.promoted','assignment',id,'Promoted from standby');
  return respond({ok:true});
}
async function changeAdditionalSupervisor(request,env,actor,eventId){
  const body=await request.json().catch(()=>null);
  const supervisorId=Number(body?.supervisorId);
  const action=body?.action;
  if(!Number.isSafeInteger(supervisorId)||supervisorId<1||!['add','remove'].includes(action)){
    return respond({error:'Choose an active supervisor and an action.'},400);
  }
  const ownerAccess=await hasOwnerAccess(env,actor);
  const event=await env.DB.prepare('SELECT id,title,starts_at,call_time,venue,city,status,supervisor_id FROM events WHERE id=?').bind(eventId).first();
  if(!event)return respond({error:'Event not found.'},404);
  if(!ownerAccess&&Number(event.supervisor_id)!==Number(actor.id)){
    return respond({error:'Only the lead supervisor or an Owner/Co-owner can change the supervisor team.'},403);
  }
  if(!['open','closed'].includes(event.status)||!event.supervisor_id){
    return respond({error:'Choose a lead supervisor on an open or closed event first.'},409);
  }
  if(!await eventSupervisorTableReady(env))return respond({error:'Adding supervisors is unavailable until the database update is applied.'},503);
  if(Number(event.supervisor_id)===supervisorId)return respond({error:'Use Change lead supervisor to change the lead.'},400);
  const target=await env.DB.prepare("SELECT id,name,email FROM users WHERE id=? AND role='supervisor' AND status='active'").bind(supervisorId).first();
  if(action==='add'&&!target)return respond({error:'Choose an active supervisor.'},400);

  // Recheck the event and target during the write so a concurrent handoff or demotion cannot grant stale access.
  const eventGuard="e.id=?1 AND e.supervisor_id=?3 AND e.status IN ('open','closed')";
  const statement=action==='add'
    ? `INSERT INTO event_supervisors (event_id,user_id) SELECT e.id,u.id FROM events e JOIN users u ON u.id=?2
       WHERE ${eventGuard} AND u.role='supervisor' AND u.status='active' ON CONFLICT(event_id,user_id) DO NOTHING`
    : `DELETE FROM event_supervisors WHERE event_id=?1 AND user_id=?2 AND EXISTS (SELECT 1 FROM events e WHERE ${eventGuard})`;
  const result=await env.DB.prepare(statement).bind(eventId,supervisorId,event.supervisor_id).run();
  if(!result.meta.changes){
    const current=await env.DB.prepare('SELECT status,supervisor_id FROM events WHERE id=?').bind(eventId).first();
    if(!current||current.status!==event.status||current.supervisor_id!==event.supervisor_id){
      return respond({error:'The event changed. Refresh the roster and try again.'},409);
    }
    const stillAssigned=await env.DB.prepare('SELECT 1 FROM event_supervisors WHERE event_id=? AND user_id=?').bind(eventId,supervisorId).first();
    if(Boolean(stillAssigned)!==(action==='add'))return respond({error:'The supervisor team changed. Refresh the roster and try again.'},409);
    return respond({ok:true,unchanged:true});
  }
  if(action==='remove')await revokeRemovedSupervisorChat(env,eventId,supervisorId);
  await audit(env,actor,'event.additional_supervisor_'+(action==='add'?'added':'removed'),'event',eventId,'Supervisor '+supervisorId);
  if(target){
    const added=action==='add';
    const subject=(added?'Event supervisor assignment: ':'Event supervisor removed: ')+event.title;
    const message=added?'You have been added as a supervisor for this event. Open the roster in TroopCloud to review the crew and event details.':'You have been removed from the supervisor team for this event.';
    await email(env,supervisorId,subject,eventEmailBody(message,event),target.email,target.name);
    await push(env,supervisorId,subject,message,'/',added?eventId:null);
  }
  return respond({ok:true});
}
async function revokeRemovedSupervisorChat(env,eventId,userId){
  if(!env.EVENT_CHAT)return;
  const user=await env.DB.prepare("SELECT id,role FROM users WHERE id=? AND status='active'").bind(userId).first();
  if(!user||!await chatMember(env,eventId,user))await revokeEventChat(env,eventId,userId,'Event supervisor access removed');
}
async function assignSupervisor(request,env,actor,eventId){
  const body=await request.json().catch(()=>null),supervisorId=Number(body?.supervisorId);
  if(!Number.isSafeInteger(supervisorId)||supervisorId<1)return respond({error:'Choose an active supervisor for this event.'},400);
  const event=await env.DB.prepare("SELECT e.id,e.title,e.venue,e.city,e.starts_at,e.call_time,e.status,e.supervisor_id,previous.email previous_email,previous.name previous_name FROM events e LEFT JOIN users previous ON previous.id=e.supervisor_id WHERE e.id=?").bind(eventId).first();
  if(!event||!['open','closed'].includes(event.status))return respond({error:'Only open or closed events can be handed to another supervisor.'},409);
  if(Number(event.supervisor_id)!==Number(actor.id)&&!await hasOwnerAccess(env,actor)){
    return respond({error:'Only the lead supervisor or an Owner/Co-owner can change the lead.'},403);
  }
  const next=await env.DB.prepare("SELECT id,name,surname,email FROM users WHERE id=? AND role='supervisor' AND status='active'").bind(supervisorId).first();
  if(!next)return respond({error:'Choose an active supervisor for this event.'},400);
  if(Number(event.supervisor_id)===Number(next.id))return respond({ok:true,unchanged:true});
  const update=env.DB.prepare(`UPDATE events SET supervisor_id=?1 WHERE id=?2 AND supervisor_id IS ?3 AND status IN ('open','closed')
    AND EXISTS (SELECT 1 FROM users WHERE id=?1 AND role='supervisor' AND status='active')`).bind(next.id,eventId,event.supervisor_id);
  let result;
  if(await eventSupervisorTableReady(env)){
    [result]=await env.DB.batch([update,env.DB.prepare(`DELETE FROM event_supervisors WHERE event_id=?1 AND user_id=?2
      AND EXISTS (SELECT 1 FROM events WHERE id=?1 AND supervisor_id=?2)`).bind(eventId,next.id)]);
  }else{
    result=await update.run();
  }
  if(!result.meta.changes)return respond({error:'The event or supervisor changed. Refresh the roster and try again.'},409);
  const assignmentBody=eventEmailBody('You have been assigned as the lead supervisor. Review the roster, event brief and crew communications before the event.',event);
  await email(env,next.id,'You are assigned: '+event.title,assignmentBody,next.email,next.name);
  await push(env,next.id,'Event supervisor assignment: '+event.title,'You are now the lead supervisor for this event.','/',eventId);
  if(event.supervisor_id){
    await revokeRemovedSupervisorChat(env,eventId,event.supervisor_id);
    if(event.previous_email){
      const handoffBody=eventEmailBody('This event has a new lead supervisor.',event);
      await email(env,event.supervisor_id,'Event supervisor handoff: '+event.title,handoffBody,event.previous_email,event.previous_name);
      await push(env,event.supervisor_id,'Event supervisor handoff: '+event.title,'This event has a new lead supervisor.','/');
    }
  }
  await audit(env,actor,'event.supervisor_reassigned','event',eventId,'Supervisor '+next.id+' assigned as lead');
  return respond({ok:true});
}
async function updateEvent(request,env,actor,eventId){const body=await request.json(),fields=eventFields(body);if(fields.error)return respond({error:fields.error},400);const event=await env.DB.prepare('SELECT id FROM events WHERE id=?').bind(eventId).first();if(!event)return respond({error:'Event not found.'},404);await env.DB.prepare('UPDATE events SET title=?,venue=?,starts_at=?,ends_at=?,city=?,map_location=?,call_time=?,event_notes=? WHERE id=?').bind(fields.title,fields.venue,fields.startsAt,fields.endsAt,fields.city,fields.map,fields.callTime,fields.notes,eventId).run();const message=eventEmailBody('Your confirmed shift details have been updated by the event supervisor. Please review the full details below; they replace any earlier information.',{...fields,id:eventId});await emailConfirmedCrew(env,eventId,'Event details updated: '+fields.title,message);await pushConfirmedCrew(env,eventId,'Shift updated: '+fields.title,'Your shift details have changed. Check TroopCloud for the latest time and venue.');await audit(env,actor,'event.updated','event',eventId,fields.title);return respond({ok:true});}
async function resolveOutstandingRequests(env,eventId,event,reason){const pending=await env.DB.prepare("SELECT a.id,a.user_id,u.email,r.title role_title FROM shift_assignments a JOIN users u ON u.id=a.user_id JOIN event_roles r ON r.id=a.role_id WHERE a.event_id=? AND a.status='requested'").bind(eventId).all();for(const request of pending.results||[]){const changed=await env.DB.prepare("UPDATE shift_assignments SET status='declined',cancel_reason=? WHERE id=? AND status='requested'").bind(reason,request.id).run();if(!Number(changed.meta?.changes))continue;const body=eventEmailBody('Your pending request has been closed because '+reason+'. Please keep checking Upcoming Events for other suitable opportunities.',event,request.role_title);await email(env,request.user_id,'Shift request closed: '+event.title,body,request.email);await push(env,request.user_id,'Shift request closed: '+event.title,'Your pending request has been closed. Open TroopCloud for details.','/')}}
async function updateEventRoles(request,env,actor,eventId){
  const body=await request.json().catch(()=>({})),submitted=Array.isArray(body.roles)?body.roles:null;
  if(!submitted||!submitted.length||submitted.length>25)return respond({error:'Add between 1 and 25 roles.'},400);
  
  const event=await env.DB.prepare("SELECT id,title,venue,city,starts_at,call_time,status FROM events WHERE id=?").bind(eventId).first();
  if(!event||!['open','closed'].includes(event.status))return respond({error:'Roles can only be changed for an open or closed event.'},409);
  const currentRows=await env.DB.prepare("SELECT r.id,r.title,r.tier,r.capacity,(SELECT COUNT(*) FROM shift_assignments a WHERE a.role_id=r.id AND a.status='confirmed') confirmed_count,(SELECT COUNT(*) FROM shift_assignments a WHERE a.role_id=r.id AND a.status IN ('requested','confirmed')) active_count FROM event_roles r WHERE r.event_id=?").bind(eventId).all();
  const currentById=new Map((currentRows.results||[]).map(role=>[Number(role.id),role])),seen=new Set(),changed=[],created=[];
  for(const entry of submitted){
    if(!entry||typeof entry!=='object')return respond({error:'Each role needs a name, tier and capacity.'},400);
    const hasId=entry.id!==undefined&&entry.id!==null&&entry.id!=='',roleId=hasId?Number(entry.id):null,title=safeText(entry.title,80),tier=parseStaffTier(entry.tier),capacity=Number(entry.capacity);
    if((hasId&&(!Number.isInteger(roleId)||roleId<1||!currentById.has(roleId)))||!title||tier===null||!Number.isInteger(capacity)||capacity<1||capacity>500)return respond({error:'Each role needs a name (no < or >), a tier from 1 to 4 and 1 to 500 places.'},400);
    if(roleId!==null&&seen.has(roleId))return respond({error:'Each existing role can only be edited once.'},400);
    if(roleId===null){created.push({title,tier,capacity});continue}
    seen.add(roleId);
    const current=currentById.get(roleId);
    if(capacity<Number(current.confirmed_count))return respond({error:'The '+current.title+' role already has '+current.confirmed_count+' confirmed crew, so its capacity cannot be lower.'},409);
    const next={id:roleId,title,tier,capacity,current};
    if(title!==current.title||tier!==Number(current.tier)||capacity!==Number(current.capacity))changed.push(next);
  }
  const removed=[...currentById.values()].filter(role=>!seen.has(Number(role.id)));
  for(const role of removed)if(Number(role.active_count)>0)return respond({error:'The '+role.title+' role has active applications and cannot be deleted.'},409);
  if(!changed.length&&!created.length&&!removed.length)return respond({ok:true,changed:false});
  const changedById=new Map(changed.map(role=>[role.id,role])),changedIds=changed.map(role=>role.id);
  let applicants=[];
  if(changedIds.length){
    const marks=changedIds.map(()=>'?').join(',');
    const affected=await env.DB.prepare("SELECT DISTINCT a.user_id,a.role_id,u.email,u.name FROM shift_assignments a JOIN users u ON u.id=a.user_id WHERE a.role_id IN ("+marks+") AND a.status IN ('requested','confirmed') AND u.status='active'").bind(...changedIds).all();
    applicants=affected.results||[];
  }
  const statements=[];
  for(const role of changed)statements.push(env.DB.prepare('UPDATE event_roles SET title=?,tier=?,capacity=? WHERE id=? AND event_id=?').bind(role.title,role.tier,role.capacity,role.id,eventId));
  for(const role of created)statements.push(env.DB.prepare('INSERT INTO event_roles (event_id,title,tier,capacity) VALUES (?,?,?,?)').bind(eventId,role.title,role.tier,role.capacity));
  for(const role of removed)statements.push(env.DB.prepare('DELETE FROM assignment_waitlist WHERE role_id=?').bind(role.id),env.DB.prepare("DELETE FROM shift_assignments WHERE role_id=? AND status IN ('declined','cancelled')").bind(role.id),env.DB.prepare('DELETE FROM event_roles WHERE id=? AND event_id=?').bind(role.id,eventId));
  await env.DB.batch(statements);
  for(const applicant of applicants){
    const role=changedById.get(Number(applicant.role_id));
    if(!role)continue;
    const bodyText=eventEmailBody('A supervisor updated your role details. You are listed as '+role.title+' (Tier '+role.tier+'). Please review your shift details and contact the event supervisor if you have questions.',event,role.title);
    await email(env,applicant.user_id,'Role updated: '+event.title,bodyText,applicant.email,applicant.name);
    await push(env,applicant.user_id,'Role updated: '+event.title,'Your '+role.title+' role details have changed.','/',eventId);
  }
  await audit(env,actor,'event.roles_updated','event',eventId,'Changed '+changed.length+', added '+created.length+', removed '+removed.length+' roles');
  return respond({ok:true});
}

async function eventStatus(request,env,actor,eventId){const body=await request.json(),status=body.status,reason=safeText(body.reason||'',500);if(!['open','closed','cancelled'].includes(status))return respond({error:'Choose a valid event status.'},400);if(reason===null)return respond({error:'The cancellation reason contains characters that are not allowed.'},400);const event=await env.DB.prepare('SELECT id,title,venue,city,starts_at,call_time,status FROM events WHERE id=?').bind(eventId).first();if(!event)return respond({error:'Event not found.'},404);if(event.status==='completed')return respond({error:'A completed event can no longer be reopened, closed or cancelled.'},400);await env.DB.prepare('UPDATE events SET status=? WHERE id=?').bind(status,eventId).run();if(status==='open')await pushEligibleStaff(env,eventId,'New shifts available: '+event.title,'Roles are open at '+event.venue+'. Choose your shift in TroopCloud.');if(status==='closed'||status==='cancelled')await resolveOutstandingRequests(env,eventId,event,status==='cancelled'?'the event was cancelled':"recruitment for this event has closed");if(status==='cancelled'){const message=eventEmailBody('This event has been cancelled by the event supervisor. Please do not travel to the venue unless you receive new instructions. Reason: '+(reason||'No additional reason was provided.'),event);await emailConfirmedCrew(env,eventId,'Event cancelled: '+event.title,message);await pushConfirmedCrew(env,eventId,'Event cancelled: '+event.title,'This event has been cancelled. Check TroopCloud for details.')}await audit(env,actor,'event.status_changed','event',eventId,status+(reason?': '+reason:''));return respond({ok:true});}
async function createEvent(request,env,user){const body=await request.json(),fields=eventFields(body,true),checkin=checkinLocationFields(body.checkinLocation);if(fields.error)return respond({error:fields.error},400);if(checkin.error)return respond({error:checkin.error},400);if(!Array.isArray(body.roles)||!body.roles.length||body.roles.length>25)return respond({error:'Add between 1 and 25 roles.'},400);const roles=[];for(const r of body.roles){const title=safeText(r?.title,80),tier=parseStaffTier(r?.tier),capacity=Number(r?.capacity);if(!title||tier===null||!Number.isInteger(capacity)||capacity<1||capacity>500)return respond({error:'Each role needs a name (no < or >), a tier from 1 to 4 and 1 to 500 places.'},400);roles.push({title,tier,capacity})}const requestKey=String(request.headers.get('Idempotency-Key')||'').trim(),hasRequestKey=/^[A-Za-z0-9_-]{16,128}$/.test(requestKey);if(hasRequestKey){const claim=await env.DB.prepare("INSERT OR IGNORE INTO event_creation_requests (user_id,request_key) VALUES (?,?)").bind(user.id,requestKey).run();if(!Number(claim.meta?.changes||0)){const existing=await env.DB.prepare("SELECT event_id FROM event_creation_requests WHERE user_id=? AND request_key=?").bind(user.id,requestKey).first();if(existing?.event_id)return respond({ok:true,id:existing.event_id,duplicate:true});return respond({error:'This event is already being created. Please wait a moment.'},409)}}try{const result=await env.DB.prepare("INSERT INTO events (title,venue,starts_at,ends_at,created_by,supervisor_id,city,map_location,call_time,event_notes,checkin_lat,checkin_lng,checkin_radius_m) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(fields.title,fields.venue,fields.startsAt,fields.endsAt,user.id,user.id,fields.city,fields.map,fields.callTime,fields.notes,checkin.latitude,checkin.longitude,checkin.radius).run();const eventId=result.meta.last_row_id;const statements=roles.map(r=>env.DB.prepare("INSERT INTO event_roles (event_id,title,tier,capacity) VALUES (?,?,?,?)").bind(eventId,r.title,r.tier,r.capacity));await env.DB.batch(statements);if(hasRequestKey)await env.DB.prepare("UPDATE event_creation_requests SET event_id=? WHERE user_id=? AND request_key=?").bind(eventId,user.id,requestKey).run();await pushEligibleStaff(env,eventId,'New shifts available: '+fields.title,'Roles are open at '+fields.venue+'. Choose your shift in TroopCloud.');await audit(env,user,'event.created','event',eventId,fields.title);return respond({ok:true,id:eventId},201)}catch(error){if(hasRequestKey)await env.DB.prepare("DELETE FROM event_creation_requests WHERE user_id=? AND request_key=? AND event_id IS NULL").bind(user.id,requestKey).run().catch(()=>{});throw error}}
async function deleteEvent(env,actor,eventId){const event=await env.DB.prepare('SELECT id,title,venue,city,starts_at,call_time,image_key,supervisor_id FROM events WHERE id=?').bind(eventId).first();if(!event)return respond({error:'Event not found.'},404);if(Number(event.supervisor_id)!==Number(actor.id)&&!await hasOwnerAccess(env,actor))return respond({error:'Only the lead supervisor or an Owner/Co-owner can permanently delete this event.'},403);const noticeBody=eventEmailBody('This event has been permanently removed by the event supervisor. Please do not travel to the venue unless you receive new instructions.',event);await emailConfirmedCrew(env,eventId,'Event removed: '+event.title,noticeBody);await pushConfirmedCrew(env,eventId,'Event removed: '+event.title,'This event has been removed. Please do not travel to the venue.','/');const messages=await env.DB.prepare('SELECT image_key FROM event_messages WHERE event_id=? AND image_key IS NOT NULL').bind(eventId).all();const keys=[event.image_key,...messages.results.map(message=>message.image_key)].filter(Boolean);if(env.DOCUMENTS)await Promise.all(keys.map(key=>env.DOCUMENTS.delete(key).catch(()=>{})));const incidentChanges=await incidentTablesReady(env)?[
  env.DB.prepare("INSERT INTO incident_updates (incident_id,user_id,kind,body) SELECT id,?,'note','Linked event removed.' FROM incidents WHERE event_id=?").bind(actor.id,eventId),
  env.DB.prepare("INSERT INTO audit_log (actor_user_id,action,target_type,target_id,detail) SELECT ?,'incident.event_unlinked','incident',id,'' FROM incidents WHERE event_id=?").bind(actor.id,eventId),
  env.DB.prepare('UPDATE incidents SET updated_at=CURRENT_TIMESTAMP WHERE event_id=?').bind(eventId)
]:[];
await env.DB.batch([...incidentChanges,env.DB.prepare('DELETE FROM event_message_reactions WHERE message_id IN (SELECT id FROM event_messages WHERE event_id=?)').bind(eventId),env.DB.prepare('DELETE FROM event_messages WHERE event_id=?').bind(eventId),env.DB.prepare('DELETE FROM event_chat_presence WHERE event_id=?').bind(eventId),env.DB.prepare('DELETE FROM event_reminders WHERE event_id=?').bind(eventId),env.DB.prepare('DELETE FROM supervisor_ratings WHERE event_id=?').bind(eventId),env.DB.prepare('DELETE FROM supervisor_feedback WHERE event_id=?').bind(eventId),env.DB.prepare('DELETE FROM peer_feedback WHERE event_id=?').bind(eventId),env.DB.prepare('DELETE FROM attendance WHERE event_id=?').bind(eventId),env.DB.prepare('DELETE FROM assignment_waitlist WHERE event_id=?').bind(eventId),env.DB.prepare('DELETE FROM shift_assignments WHERE event_id=?').bind(eventId),env.DB.prepare('DELETE FROM event_roles WHERE event_id=?').bind(eventId),env.DB.prepare('DELETE FROM event_creation_requests WHERE event_id=?').bind(eventId),env.DB.prepare('DELETE FROM events WHERE id=?').bind(eventId)]);await audit(env,actor,'event.deleted','event',null,'Permanently deleted event: '+event.title);return respond({ok:true})}
async function complete(env,actor,eventId){const event=await env.DB.prepare("SELECT id,title,venue,city,starts_at,call_time FROM events WHERE id=? AND status IN ('open','closed')").bind(eventId).first();if(!event)return respond({error:'Only open or closed events can be completed.'},400);await env.DB.prepare("UPDATE events SET status='completed' WHERE id=?").bind(eventId).run();await resolveOutstandingRequests(env,eventId,event,'the event has been completed');const body=eventEmailBody('The event is now complete. Please take a moment to submit your crew feedback and leadership rating in My shifts; your input helps improve future events.',event);await emailConfirmedCrew(env,eventId,'Feedback is open: '+event.title,body);await pushConfirmedCrew(env,eventId,'Feedback is open: '+event.title,'The event is complete. Share your feedback in My shifts.','/');await audit(env,actor,'event.completed','event',eventId,event.title);return respond({ok:true});}
async function eventAccess(env,user,eventId){const eventEnd=eventEndSql('e',await eventsHaveEndsAt(env)),event=await env.DB.prepare("SELECT e.id,e.title,e.venue,e.starts_at,"+eventEnd+" ends_at,e.status,e.city,e.map_location,e.call_time,e.event_notes,e.image_key,e.supervisor_id,e.checkin_lat,e.checkin_lng,e.checkin_radius_m,s.name supervisor_name,s.surname supervisor_surname,s.mobile supervisor_mobile FROM events e LEFT JOIN users s ON s.id=e.supervisor_id WHERE e.id=?").bind(eventId).first();if(!event)return null;const assignment=await env.DB.prepare("SELECT a.status,r.title role_title FROM shift_assignments a JOIN event_roles r ON r.id=a.role_id WHERE a.event_id=? AND a.user_id=?").bind(eventId,user.id).first();const confirmed=assignment?.status==='confirmed',supervisor=await canManageEvent(env,user,eventId),browseable=event.status==='open'&&new Date(event.starts_at).getTime()>Date.now();return {event,assignment,confirmed,supervisor,browseable,allowed:supervisor||confirmed||browseable}}
async function eventDetails(env,user,eventId){const access=await eventAccess(env,user,eventId);if(!access)return respond({error:'Event not found.'},404);if(!access.allowed)return respond({error:'This event is no longer available to view.'},403);const roles=await env.DB.prepare("SELECT r.id,r.title,r.tier,r.capacity,COUNT(a.id) assigned FROM event_roles r LEFT JOIN shift_assignments a ON a.role_id=r.id AND a.status='confirmed' WHERE r.event_id=? GROUP BY r.id ORDER BY r.tier DESC,r.title").bind(eventId).all();const privateBrief=access.supervisor||access.confirmed,checkinRequired=hasCheckinLocation(access.event),event={...access.event,supervisor_mobile:privateBrief?access.event.supervisor_mobile:null,event_notes:privateBrief?access.event.event_notes:'',call_time:privateBrief?access.event.call_time:null,checkin_required:checkinRequired,checkin_radius_m:access.supervisor&&checkinRequired?Number(access.event.checkin_radius_m):null,hasImage:Boolean(access.event.image_key),roles:roles.results,assignment:access.assignment};delete event.checkin_lat;delete event.checkin_lng;return respond({event})}
async function mediaObject(env,key){if(!env.DOCUMENTS)return null;return env.DOCUMENTS.get(key)}
async function eventImage(env,user,eventId){const access=await eventAccess(env,user,eventId);if(!access)return respond({error:'No event image.'},404);if(!access.allowed)return respond({error:'This event is no longer available to view.'},403);if(!access.event.image_key)return respond({error:'No event image.'},404);const object=await mediaObject(env,access.event.image_key);if(!object)return respond({error:'Image unavailable.'},404);return new Response(object.body,{headers:{'Content-Type':object.httpMetadata?.contentType||'image/jpeg','Cache-Control':'private, max-age=3600','X-Content-Type-Options':'nosniff'}})}
async function updateCheckinLocation(request,env,actor,eventId){const body=await request.json().catch(()=>({})),checkin=checkinLocationFields({enabled:true,latitude:body.latitude,longitude:body.longitude,radiusM:body.radiusM});if(checkin.error)return respond({error:checkin.error},400);const event=await env.DB.prepare('SELECT id,title FROM events WHERE id=?').bind(eventId).first();if(!event)return respond({error:'Event not found.'},404);await env.DB.prepare('UPDATE events SET checkin_lat=?,checkin_lng=?,checkin_radius_m=? WHERE id=?').bind(checkin.latitude,checkin.longitude,checkin.radius,eventId).run();await audit(env,actor,'event.checkin_location_set','event',eventId,'Location-verified self check-in radius '+checkin.radius+' m');return respond({ok:true,radiusM:checkin.radius})}
async function uploadEventImage(request,env,user,eventId){if(!env.DOCUMENTS)return respond({error:'Image storage is not connected yet.'},503);const form=await request.formData(),file=form.get('image');if(!(file instanceof File)||!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>5*1024*1024)return respond({error:'Upload a JPG, PNG or WebP image up to 5 MB.'},400);const event=await env.DB.prepare('SELECT image_key FROM events WHERE id=?').bind(eventId).first();if(!event)return respond({error:'Event not found.'},404);if(event.image_key)await env.DOCUMENTS.delete(event.image_key);const key='event-images/'+eventId+'/'+crypto.randomUUID();await env.DOCUMENTS.put(key,file.stream(),{httpMetadata:{contentType:file.type}});await env.DB.prepare('UPDATE events SET image_key=? WHERE id=?').bind(key,eventId).run();await audit(env,user,'event.image_uploaded','event',eventId,file.name);return respond({ok:true})}
async function uploadProfilePhoto(request,env,user){if(!env.DOCUMENTS)return respond({error:'Image storage is not connected yet.'},503);const form=await request.formData(),file=form.get('image');if(!(file instanceof File)||!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>3*1024*1024)return respond({error:'Upload a JPG, PNG or WebP image up to 3 MB.'},400);const current=await env.DB.prepare('SELECT photo_key FROM users WHERE id=?').bind(user.id).first();if(current?.photo_key)await env.DOCUMENTS.delete(current.photo_key);const key='profile-images/'+user.id+'/'+crypto.randomUUID();await env.DOCUMENTS.put(key,file.stream(),{httpMetadata:{contentType:file.type}});await env.DB.prepare('UPDATE users SET photo_key=? WHERE id=?').bind(key,user.id).run();return respond({ok:true})}
async function deleteProfilePhoto(env,user){if(!env.DOCUMENTS)return respond({error:'Image storage is not connected yet.'},503);const current=await env.DB.prepare('SELECT photo_key FROM users WHERE id=?').bind(user.id).first();if(current?.photo_key)await env.DOCUMENTS.delete(current.photo_key);await env.DB.prepare('UPDATE users SET photo_key=NULL WHERE id=?').bind(user.id).run();await audit(env,user,'profile.photo_deleted','user',user.id,'');return respond({ok:true})}
// Members without a photo now get a generated initial avatar (200 SVG) instead of a 404, so the
// page no longer needs inline onerror handlers, which the Content-Security-Policy blocks.
function initialAvatar(name){const letter=(Array.from(String(name||'?').trim())[0]||'?').toUpperCase().replace(/[<>&"'`]/g,'')||'?';const svg='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" fill="#1766da"/><text x="48" y="63" text-anchor="middle" font-family="Arial,Helvetica,sans-serif" font-size="44" font-weight="700" fill="#ffffff">'+letter+'</text></svg>';return new Response(svg,{headers:{'Content-Type':'image/svg+xml; charset=utf-8','Cache-Control':'private, max-age=300','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'"}})}
async function profilePhoto(env,viewer,userId){const row=await env.DB.prepare('SELECT photo_key,name FROM users WHERE id=?').bind(userId).first();if(!row)return respond({error:'No profile photo.'},404);if(!row.photo_key)return initialAvatar(row.name);const object=await mediaObject(env,row.photo_key);if(!object)return initialAvatar(row.name);return new Response(object.body,{headers:{'Content-Type':object.httpMetadata?.contentType||'image/jpeg','Cache-Control':'private, max-age=3600','X-Content-Type-Options':'nosniff'}})}
async function sendEventReminder(request,env,user,eventId){const body=await request.json().catch(()=>({})),event=await env.DB.prepare('SELECT id,title,venue,city,starts_at,call_time FROM events WHERE id=?').bind(eventId).first();if(!event)return respond({error:'Event not found.'},404);const reminderLock=await env.DB.prepare("INSERT INTO event_action_locks (event_id,action,created_at) VALUES (?,'crew_reminder',CURRENT_TIMESTAMP) ON CONFLICT(event_id,action) DO UPDATE SET created_at=CURRENT_TIMESTAMP WHERE datetime(event_action_locks.created_at)<=datetime('now','-60 seconds') RETURNING created_at").bind(eventId).first();if(!reminderLock)return respond({error:'A reminder was just sent. Please wait a minute before sending another.'},429);const detail=String(body.message||'Please review your event details and arrive prepared.').slice(0,500),message=eventEmailBody('Your event supervisor sent this reminder: '+detail,event);await emailConfirmedCrew(env,eventId,'Event reminder: '+event.title,message);await pushConfirmedCrew(env,eventId,'Event reminder: '+event.title,detail+(event.call_time?' Call time: '+new Date(event.call_time).toLocaleString('en-ZA',{timeZone:'Africa/Johannesburg'})+'.':''),'/');await audit(env,user,'event.reminder_sent','event',eventId,detail);return respond({ok:true})}
async function sendScheduledEventReminders(env){
  try{
    
    const now=Date.now(),sevenDay=eventDayKey(new Date(now+7*86400000).toISOString()),twoDay=eventDayKey(new Date(now+2*86400000).toISOString());
    const rows=await env.DB.prepare("SELECT e.id,e.title,e.venue,e.city,e.starts_at,e.call_time,COALESCE(NULLIF(e.call_time,''),e.starts_at) reminder_at,a.user_id,u.email FROM events e JOIN shift_assignments a ON a.event_id=e.id AND a.status='confirmed' JOIN users u ON u.id=a.user_id AND u.status='active' WHERE e.status NOT IN ('cancelled','completed')").all();
    for(const row of rows.results||[]){
      const reminderAt=new Date(row.reminder_at).getTime();
      if(Number.isNaN(reminderAt))continue;
      const date=eventDayKey(row.reminder_at),basis=row.call_time?'call time':'event start';
      let kind='',label='';
      if(date===sevenDay){kind='call_time_7d';label='one-week'}
      else if(date===twoDay){kind='call_time_2d';label='two-day'}
      else if(now>=reminderAt-2*60*60*1000&&now<reminderAt){kind='timing_2h';label='two-hours-before'}
      if(!kind)continue;
      const exists=await env.DB.prepare('SELECT 1 FROM event_reminders WHERE event_id=? AND user_id=? AND kind=?').bind(row.id,row.user_id,kind).first();
      if(exists)continue;
      const when=eventEmailDate(row.reminder_at),subject=(kind==='call_time_7d'?'One week to go: ':kind==='call_time_2d'?'Two days to go: ':'Two hours to go: ')+row.title;
      await email(env,row.user_id,subject,eventEmailBody('This is your '+label+' reminder. Your '+basis+' is '+when+'. Please review the event details and arrive prepared.',row),row.email);
      await push(env,row.user_id,subject,'Your '+basis+' is '+when+'. Open TroopCloud for the full event brief.','/',row.id);
      await env.DB.prepare('INSERT INTO event_reminders (event_id,user_id,kind) VALUES (?,?,?)').bind(row.id,row.user_id,kind).run();
    }
  }catch(error){console.error('Scheduled reminder failed',String(error))}
}
async function rating(request,env,user,eventId){const body=await request.json(),scores=['attendance','readiness','service'],staffUserId=Number(body.staffUserId),event=await env.DB.prepare('SELECT status,supervisor_id FROM events WHERE id=?').bind(eventId).first();if(!event||event.status!=='completed')return respond({error:'Supervisor assessments are available once the event is completed.'},400);if(!await isAssignedEventSupervisor(env,user,eventId))return respond({error:'Only assigned event supervisors can assess this crew.'},403);if(!Number.isInteger(staffUserId)||staffUserId===Number(user.id))return respond({error:'A supervisor cannot assess themselves.'},400);if(!scores.every(k=>Number(body[k])>=1&&Number(body[k])<=5))return respond({error:'Each score must be between 1 and 5.'},400);if(!await member(env,eventId,staffUserId))return respond({error:'That staff member did not work this event.'},400);const saved=await env.DB.prepare("INSERT INTO supervisor_ratings (event_id,supervisor_id,staff_user_id,attendance,readiness,service,note) VALUES (?,?,?,?,?,?,?) ON CONFLICT(event_id,staff_user_id) DO UPDATE SET attendance=excluded.attendance,readiness=excluded.readiness,service=excluded.service,note=excluded.note WHERE supervisor_ratings.supervisor_id=excluded.supervisor_id").bind(eventId,user.id,staffUserId,body.attendance,body.readiness,body.service,String(body.note||'').slice(0,1000)).run();if(!saved.meta.changes)return respond({error:'This crew member has already been assessed by another supervisor.'},409);await audit(env,user,'crew.rated','user',staffUserId,'Event '+eventId);return respond({ok:true});}
function eventDayKey(value){const date=new Date(value);if(Number.isNaN(date.getTime()))return '';const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Johannesburg',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(date);return parts.filter(part=>part.type!=='literal').map(part=>part.value).join('-')}
function eventEmailDate(value){const date=new Date(value);return Number.isNaN(date.getTime())?'To be confirmed':date.toLocaleString('en-ZA',{timeZone:'Africa/Johannesburg',weekday:'long',day:'numeric',month:'long',hour:'2-digit',minute:'2-digit'});}
function eventEmailBody(intro,event,roleTitle=''){const title=String(event?.event_title||event?.title||'Event to be confirmed'),venue=String(event?.venue||'Venue to be confirmed'),city=String(event?.city||'').trim(),starts=eventEmailDate(event?.starts_at||event?.startsAt),call=event?.call_time||event?.callTime?eventEmailDate(event.call_time||event.callTime):'To be confirmed',location=city?venue+', '+city:venue;const text=intro+'\n\nEvent details:\n• Event: '+title+'.'+(roleTitle?'\n• Role: '+roleTitle+'.':'')+'\n• Location: '+location+'.\n• Event start: '+starts+'.'+(event?.ends_at||event?.endsAt?'\n• Event end: '+eventEmailDate(event.ends_at||event.endsAt)+'.':'')+'\n• Staff call time: '+call+'.';return {text,eventId:Number(event?.event_id||(!event?.event_title&&event?.id)||0)};}
async function emailConfirmedCrew(env,eventId,subject,body,excludeUserId=null){const crew=await env.DB.prepare("SELECT DISTINCT u.id,u.name,u.email FROM shift_assignments a JOIN users u ON u.id=a.user_id WHERE a.event_id=? AND a.status='confirmed' AND u.status='active'").bind(eventId).all();return Promise.all((crew.results||[]).filter(member=>Number(member.id)!==Number(excludeUserId)).map(member=>email(env,member.id,subject,body,member.email,member.name)));}
function email(env,userId,subject,body,to,preferredName='',action=null){return defer(emailNow(env,userId,subject,body,to,preferredName,action))}
async function emailRecipientName(env,userId,to,preferredName=''){const supplied=String(preferredName||'').trim().replace(/[<>\n\r]/g,'').slice(0,60);if(supplied)return supplied;try{const row=userId?await env.DB.prepare('SELECT name FROM users WHERE id=?').bind(userId).first():await env.DB.prepare('SELECT name FROM users WHERE lower(email)=lower(?) LIMIT 1').bind(String(to||'')).first();const name=String(row?.name||'').trim().replace(/[<>\n\r]/g,'').slice(0,60);return name||'TroopCloud member'}catch{return 'TroopCloud member'}}
function emailPlainText(name,body,action=null){return 'Hello, '+name+',\n\n'+body+(action?.url?'\n\n'+action.label+': '+action.url:'')+'\n\nKind regards,\nThe TroopCloud team'}
function redactNotificationLog(value){return String(value??'').replace(/\b\d{6}\b/g,'[redacted]')}
function notificationLogBody(body,eventId,incidentId){
  const text=redactNotificationLog(body);
  if(Number.isSafeInteger(incidentId)&&incidentId>0)return JSON.stringify({incidentId,text});
  return Number.isSafeInteger(eventId)&&eventId>0?JSON.stringify({eventId,text}):text;
}
function emailReady(env){
  return Boolean((env.BREVO_API_KEY&&env.BREVO_FROM_EMAIL)||(env.RESEND_API_KEY&&env.RESEND_FROM));
}
async function emailNow(env,userId,subject,body,to,preferredName='',action=null,timeout=0){
  const text=typeof body==='string'?body:body.text;
  const enabled=Boolean(to&&emailReady(env));
  const log=await env.DB.prepare("INSERT INTO notification_log (user_id,channel,subject,body,status) VALUES (?,?,?,?,?)")
    .bind(userId,'email',redactNotificationLog(subject),notificationLogBody(text,body?.eventId,body?.incidentId),enabled?'sending':'queued').run();
  if(!enabled)return false;
  const accepted=await sendEmail(env,userId,subject,text,to,preferredName,action,timeout);
  try{
    await env.DB.prepare('UPDATE notification_log SET status=? WHERE id=?').bind(accepted?'sent':'failed',log.meta.last_row_id).run();
  }catch(error){console.error('Email delivery log update failed',String(error))}
  return accepted;
}
async function sendEmail(env,userId,subject,text,to,preferredName,action,timeout){
  if(!to||!emailReady(env))return false;
  const name=await emailRecipientName(env,userId,to,preferredName);
  const textContent=emailPlainText(name,text,action),htmlContent=emailDesign(subject,text,name,action);
  const brevo=Boolean(env.BREVO_API_KEY&&env.BREVO_FROM_EMAIL);
  const url=brevo?'https://api.brevo.com/v3/smtp/email':'https://api.resend.com/emails';
  const auth=brevo?{'api-key':env.BREVO_API_KEY}:{Authorization:'Bearer '+env.RESEND_API_KEY};
  const payload=brevo
    ? {sender:{email:env.BREVO_FROM_EMAIL,name:env.BREVO_FROM_NAME||'TroopCloud'},to:[{email:to}],subject,textContent,htmlContent}
    : {from:env.RESEND_FROM,to,subject,text:textContent,html:htmlContent};
  let accepted=false;
  try{
    const sent=await fetch(url,{method:'POST',headers:{...auth,'Content-Type':'application/json'},
      body:JSON.stringify(payload),signal:timeout?AbortSignal.timeout(timeout):undefined});
    accepted=sent.ok;
    if(!accepted)console.error('Email provider rejected notification',sent.status);
  }catch(error){console.error('Email delivery failed',String(error))}
  return accepted;
}
function emailDesign(subject,body,name,action=null){const safe=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));const tone=/confirmed|approved|active|welcome/i.test(subject)?'✓':/cancelled|not selected/i.test(subject)?'!':'•',label=/shift|event|call time|reminder/i.test(subject)?'EVENT UPDATE':/tier|access|supervisor/i.test(subject)?'ACCOUNT UPDATE':'TROOPCLOUD',copy=safe(body).replace(/\n\n/g,'</p><p style="margin:0 0 16px;font-size:16px;line-height:1.65;color:#52627e">').replace(/\n/g,'<br>'),button=action?.url?'<p style="margin:26px 0 0"><a href="'+safe(action.url)+'" style="display:inline-block;padding:14px 20px;border-radius:9px;background:#1766da;color:#fff;text-decoration:none;font-weight:700">'+safe(action.label||'Open TroopCloud')+'</a></p>':'';return '<!doctype html><html><body style="margin:0;padding:0;background:#f3f6fb;font-family:Arial,Helvetica,sans-serif;color:#102044"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f3f6fb"><tr><td align="center" style="padding:28px 12px"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background:#ffffff;border-radius:18px;overflow:hidden;box-shadow:0 8px 28px rgba(14,32,74,.10)"><tr><td style="padding:26px 34px;background:#071d49;color:#ffffff"><table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td style="font-size:25px;font-weight:700;letter-spacing:-.6px">troop<span style="color:#3c8cff">cloud</span></td><td align="right" style="font-size:11px;font-weight:700;letter-spacing:1.3px;color:#a9c9ff">'+label+'</td></tr></table></td></tr><tr><td style="padding:34px 34px 18px"><div style="width:34px;height:34px;line-height:34px;text-align:center;border-radius:50%;background:#e8f1ff;color:#1766da;font-size:20px;font-weight:700;margin-bottom:18px">'+tone+'</div><h1 style="margin:0 0 14px;font-size:25px;line-height:1.22;color:#102044;letter-spacing:-.5px">'+safe(subject)+'</h1><p style="margin:0 0 16px;font-size:16px;line-height:1.65;color:#52627e">Hello, '+safe(name)+',</p><p style="margin:0 0 16px;font-size:16px;line-height:1.65;color:#52627e">'+copy+'</p>'+button+'<p style="margin:24px 0 0;font-size:16px;line-height:1.65;color:#52627e">Kind regards,<br>The TroopCloud team</p></td></tr><tr><td style="padding:16px 34px 32px"><div style="height:1px;background:#e7ebf3;margin-bottom:18px"></div><p style="margin:0;font-size:12px;line-height:1.55;color:#7d899f">This is an automated TroopCloud notification. Sign in to your account for the latest staffing information.</p></td></tr><tr><td style="padding:16px 34px;background:#f8faff;font-size:12px;color:#7d899f">Better crews. Better events. &nbsp;·&nbsp; TroopCloud</td></tr></table></td></tr></table></body></html>'}
function clean(u){return{id:Number(u.id),name:u.name,surname:u.surname,email:u.email,mobile:u.mobile,role:u.role,status:u.status,tier:Number(u.tier)}}
function numberIn(path){const m=path.match(/\d+/);return m?Number(m[0]):0}
function lastNumber(path){const all=path.match(/\d+/g);return all?.length?Number(all[all.length-1]):0}
function cookie(request,key){const part=request.headers.get('Cookie')?.split(';').map(x=>x.trim()).find(x=>x.startsWith(key+'='));return part?.slice(key.length+1)}
function respond(data,status=200,headers={}){return new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...headers}})}
function base64(bytes){return btoa(String.fromCharCode(...new Uint8Array(bytes)))}

export class EventChatRoom {
  constructor(state,env){this.state=state;this.env=env}
  async fetch(request){
    const url=new URL(request.url);
    if(url.pathname==='/connect'){
      if(request.headers.get('Upgrade')!=='websocket')return new Response('Expected WebSocket',{status:426});
      const userId=Number(request.headers.get('X-Chat-User-ID'));
      if(!Number.isInteger(userId)||userId<1)return new Response('Invalid chat user',{status:400});
      const pair=new WebSocketPair(),client=pair[0],server=pair[1];
      this.state.acceptWebSocket(server,['user:'+userId]);
      return new Response(null,{status:101,webSocket:client});
    }
    if(url.pathname==='/connected'&&request.method==='POST'){
      const body=await request.json().catch(()=>({})),ids=[...new Set((Array.isArray(body.userIds)?body.userIds:[]).map(Number).filter(id=>Number.isInteger(id)&&id>0))].slice(0,100);
      const connected=ids.filter(id=>this.state.getWebSockets('user:'+id).length>0);
      return Response.json({connected});
    }
    if(url.pathname==='/revoke'&&request.method==='POST'){
      const body=await request.json().catch(()=>({})),userId=Number(body.userId),reason=String(body.reason||'Access revoked').slice(0,100);
      if(!Number.isInteger(userId)||userId<1)return new Response('Invalid chat user',{status:400});
      const sockets=this.state.getWebSockets('user:'+userId);
      for(const socket of sockets){try{socket.close(4003,reason)}catch{}}
      return Response.json({closed:sockets.length});
    }
    if(url.pathname==='/broadcast'&&request.method==='POST'){
      const payload=await request.text();
      for(const socket of this.state.getWebSockets()){try{socket.send(payload)}catch{}}
      return new Response('ok');
    }
    return new Response('Not found',{status:404});
  }
  webSocketClose(socket){try{socket.close(1000,'Closed')}catch{}}
  webSocketError(socket){try{socket.close(1011,'Error')}catch{}}
}
function bytes(value){return Uint8Array.from(atob(value),c=>c.charCodeAt(0))}
async function passwordHash(password,salt){const actualSalt=salt||base64(crypto.getRandomValues(new Uint8Array(16)));const key=await crypto.subtle.importKey('raw',encoder.encode(password),'PBKDF2',false,['deriveBits']);const bits=await crypto.subtle.deriveBits({name:'PBKDF2',salt:bytes(actualSalt),iterations:100000,hash:'SHA-256'},key,256);return{hash:base64(bits),salt:actualSalt}}
function timingSafeEqualText(a,b){if(a.length!==b.length)return false;let diff=0;for(let i=0;i<a.length;i++)diff|=a.charCodeAt(i)^b.charCodeAt(i);return diff===0}
async function passwordMatch(password,salt,hash){return timingSafeEqualText((await passwordHash(password,salt)).hash,String(hash))}

