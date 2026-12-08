import webpush from 'web-push';

const encoder = new TextEncoder();

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) {
      if (url.pathname === '/schema.sql' || url.pathname === '/wrangler.jsonc' || url.pathname === '/worker.js' || url.pathname.startsWith('/src/') || url.pathname === '/.git' || url.pathname.startsWith('/.git/') || url.pathname === '/.wrangler' || url.pathname.startsWith('/.wrangler/') || url.pathname.endsWith('.zip')) return new Response('Not found', { status: 404 });
      return env.ASSETS.fetch(request);
    }
    try { return await api(request, env, url); }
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
    ctx.waitUntil(expireSecureDocuments(env));
  }
};

async function api(request, env, url) {
  const path = url.pathname, method = request.method;
  if (method === 'POST' && path === '/api/register') return register(request, env);
  if (method === 'POST' && path === '/api/login') return login(request, env);
  if (method === 'POST' && path === '/api/password-reset/request') return requestPasswordReset(request, env);
  if (method === 'POST' && path === '/api/password-reset/confirm') return confirmPasswordReset(request, env);
  if (method === 'POST' && path === '/api/logout') return logout(request, env);
  if (method === 'POST' && path === '/api/setup') return setup(request, env);
  const user = await me(request, env);
  if (!user) return respond({ error: 'Please sign in.' }, 401);
  if (method === 'GET' && path === '/api/me') return respond({ user });
  if (method === 'GET' && path === '/api/push/status') return pushStatus(env, user);
  if (method === 'POST' && path === '/api/push/subscribe') return subscribePush(request, env, user);
  if (method === 'POST' && path === '/api/push/unsubscribe') return unsubscribePush(request, env, user);
  if (method === 'GET' && path === '/api/profile') return profile(env, user);
  if (method === 'POST' && path === '/api/profile') return saveProfile(request, env, user);
  if (method === 'GET' && path === '/api/availability') return availability(env,user);
  if (method === 'POST' && path === '/api/availability') return saveAvailability(request,env,user);
  if (method === 'GET' && path === '/api/calendar') return calendar(env,user);
  if (method === 'GET' && path === '/api/documents') return myDocuments(env,user);
  if (method === 'POST' && path === '/api/documents/bank-confirmation') return uploadBankConfirmation(request,env,user);
  if (method === 'GET' && path === '/api/events') return events(env, user);
  if (method === 'GET' && path === '/api/my-shifts') return shifts(env, user);
  const eventId = numberIn(path);
  if (method === 'POST' && /\/api\/events\/\d+\/join$/.test(path)) return join(request, env, user, eventId);
  if (method === 'POST' && /\/api\/events\/\d+\/cancel$/.test(path)) return cancel(request, env, user, eventId);
  if (method === 'GET' && /\/api\/events\/\d+\/messages$/.test(path)) return messages(env, user, eventId);
  if (method === 'POST' && /\/api\/events\/\d+\/messages$/.test(path)) return message(request, env, user, eventId);
  if (method === 'GET' && /\/api\/events\/\d+\/crew$/.test(path)) return crew(env, user, eventId);
  if (method === 'POST' && /\/api\/events\/\d+\/peer-feedback$/.test(path)) return peer(request, env, user, eventId);
  if (user.role === 'supervisor') {
    if (method === 'GET' && path === '/api/supervisor/email-status') return emailStatus(env);
    if (method === 'GET' && path === '/api/supervisor/operations') return operations(env,user);
    if (method === 'GET' && path === '/api/supervisor/reports') return reports(env,user);
    if (method === 'GET' && path === '/api/supervisor/audit') return auditTrail(env);
    if (method === 'GET' && path === '/api/supervisor/documents') return documents(env);
    if (method === 'GET' && /\/api\/supervisor\/documents\/\d+\/download$/.test(path)) return downloadDocument(env,user,numberIn(path));
    if (method === 'GET' && path === '/api/supervisor/pending') return pending(env);
    if (method === 'GET' && path === '/api/supervisor/staff') return staffDirectory(env);
    if (method === 'POST' && /\/api\/supervisor\/users\/\d+\/approve$/.test(path)) return approve(env,user, numberIn(path));
    if (method === 'POST' && /\/api\/supervisor\/users\/\d+\/status$/.test(path)) return staffStatus(request, env,user, numberIn(path));
    if (method === 'POST' && /\/api\/supervisor\/users\/\d+\/tier$/.test(path)) return staffTier(request, env,user, numberIn(path));
    if (method === 'POST' && /\/api\/supervisor\/assignments\/\d+\/approve$/.test(path)) return approveAssignment(env,user, numberIn(path));
    if (method === 'POST' && /\/api\/supervisor\/assignments\/\d+\/decline$/.test(path)) return declineAssignment(env,user, numberIn(path));
    if (method === 'POST' && /\/api\/supervisor\/assignments\/\d+\/standby$/.test(path)) return standbyAssignment(env,user,numberIn(path));
    if (method === 'POST' && path === '/api/supervisor/events') return createEvent(request, env, user);
    if (method === 'GET' && /\/api\/supervisor\/events\/\d+\/roster$/.test(path)) return roster(env, eventId);
    if (method === 'POST' && /\/api\/supervisor\/events\/\d+\/supervisor$/.test(path)) return assignSupervisor(env, user, eventId);
    if (method === 'POST' && /\/api\/supervisor\/events\/\d+\/update$/.test(path)) return updateEvent(request, env, eventId);
    if (method === 'POST' && /\/api\/supervisor\/events\/\d+\/status$/.test(path)) return eventStatus(request, env, eventId);
    if (method === 'POST' && /\/api\/supervisor\/events\/\d+\/complete$/.test(path)) return complete(env, eventId);
    if (method === 'POST' && /\/api\/supervisor\/events\/\d+\/ratings$/.test(path)) return rating(request, env, user, eventId);
    if (method === 'POST' && /\/api\/supervisor\/events\/\d+\/attendance$/.test(path)) return recordAttendance(request,env,user,eventId);
  }
  return respond({ error: 'Not found.' }, 404);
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

function pushReady(env){return Boolean(env.VAPID_PUBLIC_KEY&&env.VAPID_PRIVATE_KEY&&env.VAPID_SUBJECT)}
async function ensurePushSchema(env){
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS push_subscriptions (id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL,endpoint TEXT NOT NULL UNIQUE,p256dh TEXT NOT NULL,auth TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)").run();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS push_preferences (user_id INTEGER PRIMARY KEY,enabled INTEGER NOT NULL DEFAULT 0,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)").run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user ON push_subscriptions(user_id)").run();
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
async function push(env,userId,title,body,url='/'){
  if(!pushReady(env)||!userId)return;
  try{
    await ensurePushSchema(env);
    const subs=await env.DB.prepare('SELECT id,endpoint,p256dh,auth FROM push_subscriptions WHERE user_id=?').bind(userId).all();
    if(!subs.results.length)return;
    webpush.setVapidDetails(env.VAPID_SUBJECT,env.VAPID_PUBLIC_KEY,env.VAPID_PRIVATE_KEY);
    const payload=JSON.stringify({title,body,url,icon:'/icons/troopcloud-icon-192-v2.png'});
    await Promise.all(subs.results.map(async sub=>{
      const log=await env.DB.prepare("INSERT INTO notification_log (user_id,channel,subject,body,status) VALUES (?,?,?,?, 'sending')").bind(userId,'push',title,body).run();
      try{
        const delivered=await webpush.sendNotification({endpoint:sub.endpoint,keys:{p256dh:sub.p256dh,auth:sub.auth}},payload,{TTL:86400});
        await env.DB.prepare('UPDATE notification_log SET status=? WHERE id=?').bind(delivered.statusCode>=200&&delivered.statusCode<300?'sent':'failed',log.meta.last_row_id).run();
      }catch(error){
        const code=Number(error?.statusCode||0);
        if(code===404||code===410)await env.DB.prepare('DELETE FROM push_subscriptions WHERE id=?').bind(sub.id).run();
        await env.DB.prepare('UPDATE notification_log SET status=? WHERE id=?').bind('failed',log.meta.last_row_id).run();
        console.error('Push notification failed',String(error));
      }
    }));
  }catch(error){console.error('Push notification setup failed',String(error));}
}
async function pushSupervisors(env,title,body,url='/'){
  const supervisors=await env.DB.prepare("SELECT id FROM users WHERE role='supervisor' AND status='active'").all();
  await Promise.all(supervisors.results.map(u=>push(env,u.id,title,body,url)));
}
async function pushConfirmedCrew(env,eventId,title,body,url='/',excludeUserId=null){
  const crew=await env.DB.prepare("SELECT DISTINCT user_id FROM shift_assignments WHERE event_id=? AND status='confirmed'").bind(eventId).all();
  await Promise.all(crew.results.filter(u=>u.user_id!==excludeUserId).map(u=>push(env,u.user_id,title,body,url)));
}
async function pushEligibleStaff(env,eventId,title,body){
  const staff=await env.DB.prepare("SELECT DISTINCT u.id FROM users u WHERE u.role='staff' AND u.status='active' AND EXISTS (SELECT 1 FROM event_roles r WHERE r.event_id=? AND u.tier>=r.tier)").bind(eventId).all();
  await Promise.all(staff.results.map(u=>push(env,u.id,title,body,'/')));
}

async function ensureOperationsSchema(env){
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS staff_availability (user_id INTEGER NOT NULL,day_of_week INTEGER NOT NULL,available INTEGER NOT NULL DEFAULT 1,note TEXT,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,PRIMARY KEY(user_id,day_of_week))"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS attendance (event_id INTEGER NOT NULL,user_id INTEGER NOT NULL,status TEXT NOT NULL,note TEXT,recorded_by INTEGER NOT NULL,recorded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,PRIMARY KEY(event_id,user_id))"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS assignment_waitlist (assignment_id INTEGER PRIMARY KEY,event_id INTEGER NOT NULL,role_id INTEGER NOT NULL,user_id INTEGER NOT NULL,added_by INTEGER NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS password_resets (id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL,token_hash TEXT NOT NULL UNIQUE,expires_at TEXT NOT NULL,used_at TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS audit_log (id INTEGER PRIMARY KEY AUTOINCREMENT,actor_user_id INTEGER,action TEXT NOT NULL,target_type TEXT,target_id INTEGER,detail TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS staff_documents (id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL,kind TEXT NOT NULL,object_key TEXT NOT NULL UNIQUE,original_name TEXT NOT NULL,content_type TEXT NOT NULL,size_bytes INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'stored',uploaded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,downloaded_at TEXT,downloaded_by INTEGER,deleted_at TEXT)")
  ]);
}
async function audit(env,actor,action,targetType='',targetId=null,detail=''){try{await ensureOperationsSchema(env);await env.DB.prepare("INSERT INTO audit_log (actor_user_id,action,target_type,target_id,detail) VALUES (?,?,?,?,?)").bind(actor?.id||null,action,targetType,targetId,detail.slice(0,1000)).run()}catch(error){console.error('Audit write failed',String(error))}}
async function availability(env,user){await ensureOperationsSchema(env);const rows=await env.DB.prepare("SELECT day_of_week,available,note FROM staff_availability WHERE user_id=? ORDER BY day_of_week").bind(user.id).all();return respond({availability:rows.results})}
async function saveAvailability(request,env,user){const body=await request.json(),days=Array.isArray(body.days)?body.days:[];if(days.some(d=>!Number.isInteger(Number(d.day))||Number(d.day)<0||Number(d.day)>6))return respond({error:'Availability contains an invalid day.'},400);await ensureOperationsSchema(env);await env.DB.batch(days.map(d=>env.DB.prepare("INSERT INTO staff_availability (user_id,day_of_week,available,note,updated_at) VALUES (?,?,?,?,CURRENT_TIMESTAMP) ON CONFLICT(user_id,day_of_week) DO UPDATE SET available=excluded.available,note=excluded.note,updated_at=CURRENT_TIMESTAMP").bind(user.id,Number(d.day),d.available?1:0,String(d.note||'').slice(0,200))));await audit(env,user,'availability.updated','user',user.id,'Weekly availability updated');return respond({ok:true})}
async function calendar(env,user){const rows=await env.DB.prepare("SELECT e.id,e.title,e.venue,e.starts_at,e.status,a.status assignment_status,r.title role_title FROM shift_assignments a JOIN events e ON e.id=a.event_id JOIN event_roles r ON r.id=a.role_id WHERE a.user_id=? AND a.status IN ('requested','confirmed') ORDER BY e.starts_at").bind(user.id).all();return respond({shifts:rows.results})}
async function myDocuments(env,user){await ensureOperationsSchema(env);const rows=await env.DB.prepare("SELECT id,kind,original_name,status,uploaded_at,downloaded_at,deleted_at FROM staff_documents WHERE user_id=? ORDER BY id DESC").bind(user.id).all();return respond({configured:Boolean(env.DOCUMENTS),documents:rows.results})}
async function uploadBankConfirmation(request,env,user){if(!env.DOCUMENTS)return respond({error:'Secure document storage is not connected yet.'},503);await ensureOperationsSchema(env);const form=await request.formData(),file=form.get('file');if(!(file instanceof File))return respond({error:'Choose a bank confirmation file.'},400);if(file.size>8*1024*1024)return respond({error:'File must be 8 MB or smaller.'},400);const allowed=['application/pdf','image/jpeg','image/png'];if(!allowed.includes(file.type))return respond({error:'Upload a PDF, JPG or PNG bank confirmation.'},400);const key='bank-confirmations/'+user.id+'/'+crypto.randomUUID();await env.DOCUMENTS.put(key,file.stream(),{httpMetadata:{contentType:file.type,contentDisposition:'attachment; filename="'+safeFileName(file.name)+'"'}});await env.DB.prepare("UPDATE staff_documents SET status='superseded' WHERE user_id=? AND kind='bank_confirmation' AND status='stored'").bind(user.id).run();await env.DB.prepare("INSERT INTO staff_documents (user_id,kind,object_key,original_name,content_type,size_bytes) VALUES (?,?,?,?,?,?)").bind(user.id,'bank_confirmation',key,safeFileName(file.name),file.type,file.size).run();await audit(env,user,'document.uploaded','user',user.id,'Bank confirmation uploaded');return respond({ok:true})}
async function documents(env){await ensureOperationsSchema(env);const rows=await env.DB.prepare("SELECT d.id,d.kind,d.original_name,d.size_bytes,d.status,d.uploaded_at,u.name,u.surname,u.email FROM staff_documents d JOIN users u ON u.id=d.user_id WHERE d.status='stored' ORDER BY d.uploaded_at DESC").all();return respond({configured:Boolean(env.DOCUMENTS),documents:rows.results})}
async function downloadDocument(env,user,id){if(!env.DOCUMENTS)return respond({error:'Secure document storage is not connected yet.'},503);await ensureOperationsSchema(env);const doc=await env.DB.prepare("SELECT * FROM staff_documents WHERE id=? AND status='stored'").bind(id).first();if(!doc)return respond({error:'Document is unavailable.'},404);const object=await env.DOCUMENTS.get(doc.object_key);if(!object)return respond({error:'Document no longer exists.'},404);await env.DOCUMENTS.delete(doc.object_key);await env.DB.prepare("UPDATE staff_documents SET status='downloaded_deleted',downloaded_at=CURRENT_TIMESTAMP,downloaded_by=?,deleted_at=CURRENT_TIMESTAMP WHERE id=?").bind(user.id,id).run();await audit(env,user,'document.downloaded_and_deleted','document',id,doc.original_name);return new Response(object.body,{headers:{'Content-Type':doc.content_type,'Content-Disposition':'attachment; filename="'+safeFileName(doc.original_name)+'"','Cache-Control':'no-store'}})}
async function expireSecureDocuments(env){if(!env.DOCUMENTS)return;try{await ensureOperationsSchema(env);const stale=await env.DB.prepare("SELECT id,object_key FROM staff_documents WHERE status='stored' AND uploaded_at < datetime('now','-30 days')").all();await Promise.all(stale.results.map(async doc=>{await env.DOCUMENTS.delete(doc.object_key);await env.DB.prepare("UPDATE staff_documents SET status='expired_deleted',deleted_at=CURRENT_TIMESTAMP WHERE id=?").bind(doc.id).run();await audit(env,null,'document.expired_deleted','document',doc.id,'30 day retention reached')}))}catch(error){console.error('Secure document cleanup failed',String(error))}}
function safeFileName(value){return String(value||'document').replace(/[^a-zA-Z0-9._ -]/g,'_').slice(0,120)}
async function requestPasswordReset(request,env){const body=await request.json(),emailAddress=String(body.email||'').trim().toLowerCase();if(!emailAddress)return respond({error:'Enter your email address.'},400);await ensureOperationsSchema(env);const user=await env.DB.prepare("SELECT id,email FROM users WHERE email=? AND status='active'").bind(emailAddress).first();if(user){const token=crypto.randomUUID()+crypto.randomUUID(),hash=await tokenHash(token),expires=new Date(Date.now()+30*60*1000).toISOString();await env.DB.prepare("DELETE FROM password_resets WHERE user_id=? OR expires_at < datetime('now')").bind(user.id).run();await env.DB.prepare("INSERT INTO password_resets (user_id,token_hash,expires_at) VALUES (?,?,?)").bind(user.id,hash,expires).run();const link=new URL('/?reset='+encodeURIComponent(token),'https://troopcloud-pilot.tm-reprint-3a711580.workers.dev').toString();await email(env,user.id,'Reset your TroopCloud password','Use this secure link within 30 minutes to choose a new password: '+link,user.email);await audit(env,null,'password_reset.requested','user',user.id,'')};return respond({ok:true,message:'If that account exists, a password-reset email has been sent.'})}
async function confirmPasswordReset(request,env){const body=await request.json(),token=String(body.token||''),password=String(body.password||'');if(!token||password.length<10)return respond({error:'Use a valid reset link and a password of at least 10 characters.'},400);await ensureOperationsSchema(env);const row=await env.DB.prepare("SELECT * FROM password_resets WHERE token_hash=? AND used_at IS NULL AND expires_at > datetime('now')").bind(await tokenHash(token)).first();if(!row)return respond({error:'This reset link is invalid or has expired.'},400);const pass=await passwordHash(password);await env.DB.batch([env.DB.prepare("UPDATE users SET password_hash=?,password_salt=? WHERE id=?").bind(pass.hash,pass.salt,row.user_id),env.DB.prepare("UPDATE password_resets SET used_at=CURRENT_TIMESTAMP WHERE id=?").bind(row.id),env.DB.prepare("DELETE FROM sessions WHERE user_id=?").bind(row.user_id)]);await audit(env,{id:row.user_id},'password_reset.completed','user',row.user_id,'');return respond({ok:true})}
async function tokenHash(value){const digest=await crypto.subtle.digest('SHA-256',encoder.encode(value));return base64(digest)}

async function register(request, env) {
  const body = await request.json(), fields = ['name','surname','mobile','email','password'];
  if (!fields.every(k => typeof body[k] === 'string' && body[k].trim())) return respond({ error: 'Complete every field.' }, 400);
  if (body.password.length < 10) return respond({ error: 'Use a password with at least 10 characters.' }, 400);
  const pass = await passwordHash(body.password);
  try {
    const created=await env.DB.prepare('INSERT INTO users (name,surname,mobile,email,password_hash,password_salt) VALUES (?,?,?,?,?,?)').bind(body.name.trim(),body.surname.trim(),body.mobile.trim(),body.email.trim().toLowerCase(),pass.hash,pass.salt).run();
    await email(env, null, 'New TroopCloud registration', body.name.trim() + ' ' + body.surname.trim() + ' is waiting for approval.', env.SUPERVISOR_EMAIL);
    await email(env, created.meta.last_row_id, 'TroopCloud registration received', 'Thanks for registering. A supervisor will review your profile before you can select event shifts.', body.email.trim().toLowerCase());
    await pushSupervisors(env,'New staff registration',body.name.trim()+' '+body.surname.trim()+' is waiting for approval.','/');
    return respond({ ok:true, message:'Registration received. A supervisor will approve your account.' }, 201);
  } catch { return respond({ error:'This email address is already registered.' },409); }
}

async function setup(request, env) {
  const body = await request.json();
  const count = await env.DB.prepare("SELECT COUNT(*) AS total FROM users WHERE role='supervisor'").first();
  if (count.total || !env.BOOTSTRAP_KEY || body.bootstrapKey !== env.BOOTSTRAP_KEY) return respond({ error:'Setup is unavailable.' },403);
  const fields = ['name','surname','mobile','email','password'];
  if (!fields.every(k => typeof body[k] === 'string' && body[k].trim())) return respond({ error:'Complete every field.' },400);
  const pass = await passwordHash(body.password);
  await env.DB.prepare("INSERT INTO users (name,surname,mobile,email,password_hash,password_salt,role,status,tier) VALUES (?,?,?,?,?,?, 'supervisor','active',3)").bind(body.name.trim(),body.surname.trim(),body.mobile.trim(),body.email.trim().toLowerCase(),pass.hash,pass.salt).run();
  return respond({ ok:true, message:'Supervisor account created. You can now sign in.' },201);
}

async function login(request, env) {
  const body = await request.json(), emailAddress = String(body.email || '').trim().toLowerCase();
  const user = await env.DB.prepare('SELECT * FROM users WHERE email=?').bind(emailAddress).first();
  if (!user || !(await passwordMatch(body.password || '', user.password_salt, user.password_hash))) return respond({ error:'Incorrect email or password.' },401);
  if (user.status === 'pending') return respond({ error:'Your registration is awaiting supervisor approval.' },403);
  if (user.status !== 'active') return respond({ error:'This account is unavailable.' },403);
  const previous=await me(request,env); if(previous){await ensurePushSchema(env);await env.DB.prepare('DELETE FROM push_subscriptions WHERE user_id=?').bind(previous.id).run();}
  const token = crypto.randomUUID() + crypto.randomUUID(), expires = new Date(Date.now()+1209600000).toISOString();
  await env.DB.prepare('INSERT INTO sessions (token,user_id,expires_at) VALUES (?,?,?)').bind(token,user.id,expires).run();
  return respond({ user:clean(user) },200,{ 'Set-Cookie':'tc_session='+token+'; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=1209600' });
}
async function logout(request,env) { const user=await me(request,env),token=cookie(request,'tc_session'); if(user){await ensurePushSchema(env);await env.DB.prepare('DELETE FROM push_subscriptions WHERE user_id=?').bind(user.id).run();} if(token) await env.DB.prepare('DELETE FROM sessions WHERE token=?').bind(token).run(); return respond({ok:true},200,{ 'Set-Cookie':'tc_session=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0' }); }
async function me(request,env) { const token=cookie(request,'tc_session'); if(!token)return null; const user=await env.DB.prepare("SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires_at > datetime('now')").bind(token).first(); return user?clean(user):null; }

async function events(env,user) {
  const result=await env.DB.prepare("SELECT e.id,e.title,e.venue,e.starts_at,e.status,r.id role_id,r.title role_title,r.tier,r.capacity,(SELECT COUNT(*) FROM shift_assignments a WHERE a.role_id=r.id AND a.status='confirmed') assigned,(SELECT status FROM shift_assignments a WHERE a.event_id=e.id AND a.user_id=? LIMIT 1) my_status FROM events e JOIN event_roles r ON r.event_id=e.id WHERE e.status IN ('open','closed') ORDER BY e.starts_at,r.tier DESC").bind(user.id).all();
  const grouped=new Map();
  for(const row of result.results){if(!grouped.has(row.id))grouped.set(row.id,{id:row.id,title:row.title,venue:row.venue,startsAt:row.starts_at,status:row.status,myStatus:row.my_status,roles:[]});grouped.get(row.id).roles.push({id:row.role_id,title:row.role_title,tier:row.tier,capacity:row.capacity,assigned:row.assigned});}
  return respond({events:[...grouped.values()]});
}
async function shifts(env,user) { const result=await env.DB.prepare("SELECT e.id event_id,e.title,e.venue,e.starts_at,e.status,a.status assignment_status,a.cancel_reason,r.title role_title,r.tier FROM shift_assignments a JOIN events e ON e.id=a.event_id JOIN event_roles r ON r.id=a.role_id WHERE a.user_id=? ORDER BY e.starts_at").bind(user.id).all(); return respond({shifts:result.results}); }
async function profile(env,user) { const result=await env.DB.prepare('SELECT region,has_transport,emergency_name,emergency_phone,event_experience,profile_completed,terms_accepted_at FROM users WHERE id=?').bind(user.id).first(); const shifts=await env.DB.prepare("SELECT e.id,e.title,e.venue,e.starts_at,e.status,r.title role_title,r.tier,s.name supervisor_name,s.surname supervisor_surname,s.email supervisor_email FROM shift_assignments a JOIN events e ON e.id=a.event_id JOIN event_roles r ON r.id=a.role_id LEFT JOIN users s ON s.id=e.supervisor_id WHERE a.user_id=? AND a.status='confirmed' ORDER BY e.starts_at").bind(user.id).all(); const rating=await env.DB.prepare('SELECT ROUND(AVG(attendance),1) attendance,ROUND(AVG(readiness),1) readiness,ROUND(AVG(service),1) service,COUNT(*) assessments FROM supervisor_ratings WHERE staff_user_id=?').bind(user.id).first(); const recognition=await env.DB.prepare("SELECT COUNT(*) total FROM peer_feedback WHERE to_user_id=? AND kind='trooper'").bind(user.id).first(); return respond({profile:result,shifts:shifts.results,rating,recognition:Number(recognition.total||0)}); }
async function saveProfile(request,env,user) { const body=await request.json(); const region=String(body.region||'').trim(), emergencyName=String(body.emergencyName||'').trim(), emergencyPhone=String(body.emergencyPhone||'').trim(), experience=String(body.experience||'').trim(),name=String(body.name||user.name).trim(),surname=String(body.surname||user.surname).trim(),mobile=String(body.mobile||user.mobile).trim(); if(!name||!surname||!mobile||!region||!emergencyName||!emergencyPhone||!body.termsAccepted)return respond({error:'Complete the required fields and accept the staffing policy.'},400); await env.DB.prepare("UPDATE users SET name=?,surname=?,mobile=?,region=?,has_transport=?,emergency_name=?,emergency_phone=?,event_experience=?,profile_completed=1,terms_accepted_at=COALESCE(terms_accepted_at,CURRENT_TIMESTAMP) WHERE id=?").bind(name,surname,mobile,region,body.hasTransport?1:0,emergencyName,emergencyPhone,experience.slice(0,1200),user.id).run(); return respond({ok:true}); }
async function join(request,env,user,eventId) {
  if(user.role==='supervisor')return respond({error:'Supervisor accounts manage staffing and cannot request staff roles. Assign yourself as the event supervisor from the roster.'},403);
  const body=await request.json(), role=await env.DB.prepare("SELECT r.*,e.title event_title FROM event_roles r JOIN events e ON e.id=r.event_id WHERE r.id=? AND r.event_id=? AND e.status='open'").bind(body.roleId,eventId).first();
  if(!role)return respond({error:'This role is unavailable.'},400); if(user.tier<role.tier)return respond({error:'This role requires Tier '+role.tier+'.'},403);
  const count=await env.DB.prepare("SELECT COUNT(*) AS total FROM shift_assignments WHERE role_id=? AND status='confirmed'").bind(role.id).first(); if(count.total>=role.capacity)return respond({error:'That role has filled.'},409);
  try { await env.DB.prepare("INSERT INTO shift_assignments (event_id,role_id,user_id,status) VALUES (?,?,?,'requested')").bind(eventId,role.id,user.id).run(); } catch { return respond({error:'You already have an application for this event.'},409); }
  await email(env,user.id,'Shift request received: '+role.event_title,'Your request for '+role.title+' is awaiting supervisor approval.',user.email); await email(env,null,'New shift request: '+role.event_title,user.name+' '+user.surname+' requested '+role.title+' (Tier '+user.tier+').',env.SUPERVISOR_EMAIL); await pushSupervisors(env,'New shift request: '+role.event_title,user.name+' '+user.surname+' requested '+role.title+'.','/'); return respond({ok:true});
}
async function cancel(request,env,user,eventId) {
  const body=await request.json(), assignment=await env.DB.prepare("SELECT a.id,e.title,r.title role_title FROM shift_assignments a JOIN events e ON e.id=a.event_id JOIN event_roles r ON r.id=a.role_id WHERE a.event_id=? AND a.user_id=? AND a.status IN ('requested','confirmed')").bind(eventId,user.id).first();
  if(!assignment)return respond({error:'No active shift found.'},404); const reason=String(body.reason||'').slice(0,500); await env.DB.prepare("UPDATE shift_assignments SET status='cancelled',cancel_reason=? WHERE id=?").bind(reason,assignment.id).run(); await email(env,null,'Shift cancelled: '+assignment.title,user.name+' '+user.surname+' cancelled '+assignment.role_title+'. Reason: '+(reason||'Not provided'),env.SUPERVISOR_EMAIL); await pushSupervisors(env,'Shift cancelled: '+assignment.title,user.name+' cancelled '+assignment.role_title+'.','/'); return respond({ok:true});
}
async function member(env,eventId,userId){return env.DB.prepare("SELECT 1 FROM shift_assignments WHERE event_id=? AND user_id=? AND status='confirmed'").bind(eventId,userId).first();}
async function messages(env,user,eventId){if(!await member(env,eventId,user.id))return respond({error:'Join this event to view its group.'},403);const result=await env.DB.prepare("SELECT m.id,m.body,m.created_at,u.name,u.surname FROM event_messages m JOIN users u ON u.id=m.user_id WHERE m.event_id=? ORDER BY m.created_at").bind(eventId).all();return respond({messages:result.results});}
async function message(request,env,user,eventId){if(!await member(env,eventId,user.id))return respond({error:'Join this event to post.'},403);const body=await request.json(), text=String(body.body||'').trim();if(!text)return respond({error:'Write a message first.'},400);await env.DB.prepare("INSERT INTO event_messages (event_id,user_id,body) VALUES (?,?,?)").bind(eventId,user.id,text.slice(0,1000)).run();const event=await env.DB.prepare('SELECT title FROM events WHERE id=?').bind(eventId).first();await pushConfirmedCrew(env,eventId,'New crew message: '+(event?.title||'TroopCloud'),user.name+': '+text.slice(0,110),'/',user.id);return respond({ok:true});}
async function crew(env,user,eventId){if(!await member(env,eventId,user.id)&&user.role!=='supervisor')return respond({error:'Join this event to view its crew.'},403);const result=await env.DB.prepare("SELECT u.id,u.name,u.surname,u.tier,r.title role_title FROM shift_assignments a JOIN users u ON u.id=a.user_id JOIN event_roles r ON r.id=a.role_id WHERE a.event_id=? AND a.status='confirmed'").bind(eventId).all();return respond({crew:result.results});}
async function peer(request,env,user,eventId){const body=await request.json(),event=await env.DB.prepare("SELECT status FROM events WHERE id=?").bind(eventId).first();if(!event||event.status!=='completed')return respond({error:'Peer feedback opens when an event is completed.'},400);if(!await member(env,eventId,user.id)||!await member(env,eventId,body.toUserId))return respond({error:'Feedback is limited to crew who worked this event.'},403);if(Number(body.toUserId)===user.id||!['trooper','needs_support'].includes(body.kind))return respond({error:'Choose a valid co-worker and feedback type.'},400);await env.DB.prepare("INSERT OR REPLACE INTO peer_feedback (event_id,from_user_id,to_user_id,kind) VALUES (?,?,?,?)").bind(eventId,user.id,body.toUserId,body.kind).run();return respond({ok:true});}
async function pending(env){const result=await env.DB.prepare("SELECT id,name,surname,mobile,email,created_at FROM users WHERE status='pending' ORDER BY created_at").all();return respond({users:result.results});}
async function approve(env,actor,id){const user=await env.DB.prepare("SELECT * FROM users WHERE id=? AND status='pending'").bind(id).first();if(!user)return respond({error:'Staff member not found.'},404);await env.DB.prepare("UPDATE users SET status='active' WHERE id=?").bind(id).run();await email(env,user.id,'Your TroopCloud account is approved','You can now sign in and select available event roles.',user.email);await push(env,user.id,'Your TroopCloud account is approved','You can now sign in and select available event roles.','/');await audit(env,actor,'staff.approved','user',id,user.email);return respond({ok:true});}
async function staffDirectory(env){const result=await env.DB.prepare("SELECT u.id,u.name,u.surname,u.email,u.mobile,u.role,u.status,u.tier,u.region,u.has_transport,u.profile_completed,u.created_at,COUNT(DISTINCT a.id) shifts,ROUND(AVG((r.attendance+r.readiness+r.service)/3.0),1) rating FROM users u LEFT JOIN shift_assignments a ON a.user_id=u.id AND a.status='confirmed' LEFT JOIN supervisor_ratings r ON r.staff_user_id=u.id WHERE u.role='staff' GROUP BY u.id ORDER BY u.status,u.name,u.surname").all();return respond({staff:result.results});}
async function staffStatus(request,env,actor,id){const body=await request.json(),status=body.status;if(!['active','disabled'].includes(status))return respond({error:'Choose a valid account status.'},400);const staff=await env.DB.prepare("SELECT id,email,name FROM users WHERE id=? AND role='staff'").bind(id).first();if(!staff)return respond({error:'Staff member not found.'},404);await env.DB.prepare('UPDATE users SET status=? WHERE id=?').bind(status,id).run();if(status==='active')await email(env,id,'Your TroopCloud access is active','Your account has been activated. You can sign in and select available shifts.',staff.email);await audit(env,actor,'staff.status_changed','user',id,status);return respond({ok:true});}
async function staffTier(request,env,actor,id){const body=await request.json(),tier=Number(body.tier);if(![1,2,3].includes(tier))return respond({error:'Tier must be 1, 2 or 3.'},400);const staff=await env.DB.prepare("SELECT id,email FROM users WHERE id=? AND role='staff'").bind(id).first();if(!staff)return respond({error:'Staff member not found.'},404);await env.DB.prepare('UPDATE users SET tier=? WHERE id=?').bind(tier,id).run();await email(env,id,'Your TroopCloud tier was updated','A supervisor updated your role eligibility to Tier '+tier+'.',staff.email);await push(env,id,'Your TroopCloud tier was updated','A supervisor updated your role eligibility to Tier '+tier+'.','/');await audit(env,actor,'staff.tier_changed','user',id,'Tier '+tier);return respond({ok:true});}
async function operations(env,user){await ensureOperationsSchema(env);const [upcoming,gaps,pending,noShows]=await Promise.all([env.DB.prepare("SELECT id,title,venue,starts_at FROM events WHERE status='open' AND starts_at>=datetime('now') ORDER BY starts_at LIMIT 8").all(),env.DB.prepare("SELECT e.id event_id,e.title,r.id role_id,r.title role_title,r.capacity,COUNT(a.id) confirmed,MAX(r.tier) tier FROM event_roles r JOIN events e ON e.id=r.event_id LEFT JOIN shift_assignments a ON a.role_id=r.id AND a.status='confirmed' WHERE e.status='open' AND e.starts_at>=datetime('now') GROUP BY r.id HAVING COUNT(a.id)<r.capacity ORDER BY e.starts_at,r.tier DESC").all(),env.DB.prepare("SELECT COUNT(*) total FROM shift_assignments WHERE status='requested'").first(),env.DB.prepare("SELECT COUNT(*) total FROM shift_assignments a JOIN events e ON e.id=a.event_id LEFT JOIN attendance t ON t.event_id=a.event_id AND t.user_id=a.user_id WHERE a.status='confirmed' AND e.status='completed' AND (t.status IS NULL OR t.status='no_show')").first()]);await audit(env,user,'operations.viewed','dashboard',null,'');return respond({upcoming:upcoming.results,gaps:gaps.results,pending:Number(pending.total||0),noShows:Number(noShows.total||0)})}
async function reports(env,user){await ensureOperationsSchema(env);const [staff,event,tier,recognition]=await Promise.all([env.DB.prepare("SELECT u.id,u.name,u.surname,u.tier,COUNT(DISTINCT a.id) shifts,ROUND(AVG((r.attendance+r.readiness+r.service)/3.0),1) rating,SUM(CASE WHEN t.status='checked_in' THEN 1 ELSE 0 END) attended,SUM(CASE WHEN t.status='late' THEN 1 ELSE 0 END) late,SUM(CASE WHEN t.status='no_show' THEN 1 ELSE 0 END) no_show FROM users u LEFT JOIN shift_assignments a ON a.user_id=u.id AND a.status='confirmed' LEFT JOIN supervisor_ratings r ON r.staff_user_id=u.id LEFT JOIN attendance t ON t.user_id=u.id AND t.event_id=a.event_id WHERE u.role='staff' GROUP BY u.id ORDER BY no_show ASC,rating DESC,u.name LIMIT 100").all(),env.DB.prepare("SELECT e.id,e.title,e.starts_at,e.status,COUNT(DISTINCT a.id) crew,COUNT(DISTINCT t.user_id) checked_in,ROUND(AVG((r.attendance+r.readiness+r.service)/3.0),1) crew_rating FROM events e LEFT JOIN shift_assignments a ON a.event_id=e.id AND a.status='confirmed' LEFT JOIN attendance t ON t.event_id=e.id AND t.status IN ('checked_in','late') LEFT JOIN supervisor_ratings r ON r.event_id=e.id GROUP BY e.id ORDER BY e.starts_at DESC LIMIT 50").all(),env.DB.prepare("SELECT tier,COUNT(*) total FROM users WHERE role='staff' GROUP BY tier ORDER BY tier").all(),env.DB.prepare("SELECT u.name,u.surname,COUNT(p.id) recognition FROM users u LEFT JOIN peer_feedback p ON p.to_user_id=u.id AND p.kind='trooper' WHERE u.role='staff' GROUP BY u.id HAVING COUNT(p.id)>0 ORDER BY recognition DESC LIMIT 10").all()]);await audit(env,user,'reports.viewed','reports',null,'');return respond({staff:staff.results,events:event.results,tiers:tier.results,recognition:recognition.results})}
async function auditTrail(env){await ensureOperationsSchema(env);const rows=await env.DB.prepare("SELECT a.*,u.name,u.surname FROM audit_log a LEFT JOIN users u ON u.id=a.actor_user_id ORDER BY a.id DESC LIMIT 100").all();return respond({entries:rows.results})}
async function roster(env,eventId){await ensureOperationsSchema(env);const event=await env.DB.prepare('SELECT e.id,e.title,e.venue,e.starts_at,e.status,s.name supervisor_name,s.surname supervisor_surname FROM events e LEFT JOIN users s ON s.id=e.supervisor_id WHERE e.id=?').bind(eventId).first();if(!event)return respond({error:'Event not found.'},404);const crew=await env.DB.prepare("SELECT a.id,a.status,a.created_at,u.id user_id,u.name,u.surname,u.email,u.mobile,u.tier,r.id role_id,r.title role_title,t.status attendance_status,w.assignment_id standby FROM shift_assignments a JOIN users u ON u.id=a.user_id JOIN event_roles r ON r.id=a.role_id LEFT JOIN attendance t ON t.event_id=a.event_id AND t.user_id=a.user_id LEFT JOIN assignment_waitlist w ON w.assignment_id=a.id WHERE a.event_id=? ORDER BY CASE a.status WHEN 'requested' THEN 0 WHEN 'confirmed' THEN 1 ELSE 2 END,r.tier DESC,a.created_at ASC").bind(eventId).all();const suggestions=await env.DB.prepare("SELECT u.id,u.name,u.surname,u.tier,r.title role_title FROM event_roles r JOIN users u ON u.role='staff' AND u.status='active' AND u.tier>=r.tier LEFT JOIN shift_assignments a ON a.event_id=r.event_id AND a.user_id=u.id AND a.status IN ('requested','confirmed') WHERE r.event_id=? AND a.id IS NULL ORDER BY u.tier DESC,u.name LIMIT 30").bind(eventId).all();return respond({event,crew:crew.results,suggestions:suggestions.results});}
async function approveAssignment(env,actor,id){const assignment=await env.DB.prepare("SELECT a.id,a.role_id,a.user_id,a.status,u.email,u.name,r.title role_title,r.tier,r.capacity,e.title event_title FROM shift_assignments a JOIN users u ON u.id=a.user_id JOIN event_roles r ON r.id=a.role_id JOIN events e ON e.id=a.event_id WHERE a.id=?").bind(id).first();if(!assignment||assignment.status!=='requested')return respond({error:'Application not found.'},404);const member=await env.DB.prepare('SELECT tier,status FROM users WHERE id=?').bind(assignment.user_id).first();if(member.status!=='active'||member.tier<assignment.tier)return respond({error:'This staff member no longer qualifies for this role.'},400);const count=await env.DB.prepare("SELECT COUNT(*) total FROM shift_assignments WHERE role_id=? AND status='confirmed'").bind(assignment.role_id).first();if(count.total>=assignment.capacity)return respond({error:'This role is already full.'},409);await env.DB.prepare("UPDATE shift_assignments SET status='confirmed' WHERE id=?").bind(id).run();await email(env,assignment.user_id,'Shift confirmed: '+assignment.event_title,'You are confirmed as '+assignment.role_title+'.',assignment.email);await push(env,assignment.user_id,'Shift confirmed: '+assignment.event_title,'You are confirmed as '+assignment.role_title+'.','/');await audit(env,actor,'assignment.approved','assignment',id,assignment.event_title);return respond({ok:true});}
async function declineAssignment(env,actor,id){const assignment=await env.DB.prepare("SELECT a.id,a.status,a.user_id,u.email,e.title event_title FROM shift_assignments a JOIN users u ON u.id=a.user_id JOIN events e ON e.id=a.event_id WHERE a.id=?").bind(id).first();if(!assignment||assignment.status!=='requested')return respond({error:'Application not found.'},404);await env.DB.prepare("UPDATE shift_assignments SET status='declined' WHERE id=?").bind(id).run();await email(env,assignment.user_id,'Shift request update: '+assignment.event_title,'Your shift request was not selected for this event.',assignment.email);await push(env,assignment.user_id,'Shift request update: '+assignment.event_title,'Your shift request was not selected for this event.','/');await audit(env,actor,'assignment.declined','assignment',id,assignment.event_title);return respond({ok:true});}
async function standbyAssignment(env,user,id){await ensureOperationsSchema(env);const assignment=await env.DB.prepare("SELECT id,event_id,role_id,user_id,status FROM shift_assignments WHERE id=?").bind(id).first();if(!assignment||assignment.status!=='requested')return respond({error:'Only an active request can be placed on standby.'},404);await env.DB.prepare("INSERT OR REPLACE INTO assignment_waitlist (assignment_id,event_id,role_id,user_id,added_by) VALUES (?,?,?,?,?)").bind(id,assignment.event_id,assignment.role_id,assignment.user_id,user.id).run();await audit(env,user,'assignment.standby','assignment',id,'');return respond({ok:true});}
async function recordAttendance(request,env,user,eventId){await ensureOperationsSchema(env);const body=await request.json(),staffUserId=Number(body.staffUserId),status=String(body.status||'');if(!['checked_in','late','no_show'].includes(status)||!await member(env,eventId,staffUserId))return respond({error:'Choose a confirmed crew member and valid attendance status.'},400);await env.DB.prepare("INSERT INTO attendance (event_id,user_id,status,note,recorded_by,recorded_at) VALUES (?,?,?,?,?,CURRENT_TIMESTAMP) ON CONFLICT(event_id,user_id) DO UPDATE SET status=excluded.status,note=excluded.note,recorded_by=excluded.recorded_by,recorded_at=CURRENT_TIMESTAMP").bind(eventId,staffUserId,status,String(body.note||'').slice(0,500),user.id).run();await audit(env,user,'attendance.recorded','event',eventId,status+' for user '+staffUserId);return respond({ok:true});}
async function assignSupervisor(env,user,eventId){const event=await env.DB.prepare('SELECT id FROM events WHERE id=?').bind(eventId).first();if(!event)return respond({error:'Event not found.'},404);await env.DB.prepare('UPDATE events SET supervisor_id=? WHERE id=?').bind(user.id,eventId).run();return respond({ok:true});}
async function updateEvent(request,env,eventId){const body=await request.json();if(!body.title||!body.venue||!body.startsAt)return respond({error:'Event title, venue and date are required.'},400);const event=await env.DB.prepare('SELECT id FROM events WHERE id=?').bind(eventId).first();if(!event)return respond({error:'Event not found.'},404);const title=String(body.title).trim(),venue=String(body.venue).trim();await env.DB.prepare('UPDATE events SET title=?,venue=?,starts_at=? WHERE id=?').bind(title,venue,body.startsAt,eventId).run();await pushConfirmedCrew(env,eventId,'Shift updated: '+title,'Your shift details have changed. Check TroopCloud for the latest time and venue.');return respond({ok:true});}
async function eventStatus(request,env,eventId){const body=await request.json(),status=body.status;if(!['open','closed','cancelled'].includes(status))return respond({error:'Choose a valid event status.'},400);const event=await env.DB.prepare('SELECT id,title,venue FROM events WHERE id=?').bind(eventId).first();if(!event)return respond({error:'Event not found.'},404);await env.DB.prepare('UPDATE events SET status=? WHERE id=?').bind(status,eventId).run();if(status==='open')await pushEligibleStaff(env,eventId,'New shifts available: '+event.title,'Roles are open at '+event.venue+'. Choose your shift in TroopCloud.');if(status==='cancelled')await pushConfirmedCrew(env,eventId,'Event cancelled: '+event.title,'This event has been cancelled. Check TroopCloud for details.');return respond({ok:true});}
async function createEvent(request,env,user){const body=await request.json();if(!body.title||!body.venue||!body.startsAt||!Array.isArray(body.roles)||!body.roles.length)return respond({error:'Add an event, venue, time and at least one role.'},400);const result=await env.DB.prepare("INSERT INTO events (title,venue,starts_at,created_by,supervisor_id) VALUES (?,?,?,?,?)").bind(body.title,body.venue,body.startsAt,user.id,user.id).run();const eventId=result.meta.last_row_id;const statements=body.roles.map(r=>env.DB.prepare("INSERT INTO event_roles (event_id,title,tier,capacity) VALUES (?,?,?,?)").bind(eventId,r.title,Number(r.tier),Number(r.capacity)));await env.DB.batch(statements);await pushEligibleStaff(env,eventId,'New shifts available: '+body.title,'Roles are open at '+body.venue+'. Choose your shift in TroopCloud.');return respond({ok:true,id:eventId},201);}
async function complete(env,eventId){const event=await env.DB.prepare("SELECT id FROM events WHERE id=? AND status='open'").bind(eventId).first();if(!event)return respond({error:'Only open events can be completed.'},400);await env.DB.prepare("UPDATE events SET status='completed' WHERE id=?").bind(eventId).run();return respond({ok:true});}
async function rating(request,env,user,eventId){const body=await request.json(),scores=['attendance','readiness','service'];if(!scores.every(k=>Number(body[k])>=1&&Number(body[k])<=5))return respond({error:'Each score must be between 1 and 5.'},400);if(!await member(env,eventId,body.staffUserId))return respond({error:'That staff member did not work this event.'},400);await env.DB.prepare("INSERT OR REPLACE INTO supervisor_ratings (event_id,supervisor_id,staff_user_id,attendance,readiness,service,note) VALUES (?,?,?,?,?,?,?)").bind(eventId,user.id,body.staffUserId,body.attendance,body.readiness,body.service,String(body.note||'').slice(0,1000)).run();return respond({ok:true});}

async function email(env,userId,subject,body,to){const enabled=Boolean(to&&((env.BREVO_API_KEY&&env.BREVO_FROM_EMAIL)||(env.RESEND_API_KEY&&env.RESEND_FROM)));const log=await env.DB.prepare("INSERT INTO notification_log (user_id,channel,subject,body,status) VALUES (?,?,?,?,?)").bind(userId,'email',subject,body,enabled?'sending':'queued').run();if(!enabled)return;const htmlContent=emailDesign(subject,body);if(env.BREVO_API_KEY&&env.BREVO_FROM_EMAIL){const sent=await fetch('https://api.brevo.com/v3/smtp/email',{method:'POST',headers:{'api-key':env.BREVO_API_KEY,'Content-Type':'application/json'},body:JSON.stringify({sender:{email:env.BREVO_FROM_EMAIL,name:env.BREVO_FROM_NAME||'TroopCloud'},to:[{email:to}],subject,textContent:body,htmlContent})});await env.DB.prepare('UPDATE notification_log SET status=? WHERE id=?').bind(sent.ok?'sent':'failed',log.meta.last_row_id).run();if(!sent.ok)console.error('Brevo rejected notification',await sent.text());return}const sent=await fetch('https://api.resend.com/emails',{method:'POST',headers:{Authorization:'Bearer '+env.RESEND_API_KEY,'Content-Type':'application/json'},body:JSON.stringify({from:env.RESEND_FROM,to,subject,text:body,html:htmlContent})});await env.DB.prepare('UPDATE notification_log SET status=? WHERE id=?').bind(sent.ok?'sent':'failed',log.meta.last_row_id).run();if(!sent.ok)console.error('Resend rejected notification',await sent.text());}
function emailDesign(subject,body){const safe=s=>String(s).replace(/[&<>\"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','\"':'&quot;',"'":'&#39;'}[c]));const tone=/confirmed|approved|active/i.test(subject)?'✓':/cancelled|not selected/i.test(subject)?'!':'•';const label=/shift/i.test(subject)?'SHIFT UPDATE':/tier/i.test(subject)?'TEAM PROFILE':'TROOPCLOUD';return '<!doctype html><html><body style="margin:0;padding:0;background:#f3f6fb;font-family:Arial,Helvetica,sans-serif;color:#102044"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f3f6fb"><tr><td align="center" style="padding:28px 12px"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background:#ffffff;border-radius:18px;overflow:hidden;box-shadow:0 8px 28px rgba(14,32,74,.10)"><tr><td style="padding:26px 34px;background:#071d49;color:#ffffff"><table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td style="font-size:25px;font-weight:700;letter-spacing:-.6px">troop<span style="color:#3c8cff">cloud</span></td><td align="right" style="font-size:11px;font-weight:700;letter-spacing:1.3px;color:#a9c9ff">'+label+'</td></tr></table></td></tr><tr><td style="padding:34px 34px 18px"><div style="width:34px;height:34px;line-height:34px;text-align:center;border-radius:50%;background:#e8f1ff;color:#1766da;font-size:20px;font-weight:700;margin-bottom:18px">'+tone+'</div><h1 style="margin:0 0 14px;font-size:25px;line-height:1.22;color:#102044;letter-spacing:-.5px">'+safe(subject)+'</h1><p style="margin:0;font-size:16px;line-height:1.65;color:#52627e">'+safe(body).replace(/\n/g,'<br>')+'</p></td></tr><tr><td style="padding:16px 34px 32px"><div style="height:1px;background:#e7ebf3;margin-bottom:18px"></div><p style="margin:0;font-size:12px;line-height:1.55;color:#7d899f">This is an automated TroopCloud notification. Please sign in to your account for the latest staffing information.</p></td></tr><tr><td style="padding:16px 34px;background:#f8faff;font-size:12px;color:#7d899f">Built for better event staffing &nbsp;·&nbsp; TroopCloud</td></tr></table></td></tr></table></body></html>'}
function clean(u){return{id:Number(u.id),name:u.name,surname:u.surname,email:u.email,mobile:u.mobile,role:u.role,status:u.status,tier:Number(u.tier)}}
function numberIn(path){const m=path.match(/\d+/);return m?Number(m[0]):0}
function cookie(request,key){const part=request.headers.get('Cookie')?.split(';').map(x=>x.trim()).find(x=>x.startsWith(key+'='));return part?.slice(key.length+1)}
function respond(data,status=200,headers={}){return new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...headers}})}
function base64(bytes){return btoa(String.fromCharCode(...new Uint8Array(bytes)))}
function bytes(value){return Uint8Array.from(atob(value),c=>c.charCodeAt(0))}
async function passwordHash(password,salt){const actualSalt=salt||base64(crypto.getRandomValues(new Uint8Array(16)));const key=await crypto.subtle.importKey('raw',encoder.encode(password),'PBKDF2',false,['deriveBits']);const bits=await crypto.subtle.deriveBits({name:'PBKDF2',salt:bytes(actualSalt),iterations:100000,hash:'SHA-256'},key,256);return{hash:base64(bits),salt:actualSalt}}
async function passwordMatch(password,salt,hash){return (await passwordHash(password,salt)).hash===hash}
