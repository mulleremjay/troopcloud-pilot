import webpush from 'web-push';
import { AsyncLocalStorage } from 'node:async_hooks';

// TroopCloud Worker: staffing API, event chat Durable Object and scheduled jobs.
// Performance notes:
//  - schema setup runs once per isolate instead of on every request
//  - emails and push notifications are sent after the response is returned (see defer)
//  - push delivery is batched (see pushMany) instead of several queries per recipient

const encoder = new TextEncoder();
const requestContext = new AsyncLocalStorage();
const DUMMY_SALT = 'AAAAAAAAAAAAAAAAAAAAAA==';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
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
      if (url.pathname === '/api/setup') {
        const detail = error instanceof Error ? error.message : String(error);
        return respond({ error: 'Supervisor setup issue: ' + detail }, 500);
      }
      return respond({ error: 'Something went wrong. Please try again.' }, 500);
    }
  },
  async scheduled(controller,env,ctx) {
    ctx.waitUntil(Promise.all([expireSecureDocuments(env),sendScheduledEventReminders(env),purgeExpired(env)]));
  }
};

async function serveAsset(request, env) {
  const asset=await env.ASSETS.fetch(request),headers=new Headers(asset.headers);
  headers.set('X-Content-Type-Options','nosniff');
  headers.set('X-Frame-Options','DENY');
  headers.set('Referrer-Policy','strict-origin-when-cross-origin');
  headers.set('Permissions-Policy','camera=(), microphone=(), geolocation=(), payment=()');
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
  if (method === 'POST' && path === '/api/setup') return setup(request, env);
  const user = await me(request, env);
  if (!user) return respond({ error: 'Please sign in.' }, 401);
  if (method === 'GET' && path === '/api/me') return respond({ user });
  if (method === 'GET' && path === '/api/notifications') return recentNotifications(env, user);
  if (method === 'GET' && path === '/api/push/status') return pushStatus(env, user);
  if (method === 'POST' && path === '/api/push/subscribe') return subscribePush(request, env, user);
  if (method === 'POST' && path === '/api/push/unsubscribe') return unsubscribePush(request, env, user);
  if (method === 'GET' && path === '/api/profile') return profile(env, user);
  if (method === 'POST' && path === '/api/profile') return saveProfile(request, env, user);
  if (method === 'POST' && path === '/api/profile/photo') return uploadProfilePhoto(request,env,user);
  if (method === 'DELETE' && path === '/api/profile/photo') return deleteProfilePhoto(env,user);
  if (method === 'GET' && path === '/api/profile/photo') return profilePhoto(env,user,user.id);
  if (method === 'GET' && path === '/api/availability') return availability(env,user);
  if (method === 'POST' && path === '/api/availability') return saveAvailability(request,env,user);
  if (method === 'GET' && path === '/api/calendar') return calendar(env,user);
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
  if (method === 'GET' && /\/api\/events\/\d+\/messages$/.test(path)) return messages(env, user, eventId);
  if (method === 'POST' && /\/api\/events\/\d+\/check-in$/.test(path)) return staffCheckIn(env,user,eventId);
  if (method === 'POST' && /\/api\/events\/\d+\/messages$/.test(path)) return message(request, env, user, eventId, ctx);
  if (method === 'POST' && /\/api\/events\/\d+\/messages\/photo$/.test(path)) return messagePhoto(request,env,user,eventId,ctx);
  if (method === 'GET' && /\/api\/events\/\d+\/messages\/\d+\/photo$/.test(path)) return messagePhotoFile(env,user,eventId,lastNumber(path));
  if (method === 'POST' && /\/api\/events\/\d+\/messages\/\d+\/reaction$/.test(path)) return reactToMessage(request,env,user,eventId,lastNumber(path));
  if (method === 'GET' && /\/api\/events\/\d+\/members\/\d+\/photo$/.test(path)) return chatMemberPhoto(env,user,eventId,lastNumber(path));
  if (method === 'GET' && /\/api\/events\/\d+\/crew$/.test(path)) return crew(env, user, eventId);
  if (method === 'POST' && /\/api\/events\/\d+\/peer-feedback$/.test(path)) return peer(request, env, user, eventId);
  if (method === 'POST' && /\/api\/events\/\d+\/supervisor-feedback$/.test(path)) return supervisorFeedback(request,env,user,eventId);
  if (user.role === 'supervisor') {
    if (method === 'GET' && path === '/api/supervisor/accounts') return supervisorAccounts(env,user);
    if (method === 'POST' && /\/api\/supervisor\/accounts\/\d+\/promote$/.test(path)) return promoteSupervisor(env,user,numberIn(path));
    if (method === 'POST' && /\/api\/supervisor\/accounts\/\d+\/demote$/.test(path)) return demoteSupervisor(env,user,numberIn(path));
    if (method === 'POST' && path === '/api/supervisor/ownership/code') return createCoOwnerCode(request,env,user);
    if (method === 'POST' && path === '/api/supervisor/ownership/claim') return claimCoOwnerCode(request,env,user);
    if (method === 'POST' && path === '/api/supervisor/ownership/recovery-codes') return createRecoveryCodes(env,user);
    if (method === 'POST' && path === '/api/supervisor/ownership/recover') return recoverCoOwnerAccess(request,env,user);
    if (method === 'GET' && path === '/api/supervisor/email-status') return emailStatus(env);
    if (method === 'GET' && path === '/api/supervisor/operations') return operations(env,user);
    if (method === 'GET' && path === '/api/supervisor/reports') return reports(env,user);
    if (method === 'GET' && path === '/api/supervisor/audit') return auditTrail(env);
    if (method === 'GET' && path === '/api/supervisor/documents') return documents(env);
    if (method === 'GET' && /\/api\/supervisor\/documents\/\d+\/download$/.test(path)) return downloadDocument(env,user,numberIn(path));
    if (method === 'GET' && path === '/api/supervisor/pending') return pending(env);
    if (method === 'GET' && path === '/api/supervisor/staff') return staffDirectory(env);
    if (method === 'GET' && /\/api\/supervisor\/users\/\d+\/history$/.test(path)) return staffHistory(env,numberIn(path));
    if (method === 'POST' && /\/api\/supervisor\/users\/\d+\/approve$/.test(path)) return approve(env,user, numberIn(path));
    if (method === 'POST' && /\/api\/supervisor\/users\/\d+\/status$/.test(path)) return staffStatus(request, env,user, numberIn(path));
    if (method === 'DELETE' && /\/api\/supervisor\/users\/\d+$/.test(path)) return deleteStaff(env,user,numberIn(path));
    if (method === 'POST' && /\/api\/supervisor\/users\/\d+\/tier$/.test(path)) return staffTier(request, env,user, numberIn(path));
    if (method === 'POST' && /\/api\/supervisor\/assignments\/\d+\/approve$/.test(path)) return approveAssignment(env,user, numberIn(path));
    if (method === 'POST' && /\/api\/supervisor\/assignments\/\d+\/decline$/.test(path)) return declineAssignment(env,user, numberIn(path));
    if (method === 'POST' && /\/api\/supervisor\/assignments\/\d+\/standby$/.test(path)) return standbyAssignment(env,user,numberIn(path));
    if (method === 'POST' && path === '/api/supervisor/events') return createEvent(request, env, user);
    if (method === 'GET' && /\/api\/supervisor\/events\/\d+\/roster$/.test(path)) return roster(env, eventId);
    if (method === 'POST' && /\/api\/supervisor\/events\/\d+\/supervisor$/.test(path)) return assignSupervisor(env, user, eventId);
    if (method === 'POST' && /\/api\/supervisor\/events\/\d+\/update$/.test(path)) return updateEvent(request, env, eventId);
    if (method === 'POST' && /\/api\/supervisor\/events\/\d+\/image$/.test(path)) return uploadEventImage(request,env,user,eventId);
    if (method === 'POST' && /\/api\/supervisor\/events\/\d+\/remind$/.test(path)) return sendEventReminder(request,env,user,eventId);
    if (method === 'POST' && /\/api\/supervisor\/events\/\d+\/status$/.test(path)) return eventStatus(request, env, eventId);
    if (method === 'DELETE' && /\/api\/supervisor\/events\/\d+$/.test(path)) return deleteEvent(env,user,eventId);
    if (method === 'POST' && /\/api\/supervisor\/events\/\d+\/complete$/.test(path)) return complete(env, eventId);
    if (method === 'POST' && /\/api\/supervisor\/events\/\d+\/ratings$/.test(path)) return rating(request, env, user, eventId);
    if (method === 'POST' && /\/api\/supervisor\/events\/\d+\/attendance$/.test(path)) return recordAttendance(request,env,user,eventId);
  }
  return respond({ error: 'Not found.' }, 404);
}

// ---------- Input validation helpers ----------
// Text that the front end may render as HTML must never contain markup characters.
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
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
function eventFields(body) {
  const title = safeText(body.title, 150), venue = safeText(body.venue, 150), city = safeText(body.city || '', 100), map = safeText(body.mapLocation || '', 500), notes = safeText(body.notes || '', 2000), startsAt = String(body.startsAt || ''), callTime = String(body.callTime || '');
  if (!title || !venue) return { error: 'Event title, venue and date are required (no < or > characters).' };
  if (city === null || map === null || notes === null) return { error: 'Event details are too long or contain characters that are not allowed.' };
  if (Number.isNaN(new Date(startsAt).getTime())) return { error: 'Choose a valid event start date and time.' };
  if (callTime && Number.isNaN(new Date(callTime).getTime())) return { error: 'Choose a valid staff call time.' };
  return { title, venue, city, map, notes, startsAt, callTime };
}

// ---------- Rate limiting (D1 backed, fixed window) ----------
async function tooMany(env, request, bucket, max, windowSeconds, extra = '') {
  try {
    await ensureOperationsSchema(env);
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
async function loginAttemptsRemaining(env,emailAddress){try{const row=await env.DB.prepare('SELECT hits,window FROM rate_limits WHERE key=?').bind('login-email:'+(emailAddress||'unknown')).first(),currentWindow=Math.floor(Date.now()/1000/900),hits=row&&Number(row.window)===currentWindow?Number(row.hits):0;return Math.max(0,8-hits);}catch(error){console.error('Could not read remaining login attempts',String(error));return null;}}
async function loginTooManyResponse(env,request,emailAddress){try{const ip=request.headers.get('CF-Connecting-IP')||'unknown',now=Math.floor(Date.now()/1000),rows=await env.DB.prepare('SELECT key,hits,expires FROM rate_limits WHERE key IN (?,?)').bind('login-ip:'+ip,'login-email:'+(emailAddress||ip)).all(),locked=(rows.results||[]).filter(row=>Number(row.expires)>now&&((row.key==='login-ip:'+ip&&Number(row.hits)>20)||(row.key==='login-email:'+(emailAddress||ip)&&Number(row.hits)>8))),wait=Math.max(1,...locked.map(row=>Number(row.expires)-now)),minutes=Math.max(1,Math.ceil(wait/60));return respond({error:'Too many sign-in attempts. Try again in about '+minutes+' minute'+(minutes===1?'':'s')+'.'},429,{'Retry-After':String(wait)});}catch{return tooManyResponse();}}

// ---------- Background work ----------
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
async function recentNotifications(env,user){
  const rows=await env.DB.prepare("SELECT MAX(id) AS id,subject,body,MAX(created_at) AS created_at,MAX(status) AS status FROM notification_log WHERE user_id=? GROUP BY subject,body ORDER BY id DESC LIMIT 3").bind(user.id).all();
  return respond({notifications:rows.results||[]});
}

function pushReady(env){return Boolean(env.VAPID_PUBLIC_KEY&&env.VAPID_PRIVATE_KEY&&env.VAPID_SUBJECT)}
let pushSchemaReady=null;
function ensurePushSchema(env){
  if(!pushSchemaReady)pushSchemaReady=runPushSchema(env).catch(error=>{pushSchemaReady=null;throw error});
  return pushSchemaReady;
}
async function runPushSchema(env){
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS push_subscriptions (id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL,endpoint TEXT NOT NULL UNIQUE,p256dh TEXT NOT NULL,auth TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS push_preferences (user_id INTEGER PRIMARY KEY,enabled INTEGER NOT NULL DEFAULT 0,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user ON push_subscriptions(user_id)")
  ]);
}
async function pushStatus(env,user){
  await ensurePushSchema(env);
  const [subscribed,preference]=await Promise.all([env.DB.prepare('SELECT id FROM push_subscriptions WHERE user_id=? LIMIT 1').bind(user.id).first(),env.DB.prepare('SELECT enabled FROM push_preferences WHERE user_id=?').bind(user.id).first()]);
  return respond({configured:pushReady(env),publicKey:pushReady(env)?env.VAPID_PUBLIC_KEY:null,subscribed:Boolean(subscribed),preferenceEnabled:Boolean(preference?.enabled)});
}
async function subscribePush(request,env,user){
  if(!pushReady(env))return respond({error:'Push notifications are not configured yet.'},503);
  const sub=await request.json(),endpoint=String(sub?.endpoint||''),p256dh=String(sub?.keys?.p256dh||''),auth=String(sub?.keys?.auth||'');
  if(!/^https:\/\//.test(endpoint)||!p256dh||!auth)return respond({error:'This device did not provide a valid push subscription.'},400);
  await ensurePushSchema(env);
  await env.DB.prepare("INSERT INTO push_subscriptions (user_id,endpoint,p256dh,auth,updated_at) VALUES (?,?,?,?,CURRENT_TIMESTAMP) ON CONFLICT(endpoint) DO UPDATE SET user_id=excluded.user_id,p256dh=excluded.p256dh,auth=excluded.auth,updated_at=CURRENT_TIMESTAMP").bind(user.id,endpoint,p256dh,auth).run();
  await env.DB.prepare("INSERT INTO push_preferences (user_id,enabled,updated_at) VALUES (?,1,CURRENT_TIMESTAMP) ON CONFLICT(user_id) DO UPDATE SET enabled=1,updated_at=CURRENT_TIMESTAMP").bind(user.id).run();
  return respond({ok:true});
}
async function unsubscribePush(request,env,user){
  const body=await request.json().catch(()=>({}));
  await ensurePushSchema(env);
  if(body.endpoint)await env.DB.prepare('DELETE FROM push_subscriptions WHERE user_id=? AND endpoint=?').bind(user.id,String(body.endpoint)).run();
  else await env.DB.prepare('DELETE FROM push_subscriptions WHERE user_id=?').bind(user.id).run();
  await env.DB.prepare("INSERT INTO push_preferences (user_id,enabled,updated_at) VALUES (?,0,CURRENT_TIMESTAMP) ON CONFLICT(user_id) DO UPDATE SET enabled=0,updated_at=CURRENT_TIMESTAMP").bind(user.id).run();
  return respond({ok:true});
}
// One query to find every subscription, parallel delivery, one batch to log results.
async function pushMany(env,userIds,title,body,url='/'){
  const ids=[...new Set((userIds||[]).map(Number).filter(Boolean))];
  if(!pushReady(env)||!ids.length)return;
  try{
    await ensurePushSchema(env);
    const subs=[];
    for(let i=0;i<ids.length;i+=50){
      const chunk=ids.slice(i,i+50);
      const rows=await env.DB.prepare('SELECT id,user_id,endpoint,p256dh,auth FROM push_subscriptions WHERE user_id IN ('+chunk.map(()=>'?').join(',')+')').bind(...chunk).all();
      subs.push(...rows.results);
    }
    if(!subs.length)return;
    webpush.setVapidDetails(env.VAPID_SUBJECT,env.VAPID_PUBLIC_KEY,env.VAPID_PRIVATE_KEY);
    const payload=JSON.stringify({title,body,url,icon:'/icons/troopcloud-icon-192-v2.png'});
    const results=await Promise.all(subs.map(async sub=>{
      try{
        const delivered=await webpush.sendNotification({endpoint:sub.endpoint,keys:{p256dh:sub.p256dh,auth:sub.auth}},payload,{TTL:86400});
        return {sub,status:delivered.statusCode>=200&&delivered.statusCode<300?'sent':'failed',gone:false};
      }catch(error){
        const code=Number(error?.statusCode||0);
        console.error('Push notification failed',String(error));
        return {sub,status:'failed',gone:code===404||code===410};
      }
    }));
    const statements=results.map(r=>env.DB.prepare('INSERT INTO notification_log (user_id,channel,subject,body,status) VALUES (?,?,?,?,?)').bind(r.sub.user_id,'push',title,body,r.status));
    for(const r of results)if(r.gone)statements.push(env.DB.prepare('DELETE FROM push_subscriptions WHERE id=?').bind(r.sub.id));
    for(let i=0;i<statements.length;i+=50)await env.DB.batch(statements.slice(i,i+50));
  }catch(error){console.error('Push notification setup failed',String(error));}
}
function push(env,userId,title,body,url='/'){return userId?defer(pushMany(env,[userId],title,body,url)):Promise.resolve()}
async function pushSupervisors(env,title,body,url='/'){
  const supervisors=await env.DB.prepare("SELECT id FROM users WHERE role='supervisor' AND status='active'").all();
  return defer(pushMany(env,supervisors.results.map(u=>u.id),title,body,url));
}
async function pushConfirmedCrew(env,eventId,title,body,url='/',excludeUserId=null){
  const crew=await env.DB.prepare("SELECT DISTINCT user_id FROM shift_assignments WHERE event_id=? AND status='confirmed'").bind(eventId).all();
  return defer(pushMany(env,crew.results.filter(u=>u.user_id!==excludeUserId).map(u=>u.user_id),title,body,url));
}
async function pushEventChatAudience(env,eventId,title,body,url='/',excludeUserId=null){
  const [crew,event]=await Promise.all([
    env.DB.prepare("SELECT DISTINCT user_id FROM shift_assignments WHERE event_id=? AND status='confirmed'").bind(eventId).all(),
    env.DB.prepare('SELECT supervisor_id FROM events WHERE id=?').bind(eventId).first()
  ]);
  const recipients=new Set(crew.results.map(u=>Number(u.user_id)));
  if(event?.supervisor_id)recipients.add(Number(event.supervisor_id));
  if(excludeUserId)recipients.delete(Number(excludeUserId));
  return defer(pushMany(env,[...recipients],title,body,url));
}
async function pushEligibleStaff(env,eventId,title,body){
  const staff=await env.DB.prepare("SELECT DISTINCT u.id FROM users u WHERE u.role='staff' AND u.status='active' AND EXISTS (SELECT 1 FROM event_roles r WHERE r.event_id=? AND u.tier>=r.tier)").bind(eventId).all();
  return defer(pushMany(env,staff.results.map(u=>u.id),title,body,'/'));
}

// Schema setup now runs once per isolate (previously ~10 statements on almost every request).
// Move these into numbered D1 migrations when convenient.
let operationsSchemaReady=null;
function ensureOperationsSchema(env){
  if(!operationsSchemaReady)operationsSchemaReady=runOperationsSchema(env).catch(error=>{operationsSchemaReady=null;throw error});
  return operationsSchemaReady;
}
async function runOperationsSchema(env){
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS staff_availability (user_id INTEGER NOT NULL,day_of_week INTEGER NOT NULL,available INTEGER NOT NULL DEFAULT 1,note TEXT,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,PRIMARY KEY(user_id,day_of_week))"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS attendance (event_id INTEGER NOT NULL,user_id INTEGER NOT NULL,status TEXT NOT NULL,note TEXT,recorded_by INTEGER NOT NULL,recorded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,PRIMARY KEY(event_id,user_id))"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS assignment_waitlist (assignment_id INTEGER PRIMARY KEY,event_id INTEGER NOT NULL,role_id INTEGER NOT NULL,user_id INTEGER NOT NULL,added_by INTEGER NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS password_resets (id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL,token_hash TEXT NOT NULL UNIQUE,expires_at TEXT NOT NULL,used_at TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS owner_access (user_id INTEGER PRIMARY KEY,role TEXT NOT NULL DEFAULT 'co_owner',granted_by INTEGER NOT NULL,granted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS owner_access_codes (id INTEGER PRIMARY KEY AUTOINCREMENT,candidate_user_id INTEGER NOT NULL,code_hash TEXT NOT NULL,created_by INTEGER NOT NULL,expires_at TEXT NOT NULL,used_at TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS emergency_recovery_codes (id INTEGER PRIMARY KEY AUTOINCREMENT,code_hash TEXT NOT NULL UNIQUE,created_by INTEGER NOT NULL,used_by INTEGER,used_at TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS audit_log (id INTEGER PRIMARY KEY AUTOINCREMENT,actor_user_id INTEGER,action TEXT NOT NULL,target_type TEXT,target_id INTEGER,detail TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS staff_documents (id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL,kind TEXT NOT NULL,object_key TEXT NOT NULL UNIQUE,original_name TEXT NOT NULL,content_type TEXT NOT NULL,size_bytes INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'stored',uploaded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,downloaded_at TEXT,downloaded_by INTEGER,deleted_at TEXT)")
    ,env.DB.prepare("CREATE TABLE IF NOT EXISTS registration_otps (email TEXT PRIMARY KEY,code_hash TEXT NOT NULL,expires_at TEXT NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,verified_at TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)")
    ,env.DB.prepare("CREATE TABLE IF NOT EXISTS supervisor_feedback (event_id INTEGER NOT NULL,from_user_id INTEGER NOT NULL,supervisor_user_id INTEGER NOT NULL,rating INTEGER NOT NULL CHECK(rating BETWEEN 1 AND 5),note TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,PRIMARY KEY(event_id,from_user_id))")
    ,env.DB.prepare("CREATE TABLE IF NOT EXISTS event_chat_presence (event_id INTEGER NOT NULL,user_id INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'available',break_until TEXT,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,PRIMARY KEY(event_id,user_id))")
    ,env.DB.prepare("CREATE TABLE IF NOT EXISTS supervisor_ratings (event_id INTEGER NOT NULL,supervisor_id INTEGER NOT NULL,staff_user_id INTEGER NOT NULL,attendance INTEGER NOT NULL CHECK(attendance BETWEEN 1 AND 5),readiness INTEGER NOT NULL CHECK(readiness BETWEEN 1 AND 5),service INTEGER NOT NULL CHECK(service BETWEEN 1 AND 5),note TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,PRIMARY KEY(event_id,staff_user_id))")
    ,env.DB.prepare("CREATE TABLE IF NOT EXISTS peer_feedback (event_id INTEGER NOT NULL,from_user_id INTEGER NOT NULL,to_user_id INTEGER NOT NULL,kind TEXT NOT NULL CHECK(kind IN ('trooper','needs_support')),created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,PRIMARY KEY(event_id,from_user_id,to_user_id))")
    ,env.DB.prepare("CREATE TABLE IF NOT EXISTS event_message_reactions (message_id INTEGER NOT NULL,user_id INTEGER NOT NULL,emoji TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,PRIMARY KEY(message_id,user_id,emoji))")
    ,env.DB.prepare("CREATE TABLE IF NOT EXISTS rate_limits (key TEXT PRIMARY KEY,window INTEGER NOT NULL,hits INTEGER NOT NULL,expires INTEGER NOT NULL)")
    ,env.DB.prepare("CREATE TABLE IF NOT EXISTS event_creation_requests (user_id INTEGER NOT NULL,request_key TEXT NOT NULL,event_id INTEGER,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,PRIMARY KEY(user_id,request_key))")
    ,env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_event_messages_event_created ON event_messages(event_id,created_at)")
    ,env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_chat_presence_event ON event_chat_presence(event_id,user_id)")
  ]);
  for(const statement of ["ALTER TABLE events ADD COLUMN city TEXT","ALTER TABLE events ADD COLUMN map_location TEXT","ALTER TABLE events ADD COLUMN call_time TEXT","ALTER TABLE events ADD COLUMN event_notes TEXT","ALTER TABLE events ADD COLUMN image_key TEXT","ALTER TABLE users ADD COLUMN photo_key TEXT","ALTER TABLE event_messages ADD COLUMN image_key TEXT","ALTER TABLE event_messages ADD COLUMN image_content_type TEXT","ALTER TABLE staff_documents ADD COLUMN download_claimed_at TEXT"]){try{await env.DB.prepare(statement).run()}catch{}}
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS event_reminders (event_id INTEGER NOT NULL,user_id INTEGER NOT NULL,kind TEXT NOT NULL,sent_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,PRIMARY KEY(event_id,user_id,kind))").run();
}
async function purgeExpired(env){
  try{
    await ensureOperationsSchema(env);
    await env.DB.batch([
      env.DB.prepare("DELETE FROM sessions WHERE datetime(expires_at)<=datetime('now') OR length(token)<>44"),
      env.DB.prepare("DELETE FROM registration_otps WHERE datetime(expires_at)<=datetime('now')"),
      env.DB.prepare("DELETE FROM password_resets WHERE datetime(expires_at)<=datetime('now') OR used_at IS NOT NULL"),
      env.DB.prepare("DELETE FROM owner_access_codes WHERE datetime(expires_at)<=datetime('now') OR used_at IS NOT NULL"),
      env.DB.prepare("DELETE FROM rate_limits WHERE expires<?").bind(Math.floor(Date.now()/1000)),
      env.DB.prepare("DELETE FROM event_creation_requests WHERE datetime(created_at)<datetime('now','-1 day')")
    ]);
  }catch(error){console.error('Expired data cleanup failed',String(error))}
}
async function audit(env,actor,action,targetType='',targetId=null,detail=''){try{await ensureOperationsSchema(env);await env.DB.prepare("INSERT INTO audit_log (actor_user_id,action,target_type,target_id,detail) VALUES (?,?,?,?,?)").bind(actor?.id||null,action,targetType,targetId,detail.slice(0,1000)).run()}catch(error){console.error('Audit write failed',String(error))}}
async function isOwner(env,user){const owner=await env.DB.prepare("SELECT id FROM users WHERE role='supervisor' ORDER BY id LIMIT 1").first();return Boolean(owner&&Number(owner.id)===Number(user.id))}
async function hasOwnerAccess(env,user){if(await isOwner(env,user))return true;await ensureOperationsSchema(env);return Boolean(await env.DB.prepare("SELECT 1 FROM owner_access WHERE user_id=? AND role='co_owner'").bind(user.id).first())}
async function supervisorAccounts(env,user){await ensureOperationsSchema(env);const [owner,co,supervisors,staff]=await Promise.all([isOwner(env,user),hasOwnerAccess(env,user),env.DB.prepare("SELECT u.id,u.name,u.surname,u.email,u.status,u.created_at,CASE WHEN o.role='co_owner' THEN 'co_owner' ELSE 'supervisor' END access_role FROM users u LEFT JOIN owner_access o ON o.user_id=u.id WHERE u.role='supervisor' ORDER BY u.id").all(),env.DB.prepare("SELECT id,name,surname,email,tier FROM users WHERE role='staff' AND status='active' ORDER BY name,surname").all()]);const first=await env.DB.prepare("SELECT id FROM users WHERE role='supervisor' ORDER BY id LIMIT 1").first();return respond({ownerId:Number(first.id),isOwner:owner,canManage:co,supervisors:supervisors.results,staff:staff.results})}
async function promoteSupervisor(env,actor,id){if(!await hasOwnerAccess(env,actor))return respond({error:'Owner or Co-owner access is required.'},403);const staff=await env.DB.prepare("SELECT id,name,email FROM users WHERE id=? AND role='staff' AND status='active'").bind(id).first();if(!staff)return respond({error:'Choose an active staff account to promote.'},404);await env.DB.prepare("UPDATE users SET role='supervisor' WHERE id=?").bind(id).run();await email(env,id,'You are now a TroopCloud supervisor','Your account now has Supervisor Level access. Sign in to manage events and staff.',staff.email);await push(env,id,'Supervisor Level access granted','You can now manage events and staff in TroopCloud.','/');await audit(env,actor,'supervisor.promoted','user',id,staff.email);return respond({ok:true})}
async function demoteSupervisor(env,actor,id){if(!await hasOwnerAccess(env,actor))return respond({error:'Owner or Co-owner access is required.'},403);const owner=await isOwner(env,{id});if(owner)return respond({error:'The Owner account cannot be demoted.'},400);const supervisor=await env.DB.prepare("SELECT id,email FROM users WHERE id=? AND role='supervisor'").bind(id).first();if(!supervisor)return respond({error:'Supervisor account not found.'},404);await env.DB.batch([env.DB.prepare("UPDATE users SET role='staff',tier=3 WHERE id=?").bind(id),env.DB.prepare("DELETE FROM owner_access WHERE user_id=?").bind(id)]);await email(env,id,'Your TroopCloud access changed','Your Supervisor Level access has been removed. Your account is now a Tier 3 staff account.',supervisor.email);await audit(env,actor,'supervisor.demoted','user',id,supervisor.email);return respond({ok:true})}
async function createCoOwnerCode(request,env,actor){if(!await isOwner(env,actor))return respond({error:'Only the Owner can create a Co-owner access code.'},403);const body=await request.json(),candidateId=Number(body.supervisorId),candidate=await env.DB.prepare("SELECT id,email FROM users WHERE id=? AND role='supervisor' AND status='active'").bind(candidateId).first();if(!candidate||candidateId===actor.id)return respond({error:'Choose another active supervisor.'},400);await ensureOperationsSchema(env);const code=String(crypto.getRandomValues(new Uint32Array(1))[0]%100000).padStart(5,'0'),hash=await tokenHash(code),expires=new Date(Date.now()+10*60*1000).toISOString();await env.DB.prepare("DELETE FROM owner_access_codes WHERE candidate_user_id=? OR datetime(expires_at) < datetime('now')").bind(candidateId).run();await env.DB.prepare("INSERT INTO owner_access_codes (candidate_user_id,code_hash,created_by,expires_at) VALUES (?,?,?,?)").bind(candidateId,hash,actor.id,expires).run();await audit(env,actor,'co_owner.code_created','user',candidateId,'10 minute code created');return respond({code,expiresAt:expires})}
async function claimCoOwnerCode(request,env,user){if(await tooMany(env,request,'coowner-claim',5,600,String(user.id)))return tooManyResponse();const body=await request.json(),code=String(body.code||'').replace(/\D/g,'');if(!/^\d{5}$/.test(code))return respond({error:'Enter the 5-digit access code.'},400);await ensureOperationsSchema(env);const record=await env.DB.prepare("SELECT * FROM owner_access_codes WHERE candidate_user_id=? AND code_hash=? AND used_at IS NULL AND datetime(expires_at) > datetime('now') ORDER BY id DESC LIMIT 1").bind(user.id,await tokenHash(code)).first();if(!record)return respond({error:'This access code is invalid or has expired.'},400);await env.DB.batch([env.DB.prepare("UPDATE owner_access_codes SET used_at=CURRENT_TIMESTAMP WHERE id=?").bind(record.id),env.DB.prepare("INSERT INTO owner_access (user_id,role,granted_by) VALUES (?,'co_owner',?) ON CONFLICT(user_id) DO UPDATE SET role='co_owner',granted_by=excluded.granted_by,granted_at=CURRENT_TIMESTAMP").bind(user.id,record.created_by)]);await audit(env,user,'co_owner.access_claimed','user',user.id,'');return respond({ok:true})}
function recoveryCode(){const chars='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';const values=crypto.getRandomValues(new Uint8Array(12));return [...values].map(v=>chars[v%chars.length]).join('')}
async function createRecoveryCodes(env,actor){if(!await isOwner(env,actor))return respond({error:'Only the Owner can generate emergency recovery codes.'},403);await ensureOperationsSchema(env);const codes=Array.from({length:6},recoveryCode),hashes=await Promise.all(codes.map(tokenHash));await env.DB.prepare("DELETE FROM emergency_recovery_codes WHERE used_at IS NULL").run();await env.DB.batch(hashes.map(hash=>env.DB.prepare("INSERT INTO emergency_recovery_codes (code_hash,created_by) VALUES (?,?)").bind(hash,actor.id)));await audit(env,actor,'co_owner.recovery_codes_generated','owner',actor.id,'Six emergency codes generated');return respond({codes})}
async function recoverCoOwnerAccess(request,env,user){if(await tooMany(env,request,'coowner-recover',5,600,String(user.id)))return tooManyResponse();const body=await request.json(),code=String(body.code||'').trim().toUpperCase();if(code.length<10)return respond({error:'Enter a valid emergency recovery code.'},400);await ensureOperationsSchema(env);const record=await env.DB.prepare("SELECT * FROM emergency_recovery_codes WHERE code_hash=? AND used_at IS NULL").bind(await tokenHash(code)).first();if(!record)return respond({error:'This recovery code is invalid or has already been used.'},400);await env.DB.batch([env.DB.prepare("UPDATE emergency_recovery_codes SET used_at=CURRENT_TIMESTAMP,used_by=? WHERE id=?").bind(user.id,record.id),env.DB.prepare("INSERT INTO owner_access (user_id,role,granted_by) VALUES (?,'co_owner',?) ON CONFLICT(user_id) DO UPDATE SET role='co_owner',granted_by=excluded.granted_by,granted_at=CURRENT_TIMESTAMP").bind(user.id,record.created_by)]);await audit(env,user,'co_owner.recovery_code_claimed','user',user.id,'');return respond({ok:true})}
async function availability(env,user){await ensureOperationsSchema(env);const rows=await env.DB.prepare("SELECT day_of_week,available,note FROM staff_availability WHERE user_id=? ORDER BY day_of_week").bind(user.id).all();return respond({availability:rows.results})}
async function saveAvailability(request,env,user){const body=await request.json(),days=Array.isArray(body.days)?body.days:[];if(days.some(d=>!Number.isInteger(Number(d.day))||Number(d.day)<0||Number(d.day)>6))return respond({error:'Availability contains an invalid day.'},400);await ensureOperationsSchema(env);await env.DB.batch(days.map(d=>env.DB.prepare("INSERT INTO staff_availability (user_id,day_of_week,available,note,updated_at) VALUES (?,?,?,?,CURRENT_TIMESTAMP) ON CONFLICT(user_id,day_of_week) DO UPDATE SET available=excluded.available,note=excluded.note,updated_at=CURRENT_TIMESTAMP").bind(user.id,Number(d.day),d.available?1:0,String(d.note||'').slice(0,200))));await audit(env,user,'availability.updated','user',user.id,'Weekly availability updated');return respond({ok:true})}
async function calendar(env,user){
  await ensureOperationsSchema(env);
  const rows=await env.DB.prepare(`SELECT e.id,e.title,e.venue,e.city,e.map_location,e.call_time,e.starts_at,e.status,a.status assignment_status,r.title role_title,t.status attendance_status,0 is_supervisor,NULL crew_checked_in,NULL crew_confirmed FROM shift_assignments a JOIN events e ON e.id=a.event_id JOIN event_roles r ON r.id=a.role_id LEFT JOIN attendance t ON t.event_id=a.event_id AND t.user_id=a.user_id WHERE a.user_id=? AND a.status IN ('requested','confirmed')
    UNION ALL
    SELECT e.id,e.title,e.venue,e.city,e.map_location,e.call_time,e.starts_at,e.status,'confirmed','Event supervisor',NULL,1,(SELECT COUNT(*) FROM attendance t WHERE t.event_id=e.id AND t.status IN ('checked_in','late')),(SELECT COUNT(*) FROM shift_assignments a WHERE a.event_id=e.id AND a.status='confirmed') FROM events e WHERE e.supervisor_id=? AND NOT EXISTS (SELECT 1 FROM shift_assignments a WHERE a.event_id=e.id AND a.user_id=? AND a.status IN ('requested','confirmed'))
    ORDER BY starts_at`).bind(user.id,user.id,user.id).all();
  return respond({shifts:rows.results});
}
async function myDocuments(env,user){await ensureOperationsSchema(env);const rows=await env.DB.prepare("SELECT id,kind,original_name,status,uploaded_at,downloaded_at,deleted_at FROM staff_documents WHERE user_id=? ORDER BY id DESC").bind(user.id).all();return respond({configured:Boolean(env.DOCUMENTS),documents:rows.results})}
async function uploadBankConfirmation(request,env,user){if(!env.DOCUMENTS)return respond({error:'Secure document storage is not connected yet.'},503);await ensureOperationsSchema(env);const form=await request.formData(),file=form.get('file');if(!(file instanceof File))return respond({error:'Choose a bank confirmation file.'},400);if(file.size>8*1024*1024)return respond({error:'File must be 8 MB or smaller.'},400);const allowed=['application/pdf','image/jpeg','image/png'];if(!allowed.includes(file.type))return respond({error:'Upload a PDF, JPG or PNG bank confirmation.'},400);const key='bank-confirmations/'+user.id+'/'+crypto.randomUUID();await env.DOCUMENTS.put(key,file.stream(),{httpMetadata:{contentType:file.type,contentDisposition:'attachment; filename="'+safeFileName(file.name)+'"'}});await env.DB.prepare("UPDATE staff_documents SET status='superseded' WHERE user_id=? AND kind='bank_confirmation' AND status='stored'").bind(user.id).run();await env.DB.prepare("INSERT INTO staff_documents (user_id,kind,object_key,original_name,content_type,size_bytes) VALUES (?,?,?,?,?,?)").bind(user.id,'bank_confirmation',key,safeFileName(file.name),file.type,file.size).run();await audit(env,user,'document.uploaded','user',user.id,'Bank confirmation uploaded');return respond({ok:true})}
async function documents(env){await ensureOperationsSchema(env);const rows=await env.DB.prepare("SELECT d.id,d.kind,d.original_name,d.size_bytes,d.status,d.uploaded_at,u.name,u.surname,u.email FROM staff_documents d JOIN users u ON u.id=d.user_id WHERE d.status='stored' ORDER BY d.uploaded_at DESC").all();return respond({configured:Boolean(env.DOCUMENTS),documents:rows.results})}
// The file is read fully into memory (8 MB maximum) before the stored original is deleted, so a
// failed read can no longer destroy the only copy of a payroll document.
async function downloadDocument(env,user,id){if(!env.DOCUMENTS)return respond({error:'Secure document storage is not connected yet.'},503);await ensureOperationsSchema(env);const doc=await env.DB.prepare("UPDATE staff_documents SET status='downloading',download_claimed_at=CURRENT_TIMESTAMP,downloaded_by=? WHERE id=? AND status='stored' RETURNING *").bind(user.id,id).first();if(!doc)return respond({error:'Document is unavailable or is already being downloaded.'},404);try{const object=await env.DOCUMENTS.get(doc.object_key);if(!object){await env.DB.prepare("UPDATE staff_documents SET status='missing_deleted',deleted_at=CURRENT_TIMESTAMP WHERE id=?").bind(id).run();return respond({error:'Document no longer exists.'},404)}const data=await object.arrayBuffer();await env.DB.prepare("UPDATE staff_documents SET status='downloaded_deleted',downloaded_at=CURRENT_TIMESTAMP,deleted_at=CURRENT_TIMESTAMP WHERE id=? AND status='downloading'").bind(id).run();await env.DOCUMENTS.delete(doc.object_key);await audit(env,user,'document.downloaded_and_deleted','document',id,doc.original_name);return new Response(data,{headers:{'Content-Type':doc.content_type,'Content-Disposition':'attachment; filename="'+safeFileName(doc.original_name)+'"','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}})}catch(error){await env.DB.prepare("UPDATE staff_documents SET status='stored',download_claimed_at=NULL,downloaded_by=NULL WHERE id=? AND status='downloading'").bind(id).run().catch(()=>{});throw error}}
async function expireSecureDocuments(env){if(!env.DOCUMENTS)return;try{await ensureOperationsSchema(env);await env.DB.prepare("UPDATE staff_documents SET status='stored',download_claimed_at=NULL,downloaded_by=NULL WHERE status='downloading' AND datetime(download_claimed_at)<datetime('now','-15 minutes')").run();const stale=await env.DB.prepare("SELECT id,object_key FROM staff_documents WHERE status='stored' AND uploaded_at < datetime('now','-30 days')").all(),deleted=await env.DB.prepare("SELECT object_key FROM staff_documents WHERE status='downloaded_deleted'").all();await Promise.all([...stale.results.map(async doc=>{await env.DOCUMENTS.delete(doc.object_key);await env.DB.prepare("UPDATE staff_documents SET status='expired_deleted',deleted_at=CURRENT_TIMESTAMP WHERE id=?").bind(doc.id).run();await audit(env,null,'document.expired_deleted','document',doc.id,'30 day retention reached')}),...deleted.results.map(doc=>env.DOCUMENTS.delete(doc.object_key).catch(()=>{}))])}catch(error){console.error('Secure document cleanup failed',String(error))}}
function safeFileName(value){return String(value||'document').replace(/[^a-zA-Z0-9._ -]/g,'_').slice(0,120)}
async function requestPasswordReset(request,env){const body=await request.json(),emailAddress=normalEmail(body.email);if(!emailAddress)return respond({error:'Enter your email address.'},400);if(await tooMany(env,request,'reset-ip',8,900)||await tooMany(env,request,'reset-email',3,900,emailAddress))return tooManyResponse();await ensureOperationsSchema(env);const user=await env.DB.prepare("SELECT id,email FROM users WHERE email=? AND status='active'").bind(emailAddress).first();if(user){const token=crypto.randomUUID()+crypto.randomUUID(),hash=await tokenHash(token),expires=new Date(Date.now()+30*60*1000).toISOString();await env.DB.prepare("DELETE FROM password_resets WHERE user_id=? OR datetime(expires_at) < datetime('now')").bind(user.id).run();await env.DB.prepare("INSERT INTO password_resets (user_id,token_hash,expires_at) VALUES (?,?,?)").bind(user.id,hash,expires).run();const link=new URL('/?reset='+encodeURIComponent(token),new URL(request.url).origin).toString();await passwordResetEmail(env,user.id,user.email,link);await audit(env,null,'password_reset.requested','user',user.id,'')};return respond({ok:true,message:'If that account exists, a password-reset email has been sent.'})}
async function confirmPasswordReset(request,env){const body=await request.json(),token=String(body.token||''),password=String(body.password||'');if(await tooMany(env,request,'reset-confirm',10,900))return tooManyResponse();if(!token||password.length<10||password.length>200)return respond({error:'Use a valid reset link and a password of 10 to 200 characters.'},400);await ensureOperationsSchema(env);const row=await env.DB.prepare("SELECT password_resets.*,users.email user_email FROM password_resets JOIN users ON users.id=password_resets.user_id WHERE token_hash=? AND used_at IS NULL AND datetime(expires_at) > datetime('now')").bind(await tokenHash(token)).first();if(!row)return respond({error:'This reset link is invalid or has expired.'},400);const pass=await passwordHash(password);await env.DB.batch([env.DB.prepare("UPDATE users SET password_hash=?,password_salt=? WHERE id=?").bind(pass.hash,pass.salt,row.user_id),env.DB.prepare("UPDATE password_resets SET used_at=CURRENT_TIMESTAMP WHERE id=?").bind(row.id),env.DB.prepare("DELETE FROM sessions WHERE user_id=?").bind(row.user_id),env.DB.prepare('DELETE FROM rate_limits WHERE key=?').bind('login-email:'+row.user_email)]);await audit(env,{id:row.user_id},'password_reset.completed','user',row.user_id,'');return respond({ok:true})}
async function tokenHash(value){const digest=await crypto.subtle.digest('SHA-256',encoder.encode(value));return base64(digest)}
function passwordResetEmail(env,userId,to,link){return defer(passwordResetEmailNow(env,userId,to,link))}
async function passwordResetEmailNow(env,userId,to,link){const subject='Reset your TroopCloud password',body='Use the button below within 30 minutes to choose a new password.',enabled=Boolean(to&&env.BREVO_API_KEY&&env.BREVO_FROM_EMAIL);const log=await env.DB.prepare("INSERT INTO notification_log (user_id,channel,subject,body,status) VALUES (?,?,?,?,?)").bind(userId,'email',subject,body,enabled?'sending':'queued').run();if(!enabled)return;const safe=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));const html='<!doctype html><html><body style="margin:0;background:#f3f6fb;font-family:Arial,sans-serif;color:#102044"><table role="presentation" width="100%"><tr><td align="center" style="padding:28px 12px"><table role="presentation" width="100%" style="max-width:600px;background:#fff;border-radius:18px;overflow:hidden"><tr><td style="padding:26px 34px;background:#071d49;color:#fff;font-size:25px;font-weight:700">troop<span style="color:#3c8cff">cloud</span></td></tr><tr><td style="padding:34px"><h1 style="margin:0 0 14px;font-size:25px">Reset your password</h1><p style="color:#52627e;line-height:1.6">'+safe(body)+'</p><p style="margin:28px 0"><a href="'+safe(link)+'" style="display:inline-block;padding:14px 20px;border-radius:9px;background:#1766da;color:#fff;text-decoration:none;font-weight:700">Reset password</a></p><p style="font-size:12px;color:#7d899f;line-height:1.5">This link expires in 30 minutes and can only be used once. If you did not request it, you can safely ignore this email.</p></td></tr></table></td></tr></table></body></html>';const sent=await fetch('https://api.brevo.com/v3/smtp/email',{method:'POST',headers:{'api-key':env.BREVO_API_KEY,'Content-Type':'application/json'},body:JSON.stringify({sender:{email:env.BREVO_FROM_EMAIL,name:env.BREVO_FROM_NAME||'TroopCloud'},to:[{email:to}],subject,textContent:body+' '+link,htmlContent:html})});await env.DB.prepare('UPDATE notification_log SET status=? WHERE id=?').bind(sent.ok?'sent':'failed',log.meta.last_row_id).run();if(!sent.ok)console.error('Brevo rejected password reset',await sent.text())}

async function registrationOtp(request,env){const body=await request.json(),address=normalEmail(body.email);if(!address)return respond({error:'Enter a valid email address.'},400);if(await tooMany(env,request,'otp-ip',8,900)||await tooMany(env,request,'otp-email',3,900,address))return tooManyResponse();await ensureOperationsSchema(env);const existing=await env.DB.prepare('SELECT id FROM users WHERE email=?').bind(address).first();if(existing)return respond({error:'This email address is already registered. Ask a supervisor to remove the old account if it should be replaced.'},409);const code=String(crypto.getRandomValues(new Uint32Array(1))[0]%1000000).padStart(6,'0'),expires=new Date(Date.now()+10*60*1000).toISOString();await env.DB.prepare("INSERT INTO registration_otps (email,code_hash,expires_at,attempts,verified_at) VALUES (?,?,?,?,NULL) ON CONFLICT(email) DO UPDATE SET code_hash=excluded.code_hash,expires_at=excluded.expires_at,attempts=0,verified_at=NULL,created_at=CURRENT_TIMESTAMP").bind(address,await tokenHash(code),expires,0).run();await email(env,null,'Your TroopCloud verification code','Your verification code is '+code+'. It expires in 10 minutes. Do not share this code.',address);return respond({ok:true,message:'A 6-digit verification code was sent to your email.'})}
async function register(request, env) {
  const body = await request.json(), fields = ['name','surname','mobile','email','password','otp'];
  if (!fields.every(k => typeof body[k] === 'string' && body[k].trim())) return respond({ error: 'Complete every field.' }, 400);
  if (await tooMany(env, request, 'register', 10, 900)) return tooManyResponse();
  if (body.password.length < 10 || body.password.length > 200) return respond({ error: 'Use a password between 10 and 200 characters.' }, 400);
  const person = personFields(body);
  if (person.error) return respond({ error: person.error }, 400);
  await ensureOperationsSchema(env);const emailAddress=person.email,otp=String(body.otp).replace(/\D/g,'');if(!/^\d{6}$/.test(otp))return respond({error:'Enter the 6-digit email verification code.'},400);const verification=await env.DB.prepare("SELECT * FROM registration_otps WHERE email=? AND datetime(expires_at) > datetime('now') AND attempts<5").bind(emailAddress).first();if(!verification||verification.code_hash!==await tokenHash(otp)){if(verification)await env.DB.prepare('UPDATE registration_otps SET attempts=attempts+1 WHERE email=?').bind(emailAddress).run();return respond({error:'That verification code is invalid or has expired. Request a new code.'},400)}
  const pass = await passwordHash(body.password);
  try {
    const created=await env.DB.prepare('INSERT INTO users (name,surname,mobile,email,password_hash,password_salt) VALUES (?,?,?,?,?,?)').bind(person.name,person.surname,person.mobile,emailAddress,pass.hash,pass.salt).run();await env.DB.prepare('DELETE FROM registration_otps WHERE email=?').bind(emailAddress).run();
    await env.DB.prepare('DELETE FROM rate_limits WHERE key=?').bind('login-email:'+emailAddress).run();
    await email(env, null, 'New TroopCloud registration', person.name + ' ' + person.surname + ' is waiting for approval.', env.SUPERVISOR_EMAIL);
    await email(env, created.meta.last_row_id, 'TroopCloud registration received', 'Thanks for verifying your email. A supervisor will review your profile before you can select event shifts.', emailAddress);
    await pushSupervisors(env,'New staff registration',person.name+' '+person.surname+' is waiting for approval.','/');
    return respond({ ok:true, message:'Registration received. A supervisor will approve your account.' }, 201);
  } catch { return respond({ error:'This email address is already registered.' },409); }
}

async function setup(request, env) {
  const body = await request.json();
  if (await tooMany(env, request, 'setup', 5, 900)) return tooManyResponse();
  const count = await env.DB.prepare("SELECT COUNT(*) AS total FROM users WHERE role='supervisor'").first();
  if (count.total || !env.BOOTSTRAP_KEY || body.bootstrapKey !== env.BOOTSTRAP_KEY) return respond({ error:'Setup is unavailable.' },403);
  const fields = ['name','surname','mobile','email','password'];
  if (!fields.every(k => typeof body[k] === 'string' && body[k].trim())) return respond({ error:'Complete every field.' },400);
  if (body.password.length < 10 || body.password.length > 200) return respond({ error: 'Use a password between 10 and 200 characters.' }, 400);
  const person = personFields(body);
  if (person.error) return respond({ error: person.error }, 400);
  const pass = await passwordHash(body.password);
  await env.DB.prepare("INSERT INTO users (name,surname,mobile,email,password_hash,password_salt,role,status,tier) VALUES (?,?,?,?,?,?, 'supervisor','active',3)").bind(person.name,person.surname,person.mobile,person.email,pass.hash,pass.salt).run();
  return respond({ ok:true, message:'Supervisor account created. You can now sign in.' },201);
}

async function login(request, env) {
  const body = await request.json(), emailAddress = String(body.email || '').trim().toLowerCase().slice(0, 254), password = String(body.password || '');
  const limited=await tooMany(env, request, 'login-ip', 20, 300)||await tooMany(env, request, 'login-email', 8, 900, emailAddress);if(limited)return loginTooManyResponse(env,request,emailAddress);const attemptsRemaining=await loginAttemptsRemaining(env,emailAddress);
  if (password.length > 200) return respond({ error:'Incorrect email or password.' },401);
  const user = await env.DB.prepare('SELECT * FROM users WHERE email=?').bind(emailAddress).first();
  // Unknown emails still pay the hashing cost so response time does not reveal which accounts exist.
  const matches = user ? await passwordMatch(password, user.password_salt, user.password_hash) : (await passwordHash(password, DUMMY_SALT), false);
  if (!matches) return respond({ error:'Incorrect email or password.'+(attemptsRemaining===null?'':' '+attemptsRemaining+' '+(attemptsRemaining===1?'attempt':'attempts')+' remaining before a 15-minute lock.') },401);
  if (user.status === 'pending') return respond({ error:'Your registration is awaiting supervisor approval.' },403);
  if (user.status !== 'active') return respond({ error:'This account is unavailable.' },403);
  try{
    const previous=await me(request,env);
    if(previous){
      await ensurePushSchema(env);
      const endpoint=String(body.pushEndpoint||'');
      if(endpoint)await env.DB.prepare('DELETE FROM push_subscriptions WHERE user_id=? AND endpoint=?').bind(previous.id,endpoint).run();
      else await env.DB.prepare('DELETE FROM push_subscriptions WHERE user_id=?').bind(previous.id).run();
      const oldToken=cookie(request,'tc_session');
      if(oldToken)await env.DB.prepare('DELETE FROM sessions WHERE token=?').bind(await tokenHash(oldToken)).run();
    }
  }catch(error){console.error('Previous session cleanup failed',String(error));}
  // Only a hash of the session token is stored, so a database leak cannot be replayed as logins.
  const token = crypto.randomUUID() + crypto.randomUUID(), expires = new Date(Date.now()+1209600000).toISOString();
  await env.DB.prepare('INSERT INTO sessions (token,user_id,expires_at) VALUES (?,?,?)').bind(await tokenHash(token),user.id,expires).run();
  try{await env.DB.prepare('DELETE FROM rate_limits WHERE key=?').bind('login-email:'+emailAddress).run();}catch(error){console.error('Could not clear login attempts',String(error));}
  return respond({ user:clean(user) },200,{ 'Set-Cookie':'tc_session='+token+'; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=1209600' });
}
async function logout(request,env) {
  const user=await me(request,env),token=cookie(request,'tc_session'),body=await request.json().catch(()=>({}));
  if(user){
    await ensurePushSchema(env);
    const endpoint=String(body.pushEndpoint||'');
    // Newer clients send this device's endpoint so signing out here keeps notifications on other devices.
    if(endpoint)await env.DB.prepare('DELETE FROM push_subscriptions WHERE user_id=? AND endpoint=?').bind(user.id,endpoint).run();
    else await env.DB.prepare('DELETE FROM push_subscriptions WHERE user_id=?').bind(user.id).run();
  }
  if(token) await env.DB.prepare('DELETE FROM sessions WHERE token=?').bind(await tokenHash(token)).run();
  return respond({ok:true},200,{ 'Set-Cookie':'tc_session=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0' });
}
async function me(request,env) { const token=cookie(request,'tc_session'); if(!token)return null; const user=await env.DB.prepare("SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND datetime(s.expires_at) > datetime('now') AND u.status='active'").bind(await tokenHash(token)).first(); return user?clean(user):null; }

async function events(env,user) {
  await ensureOperationsSchema(env);const result=await env.DB.prepare("SELECT e.id,e.title,e.venue,e.starts_at,e.status,e.city,e.map_location,e.call_time,e.event_notes,e.image_key,e.supervisor_id,r.id role_id,r.title role_title,r.tier,r.capacity,(SELECT COUNT(*) FROM shift_assignments a WHERE a.role_id=r.id AND a.status='confirmed') assigned,(SELECT status FROM shift_assignments a WHERE a.event_id=e.id AND a.user_id=? LIMIT 1) my_status FROM events e JOIN event_roles r ON r.event_id=e.id WHERE (e.status IN ('open','closed') OR ?='supervisor') ORDER BY e.starts_at,r.tier DESC").bind(user.id,user.role).all();
  const grouped=new Map();
  for(const row of result.results){if(!grouped.has(row.id))grouped.set(row.id,{id:row.id,title:row.title,venue:row.venue,startsAt:row.starts_at,status:row.status,city:row.city,mapLocation:row.map_location,callTime:row.call_time,notes:row.event_notes,hasImage:Boolean(row.image_key),supervisorId:row.supervisor_id,myStatus:row.my_status,roles:[]});grouped.get(row.id).roles.push({id:row.role_id,title:row.role_title,tier:row.tier,capacity:row.capacity,assigned:row.assigned});}
  return respond({events:[...grouped.values()]});
}
async function shifts(env,user) {
  await ensureOperationsSchema(env);
  const result=await env.DB.prepare(`SELECT e.id event_id,e.title,e.venue,e.starts_at,e.status,a.status assignment_status,a.cancel_reason,r.title role_title,r.tier,t.status attendance_status,0 is_supervisor,NULL crew_checked_in,NULL crew_confirmed,e.supervisor_id,
      (SELECT COUNT(*) FROM shift_assignments c WHERE c.event_id=e.id AND c.status='confirmed' AND c.user_id<>a.user_id) crew_peer_total,
      CASE WHEN EXISTS(SELECT 1 FROM shift_assignments c WHERE c.event_id=e.id AND c.status='confirmed' AND c.user_id<>a.user_id) AND NOT EXISTS(SELECT 1 FROM shift_assignments c WHERE c.event_id=e.id AND c.status='confirmed' AND c.user_id<>a.user_id AND NOT EXISTS(SELECT 1 FROM peer_feedback p WHERE p.event_id=e.id AND p.from_user_id=a.user_id AND p.to_user_id=c.user_id)) THEN 1 ELSE 0 END crew_rating_complete,
      CASE WHEN EXISTS(SELECT 1 FROM supervisor_feedback sf WHERE sf.event_id=e.id AND sf.from_user_id=a.user_id) THEN 1 ELSE 0 END supervisor_rating_complete
    FROM shift_assignments a JOIN events e ON e.id=a.event_id JOIN event_roles r ON r.id=a.role_id LEFT JOIN attendance t ON t.event_id=a.event_id AND t.user_id=a.user_id WHERE a.user_id=?
    UNION ALL
    SELECT e.id,e.title,e.venue,e.starts_at,e.status,'confirmed',NULL,'Event supervisor',NULL,NULL,1,(SELECT COUNT(*) FROM attendance t WHERE t.event_id=e.id AND t.status IN ('checked_in','late')),(SELECT COUNT(*) FROM shift_assignments a WHERE a.event_id=e.id AND a.status='confirmed'),e.supervisor_id,0,0,0
    FROM events e WHERE e.supervisor_id=? AND NOT EXISTS (SELECT 1 FROM shift_assignments a WHERE a.event_id=e.id AND a.user_id=? AND a.status IN ('requested','confirmed'))
    ORDER BY starts_at`).bind(user.id,user.id,user.id).all();
  return respond({shifts:result.results});
}
async function profile(env,user) {
  await ensureOperationsSchema(env);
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
  const name=strictText(body.name||user.name,60),surname=strictText(body.surname||user.surname,60),mobile=phoneText(body.mobile||user.mobile),region=strictText(body.region,60),emergencyName=strictText(body.emergencyName,80),emergencyPhone=phoneText(body.emergencyPhone),experience=safeText(body.experience||'',1200);
  if(!name||!surname||!mobile||!region||!emergencyName||!emergencyPhone||!body.termsAccepted)return respond({error:'Complete the required fields (phone numbers may only contain digits, spaces, + and -) and accept the staffing policy.'},400);
  if(experience===null)return respond({error:'Event experience is too long or contains characters that are not allowed.'},400);
  await env.DB.prepare("UPDATE users SET name=?,surname=?,mobile=?,region=?,has_transport=?,emergency_name=?,emergency_phone=?,event_experience=?,profile_completed=1,terms_accepted_at=COALESCE(terms_accepted_at,CURRENT_TIMESTAMP) WHERE id=?").bind(name,surname,mobile,region,body.hasTransport?1:0,emergencyName,emergencyPhone,experience,user.id).run();
  return respond({ok:true});
}
async function join(request,env,user,eventId) {
  if(user.role==='supervisor')return respond({error:'Supervisor accounts manage staffing and cannot request staff roles. Assign yourself as the event supervisor from the roster.'},403);
  const body=await request.json(), role=await env.DB.prepare("SELECT r.*,e.title event_title FROM event_roles r JOIN events e ON e.id=r.event_id WHERE r.id=? AND r.event_id=? AND e.status='open'").bind(body.roleId,eventId).first();
  if(!role)return respond({error:'This role is unavailable.'},400); if(user.tier<role.tier)return respond({error:'This role requires Tier '+role.tier+'.'},403);
  const count=await env.DB.prepare("SELECT COUNT(*) AS total FROM shift_assignments WHERE role_id=? AND status='confirmed'").bind(role.id).first(); if(count.total>=role.capacity)return respond({error:'That role has filled.'},409);
  try { await env.DB.prepare("INSERT INTO shift_assignments (event_id,role_id,user_id,status) VALUES (?,?,?,'requested')").bind(eventId,role.id,user.id).run(); } catch { return respond({error:'You already have an application for this event.'},409); }
  await email(env,user.id,'Shift request received: '+role.event_title,'Your request for '+role.title+' is awaiting supervisor approval.',user.email); await email(env,null,'New shift request: '+role.event_title,user.name+' '+user.surname+' requested '+role.title+' (Tier '+user.tier+').',env.SUPERVISOR_EMAIL); await pushSupervisors(env,'New shift request: '+role.event_title,user.name+' '+user.surname+' requested '+role.title+'.','/'); return respond({ok:true});
}
async function cancel(request,env,user,eventId) {
  const body=await request.json().catch(()=>({})), assignment=await env.DB.prepare("SELECT a.id,e.title,e.status event_status,e.starts_at,r.title role_title FROM shift_assignments a JOIN events e ON e.id=a.event_id JOIN event_roles r ON r.id=a.role_id WHERE a.event_id=? AND a.user_id=? AND a.status IN ('requested','confirmed')").bind(eventId,user.id).first();
  if(!assignment)return respond({error:'No active shift found.'},404);
  // A shift cannot be cancelled once the event has started or finished; that would hide no-shows from attendance reports.
  const started=!Number.isNaN(new Date(assignment.starts_at).getTime())&&new Date(assignment.starts_at).getTime()<=Date.now();
  if(['completed','cancelled'].includes(assignment.event_status)||started)return respond({error:'This event has already started. Please contact your supervisor to change your shift.'},409);
  const reason=String(body.reason||'').slice(0,500); await env.DB.prepare("UPDATE shift_assignments SET status='cancelled',cancel_reason=? WHERE id=?").bind(reason,assignment.id).run(); await email(env,null,'Shift cancelled: '+assignment.title,user.name+' '+user.surname+' cancelled '+assignment.role_title+'. Reason: '+(reason||'Not provided'),env.SUPERVISOR_EMAIL); await pushSupervisors(env,'Shift cancelled: '+assignment.title,user.name+' cancelled '+assignment.role_title+'.','/'); return respond({ok:true});
}
async function member(env,eventId,userId){return env.DB.prepare("SELECT 1 FROM shift_assignments WHERE event_id=? AND user_id=? AND status='confirmed'").bind(eventId,userId).first();}
async function chatMember(env,eventId,user){return user.role==='supervisor'||Boolean(await member(env,eventId,user.id))}
async function reactionsForMessage(env,messageId,viewerId){const rows=await env.DB.prepare("SELECT emoji,COUNT(*) total,MAX(CASE WHEN user_id=? THEN 1 ELSE 0 END) mine FROM event_message_reactions WHERE message_id=? GROUP BY emoji ORDER BY total DESC,emoji").bind(viewerId,messageId).all();return rows.results}
// Only the latest 150 messages are returned (oldest first) so opening or polling a busy chat stays fast.
async function messages(env,user,eventId){await ensureOperationsSchema(env);if(!await chatMember(env,eventId,user))return respond({error:'Join this event to view its group.'},403);const [result,presence,reactionRows]=await Promise.all([env.DB.prepare("SELECT * FROM (SELECT m.id,m.body,m.created_at,m.image_key,u.id user_id,u.name,u.surname FROM event_messages m JOIN users u ON u.id=m.user_id WHERE m.event_id=? ORDER BY m.id DESC LIMIT 150) ORDER BY id").bind(eventId).all(),env.DB.prepare("SELECT u.id user_id,u.name,u.surname,COALESCE(p.status,'available') status,p.break_until FROM users u LEFT JOIN event_chat_presence p ON p.event_id=? AND p.user_id=u.id WHERE u.id IN (SELECT user_id FROM shift_assignments WHERE event_id=? AND status='confirmed' UNION SELECT supervisor_id FROM events WHERE id=? AND supervisor_id IS NOT NULL) ORDER BY u.name").bind(eventId,eventId,eventId).all(),env.DB.prepare("SELECT r.message_id,r.emoji,COUNT(*) total,MAX(CASE WHEN r.user_id=? THEN 1 ELSE 0 END) mine FROM event_message_reactions r WHERE r.message_id IN (SELECT id FROM event_messages WHERE event_id=? ORDER BY id DESC LIMIT 150) GROUP BY r.message_id,r.emoji ORDER BY r.message_id,r.emoji").bind(user.id,eventId).all()]);const reactions=new Map();for(const row of reactionRows.results){const set=reactions.get(row.message_id)||[];set.push({emoji:row.emoji,total:row.total,mine:Boolean(row.mine)});reactions.set(row.message_id,set)}return respond({messages:result.results.map(row=>({...row,hasImage:Boolean(row.image_key),reactions:reactions.get(row.id)||[]})),presence:presence.results});}
async function setChatStatus(request,env,user,eventId){await ensureOperationsSchema(env);if(!await chatMember(env,eventId,user))return respond({error:'Join this event to update your crew status.'},403);const body=await request.json().catch(()=>({})),status=String(body.status||''),minutes=Number(body.minutes||0);if(!['available','break'].includes(status))return respond({error:'Choose Available or On break.'},400);if(status==='break'&&![15,30,45,60].includes(minutes))return respond({error:'Choose a break duration.'},400);const breakUntil=status==='break'?new Date(Date.now()+minutes*60000).toISOString():null;await env.DB.prepare("INSERT INTO event_chat_presence (event_id,user_id,status,break_until,updated_at) VALUES (?,?,?,?,CURRENT_TIMESTAMP) ON CONFLICT(event_id,user_id) DO UPDATE SET status=excluded.status,break_until=excluded.break_until,updated_at=CURRENT_TIMESTAMP").bind(eventId,user.id,status,breakUntil).run();const presence={user_id:user.id,name:user.name,surname:user.surname,status,break_until:breakUntil};await publishChat(env,eventId,{type:'presence',presence});const event=await env.DB.prepare('SELECT title FROM events WHERE id=?').bind(eventId).first(),detail=status==='break'?user.name+' is now on a '+minutes+' min break.':user.name+' is now available.';await pushEventChatAudience(env,eventId,'Crew status: '+(event?.title||'TroopCloud'),detail,'/',user.id);return respond({ok:true,presence});}
async function publishChat(env,eventId,payload){if(!env.EVENT_CHAT)return;try{const stub=env.EVENT_CHAT.get(env.EVENT_CHAT.idFromName('event-'+eventId));await stub.fetch('https://chat/broadcast',{method:'POST',body:JSON.stringify(payload)})}catch(error){console.error('Chat broadcast failed',String(error))}}
function background(ctx,promise){if(ctx?.waitUntil)ctx.waitUntil(promise);else promise.catch(error=>console.error('Background work failed',String(error)))}
async function message(request,env,user,eventId,ctx){if(!await chatMember(env,eventId,user))return respond({error:'Join this event to post.'},403);const body=await request.json(), text=String(body.body||'').trim();if(!text)return respond({error:'Write a message first.'},400);await ensureOperationsSchema(env);const created=await env.DB.prepare("INSERT INTO event_messages (event_id,user_id,body) VALUES (?,?,?)").bind(eventId,user.id,text.slice(0,1000)).run();const payload={type:'message',message:{id:created.meta.last_row_id,body:text.slice(0,1000),created_at:new Date().toISOString(),user_id:user.id,name:user.name,surname:user.surname,hasImage:false}};await publishChat(env,eventId,payload);background(ctx,(async()=>{const event=await env.DB.prepare('SELECT title FROM events WHERE id=?').bind(eventId).first();await pushEventChatAudience(env,eventId,'New crew message: '+(event?.title||'TroopCloud'),user.name+': '+text.slice(0,110),'/',user.id)})());return respond({ok:true,message:payload.message});}
async function messagePhoto(request,env,user,eventId,ctx){if(!env.DOCUMENTS)return respond({error:'Photo storage is not connected yet.'},503);if(!await chatMember(env,eventId,user))return respond({error:'Join this event to share event-day photos.'},403);await ensureOperationsSchema(env);const form=await request.formData(),file=form.get('photo'),caption=String(form.get('caption')||'').trim();if(!(file instanceof File)||!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>5*1024*1024)return respond({error:'Use a JPG, PNG or WebP photo up to 5 MB.'},400);const event=await env.DB.prepare('SELECT title FROM events WHERE id=?').bind(eventId).first();if(!event)return respond({error:'Event not found.'},404);const key='event-chat/'+eventId+'/'+crypto.randomUUID();await env.DOCUMENTS.put(key,file.stream(),{httpMetadata:{contentType:file.type}});const created=await env.DB.prepare('INSERT INTO event_messages (event_id,user_id,body,image_key,image_content_type) VALUES (?,?,?,?,?)').bind(eventId,user.id,caption.slice(0,1000),key,file.type).run();const payload={type:'message',message:{id:created.meta.last_row_id,body:caption.slice(0,1000),created_at:new Date().toISOString(),user_id:user.id,name:user.name,surname:user.surname,hasImage:true}};await publishChat(env,eventId,payload);background(ctx,pushEventChatAudience(env,eventId,'New event-day photo: '+event.title,user.name+' shared a photo in the event group.','/',user.id));return respond({ok:true,message:payload.message})}
async function messagePhotoFile(env,user,eventId,messageId){if(!env.DOCUMENTS||!await chatMember(env,eventId,user))return respond({error:'Photo unavailable.'},403);await ensureOperationsSchema(env);const message=await env.DB.prepare('SELECT image_key,image_content_type FROM event_messages WHERE id=? AND event_id=?').bind(messageId,eventId).first();if(!message?.image_key)return respond({error:'Photo unavailable.'},404);const object=await env.DOCUMENTS.get(message.image_key);if(!object)return respond({error:'Photo unavailable.'},404);return new Response(object.body,{headers:{'Content-Type':message.image_content_type||'image/jpeg','Cache-Control':'private, max-age=3600','X-Content-Type-Options':'nosniff'}})}
async function chatMemberPhoto(env,user,eventId,userId){if(!await chatMember(env,eventId,user))return respond({error:'Photo unavailable.'},403);const allowed=await env.DB.prepare("SELECT 1 FROM shift_assignments WHERE event_id=? AND user_id=? AND status='confirmed' UNION SELECT 1 FROM events WHERE id=? AND supervisor_id=?").bind(eventId,userId,eventId,userId).first();if(!allowed)return respond({error:'Photo unavailable.'},404);return profilePhoto(env,user,userId)}
async function reactToMessage(request,env,user,eventId,messageId){await ensureOperationsSchema(env);if(!await chatMember(env,eventId,user))return respond({error:'Join this event to react.'},403);const emoji=String((await request.json().catch(()=>({}))).emoji||''),allowed=['👍','❤️','😂','😮','😢','🙏'];if(!allowed.includes(emoji))return respond({error:'Choose a valid reaction.'},400);const message=await env.DB.prepare('SELECT id FROM event_messages WHERE id=? AND event_id=?').bind(messageId,eventId).first();if(!message)return respond({error:'Message not found.'},404);const existing=await env.DB.prepare('SELECT 1 FROM event_message_reactions WHERE message_id=? AND user_id=? AND emoji=?').bind(messageId,user.id,emoji).first();if(existing)await env.DB.prepare('DELETE FROM event_message_reactions WHERE message_id=? AND user_id=? AND emoji=?').bind(messageId,user.id,emoji).run();else{await env.DB.prepare('DELETE FROM event_message_reactions WHERE message_id=? AND user_id=?').bind(messageId,user.id).run();await env.DB.prepare('INSERT INTO event_message_reactions (message_id,user_id,emoji) VALUES (?,?,?)').bind(messageId,user.id,emoji).run()}const reactions=await reactionsForMessage(env,messageId,user.id);await publishChat(env,eventId,{type:'reaction',messageId,reactions});return respond({ok:true,messageId,reactions})}
async function connectEventChat(request,env,user,eventId){if(!await chatMember(env,eventId,user))return respond({error:'Join this event to enter its group chat.'},403);if(request.headers.get('Upgrade')!=='websocket')return respond({error:'WebSocket upgrade required.'},426);const origin=request.headers.get('Origin');if(origin&&origin!==new URL(request.url).origin)return respond({error:'Cross-site connections are not allowed.'},403);if(!env.EVENT_CHAT)return respond({error:'Live chat is not configured yet.'},503);const stub=env.EVENT_CHAT.get(env.EVENT_CHAT.idFromName('event-'+eventId));return stub.fetch('https://chat/connect',{headers:{Upgrade:'websocket'}})}
async function crew(env,user,eventId){if(!await member(env,eventId,user.id)&&user.role!=='supervisor')return respond({error:'Join this event to view its crew.'},403);const result=await env.DB.prepare("SELECT u.id,u.name,u.surname,u.tier,r.title role_title FROM shift_assignments a JOIN users u ON u.id=a.user_id JOIN event_roles r ON r.id=a.role_id WHERE a.event_id=? AND a.status='confirmed'").bind(eventId).all();return respond({crew:result.results});}
async function peer(request,env,user,eventId){const body=await request.json(),event=await env.DB.prepare("SELECT status FROM events WHERE id=?").bind(eventId).first();if(!event||event.status!=='completed')return respond({error:'Peer feedback opens when an event is completed.'},400);if(!await member(env,eventId,user.id)||!await member(env,eventId,body.toUserId))return respond({error:'Feedback is limited to crew who worked this event.'},403);if(Number(body.toUserId)===user.id||!['trooper','needs_support'].includes(body.kind))return respond({error:'Choose a valid co-worker and feedback type.'},400);await env.DB.prepare("INSERT OR REPLACE INTO peer_feedback (event_id,from_user_id,to_user_id,kind) VALUES (?,?,?,?)").bind(eventId,user.id,body.toUserId,body.kind).run();return respond({ok:true});}
async function supervisorFeedback(request,env,user,eventId){await ensureOperationsSchema(env);const body=await request.json(),rating=Number(body.rating),note=String(body.note||'').trim();const event=await env.DB.prepare('SELECT status,supervisor_id FROM events WHERE id=?').bind(eventId).first();if(!event||event.status!=='completed')return respond({error:'Supervisor feedback opens once the event is completed.'},400);if(!event.supervisor_id)return respond({error:'No event supervisor was assigned for this event.'},400);if(Number(event.supervisor_id)===Number(user.id))return respond({error:'You cannot rate yourself as the event supervisor.'},403);const eligible=user.role==='supervisor'||Boolean(await member(env,eventId,user.id));if(!eligible||!Number.isInteger(rating)||rating<1||rating>5)return respond({error:'Choose a rating from 1 to 5.'},400);await env.DB.prepare('INSERT OR REPLACE INTO supervisor_feedback (event_id,from_user_id,supervisor_user_id,rating,note) VALUES (?,?,?,?,?)').bind(eventId,user.id,event.supervisor_id,rating,note.slice(0,1000)).run();return respond({ok:true})}
async function pending(env){const result=await env.DB.prepare("SELECT id,name,surname,mobile,email,created_at FROM users WHERE status='pending' ORDER BY created_at").all();return respond({users:result.results});}
async function approve(env,actor,id){const user=await env.DB.prepare("SELECT * FROM users WHERE id=? AND status='pending'").bind(id).first();if(!user)return respond({error:'Staff member not found.'},404);await env.DB.prepare("UPDATE users SET status='active' WHERE id=?").bind(id).run();await email(env,user.id,'Your TroopCloud account is approved','You can now sign in and select available event roles.',user.email);await push(env,user.id,'Your TroopCloud account is approved','You can now sign in and select available event roles.','/');await audit(env,actor,'staff.approved','user',id,user.email);return respond({ok:true});}
// Subqueries replace the old multi-way joins, which multiplied rows and were slow on larger directories.
async function staffDirectory(env){const result=await env.DB.prepare("SELECT u.id,u.name,u.surname,u.email,u.mobile,u.role,u.status,u.tier,u.region,u.has_transport,u.profile_completed,u.created_at,(SELECT COUNT(*) FROM shift_assignments a WHERE a.user_id=u.id AND a.status='confirmed') shifts,COALESCE((SELECT ROUND(AVG((r.attendance+r.readiness+r.service)/3.0),1) FROM supervisor_ratings r WHERE r.staff_user_id=u.id),'—') rating FROM users u WHERE u.role='staff' ORDER BY u.status,u.name,u.surname").all();return respond({staff:result.results});}
async function staffHistory(env,id){await ensureOperationsSchema(env);const [staff,shifts]=await Promise.all([env.DB.prepare("SELECT u.id,u.name,u.surname,u.email,u.mobile,u.status,u.tier,u.region,(SELECT COUNT(*) FROM shift_assignments a WHERE a.user_id=u.id AND a.status='confirmed') shifts,COALESCE((SELECT ROUND(AVG((r.attendance+r.readiness+r.service)/3.0),1) FROM supervisor_ratings r WHERE r.staff_user_id=u.id),'—') rating FROM users u WHERE u.id=? AND u.role='staff'").bind(id).first(),env.DB.prepare("SELECT e.id event_id,e.title,e.venue,e.starts_at,e.status event_status,r.title role_title,a.status assignment_status,t.status attendance_status FROM shift_assignments a JOIN events e ON e.id=a.event_id JOIN event_roles r ON r.id=a.role_id LEFT JOIN attendance t ON t.event_id=a.event_id AND t.user_id=a.user_id WHERE a.user_id=? AND a.status='confirmed' ORDER BY datetime(e.starts_at) DESC LIMIT 40").bind(id).all()]);if(!staff)return respond({error:'Staff member not found.'},404);return respond({staff,shifts:shifts.results});}
async function staffStatus(request,env,actor,id){const body=await request.json(),status=body.status;if(!['active','disabled'].includes(status))return respond({error:'Choose a valid account status.'},400);const staff=await env.DB.prepare("SELECT id,email,name FROM users WHERE id=? AND role='staff'").bind(id).first();if(!staff)return respond({error:'Staff member not found.'},404);await env.DB.prepare('UPDATE users SET status=? WHERE id=?').bind(status,id).run();if(status==='disabled'){await ensurePushSchema(env);await env.DB.batch([env.DB.prepare('DELETE FROM sessions WHERE user_id=?').bind(id),env.DB.prepare('DELETE FROM push_subscriptions WHERE user_id=?').bind(id)])}if(status==='active')await email(env,id,'Your TroopCloud access is active','Your account has been activated. You can sign in and select available shifts.',staff.email);await audit(env,actor,'staff.status_changed','user',id,status);return respond({ok:true});}
async function deleteStaff(env,actor,id){await ensureOperationsSchema(env);const staff=await env.DB.prepare("SELECT id,name,surname,email,photo_key FROM users WHERE id=? AND role='staff'").bind(id).first();if(!staff)return respond({error:'Staff member not found.'},404);const [docs,chatImages]=await Promise.all([env.DB.prepare('SELECT object_key FROM staff_documents WHERE user_id=?').bind(id).all(),env.DB.prepare('SELECT image_key FROM event_messages WHERE user_id=? AND image_key IS NOT NULL').bind(id).all()]);const keys=[staff.photo_key,...docs.results.map(d=>d.object_key),...chatImages.results.map(m=>m.image_key)].filter(Boolean);if(env.DOCUMENTS)await Promise.all(keys.map(key=>env.DOCUMENTS.delete(key).catch(()=>{})));await ensurePushSchema(env);await env.DB.batch([env.DB.prepare('DELETE FROM sessions WHERE user_id=?').bind(id),env.DB.prepare('DELETE FROM push_subscriptions WHERE user_id=?').bind(id),env.DB.prepare('DELETE FROM push_preferences WHERE user_id=?').bind(id),env.DB.prepare('DELETE FROM notification_log WHERE user_id=?').bind(id),env.DB.prepare('DELETE FROM staff_documents WHERE user_id=?').bind(id),env.DB.prepare('DELETE FROM staff_availability WHERE user_id=?').bind(id),env.DB.prepare('DELETE FROM attendance WHERE user_id=?').bind(id),env.DB.prepare('DELETE FROM assignment_waitlist WHERE user_id=?').bind(id),env.DB.prepare('DELETE FROM supervisor_ratings WHERE staff_user_id=?').bind(id),env.DB.prepare('DELETE FROM supervisor_feedback WHERE from_user_id=?').bind(id),env.DB.prepare('DELETE FROM peer_feedback WHERE from_user_id=? OR to_user_id=?').bind(id,id),env.DB.prepare('DELETE FROM event_message_reactions WHERE user_id=? OR message_id IN (SELECT id FROM event_messages WHERE user_id=?)').bind(id,id),env.DB.prepare('DELETE FROM event_chat_presence WHERE user_id=?').bind(id),env.DB.prepare('DELETE FROM event_messages WHERE user_id=?').bind(id),env.DB.prepare('DELETE FROM event_reminders WHERE user_id=?').bind(id),env.DB.prepare('DELETE FROM shift_assignments WHERE user_id=?').bind(id),env.DB.prepare('DELETE FROM password_resets WHERE user_id=?').bind(id),env.DB.prepare('DELETE FROM owner_access WHERE user_id=?').bind(id),env.DB.prepare('UPDATE audit_log SET actor_user_id=NULL WHERE actor_user_id=?').bind(id),env.DB.prepare("UPDATE audit_log SET target_id=NULL,detail='' WHERE target_type='user' AND target_id=?").bind(id),env.DB.prepare('DELETE FROM users WHERE id=?').bind(id)]);await audit(env,actor,'staff.deleted','user',null,'Permanently deleted staff account #'+id);return respond({ok:true})}
async function staffTier(request,env,actor,id){const body=await request.json(),tier=Number(body.tier);if(![1,2,3].includes(tier))return respond({error:'Tier must be 1, 2 or 3.'},400);const staff=await env.DB.prepare("SELECT id,email FROM users WHERE id=? AND role='staff'").bind(id).first();if(!staff)return respond({error:'Staff member not found.'},404);await env.DB.prepare('UPDATE users SET tier=? WHERE id=?').bind(tier,id).run();await email(env,id,'Your TroopCloud tier was updated','A supervisor updated your role eligibility to Tier '+tier+'.',staff.email);await push(env,id,'Your TroopCloud tier was updated','A supervisor updated your role eligibility to Tier '+tier+'.','/');await audit(env,actor,'staff.tier_changed','user',id,'Tier '+tier);return respond({ok:true});}
async function operations(env,user){await ensureOperationsSchema(env);const [upcoming,gaps,pending,noShows]=await Promise.all([env.DB.prepare("SELECT id,title,venue,starts_at FROM events WHERE status='open' AND datetime(starts_at)>=datetime('now') ORDER BY starts_at LIMIT 8").all(),env.DB.prepare("SELECT e.id event_id,e.title,r.id role_id,r.title role_title,r.capacity,COUNT(a.id) confirmed,MAX(r.tier) tier FROM event_roles r JOIN events e ON e.id=r.event_id LEFT JOIN shift_assignments a ON a.role_id=r.id AND a.status='confirmed' WHERE e.status='open' AND datetime(e.starts_at)>=datetime('now') GROUP BY r.id HAVING COUNT(a.id)<r.capacity ORDER BY e.starts_at,r.tier DESC").all(),env.DB.prepare("SELECT COUNT(*) total FROM shift_assignments WHERE status='requested'").first(),env.DB.prepare("SELECT COUNT(*) total FROM shift_assignments a JOIN events e ON e.id=a.event_id LEFT JOIN attendance t ON t.event_id=a.event_id AND t.user_id=a.user_id WHERE a.status='confirmed' AND e.status='completed' AND (t.status IS NULL OR t.status='no_show')").first()]);await audit(env,user,'operations.viewed','dashboard',null,'');return respond({upcoming:upcoming.results,gaps:gaps.results,pending:Number(pending.total||0),noShows:Number(noShows.total||0)})}
// Attendance and rating figures are now computed with subqueries. The old three-way join multiplied
// the attended / late / no-show counts by the number of ratings a person had received.
async function reports(env,user){await ensureOperationsSchema(env);const [staff,event,tier,recognition]=await Promise.all([env.DB.prepare("SELECT u.id,u.name,u.surname,u.tier,(SELECT COUNT(*) FROM shift_assignments a WHERE a.user_id=u.id AND a.status='confirmed') shifts,(SELECT ROUND(AVG((r.attendance+r.readiness+r.service)/3.0),1) FROM supervisor_ratings r WHERE r.staff_user_id=u.id) rating,(SELECT COUNT(*) FROM attendance t WHERE t.user_id=u.id AND t.status='checked_in') attended,(SELECT COUNT(*) FROM attendance t WHERE t.user_id=u.id AND t.status='late') late,(SELECT COUNT(*) FROM attendance t WHERE t.user_id=u.id AND t.status='no_show') no_show FROM users u WHERE u.role='staff' ORDER BY no_show ASC,rating DESC,u.name LIMIT 100").all(),env.DB.prepare("SELECT e.id,e.title,e.starts_at,e.status,(SELECT COUNT(*) FROM shift_assignments a WHERE a.event_id=e.id AND a.status='confirmed') crew,(SELECT COUNT(*) FROM attendance t WHERE t.event_id=e.id AND t.status IN ('checked_in','late')) checked_in,(SELECT ROUND(AVG((r.attendance+r.readiness+r.service)/3.0),1) FROM supervisor_ratings r WHERE r.event_id=e.id) crew_rating FROM events e ORDER BY e.starts_at DESC LIMIT 50").all(),env.DB.prepare("SELECT tier,COUNT(*) total FROM users WHERE role='staff' GROUP BY tier ORDER BY tier").all(),env.DB.prepare("SELECT u.name,u.surname,COUNT(p.id) recognition FROM users u LEFT JOIN peer_feedback p ON p.to_user_id=u.id AND p.kind='trooper' WHERE u.role='staff' GROUP BY u.id HAVING COUNT(p.id)>0 ORDER BY recognition DESC LIMIT 10").all()]);await audit(env,user,'reports.viewed','reports',null,'');return respond({staff:staff.results,events:event.results,tiers:tier.results,recognition:recognition.results})}
async function auditTrail(env){await ensureOperationsSchema(env);const rows=await env.DB.prepare("SELECT a.*,u.name,u.surname FROM audit_log a LEFT JOIN users u ON u.id=a.actor_user_id ORDER BY a.id DESC LIMIT 100").all();return respond({entries:rows.results})}
async function roster(env,eventId){await ensureOperationsSchema(env);const event=await env.DB.prepare('SELECT e.id,e.title,e.venue,e.starts_at,e.status,s.name supervisor_name,s.surname supervisor_surname FROM events e LEFT JOIN users s ON s.id=e.supervisor_id WHERE e.id=?').bind(eventId).first();if(!event)return respond({error:'Event not found.'},404);const [crew,suggestions]=await Promise.all([env.DB.prepare("SELECT a.id,a.status,a.created_at,u.id user_id,u.name,u.surname,u.email,u.mobile,u.tier,r.id role_id,r.title role_title,t.status attendance_status,w.assignment_id standby FROM shift_assignments a JOIN users u ON u.id=a.user_id JOIN event_roles r ON r.id=a.role_id LEFT JOIN attendance t ON t.event_id=a.event_id AND t.user_id=a.user_id LEFT JOIN assignment_waitlist w ON w.assignment_id=a.id WHERE a.event_id=? ORDER BY CASE a.status WHEN 'requested' THEN 0 WHEN 'confirmed' THEN 1 ELSE 2 END,r.tier DESC,a.created_at ASC").bind(eventId).all(),env.DB.prepare("SELECT u.id,u.name,u.surname,u.tier,r.title role_title FROM event_roles r JOIN users u ON u.role='staff' AND u.status='active' AND u.tier>=r.tier LEFT JOIN shift_assignments a ON a.event_id=r.event_id AND a.user_id=u.id AND a.status IN ('requested','confirmed') WHERE r.event_id=? AND a.id IS NULL ORDER BY u.tier DESC,u.name LIMIT 30").bind(eventId).all()]);return respond({event,crew:crew.results,suggestions:suggestions.results});}
async function approveAssignment(env,actor,id){const assignment=await env.DB.prepare("SELECT a.id,a.role_id,a.user_id,a.status,u.email,u.name,r.title role_title,r.tier,r.capacity,e.title event_title FROM shift_assignments a JOIN users u ON u.id=a.user_id JOIN event_roles r ON r.id=a.role_id JOIN events e ON e.id=a.event_id WHERE a.id=?").bind(id).first();if(!assignment||assignment.status!=='requested')return respond({error:'Application not found.'},404);const member=await env.DB.prepare('SELECT tier,status FROM users WHERE id=?').bind(assignment.user_id).first();if(member.status!=='active'||member.tier<assignment.tier)return respond({error:'This staff member no longer qualifies for this role.'},400);const confirmed=await env.DB.prepare("UPDATE shift_assignments SET status='confirmed' WHERE id=? AND status='requested' AND (SELECT COUNT(*) FROM shift_assignments WHERE role_id=? AND status='confirmed')<? RETURNING id").bind(id,assignment.role_id,assignment.capacity).first();if(!confirmed)return respond({error:'This role is already full or has just been allocated.'},409);await email(env,assignment.user_id,'Shift confirmed: '+assignment.event_title,'You are confirmed as '+assignment.role_title+'.',assignment.email);await push(env,assignment.user_id,'Shift confirmed: '+assignment.event_title,'You are confirmed as '+assignment.role_title+'.','/');await audit(env,actor,'assignment.approved','assignment',id,assignment.event_title);return respond({ok:true});}
async function declineAssignment(env,actor,id){const assignment=await env.DB.prepare("SELECT a.id,a.status,a.user_id,u.email,e.title event_title FROM shift_assignments a JOIN users u ON u.id=a.user_id JOIN events e ON e.id=a.event_id WHERE a.id=?").bind(id).first();if(!assignment||assignment.status!=='requested')return respond({error:'Application not found.'},404);await env.DB.prepare("UPDATE shift_assignments SET status='declined' WHERE id=?").bind(id).run();await email(env,assignment.user_id,'Shift request update: '+assignment.event_title,'Your shift request was not selected for this event.',assignment.email);await push(env,assignment.user_id,'Shift request update: '+assignment.event_title,'Your shift request was not selected for this event.','/');await audit(env,actor,'assignment.declined','assignment',id,assignment.event_title);return respond({ok:true});}
async function standbyAssignment(env,user,id){await ensureOperationsSchema(env);const assignment=await env.DB.prepare("SELECT id,event_id,role_id,user_id,status FROM shift_assignments WHERE id=?").bind(id).first();if(!assignment||assignment.status!=='requested')return respond({error:'Only an active request can be placed on standby.'},404);await env.DB.prepare("INSERT OR REPLACE INTO assignment_waitlist (assignment_id,event_id,role_id,user_id,added_by) VALUES (?,?,?,?,?)").bind(id,assignment.event_id,assignment.role_id,assignment.user_id,user.id).run();await audit(env,user,'assignment.standby','assignment',id,'');return respond({ok:true});}
async function staffCheckIn(env,user,eventId){
  await ensureOperationsSchema(env);
  if(user.role!=='staff'||!await member(env,eventId,user.id))return respond({error:'Only confirmed staff can check in to this event.'},403);
  const event=await env.DB.prepare('SELECT id,title,status,supervisor_id FROM events WHERE id=?').bind(eventId).first();
  if(!event||event.status==='cancelled'||event.status==='completed')return respond({error:'Check-in is not available for this event.'},400);
  const saved=await env.DB.prepare("INSERT OR IGNORE INTO attendance (event_id,user_id,status,note,recorded_by,recorded_at) VALUES (?,?,'checked_in','Self check-in',?,CURRENT_TIMESTAMP)").bind(eventId,user.id,user.id).run();
  if(!Number(saved.meta?.changes||0)){
    const attendance=await env.DB.prepare('SELECT status FROM attendance WHERE event_id=? AND user_id=?').bind(eventId,user.id).first();
    return respond({ok:true,status:attendance?.status||'checked_in',alreadyCheckedIn:true});
  }
  await audit(env,user,'attendance.self_checked_in','event',eventId,'Self check-in');
  if(event.supervisor_id&&Number(event.supervisor_id)!==Number(user.id))await push(env,event.supervisor_id,'Crew check-in: '+event.title,user.name+' '+user.surname+' has checked in.','/');
  return respond({ok:true,status:'checked_in'});
} 
async function recordAttendance(request,env,user,eventId){await ensureOperationsSchema(env);const body=await request.json(),staffUserId=Number(body.staffUserId),status=String(body.status||'');if(!['checked_in','late','no_show'].includes(status)||!await member(env,eventId,staffUserId))return respond({error:'Choose a confirmed crew member and valid attendance status.'},400);await env.DB.prepare("INSERT INTO attendance (event_id,user_id,status,note,recorded_by,recorded_at) VALUES (?,?,?,?,?,CURRENT_TIMESTAMP) ON CONFLICT(event_id,user_id) DO UPDATE SET status=excluded.status,note=excluded.note,recorded_by=excluded.recorded_by,recorded_at=CURRENT_TIMESTAMP").bind(eventId,staffUserId,status,String(body.note||'').slice(0,500),user.id).run();await audit(env,user,'attendance.recorded','event',eventId,status+' for user '+staffUserId);return respond({ok:true});}
async function assignSupervisor(env,user,eventId){const event=await env.DB.prepare('SELECT id FROM events WHERE id=?').bind(eventId).first();if(!event)return respond({error:'Event not found.'},404);await env.DB.prepare('UPDATE events SET supervisor_id=? WHERE id=?').bind(user.id,eventId).run();return respond({ok:true});}
async function updateEvent(request,env,eventId){const body=await request.json(),fields=eventFields(body);if(fields.error)return respond({error:fields.error},400);await ensureOperationsSchema(env);const event=await env.DB.prepare('SELECT id FROM events WHERE id=?').bind(eventId).first();if(!event)return respond({error:'Event not found.'},404);await env.DB.prepare('UPDATE events SET title=?,venue=?,starts_at=?,city=?,map_location=?,call_time=?,event_notes=? WHERE id=?').bind(fields.title,fields.venue,fields.startsAt,fields.city,fields.map,fields.callTime,fields.notes,eventId).run();await pushConfirmedCrew(env,eventId,'Shift updated: '+fields.title,'Your shift details have changed. Check TroopCloud for the latest time and venue.');return respond({ok:true});}
async function eventStatus(request,env,eventId){const body=await request.json(),status=body.status;if(!['open','closed','cancelled'].includes(status))return respond({error:'Choose a valid event status.'},400);const event=await env.DB.prepare('SELECT id,title,venue,status FROM events WHERE id=?').bind(eventId).first();if(!event)return respond({error:'Event not found.'},404);if(event.status==='completed')return respond({error:'A completed event can no longer be reopened, closed or cancelled.'},400);await env.DB.prepare('UPDATE events SET status=? WHERE id=?').bind(status,eventId).run();if(status==='open')await pushEligibleStaff(env,eventId,'New shifts available: '+event.title,'Roles are open at '+event.venue+'. Choose your shift in TroopCloud.');if(status==='cancelled')await pushConfirmedCrew(env,eventId,'Event cancelled: '+event.title,'This event has been cancelled. Check TroopCloud for details.');return respond({ok:true});}
async function createEvent(request,env,user){const body=await request.json(),fields=eventFields(body);if(fields.error)return respond({error:fields.error},400);if(!Array.isArray(body.roles)||!body.roles.length||body.roles.length>25)return respond({error:'Add between 1 and 25 roles.'},400);const roles=[];for(const r of body.roles){const title=safeText(r?.title,80),tier=Number(r?.tier),capacity=Number(r?.capacity);if(!title||![1,2,3].includes(tier)||!Number.isInteger(capacity)||capacity<1||capacity>500)return respond({error:'Each role needs a name (no < or >), a tier from 1 to 3 and 1 to 500 places.'},400);roles.push({title,tier,capacity})}await ensureOperationsSchema(env);const requestKey=String(request.headers.get('Idempotency-Key')||'').trim(),hasRequestKey=/^[A-Za-z0-9_-]{16,128}$/.test(requestKey);if(hasRequestKey){const claim=await env.DB.prepare("INSERT OR IGNORE INTO event_creation_requests (user_id,request_key) VALUES (?,?)").bind(user.id,requestKey).run();if(!Number(claim.meta?.changes||0)){const existing=await env.DB.prepare("SELECT event_id FROM event_creation_requests WHERE user_id=? AND request_key=?").bind(user.id,requestKey).first();if(existing?.event_id)return respond({ok:true,id:existing.event_id,duplicate:true});return respond({error:'This event is already being created. Please wait a moment.'},409)}}try{const result=await env.DB.prepare("INSERT INTO events (title,venue,starts_at,created_by,supervisor_id,city,map_location,call_time,event_notes) VALUES (?,?,?,?,?,?,?,?,?)").bind(fields.title,fields.venue,fields.startsAt,user.id,user.id,fields.city,fields.map,fields.callTime,fields.notes).run();const eventId=result.meta.last_row_id;const statements=roles.map(r=>env.DB.prepare("INSERT INTO event_roles (event_id,title,tier,capacity) VALUES (?,?,?,?)").bind(eventId,r.title,r.tier,r.capacity));await env.DB.batch(statements);if(hasRequestKey)await env.DB.prepare("UPDATE event_creation_requests SET event_id=? WHERE user_id=? AND request_key=?").bind(eventId,user.id,requestKey).run();await pushEligibleStaff(env,eventId,'New shifts available: '+fields.title,'Roles are open at '+fields.venue+'. Choose your shift in TroopCloud.');return respond({ok:true,id:eventId},201)}catch(error){if(hasRequestKey)await env.DB.prepare("DELETE FROM event_creation_requests WHERE user_id=? AND request_key=? AND event_id IS NULL").bind(user.id,requestKey).run().catch(()=>{});throw error}}
async function deleteEvent(env,actor,eventId){await ensureOperationsSchema(env);const event=await env.DB.prepare('SELECT id,title,image_key FROM events WHERE id=?').bind(eventId).first();if(!event)return respond({error:'Event not found.'},404);const messages=await env.DB.prepare('SELECT image_key FROM event_messages WHERE event_id=? AND image_key IS NOT NULL').bind(eventId).all();const keys=[event.image_key,...messages.results.map(message=>message.image_key)].filter(Boolean);if(env.DOCUMENTS)await Promise.all(keys.map(key=>env.DOCUMENTS.delete(key).catch(()=>{})));await env.DB.batch([env.DB.prepare('DELETE FROM event_message_reactions WHERE message_id IN (SELECT id FROM event_messages WHERE event_id=?)').bind(eventId),env.DB.prepare('DELETE FROM event_messages WHERE event_id=?').bind(eventId),env.DB.prepare('DELETE FROM event_chat_presence WHERE event_id=?').bind(eventId),env.DB.prepare('DELETE FROM event_reminders WHERE event_id=?').bind(eventId),env.DB.prepare('DELETE FROM supervisor_ratings WHERE event_id=?').bind(eventId),env.DB.prepare('DELETE FROM supervisor_feedback WHERE event_id=?').bind(eventId),env.DB.prepare('DELETE FROM peer_feedback WHERE event_id=?').bind(eventId),env.DB.prepare('DELETE FROM attendance WHERE event_id=?').bind(eventId),env.DB.prepare('DELETE FROM assignment_waitlist WHERE event_id=?').bind(eventId),env.DB.prepare('DELETE FROM shift_assignments WHERE event_id=?').bind(eventId),env.DB.prepare('DELETE FROM event_roles WHERE event_id=?').bind(eventId),env.DB.prepare('DELETE FROM event_creation_requests WHERE event_id=?').bind(eventId),env.DB.prepare("UPDATE audit_log SET target_id=NULL,detail='' WHERE target_type='event' AND target_id=?").bind(eventId),env.DB.prepare('DELETE FROM events WHERE id=?').bind(eventId)]);await audit(env,actor,'event.deleted','event',null,'Permanently deleted event: '+event.title);return respond({ok:true})}
async function complete(env,eventId){const event=await env.DB.prepare("SELECT id FROM events WHERE id=? AND status IN ('open','closed')").bind(eventId).first();if(!event)return respond({error:'Only open or closed events can be completed.'},400);await env.DB.prepare("UPDATE events SET status='completed' WHERE id=?").bind(eventId).run();return respond({ok:true});}
async function eventDetails(env,user,eventId){await ensureOperationsSchema(env);const event=await env.DB.prepare("SELECT e.id,e.title,e.venue,e.starts_at,e.status,e.city,e.map_location,e.call_time,e.event_notes,e.image_key,s.name supervisor_name,s.surname supervisor_surname,s.mobile supervisor_mobile FROM events e LEFT JOIN users s ON s.id=e.supervisor_id WHERE e.id=?").bind(eventId).first();if(!event)return respond({error:'Event not found.'},404);const [roles,assignment]=await Promise.all([env.DB.prepare("SELECT r.id,r.title,r.tier,r.capacity,COUNT(a.id) assigned FROM event_roles r LEFT JOIN shift_assignments a ON a.role_id=r.id AND a.status='confirmed' WHERE r.event_id=? GROUP BY r.id ORDER BY r.tier DESC,r.title").bind(eventId).all(),env.DB.prepare("SELECT a.status,r.title role_title FROM shift_assignments a JOIN event_roles r ON r.id=a.role_id WHERE a.event_id=? AND a.user_id=?").bind(eventId,user.id).first()]);return respond({event:{...event,hasImage:Boolean(event.image_key),roles:roles.results,assignment}})}
async function mediaObject(env,key){if(!env.DOCUMENTS)return null;return env.DOCUMENTS.get(key)}
async function eventImage(env,user,eventId){await ensureOperationsSchema(env);const event=await env.DB.prepare('SELECT image_key FROM events WHERE id=?').bind(eventId).first();if(!event?.image_key)return respond({error:'No event image.'},404);const object=await mediaObject(env,event.image_key);if(!object)return respond({error:'Image unavailable.'},404);return new Response(object.body,{headers:{'Content-Type':object.httpMetadata?.contentType||'image/jpeg','Cache-Control':'private, max-age=3600','X-Content-Type-Options':'nosniff'}})}
async function uploadEventImage(request,env,user,eventId){if(!env.DOCUMENTS)return respond({error:'Image storage is not connected yet.'},503);await ensureOperationsSchema(env);const form=await request.formData(),file=form.get('image');if(!(file instanceof File)||!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>5*1024*1024)return respond({error:'Upload a JPG, PNG or WebP image up to 5 MB.'},400);const event=await env.DB.prepare('SELECT image_key FROM events WHERE id=?').bind(eventId).first();if(!event)return respond({error:'Event not found.'},404);if(event.image_key)await env.DOCUMENTS.delete(event.image_key);const key='event-images/'+eventId+'/'+crypto.randomUUID();await env.DOCUMENTS.put(key,file.stream(),{httpMetadata:{contentType:file.type}});await env.DB.prepare('UPDATE events SET image_key=? WHERE id=?').bind(key,eventId).run();await audit(env,user,'event.image_uploaded','event',eventId,file.name);return respond({ok:true})}
async function uploadProfilePhoto(request,env,user){if(!env.DOCUMENTS)return respond({error:'Image storage is not connected yet.'},503);await ensureOperationsSchema(env);const form=await request.formData(),file=form.get('image');if(!(file instanceof File)||!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>3*1024*1024)return respond({error:'Upload a JPG, PNG or WebP image up to 3 MB.'},400);const current=await env.DB.prepare('SELECT photo_key FROM users WHERE id=?').bind(user.id).first();if(current?.photo_key)await env.DOCUMENTS.delete(current.photo_key);const key='profile-images/'+user.id+'/'+crypto.randomUUID();await env.DOCUMENTS.put(key,file.stream(),{httpMetadata:{contentType:file.type}});await env.DB.prepare('UPDATE users SET photo_key=? WHERE id=?').bind(key,user.id).run();return respond({ok:true})}
async function deleteProfilePhoto(env,user){if(!env.DOCUMENTS)return respond({error:'Image storage is not connected yet.'},503);await ensureOperationsSchema(env);const current=await env.DB.prepare('SELECT photo_key FROM users WHERE id=?').bind(user.id).first();if(current?.photo_key)await env.DOCUMENTS.delete(current.photo_key);await env.DB.prepare('UPDATE users SET photo_key=NULL WHERE id=?').bind(user.id).run();await audit(env,user,'profile.photo_deleted','user',user.id,'');return respond({ok:true})}
// Members without a photo now get a generated initial avatar (200 SVG) instead of a 404, so the
// page no longer needs inline onerror handlers, which the Content-Security-Policy blocks.
function initialAvatar(name){const letter=(Array.from(String(name||'?').trim())[0]||'?').toUpperCase().replace(/[<>&"'`]/g,'')||'?';const svg='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" fill="#1766da"/><text x="48" y="63" text-anchor="middle" font-family="Arial,Helvetica,sans-serif" font-size="44" font-weight="700" fill="#ffffff">'+letter+'</text></svg>';return new Response(svg,{headers:{'Content-Type':'image/svg+xml; charset=utf-8','Cache-Control':'private, max-age=300','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'"}})}
async function profilePhoto(env,viewer,userId){await ensureOperationsSchema(env);const row=await env.DB.prepare('SELECT photo_key,name FROM users WHERE id=?').bind(userId).first();if(!row)return respond({error:'No profile photo.'},404);if(!row.photo_key)return initialAvatar(row.name);const object=await mediaObject(env,row.photo_key);if(!object)return initialAvatar(row.name);return new Response(object.body,{headers:{'Content-Type':object.httpMetadata?.contentType||'image/jpeg','Cache-Control':'private, max-age=3600','X-Content-Type-Options':'nosniff'}})}
async function sendEventReminder(request,env,user,eventId){const body=await request.json().catch(()=>({})),event=await env.DB.prepare('SELECT title,call_time FROM events WHERE id=?').bind(eventId).first();if(!event)return respond({error:'Event not found.'},404);const detail=String(body.message||'Please review your event details and arrive prepared.').slice(0,500),call=event.call_time?' Call time: '+new Date(event.call_time).toLocaleString('en-ZA')+'.':'';await pushConfirmedCrew(env,eventId,'Event reminder: '+event.title,detail+call,'/');await audit(env,user,'event.reminder_sent','event',eventId,detail);return respond({ok:true})}
async function sendScheduledEventReminders(env){try{await ensureOperationsSchema(env);const rows=await env.DB.prepare("SELECT e.id,e.title,e.call_time,a.user_id FROM events e JOIN shift_assignments a ON a.event_id=e.id AND a.status='confirmed' WHERE e.status='open' AND e.call_time IS NOT NULL AND date(e.call_time) IN (date('now','+7 days'),date('now','+2 days'))").all();for(const row of rows.results){const kind=new Date(row.call_time).getTime()-Date.now()<3*86400000?'call_time_2d':'call_time_7d',exists=await env.DB.prepare('SELECT 1 FROM event_reminders WHERE event_id=? AND user_id=? AND kind=?').bind(row.id,row.user_id,kind).first();if(exists)continue;const when=new Date(row.call_time).toLocaleString('en-ZA');await push(env,row.user_id,(kind==='call_time_7d'?'One week to go: ':'Two days to go: ')+row.title,'Your call time is '+when+'. Open TroopCloud for the full event brief.','/');await env.DB.prepare('INSERT INTO event_reminders (event_id,user_id,kind) VALUES (?,?,?)').bind(row.id,row.user_id,kind).run()}}catch(error){console.error('Scheduled reminder failed',String(error))}}
async function rating(request,env,user,eventId){const body=await request.json(),scores=['attendance','readiness','service'],event=await env.DB.prepare('SELECT status FROM events WHERE id=?').bind(eventId).first();if(!event||event.status!=='completed')return respond({error:'Supervisor assessments are available once the event is completed.'},400);if(!scores.every(k=>Number(body[k])>=1&&Number(body[k])<=5))return respond({error:'Each score must be between 1 and 5.'},400);if(!await member(env,eventId,body.staffUserId))return respond({error:'That staff member did not work this event.'},400);await env.DB.prepare("INSERT OR REPLACE INTO supervisor_ratings (event_id,supervisor_id,staff_user_id,attendance,readiness,service,note) VALUES (?,?,?,?,?,?,?)").bind(eventId,user.id,body.staffUserId,body.attendance,body.readiness,body.service,String(body.note||'').slice(0,1000)).run();return respond({ok:true});}

function email(env,userId,subject,body,to){return defer(emailNow(env,userId,subject,body,to))}
async function emailNow(env,userId,subject,body,to){const enabled=Boolean(to&&((env.BREVO_API_KEY&&env.BREVO_FROM_EMAIL)||(env.RESEND_API_KEY&&env.RESEND_FROM)));const log=await env.DB.prepare("INSERT INTO notification_log (user_id,channel,subject,body,status) VALUES (?,?,?,?,?)").bind(userId,'email',subject,body,enabled?'sending':'queued').run();if(!enabled)return;const htmlContent=emailDesign(subject,body);if(env.BREVO_API_KEY&&env.BREVO_FROM_EMAIL){const sent=await fetch('https://api.brevo.com/v3/smtp/email',{method:'POST',headers:{'api-key':env.BREVO_API_KEY,'Content-Type':'application/json'},body:JSON.stringify({sender:{email:env.BREVO_FROM_EMAIL,name:env.BREVO_FROM_NAME||'TroopCloud'},to:[{email:to}],subject,textContent:body,htmlContent})});await env.DB.prepare('UPDATE notification_log SET status=? WHERE id=?').bind(sent.ok?'sent':'failed',log.meta.last_row_id).run();if(!sent.ok)console.error('Brevo rejected notification',await sent.text());return}const sent=await fetch('https://api.resend.com/emails',{method:'POST',headers:{Authorization:'Bearer '+env.RESEND_API_KEY,'Content-Type':'application/json'},body:JSON.stringify({from:env.RESEND_FROM,to,subject,text:body,html:htmlContent})});await env.DB.prepare('UPDATE notification_log SET status=? WHERE id=?').bind(sent.ok?'sent':'failed',log.meta.last_row_id).run();if(!sent.ok)console.error('Resend rejected notification',await sent.text());}
function emailDesign(subject,body){const safe=s=>String(s).replace(/[&<>\"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','\"':'&quot;',"'":'&#39;'}[c]));const tone=/confirmed|approved|active/i.test(subject)?'✓':/cancelled|not selected/i.test(subject)?'!':'•';const label=/shift/i.test(subject)?'SHIFT UPDATE':/tier/i.test(subject)?'TEAM PROFILE':'TROOPCLOUD';return '<!doctype html><html><body style="margin:0;padding:0;background:#f3f6fb;font-family:Arial,Helvetica,sans-serif;color:#102044"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f3f6fb"><tr><td align="center" style="padding:28px 12px"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background:#ffffff;border-radius:18px;overflow:hidden;box-shadow:0 8px 28px rgba(14,32,74,.10)"><tr><td style="padding:26px 34px;background:#071d49;color:#ffffff"><table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td style="font-size:25px;font-weight:700;letter-spacing:-.6px">troop<span style="color:#3c8cff">cloud</span></td><td align="right" style="font-size:11px;font-weight:700;letter-spacing:1.3px;color:#a9c9ff">'+label+'</td></tr></table></td></tr><tr><td style="padding:34px 34px 18px"><div style="width:34px;height:34px;line-height:34px;text-align:center;border-radius:50%;background:#e8f1ff;color:#1766da;font-size:20px;font-weight:700;margin-bottom:18px">'+tone+'</div><h1 style="margin:0 0 14px;font-size:25px;line-height:1.22;color:#102044;letter-spacing:-.5px">'+safe(subject)+'</h1><p style="margin:0;font-size:16px;line-height:1.65;color:#52627e">'+safe(body).replace(/\n/g,'<br>')+'</p></td></tr><tr><td style="padding:16px 34px 32px"><div style="height:1px;background:#e7ebf3;margin-bottom:18px"></div><p style="margin:0;font-size:12px;line-height:1.55;color:#7d899f">This is an automated TroopCloud notification. Please sign in to your account for the latest staffing information.</p></td></tr><tr><td style="padding:16px 34px;background:#f8faff;font-size:12px;color:#7d899f">Built for better event staffing &nbsp;·&nbsp; TroopCloud</td></tr></table></td></tr></table></body></html>'}
function clean(u){return{id:Number(u.id),name:u.name,surname:u.surname,email:u.email,mobile:u.mobile,role:u.role,status:u.status,tier:Number(u.tier)}}
function numberIn(path){const m=path.match(/\d+/);return m?Number(m[0]):0}
function lastNumber(path){const all=path.match(/\d+/g);return all?.length?Number(all[all.length-1]):0}
function cookie(request,key){const part=request.headers.get('Cookie')?.split(';').map(x=>x.trim()).find(x=>x.startsWith(key+'='));return part?.slice(key.length+1)}
function respond(data,status=200,headers={}){return new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...headers}})}
function base64(bytes){return btoa(String.fromCharCode(...new Uint8Array(bytes)))}

export class EventChatRoom {
  constructor(state,env){this.state=state;this.env=env}
  async fetch(request){const url=new URL(request.url);if(url.pathname==='/connect'){if(request.headers.get('Upgrade')!=='websocket')return new Response('Expected WebSocket',{status:426});const pair=new WebSocketPair(),client=pair[0],server=pair[1];this.state.acceptWebSocket(server);return new Response(null,{status:101,webSocket:client})}if(url.pathname==='/broadcast'&&request.method==='POST'){const payload=await request.text();for(const socket of this.state.getWebSockets()){try{socket.send(payload)}catch{}}return new Response('ok')}return new Response('Not found',{status:404})}
  webSocketClose(socket){try{socket.close(1000,'Closed')}catch{}}
  webSocketError(socket){try{socket.close(1011,'Error')}catch{}}
}
function bytes(value){return Uint8Array.from(atob(value),c=>c.charCodeAt(0))}
async function passwordHash(password,salt){const actualSalt=salt||base64(crypto.getRandomValues(new Uint8Array(16)));const key=await crypto.subtle.importKey('raw',encoder.encode(password),'PBKDF2',false,['deriveBits']);const bits=await crypto.subtle.deriveBits({name:'PBKDF2',salt:bytes(actualSalt),iterations:100000,hash:'SHA-256'},key,256);return{hash:base64(bits),salt:actualSalt}}
function timingSafeEqualText(a,b){if(a.length!==b.length)return false;let diff=0;for(let i=0;i<a.length;i++)diff|=a.charCodeAt(i)^b.charCodeAt(i);return diff===0}
async function passwordMatch(password,salt,hash){return timingSafeEqualText((await passwordHash(password,salt)).hash,String(hash))}
