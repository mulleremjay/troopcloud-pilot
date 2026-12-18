import assert from 'node:assert/strict';
import { createHash, pbkdf2Sync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import webpush from 'web-push';
import worker from '../worker.js';

const schema = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');
const sessionToken = 'test-check-in-session';
const eventId = 100;
const userId = 1;

function fixture(t, {
  latitude=null,longitude=null,radius=null,staffTier=1,roleTier=1,confirmed=true,startsInMs=0,pushConfigured=false
} = {}) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(schema);
  db.prepare(`INSERT INTO users (id,name,surname,mobile,email,password_hash,password_salt,role,status,tier)
    VALUES (?,'Test','Crew','0000000000','crew@example.invalid','unused','unused','staff','active',?)`).run(userId,staffTier);
  function addSession(id, token){
    const hash=createHash('sha256').update(token).digest('base64');
    db.prepare('INSERT INTO sessions (token,user_id,expires_at) VALUES (?,?,?)')
      .run(hash,id,new Date(Date.now()+3600000).toISOString());
    return token;
  }
  function addSupervisor(id){
    db.prepare("INSERT INTO users (id,name,surname,mobile,email,password_hash,password_salt,role,status) VALUES (?,'Test','Supervisor','','supervisor-'||?||'@example.invalid','','','supervisor','active')").run(id,id);
    return addSession(id,'supervisor-session-'+id);
  }
  addSession(userId,sessionToken);
  const now = new Date().toISOString();
  const startsAt = new Date(Date.now()+startsInMs).toISOString();
  db.prepare(`INSERT INTO events (id,title,venue,starts_at,call_time,checkin_lat,checkin_lng,checkin_radius_m)
    VALUES (?,'Check-in test','Venue',?,?,?,?,?)`).run(eventId,startsAt,now,latitude,longitude,radius);
  db.prepare("INSERT INTO event_roles (id,event_id,title,tier,capacity) VALUES (100,?,'Crew',?,4)").run(eventId,roleTier);
  if(confirmed){
    db.prepare("INSERT INTO shift_assignments (event_id,role_id,user_id,status) VALUES (?,100,?,'confirmed')").run(eventId,userId);
  }

  const env = {
    ...(pushConfigured?{VAPID_PUBLIC_KEY:'test-public',VAPID_PRIVATE_KEY:'test-private',VAPID_SUBJECT:'mailto:test@example.invalid'}:{}),
    DB: {
    async batch(statements){
      db.exec('BEGIN');
      try{
        const results=[];
        for(const statement of statements)results.push(await statement.run());
        db.exec('COMMIT');
        return results;
      }catch(error){
        db.exec('ROLLBACK');
        throw error;
      }
    },
    prepare(sql) {
    const statement = db.prepare(sql);
    const bind=(...values)=>({
      first:async()=>statement.get(...values)??null,
      all:async()=>({results:statement.all(...values)}),
      run:async()=>{
        const result=statement.run(...values);
        return {meta:{...result,last_row_id:result.lastInsertRowid}};
      }
    });
    return {...bind(),bind};
  } } };
  const request = (suffix = '', body, token = sessionToken) => worker.fetch(new Request('https://troopcloud.test'+(suffix.startsWith('/api/')?suffix:'/api/events/'+eventId+suffix), {
    method: body ? 'POST' : 'GET',
    headers: { Cookie: 'tc_session='+token, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  }),env,{});
  return { db, env, request, addSupervisor };
}

const devOrigin = 'https://dev.troopcloud.test';
const productionOrigin = 'https://troopcloud.test';
const bootstrapKey = 'test-only bootstrap key';
const firstSupervisor = {name:'Dev',surname:'Owner',email:'dev-owner@example.invalid',
  mobile:'0821234567',password:'development test password',bootstrapKey};

function setupRequest(env, origin, path, body, headers={}) {
  return worker.fetch(new Request(origin+path,{
    method:body ? 'POST' : 'GET',headers,body:body ? JSON.stringify(body) : undefined
  }),env,{});
}

test('first supervisor setup is unavailable on production and at the old API path', async t=>{
  const {db,env} = fixture(t);
  env.BOOTSTRAP_KEY=bootstrapKey;
  assert.equal((await setupRequest(env,productionOrigin,'/dev/setup')).status,404);
  assert.equal((await setupRequest(env,productionOrigin,'/api/dev/setup',firstSupervisor)).status,404);
  assert.equal((await setupRequest(env,productionOrigin,'/api/setup',firstSupervisor)).status,404);
  env.DEV_SETUP_ORIGIN=devOrigin;
  assert.equal((await setupRequest(env,productionOrigin,'/dev/setup')).status,404);
  assert.equal((await setupRequest(env,productionOrigin,'/api/dev/setup',firstSupervisor)).status,404);
  assert.equal((await setupRequest(env,devOrigin,'/api/setup',firstSupervisor)).status,404);
  assert.equal(db.prepare("SELECT COUNT(*) AS total FROM users WHERE role='supervisor'").get().total,0);
});

test('development setup serves its page and creates only one supervisor with the Bootstrap key', async t=>{
  const {db,env} = fixture(t);
  env.DEV_SETUP_ORIGIN=devOrigin;
  env.ASSETS={fetch:async request=>{
    assert.equal(request.url,devOrigin+'/');
    return new Response('<main>TroopCloud</main>',{headers:{'Content-Type':'text/html'}});
  }};
  assert.equal((await setupRequest(env,devOrigin,'/dev/setup')).status,404);
  env.BOOTSTRAP_KEY=bootstrapKey;
  const page=await setupRequest(env,devOrigin,'/dev/setup');
  assert.equal(page.status,200);
  assert.match(page.headers.get('Cache-Control'),/no-store/);
  const post=(body,headers)=>setupRequest(env,devOrigin,'/api/dev/setup',body,headers);
  assert.equal((await post({...firstSupervisor,bootstrapKey:'wrong'})).status,403);
  assert.equal((await post(firstSupervisor,{Origin:productionOrigin})).status,403);
  const responses=await Promise.all([
    post(firstSupervisor),
    post({...firstSupervisor,email:'other-owner@example.invalid'})
  ]);
  assert.deepEqual(responses.map(response=>response.status).sort(),[201,403]);
  assert.deepEqual(db.prepare("SELECT status,tier FROM users WHERE role='supervisor'").all().map(row=>[row.status,row.tier]),[['active',3]]);
  assert.equal((await post({...firstSupervisor,email:'third-owner@example.invalid'})).status,403);
});

test('confirmed staff can check in with no stored venue location', async t => {
  const { db, request } = fixture(t);
  const detail = await request();
  assert.equal(detail.status,200);
  assert.equal((await detail.json()).event.checkin_required,false);
  const response = await request('/check-in',{});
  assert.equal(response.status,200);
  const result = await response.json();
  assert.equal(result.locationVerified,false);
  assert.equal(result.status,'checked_in');
  assert.ok(db.prepare('SELECT checked_in_at FROM attendance WHERE event_id=? AND user_id=?').get(eventId,userId)?.checked_in_at);
});

test('supervisors can announce to active staff by push and optional email',async t=>{
  const {db,env,request,addSupervisor}=fixture(t,{pushConfigured:true});
  const supervisor=addSupervisor(5);
  const addStaff=db.prepare("INSERT INTO users (id,name,surname,mobile,email,password_hash,password_salt,status) VALUES (?,'Other','Crew','',?,'unused','unused',?)");
  addStaff.run(2,'email-only@example.invalid','active');
  addStaff.run(3,'disabled@example.invalid','disabled');
  addStaff.run(4,'pending@example.invalid','pending');
  const subscribe=db.prepare("INSERT INTO push_subscriptions (user_id,endpoint,p256dh,auth) VALUES (?,?,'test','test')");
  for(const id of [1,3,4,5])subscribe.run(id,'https://push.example.invalid/'+id);
  const pushes=[],emails=[];
  t.mock.method(webpush,'setVapidDetails',()=>{});
  t.mock.method(webpush,'sendNotification',async ({endpoint},payload)=>{
    pushes.push([endpoint,JSON.parse(payload)]);
    return {statusCode:201};
  });
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    assert.equal(url,'https://api.brevo.com/v3/smtp/email');
    emails.push(JSON.parse(options.body));
    return new Response(null,{status:202});
  });
  const path='/api/supervisor/staff-announcements';
  const draft={title:'Staff update',message:'Training starts at 9.',requestKey:'announcement-test-one',email:false};
  assert.equal((await request(path,draft)).status,403);
  assert.equal((await request(path,{...draft,message:' '},supervisor)).status,400);
  assert.equal((await request(path,{...draft,email:true},supervisor)).status,503);
  assert.equal(pushes.length,0);
  const onlyPush=await request(path,draft,supervisor);
  assert.equal(onlyPush.status,202);
  assert.equal((await onlyPush.json()).queued,1);
  const retry=await request(path,draft,supervisor);
  assert.equal((await retry.json()).duplicate,true);
  assert.equal(emails.length,0);
  env.BREVO_API_KEY='test';
  env.BREVO_FROM_EMAIL='alerts@example.invalid';
  const withEmail=await request(path,{...draft,requestKey:'announcement-test-two',email:true},supervisor);
  assert.equal(withEmail.status,202);
  assert.equal((await withEmail.json()).queued,3);
  assert.deepEqual(pushes.map(([endpoint,payload])=>[endpoint,payload.title,payload.body]),[
    ['https://push.example.invalid/1','Staff announcement: Staff update','Training starts at 9.'],
    ['https://push.example.invalid/1','Staff announcement: Staff update','Training starts at 9.']
  ]);
  assert.deepEqual(emails.map(email=>email.to[0].email).sort(),['crew@example.invalid','email-only@example.invalid']);
  assert.ok(emails.every(email=>email.textContent.includes('Training starts at 9.')));
  const rows=db.prepare('SELECT user_id,channel,status FROM notification_log ORDER BY user_id,channel').all();
  assert.deepEqual(rows.map(row=>[row.user_id,row.channel,row.status]),
    [[1,'email','sent'],[1,'push','sent'],[1,'push','sent'],[2,'email','sent']]);
  const directory=await (await request('/api/supervisor/staff',undefined,supervisor)).json();
  assert.deepEqual(directory.staff.map(member=>[member.id,member.has_push]).sort(),[[1,1],[2,0],[3,0]]);
});

test('scheduled work resumes queued announcements and skips inactive staff',async t=>{
  const {db,env}=fixture(t,{pushConfigured:true});
  let sends=0;
  t.mock.method(webpush,'setVapidDetails',()=>{});
  t.mock.method(webpush,'sendNotification',async ()=>{sends++;return {statusCode:201};});
  db.exec(`
    INSERT INTO users (id,name,surname,mobile,email,password_hash,password_salt,status)
      VALUES (2,'Disabled','Crew','','disabled@example.invalid','unused','unused','disabled');
    INSERT INTO push_subscriptions (user_id,endpoint,p256dh,auth) VALUES
      (1,'https://push.example.invalid/1','test','test'),(2,'https://push.example.invalid/2','test','test');
    INSERT INTO notification_log (user_id,channel,subject,body,status) VALUES
      (1,'push','Staff announcement: queued','One','staff_queued'),
      (1,'push','Staff announcement: interrupted','Two','staff_sending:'||(unixepoch()-121)),
      (2,'push','Staff announcement: disabled','Three','staff_queued');
  `);
  const jobs=[];
  await worker.scheduled({cron:'*/5 * * * *'},env,{waitUntil:promise=>jobs.push(promise)});
  await Promise.all(jobs);
  assert.equal(sends,2);
  assert.deepEqual(db.prepare('SELECT status FROM notification_log ORDER BY id').all().map(row=>row.status),
    ['sent','sent','cancelled']);
});

test('confirmed staff are refused outside the configured check-in radius', async t => {
  const { db, request } = fixture(t,{latitude:0,longitude:0,radius:100});
  const detail = await request();
  assert.equal(detail.status,200);
  assert.equal((await detail.json()).event.checkin_required,true);
  const response = await request('/check-in',{location:{latitude:0.01,longitude:0,accuracy:10}});
  assert.equal(response.status,403);
  assert.match((await response.json()).error,/outside the event check-in area/);
  assert.equal(db.prepare('SELECT 1 FROM attendance WHERE event_id=? AND user_id=?').get(eventId,userId),undefined);
});

test('Tier 3 staff cannot request a Tier 4 role', async t => {
  const {db,request}=fixture(t,{staffTier:3,roleTier:4,confirmed:false,startsInMs:3600000});
  const response=await request('/join',{roleId:100});
  assert.equal(response.status,403);
  assert.match((await response.json()).error,/requires Tier 4/);
  assert.equal(db.prepare('SELECT status FROM shift_assignments WHERE event_id=? AND user_id=?').get(eventId,userId),undefined);
});

test('Tier 4 staff can request a Tier 4 role', async t => {
  const {db,request}=fixture(t,{staffTier:4,roleTier:4,confirmed:false,startsInMs:3600000});
  const response=await request('/join',{roleId:100});
  assert.equal(response.status,200);
  assert.equal((await response.json()).ok,true);
  assert.equal(db.prepare('SELECT status FROM shift_assignments WHERE event_id=? AND user_id=?').get(eventId,userId)?.status,'requested');
});

test('shift and calendar cards advertise only event images the staff member can view', async t => {
  const {db,request}=fixture(t);
  const lists=['/api/my-shifts','/api/calendar'];
  async function checkImages(expected){
    for(const path of lists){
      const response=await request(path);
      assert.equal(response.status,200,path);
      const {shifts}=await response.json();
      assert.equal(shifts.length,1,path);
      assert.equal(Boolean(shifts[0].hasImage),expected,path);
      assert.equal('image_key' in shifts[0],false,path);
    }
  }
  await checkImages(false);
  db.prepare("UPDATE events SET status='closed',image_key='test-event-image' WHERE id=?").run(eventId);
  await checkImages(true);
  db.prepare("UPDATE shift_assignments SET status='requested' WHERE event_id=? AND user_id=?").run(eventId,userId);
  await checkImages(false);
});

test('Today includes unfinished checkouts from completed events and provides only authorised contact data', async t => {
  const {db,request,addSupervisor}=fixture(t,{latitude:-33.92,longitude:18.42,radius:120});
  addSupervisor(7);
  db.prepare("UPDATE users SET mobile='0821234567' WHERE id=7").run();
  db.prepare("UPDATE events SET supervisor_id=7,status='completed',starts_at='2026-12-14T20:00:00Z',ends_at='2026-12-15T01:00:00Z' WHERE id=?").run(eventId);
  db.prepare("INSERT INTO attendance (event_id,user_id,status,recorded_by,checked_in_at) VALUES (?,?,'checked_in',?,'2026-12-14 19:55:00')")
    .run(eventId,userId,userId);

  const today=await (await request('/api/calendar?view=today')).json();
  assert.equal(today.shifts.length,1);
  assert.equal(today.shifts[0].status,'completed');
  assert.equal(today.shifts[0].supervisor_mobile,'0821234567');
  assert.equal(today.shifts[0].checkin_required,true);
  assert.ok(!Object.hasOwn(today.shifts[0],'checkin_lat'));
  assert.equal((await (await request('/api/calendar')).json()).shifts.length,0);
  const checkout=await request('/check-out',{});
  assert.equal(checkout.status,200);
  assert.equal((await (await request('/api/calendar?view=today')).json()).shifts.length,0);
  db.prepare("UPDATE events SET status='open' WHERE id=?").run(eventId);
  db.prepare("UPDATE shift_assignments SET status='requested' WHERE event_id=?").run(eventId);
  assert.equal((await (await request('/api/calendar?view=today')).json()).shifts.length,0);
});

test('notifications show the latest 20 and page through all history for the signed-in person', async t => {
  const {db,request}=fixture(t);
  const insert=db.prepare("INSERT INTO notification_log (user_id,channel,subject,body) VALUES (?,'email',?,'Test notification')");
  for(let i=1;i<=55;i++)insert.run(userId,'Notice '+i);
  db.prepare("INSERT INTO users (id,name,surname,mobile,email,password_hash,password_salt) VALUES (2,'Other','Staff','0000000001','other@example.invalid','unused','unused')").run();
  insert.run(2,'Another account’s notification');

  const recent=await (await request('/api/notifications?mode=recent')).json();
  assert.equal(recent.nextBefore,null);
  assert.deepEqual(recent.notifications.map(item=>item.subject),Array.from({length:20},(_,i)=>'Notice '+(55-i)));

  const first=await (await request('/api/notifications?mode=all')).json();
  assert.equal(first.notifications.length,50);
  assert.equal(first.nextBefore,first.notifications.at(-1).id);
  insert.run(userId,'New notification after first page');
  const rest=await (await request('/api/notifications?mode=all&before='+first.nextBefore)).json();
  assert.deepEqual(rest.notifications.map(item=>item.subject),['Notice 5','Notice 4','Notice 3','Notice 2','Notice 1']);
  assert.equal(rest.nextBefore,null);
  assert.equal((await request('/api/notifications?mode=all&before=abc')).status,400);
});

test('notification links respect event access and handle legacy titles and renamed events', async t => {
  const {db,request}=fixture(t);
  const insert=db.prepare("INSERT INTO notification_log (user_id,channel,subject,body) VALUES (?,'email',?,?)");
  const add=(subject,body)=>insert.run(userId,subject,body);
  add('Shift confirmed: Check-in test','A legacy notification');
  add('New shift request: Check-in test','Staff cannot open a roster');
  add('New crew message: Check-in test','A crew message');
  add('You were muted in Check-in test','A moderation update');
  add('Your bank confirmation was accessed','A document update');
  add('Shift confirmed: Previous name',JSON.stringify({eventId,text:'An event renamed after sending'}));
  const {notifications}=await (await request('/api/notifications')).json();
  assert.deepEqual(notifications.map(item=>item.target),[
    {view:'event',eventId},{view:'documents'},{view:'chat',eventId},{view:'chat',eventId},{view:'shifts'},{view:'event',eventId}
  ]);
  assert.equal(notifications[0].body,'An event renamed after sending');

  db.prepare("UPDATE shift_assignments SET status='cancelled' WHERE event_id=? AND user_id=?").run(eventId,userId);
  db.prepare("UPDATE events SET status='closed' WHERE id=?").run(eventId);
  const after=await (await request('/api/notifications')).json();
  assert.deepEqual(after.notifications.map(item=>item.target.view),['shifts','documents','shifts','shifts','shifts','shifts']);
});

test('creating and editing events requires an end after the start', async t => {
  const {db,request,addSupervisor}=fixture(t);
  const supervisor=addSupervisor(2);
  const startsAt=new Date(Date.now()+2*3600000).toISOString();
  const endsAt=new Date(Date.parse(startsAt)+5*3600000).toISOString();
  const input={title:'End time test',venue:'Venue',startsAt,roles:[{title:'Crew',tier:1,capacity:2}]};
  const create='/api/supervisor/events',update=create+'/'+eventId+'/update';
  for(const path of [create,update]){
    const missing=await request(path,input,supervisor);
    assert.equal(missing.status,400);
    assert.match((await missing.json()).error,/valid event end/);
    for(const invalid of [startsAt,new Date(Date.parse(startsAt)-60000).toISOString()]){
      const response=await request(path,{...input,endsAt:invalid},supervisor);
      assert.equal(response.status,400);
      assert.match((await response.json()).error,/after the start/);
    }
  }
  const created=await request(create,{...input,endsAt},supervisor);
  assert.equal(created.status,201);
  const {id}=await created.json();
  assert.equal(db.prepare('SELECT ends_at FROM events WHERE id=?').get(id).ends_at,endsAt);
  assert.equal((await request(update,{...input,endsAt},supervisor)).status,200);
  assert.equal(db.prepare('SELECT ends_at FROM events WHERE id=?').get(eventId).ends_at,endsAt);
});

test('calendar, check-in and crew chat honour the stored end or the four-hour fallback', async t => {
  const {db,request}=fixture(t);
  const initial=(await (await request()).json()).event;
  assert.equal(Date.parse(initial.ends_at),Date.parse(initial.starts_at)+4*3600000);
  const at=hours=>new Date(Date.now()+hours*3600000).toISOString();
  db.prepare('UPDATE events SET starts_at=?,call_time=?,ends_at=? WHERE id=?').run(at(-30),at(-30),at(-23),eventId);
  const activeChat=await request('/messages');
  assert.equal(activeChat.status,200);
  assert.equal((await activeChat.json()).readOnly,false);
  const end=at(-25);
  db.prepare('UPDATE events SET ends_at=? WHERE id=?').run(end,eventId);
  assert.equal((await (await request('/messages')).json()).readOnly,true);
  const calendar=await (await request('/api/calendar')).json();
  assert.equal(calendar.shifts[0].ends_at,end);
  const checkIn=await request('/check-in',{});
  assert.equal(checkIn.status,400);
  assert.match((await checkIn.json()).error,/closes when the event ends/);
});

test('the request overlap check uses explicit ends instead of the four-hour fallback', async t => {
  const {db,request}=fixture(t,{startsInMs:2*3600000});
  const at=hours=>new Date(Date.now()+hours*3600000).toISOString();
  db.prepare("INSERT INTO events (id,title,venue,starts_at,ends_at) VALUES (101,'Another event','Venue',?,?)").run(at(3),at(5));
  db.prepare("INSERT INTO event_roles (id,event_id,title,tier,capacity) VALUES (101,101,'Crew',1,4)").run();
  assert.equal((await request('/api/events/101/join',{roleId:101})).status,409);
  db.prepare('UPDATE events SET ends_at=? WHERE id=?').run(at(2.5),eventId);
  assert.equal((await request('/api/events/101/join',{roleId:101})).status,200);
});

test('only confirmed staff cancellations within 24 hours count as late', async t => {
  for(const {label,startsIn,callIn,status,late} of [
    {label:'inside the call time window',startsIn:30,callIn:23,status:'confirmed',late:1},
    {label:'outside the start time window',startsIn:25,callIn:null,status:'confirmed',late:0},
    {label:'requested shift inside the window',startsIn:2,callIn:null,status:'requested',late:0}
  ]){
    await t.test(label,async subtest=>{
      const {db,request,addSupervisor}=fixture(subtest,{startsInMs:startsIn*3600000});
      const supervisor=addSupervisor(2);
      db.prepare('UPDATE events SET supervisor_id=2,call_time=? WHERE id=?').run(callIn===null?null:new Date(Date.now()+callIn*3600000).toISOString(),eventId);
      db.prepare('UPDATE shift_assignments SET status=? WHERE event_id=? AND user_id=?').run(status,eventId,userId);
      const before=(await (await request('/api/my-shifts')).json()).shifts[0];
      assert.equal(before.lateCancelFrom!==null&&before.lateCancelFrom<=Date.now(),Boolean(late));
      const response=await request('/cancel',{reason:'Test cancellation'});
      assert.equal(response.status,200);
      assert.equal((await response.json()).lateCancel,Boolean(late));
      const row=db.prepare('SELECT status,cancelled_at,late_cancel FROM shift_assignments WHERE event_id=? AND user_id=?').get(eventId,userId);
      assert.equal(row.status,'cancelled');
      assert.ok(Date.parse(row.cancelled_at)>0);
      assert.equal(row.late_cancel,late);
      const notice=db.prepare('SELECT subject FROM notification_log WHERE user_id=2 ORDER BY id DESC LIMIT 1').get();
      assert.equal(notice.subject,late?'LATE CANCELLATION: Check-in test':'Shift cancelled: Check-in test');
      const history='/api/supervisor/users/1/history';
      assert.equal((await (await request(history,undefined,supervisor)).json()).staff.late_cancellations,late);
      assert.equal((await (await request('/api/supervisor/reports',undefined,supervisor)).json()).staff[0].late_cancellations,late);
      if(late){
        assert.equal((await request('/join',{roleId:100})).status,200);
        assert.equal((await (await request(history,undefined,supervisor)).json()).staff.late_cancellations,1);
        assert.equal(db.prepare('SELECT late_cancel FROM shift_assignments WHERE event_id=? AND user_id=?').get(eventId,userId).late_cancel,0);
      }
    });
  }
});

test('supervisor removals and account disabling do not count as late cancellations', async t => {
  for(const action of ['remove','disable']){
    await t.test(action,async subtest=>{
      const {db,request,addSupervisor}=fixture(subtest,{startsInMs:3600000});
      const supervisor=addSupervisor(2);
      const assignment=db.prepare('SELECT id FROM shift_assignments WHERE event_id=? AND user_id=?').get(eventId,userId);
      const path=action==='remove'?'/api/supervisor/assignments/'+assignment.id+'/remove':'/api/supervisor/users/1/status';
      const response=await request(path,action==='remove'?{reason:'Test removal'}:{status:'disabled'},supervisor);
      assert.equal(response.status,200);
      const row=db.prepare('SELECT status,cancelled_at,late_cancel FROM shift_assignments WHERE id=?').get(assignment.id);
      assert.equal(row.status,'cancelled');
      assert.ok(row.cancelled_at);
      assert.equal(row.late_cancel,0);
      const history=await (await request('/api/supervisor/users/1/history',undefined,supervisor)).json();
      assert.equal(history.staff.late_cancellations,0);
    });
  }
});

test('attendance CSV checks access, escapes formulas and exports Johannesburg timestamps',async t=>{
  const {db,request,addSupervisor}=fixture(t,{staffTier:4});
  const owner=addSupervisor(2),supervisor=addSupervisor(3),coOwner=addSupervisor(4),finance=addSupervisor(5),unrelated=addSupervisor(6);
  db.exec("INSERT INTO owner_access (user_id,role,granted_by) VALUES (4,'co_owner',2)");
  db.exec("INSERT INTO finance_document_access (user_id,granted_by) VALUES (5,2)");
  db.prepare("UPDATE events SET supervisor_id=3,title='Festival',starts_at='2027-01-15T22:30:00.000Z' WHERE id=?").run(eventId);
  db.prepare('UPDATE users SET name=?,surname=? WHERE id=?').run('=SUM(1,2)','+Team',userId);
  db.prepare('UPDATE event_roles SET title=? WHERE id=100').run('-A "quoted" role');
  db.prepare("INSERT INTO users (id,name,surname,mobile,email,password_hash,password_salt) VALUES (7,?,?,'','other@example.invalid','','')").run('@Crew','\tOther');
  db.prepare("INSERT INTO shift_assignments (event_id,role_id,user_id,status) VALUES (?,100,7,'cancelled')").run(eventId);
  db.prepare("INSERT INTO attendance (event_id,user_id,status,recorded_by,checked_in_at,checked_out_at) VALUES (?,?,'checked_in',3,'2027-01-15 22:30:00','2027-01-16T01:00:00.000Z')").run(eventId,userId);

  const path='/api/supervisor/events/'+eventId+'/attendance.csv';
  assert.equal((await request(path)).status,403);
  assert.equal((await request(path,undefined,unrelated)).status,403);
  for(const token of [owner,supervisor,coOwner,finance]){
    const response=await request(path,undefined,token);
    assert.equal(response.status,200);
    assert.equal(response.headers.get('content-type'),'text/csv; charset=utf-8');
    assert.match(response.headers.get('content-disposition'),/^attachment; filename="Festival - 2027-01-16\.csv"/);
    assert.equal(response.headers.get('cache-control'),'no-store');
    const bytes=Buffer.from(await response.arrayBuffer());
    assert.deepEqual([...bytes.subarray(0,3)],[239,187,191]);
    const csv=bytes.subarray(3).toString('utf8');
    assert.ok(csv.startsWith('Name,Surname,Role,Tier,Assignment status,Attendance,Checked in,Checked out,Hours worked\r\n'));
    assert.ok(csv.includes('"\'=SUM(1,2)","\'+Team","\'-A ""quoted"" role","4","confirmed","checked_in","2027-01-16 00:30:00","2027-01-16 03:00:00","2.50"'));
    assert.ok(csv.includes('"\'@Crew","\'\tOther"'));
  }
  const audited=db.prepare("SELECT actor_user_id FROM audit_log WHERE action='attendance.exported' AND target_type='event' AND target_id=? ORDER BY actor_user_id").all(eventId);
  assert.deepEqual(audited.map(row=>row.actor_user_id),[2,3,4,5]);
});

const attendancePath='/api/supervisor/events/'+eventId+'/attendance';
function correctionFixture(t){
  const data=fixture(t);
  const {db,addSupervisor}=data;
  const owner=addSupervisor(2),supervisor=addSupervisor(3),coOwner=addSupervisor(4),unrelated=addSupervisor(5),finance=addSupervisor(6);
  db.exec("INSERT INTO owner_access (user_id,role,granted_by) VALUES (4,'co_owner',2)");
  db.exec("INSERT INTO finance_document_access (user_id,granted_by) VALUES (6,2)");
  db.prepare("UPDATE events SET title='Night shift',status='completed',supervisor_id=3,starts_at='2027-01-15T22:30:00Z',call_time='2027-01-15T21:30:00Z',ends_at='2027-01-16T01:00:00Z' WHERE id=?").run(eventId);
  db.prepare("INSERT INTO attendance (event_id,user_id,status,recorded_by,checked_in_at,checked_out_at) VALUES (?,?,'late',?,'2027-01-15 22:10:00','2027-01-16 00:10:00')").run(eventId,userId,userId);
  const correction={staffUserId:userId,checkedInAt:'2027-01-15T23:30:00+02:00',
    checkedOutAt:'2027-01-16T03:14:30+02:00',reason:'Confirmed against the venue sign-in sheet'};
  const attendance=()=>db.prepare('SELECT status,checked_in_at,checked_out_at FROM attendance WHERE event_id=? AND user_id=?').get(eventId,userId);
  return {...data,correction,attendance,owner,supervisor,coOwner,unrelated,finance};
}

test('corrected attendance updates roster and CSV hours, audits the reason and notifies staff',async t=>{
  const {db,request,supervisor,correction,attendance}=correctionFixture(t);
  const rosterPath='/api/supervisor/events/'+eventId+'/roster';
  assert.equal((await (await request(rosterPath,undefined,supervisor)).json()).crew[0].hours_worked,2);
  const edit=await request(attendancePath+'/times',correction,supervisor);
  assert.equal(edit.status,200);
  const row=attendance();
  assert.equal(row.checked_in_at,'2027-01-15T21:30:00.000Z');
  assert.equal(row.checked_out_at,'2027-01-16T01:14:30.000Z');
  assert.equal(row.status,'late');
  const {crew}=await (await request(rosterPath,undefined,supervisor)).json();
  assert.equal(crew[0].hours_worked,3.74);
  const csv=await request(attendancePath+'.csv',undefined,supervisor);
  assert.equal(csv.status,200);
  assert.ok((await csv.text()).includes('"2027-01-15 23:30:00","2027-01-16 03:14:30","3.74"'));
  const audit=db.prepare("SELECT actor_user_id,detail FROM audit_log WHERE action='attendance.times_corrected' AND target_type='event' AND target_id=?").get(eventId);
  assert.equal(audit.actor_user_id,3);
  assert.ok(audit.detail.includes(correction.reason));
  const alerts=await (await request('/api/notifications')).json();
  assert.equal(alerts.notifications[0].body,'A supervisor corrected your attendance times for Night shift.');
  assert.deepEqual(alerts.notifications[0].target,{view:'shifts'});

  assert.equal((await request(attendancePath+'/times',{...correction,checkedOutAt:null},supervisor)).status,200);
  assert.equal(attendance().checked_out_at,null);
});

test('attendance corrections require eligible crew and valid times within the event window',async t=>{
  const {db,request,supervisor,correction,attendance}=correctionFixture(t);
  const before=attendance(),path=attendancePath+'/times';
  for(const invalid of [
    {checkedOutAt:'2027-01-15T21:29:59Z'},
    {checkedOutAt:'2027-01-15T21:30:00Z'},
    {checkedOutAt:'2027-01-16T13:00:00.001Z'},
    {checkedInAt:'2027-01-15T20:29:59Z'},
    {checkedInAt:'2027-02-30T21:30:00Z'},
    {reason:' '},
    {reason:'<markup>'}
  ]){
    assert.equal((await request(path,{...correction,...invalid},supervisor)).status,400,JSON.stringify(invalid));
  }
  assert.equal((await request(path,{...correction,previousTimes:{checkedInAt:before.checked_in_at,checkedOutAt:null}},supervisor)).status,409);
  assert.deepEqual(attendance(),before);
  db.prepare("UPDATE shift_assignments SET status='requested' WHERE event_id=?").run(eventId);
  assert.equal((await request(path,correction,supervisor)).status,409);
  db.prepare("UPDATE shift_assignments SET status='confirmed' WHERE event_id=?").run(eventId);
  assert.equal((await request(path,{...correction,checkedOutAt:'2027-01-16T13:00:00Z'},supervisor)).status,200);
});

test('only the event supervisor, Owner and Co-owner can correct attendance times',async t=>{
  const {request,correction,owner,supervisor,coOwner,unrelated,finance}=correctionFixture(t);
  for(const token of [sessionToken,unrelated,finance]){
    assert.equal((await request(attendancePath+'/times',correction,token)).status,403);
  }
  for(const [i,token] of [owner,supervisor,coOwner].entries()){
    const checkedOutAt='2027-01-16T02:0'+i+':00Z';
    assert.equal((await request(attendancePath+'/times',{...correction,checkedOutAt},token)).status,200);
  }
});

test('undo check-out restores Today and counts a later check-out from the original check-in',async t=>{
  const {db,request,supervisor,attendance}=correctionFixture(t);
  const now=Date.now(),hour=3600000;
  const originalCheckIn=new Date(now-2*hour).toISOString();
  const oldCheckOut=new Date(now-hour).toISOString();
  db.prepare('UPDATE events SET starts_at=?,call_time=?,ends_at=? WHERE id=?')
    .run(new Date(now-3*hour).toISOString(),new Date(now-3*hour).toISOString(),new Date(now-hour/2).toISOString(),eventId);
  db.prepare('UPDATE attendance SET checked_in_at=?,checked_out_at=? WHERE event_id=? AND user_id=?').run(originalCheckIn,oldCheckOut,eventId,userId);
  assert.equal((await (await request('/api/calendar?view=today')).json()).shifts.length,0);
  const undo={staffUserId:userId,undoCheckOut:true,previousTimes:{checkedInAt:originalCheckIn,checkedOutAt:oldCheckOut}};
  assert.equal((await request(attendancePath+'/times',undo,supervisor)).status,200);
  assert.equal(attendance().checked_in_at,originalCheckIn);
  assert.equal(attendance().checked_out_at,null);
  const today=await (await request('/api/calendar?view=today')).json();
  assert.equal(today.shifts[0].checked_in_at,originalCheckIn);
  assert.equal(today.shifts[0].checked_out_at,null);

  const second=await request('/check-out',{});
  assert.equal(second.status,200);
  const result=await second.json();
  assert.equal(result.hoursWorked,2);
  assert.equal(result.checkedOutAt,attendance().checked_out_at);
  assert.equal(attendance().checked_in_at,originalCheckIn);
  assert.equal((await request(attendancePath+'/times',undo,supervisor)).status,409);
  assert.equal(attendance().checked_out_at,result.checkedOutAt);
  const audit=db.prepare("SELECT detail FROM audit_log WHERE action='attendance.times_corrected'").all();
  assert.deepEqual(audit.map(row=>row.detail),['Staff #1: Checked out by mistake']);
});

test('marking a confirmed crew member checked in keeps recorded check-in and check-out times',async t=>{
  const {db,request,supervisor,attendance}=correctionFixture(t);
  const before=attendance();
  const markCheckedIn=()=>request(attendancePath,{staffUserId:userId,status:'checked_in'},supervisor);
  assert.equal((await markCheckedIn()).status,200);
  assert.deepEqual({...attendance()},{...before,status:'checked_in'});

  db.prepare('DELETE FROM attendance WHERE event_id=? AND user_id=?').run(eventId,userId);
  assert.equal((await markCheckedIn()).status,200);
  assert.ok(attendance().checked_in_at);
  assert.equal(attendance().checked_out_at,null);
});

test('renewing a push subscription replaces only the old endpoint owned by the current user',async t=>{
  const {db,request,addSupervisor}=fixture(t,{pushConfigured:true});
  addSupervisor(2);
  const oldEndpoint='https://push.example.invalid/expired';
  const endpoint='https://push.example.invalid/renewed';
  const foreignEndpoint='https://push.example.invalid/another-user';
  const insert=db.prepare("INSERT INTO push_subscriptions (user_id,endpoint,p256dh,auth) VALUES (?,?,'old-key','old-auth')");
  insert.run(userId,oldEndpoint);
  insert.run(2,foreignEndpoint);
  const lookup=db.prepare('SELECT user_id,p256dh,auth FROM push_subscriptions WHERE endpoint=?');
  const subscribe=(oldEndpoint,keys)=>request('/api/push/subscribe',{endpoint,oldEndpoint,keys});
  const keys={p256dh:'new-key',auth:'new-auth'};

  assert.equal((await subscribe(oldEndpoint,{})).status,400);
  assert.equal(lookup.get(oldEndpoint).user_id,userId);
  assert.equal((await subscribe(oldEndpoint,keys)).status,200);
  assert.equal(lookup.get(oldEndpoint),undefined);
  assert.deepEqual({...lookup.get(endpoint)},{user_id:userId,p256dh:keys.p256dh,auth:keys.auth});
  assert.equal(db.prepare('SELECT enabled FROM push_preferences WHERE user_id=?').get(userId).enabled,1);
  assert.equal((await subscribe(foreignEndpoint,keys)).status,200);
  assert.equal(lookup.get(foreignEndpoint).user_id,2);
  assert.equal((await subscribe(endpoint,keys)).status,200);
  assert.equal(lookup.get(endpoint).user_id,userId);
});

test('push status counts only the signed-in user’s subscriptions other than this endpoint',async t=>{
  const {db,request,addSupervisor}=fixture(t,{pushConfigured:true});
  const supervisor=addSupervisor(2);
  const noPush=addSupervisor(3);
  const own='https://push.example.invalid/current';
  const other='https://push.example.invalid/another-user';
  const insert=db.prepare("INSERT INTO push_subscriptions (user_id,endpoint,p256dh,auth) VALUES (?,?,'key','auth')");
  insert.run(userId,own);
  insert.run(userId,'https://push.example.invalid/another-device');
  insert.run(2,other);
  const path='/api/push/status';
  for(const [body,token,subscribed,otherDevices] of [
    [{endpoint:own},undefined,true,1],
    [{endpoint:other},undefined,false,2],
    [{},undefined,false,2],
    [undefined,undefined,true,2],
    [{endpoint:own},supervisor,false,1],
    [{},noPush,false,0]
  ]){
    const response=await request(path,body,token);
    assert.equal(response.status,200);
    const status=await response.json();
    assert.equal(status.subscribed,subscribed);
    assert.equal(status.otherDevices,otherDevices);
  }
});

const loginPassword='correct test password';
const signInEndpoint='https://push.example.invalid/sign-in-browser';
const secondDevice='https://push.example.invalid/second-device';

function pushLoginFixture(t){
  const fixtureData=fixture(t);
  const {db,addSupervisor}=fixtureData;
  addSupervisor(2);
  const salt=Buffer.alloc(16,1);
  const hash=pbkdf2Sync(loginPassword,salt,100000,32,'sha256').toString('base64');
  db.prepare('UPDATE users SET password_hash=?,password_salt=?').run(hash,salt.toString('base64'));
  const insert=db.prepare("INSERT INTO push_subscriptions (user_id,endpoint,p256dh,auth) VALUES (?,?,'key','auth')");
  insert.run(userId,signInEndpoint);
  insert.run(userId,secondDevice);
  insert.run(2,'https://push.example.invalid/supervisor-device');
  const endpoints=id=>db.prepare('SELECT endpoint FROM push_subscriptions WHERE user_id=? ORDER BY endpoint').all(id).map(row=>row.endpoint);
  return {...fixtureData,endpoints};
}

test('signing in again as the same user rotates the session and keeps push subscriptions',async t=>{
  const {request,endpoints}=pushLoginFixture(t);
  const login=await request('/api/login',{email:'crew@example.invalid',password:loginPassword,pushEndpoint:signInEndpoint});
  assert.equal(login.status,200);
  assert.equal((await login.json()).user.id,userId);
  assert.ok(login.headers.get('set-cookie'));
  assert.equal((await request('/api/me')).status,401);
  assert.deepEqual(endpoints(userId),[secondDevice,signInEndpoint]);
});

test('signing in as a different user removes the previous user’s subscription on that browser',async t=>{
  const {db,request,endpoints}=pushLoginFixture(t);
  const {email}=db.prepare('SELECT email FROM users WHERE id=2').get();
  const login=await request('/api/login',{email,password:loginPassword,pushEndpoint:signInEndpoint});
  assert.equal(login.status,200);
  assert.equal((await login.json()).user.id,2);
  assert.equal((await request('/api/me')).status,401);
  assert.deepEqual(endpoints(userId),[secondDevice]);
  assert.deepEqual(endpoints(2),['https://push.example.invalid/supervisor-device']);
});

test('push controls target the current device and send at most three tests to the signed-in account',async t=>{
  const {db,request,addSupervisor}=fixture(t,{pushConfigured:true});
  addSupervisor(2);
  const endpoints=['https://push.example.invalid/current','https://push.example.invalid/another','https://push.example.invalid/someone-else'];
  const insert=db.prepare("INSERT INTO push_subscriptions (user_id,endpoint,p256dh,auth) VALUES (?,?,'test-key','test-auth')");
  insert.run(userId,endpoints[0]);
  insert.run(userId,endpoints[1]);
  insert.run(2,endpoints[2]);
  const sent=[];
  t.mock.method(webpush,'setVapidDetails',()=>{});
  t.mock.method(webpush,'sendNotification',async subscription=>{
    sent.push(subscription.endpoint);
    return {statusCode:201};
  });
  const own=await (await request('/api/push/status',{endpoint:endpoints[0]})).json();
  const other=await (await request('/api/push/status',{endpoint:endpoints[2]})).json();
  assert.equal(own.subscribed,true);
  assert.equal(other.subscribed,false);

  for(let i=0;i<3;i++)assert.equal((await request('/api/push/test',{userId:2})).status,200);
  assert.equal((await request('/api/push/test',{})).status,429);
  assert.deepEqual(sent.sort(),[...Array(3).fill(endpoints[0]),...Array(3).fill(endpoints[1])].sort());
  assert.equal(db.prepare("SELECT COUNT(*) total FROM audit_log WHERE action='push.test_requested' AND actor_user_id=?").get(userId).total,3);

  assert.equal((await request('/api/push/unsubscribe',{endpoint:endpoints[0]})).status,200);
  const current=await (await request('/api/push/status',{endpoint:endpoints[0]})).json();
  const another=await (await request('/api/push/status',{endpoint:endpoints[1]})).json();
  assert.equal(current.subscribed,false);
  assert.equal(another.subscribed,true);
  assert.equal(another.preferenceEnabled,true);
  assert.equal((await request('/api/logout',{pushEndpoint:''})).status,200);
  assert.equal(db.prepare('SELECT COUNT(*) total FROM push_subscriptions WHERE user_id=?').get(userId).total,1);
});


test('supervisor assessments report individual and event completion from saved ratings', async t=>{
  const {db,request,addSupervisor}=fixture(t);
  const supervisor=addSupervisor(7);
  db.prepare("UPDATE events SET supervisor_id=7,status='completed' WHERE id=?").run(eventId);
  db.exec("INSERT INTO users (id,name,surname,mobile,email,password_hash,password_salt,role,status,tier) VALUES (8,'Second','Crew','','second@example.invalid','','','staff','active',1)");
  db.prepare("INSERT INTO shift_assignments (event_id,role_id,user_id,status) VALUES (?,100,8,'confirmed')").run(eventId);
  const otherEventId=eventId+1;
  db.prepare("INSERT INTO events (id,title,venue,starts_at,status,supervisor_id) VALUES (?,'Another event','Venue','2026-12-15T08:00:00Z','completed',7)").run(otherEventId);
  db.prepare("INSERT INTO event_roles (id,event_id,title,tier,capacity) VALUES (101,?,'Crew',1,4)").run(otherEventId);
  db.prepare("INSERT INTO shift_assignments (event_id,role_id,user_id,status) VALUES (?,101,?,'confirmed')").run(otherEventId,userId);
  const events=async()=> (await (await request('/api/events',undefined,supervisor)).json()).events.find(event=>event.id===eventId);
  const crew=async token=>(await (await request('/crew',undefined,token)).json()).crew;
  const staffHistory=async staffId=>{
    const response=await request('/api/supervisor/users/'+staffId+'/history',undefined,supervisor);
    assert.equal(response.status,200);
    const {shifts}=await response.json();
    return Object.fromEntries(shifts.map(shift=>[shift.event_id,shift.assessment_complete]));
  };
  assert.equal((await events()).assessmentComplete,false);
  assert.deepEqual((await crew(supervisor)).map(person=>person.assessment_complete),[false,false]);
  db.prepare("INSERT INTO supervisor_ratings (event_id,supervisor_id,staff_user_id,attendance,readiness,service) VALUES (?,7,1,5,5,5)").run(eventId);
  assert.equal((await events()).assessmentComplete,false);
  assert.deepEqual((await crew(supervisor)).map(person=>person.assessment_complete),[true,false]);
  assert.ok((await crew(sessionToken)).every(person=>!Object.hasOwn(person,'assessment_complete')));
  assert.deepEqual(await staffHistory(userId),{[eventId]:1,[otherEventId]:0});
  assert.deepEqual(await staffHistory(8),{[eventId]:0});
  const saved=await request('/api/supervisor/events/'+eventId+'/ratings',{
    staffUserId:8,attendance:5,readiness:5,service:5
  },supervisor);
  assert.equal(saved.status,200);
  assert.deepEqual(await staffHistory(8),{[eventId]:1});
  assert.equal((await events()).assessmentComplete,true);
  assert.ok((await crew(supervisor)).every(person=>person.assessment_complete));
});

test('additional supervisors can run their assigned event and lose that access when removed', async t=>{
  const {db,env,request,addSupervisor}=fixture(t);
  const owner=addSupervisor(2),lead=addSupervisor(3),assistant=addSupervisor(4),unassigned=addSupervisor(5);
  db.prepare("UPDATE events SET supervisor_id=3,event_notes='Private brief' WHERE id=?").run(eventId);
  const roster=`/api/supervisor/events/${eventId}/roster`;
  const team=`/api/supervisor/events/${eventId}/additional-supervisors`;
  const leadRoute=`/api/supervisor/events/${eventId}/supervisor`;
  const add={action:'add',supervisorId:4};
  const remove={action:'remove',supervisorId:4};
  const revoked=[];
  env.EVENT_CHAT={idFromName:name=>name,get:room=>({fetch:async (url,options)=>{
    if(url.endsWith('/revoke'))revoked.push({room,...JSON.parse(options.body)});
    return new Response('{}');
  }})};

  assert.equal((await request(roster,undefined,assistant)).status,403);
  assert.equal((await request(team,add,unassigned)).status,403);
  assert.equal((await request(team,{...add,supervisorId:1},lead)).status,400);
  assert.equal((await request(team,{...add,supervisorId:3},lead)).status,400);
  assert.equal((await request(team,add,lead)).status,200);
  assert.equal((await (await request(team,add,owner)).json()).unchanged,true);
  const data=await (await request(roster,undefined,assistant)).json();
  assert.equal(data.event.supervisor_id,3);
  assert.deepEqual(data.additionalSupervisors,[{id:4,name:'Test',surname:'Supervisor'}]);
  assert.equal(data.canEditSupervisorTeam,false);
  assert.equal((await request('/api/supervisor/events/1/roster',undefined,assistant)).status,403);
  assert.equal((await request(leadRoute,{supervisorId:4},assistant)).status,403);
  assert.equal((await request(team,{...add,supervisorId:5},assistant)).status,403);
  assert.equal((await request(`/api/supervisor/events/${eventId}/crew-contacts`,undefined,assistant)).status,200);
  const event=await (await request('/api/events/'+eventId,undefined,assistant)).json();
  assert.equal(event.event.event_notes,'Private brief');
  const eventList=await (await request('/api/events',undefined,assistant)).json();
  assert.equal(eventList.events.find(event=>event.id===eventId).isAssignedSupervisor,true);
  for(const path of ['/api/calendar?view=today','/api/my-shifts']){
    const {shifts}=await (await request(path,undefined,assistant)).json();
    assert.equal(shifts.length,1);
    assert.equal(shifts[0].role_title,'Additional supervisor');
    assert.equal(shifts[0].is_supervisor,1);
  }
  const chat=await (await request('/messages',undefined,assistant)).json();
  assert.equal(chat.canModerate,true);
  assert.ok(chat.presence.some(person=>person.user_id===4));
  assert.equal((await request(`/api/events/${eventId}/members/4/photo`,undefined,sessionToken)).status,200);
  assert.equal((await request('/check-in',{})).status,200);
  assert.deepEqual(db.prepare("SELECT user_id FROM notification_log WHERE channel='email' AND subject LIKE 'Crew check-in:%' ORDER BY user_id").all().map(row=>row.user_id),[3,4]);
  assert.equal((await request(`/api/supervisor/events/${eventId}/attendance`,{staffUserId:1,status:'late'},assistant)).status,200);
  assert.equal((await request(team,remove,lead)).status,200);
  assert.equal((await request(roster,undefined,assistant)).status,403);
  assert.equal((await request('/messages',undefined,assistant)).status,403);
  assert.deepEqual(revoked.map(item=>item.userId),[4]);
  assert.equal(db.prepare('SELECT supervisor_id FROM events WHERE id=?').get(eventId).supervisor_id,3);
  assert.equal((await request(roster,undefined,lead)).status,200);
  assert.equal((await request(team,add,owner)).status,200);
  assert.equal((await request(leadRoute,{supervisorId:4},owner)).status,200);
  assert.equal(db.prepare('SELECT supervisor_id FROM events WHERE id=?').get(eventId).supervisor_id,4);
  assert.equal(db.prepare('SELECT COUNT(*) total FROM event_supervisors').get().total,0);
  assert.equal((await request(roster,undefined,lead)).status,403);
});

test('existing lead rosters work before migration and can add supervisors after it', async t=>{
  const {db,request,addSupervisor}=fixture(t);
  const lead=addSupervisor(2);
  addSupervisor(3);
  db.exec('DROP TABLE event_supervisors');
  db.prepare('UPDATE events SET supervisor_id=2 WHERE id=?').run(eventId);
  const team=`/api/supervisor/events/${eventId}/additional-supervisors`;
  const add={action:'add',supervisorId:3};
  const getRoster=async()=>await (await request(`/api/supervisor/events/${eventId}/roster`,undefined,lead)).json();
  assert.equal((await getRoster()).teamAvailable,false);
  assert.equal((await request(team,add,lead)).status,503);
  db.exec(readFileSync(new URL('../migrations/0007_event_supervisors.sql',import.meta.url),'utf8'));
  assert.equal((await getRoster()).teamAvailable,true);
  assert.equal((await request(team,add,lead)).status,200);
  assert.equal((await getRoster()).additionalSupervisors[0].id,3);
});
