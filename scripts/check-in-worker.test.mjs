import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import worker from '../worker.js';

const schema = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');
const sessionToken = 'test-check-in-session';
const eventId = 100;
const userId = 1;

function fixture(t, {
  latitude=null,longitude=null,radius=null,staffTier=1,roleTier=1,confirmed=true,startsInMs=0
} = {}) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(schema);
  db.prepare(`INSERT INTO users (id,name,surname,mobile,email,password_hash,password_salt,role,status,tier)
    VALUES (?,'Test','Crew','0000000000','crew@example.invalid','unused','unused','staff','active',?)`).run(userId,staffTier);
  const hash = createHash('sha256').update(sessionToken).digest('base64');
  db.prepare('INSERT INTO sessions (token,user_id,expires_at) VALUES (?,?,?)')
    .run(hash,userId,new Date(Date.now()+3600000).toISOString());
  const now = new Date().toISOString();
  const startsAt = new Date(Date.now()+startsInMs).toISOString();
  db.prepare(`INSERT INTO events (id,title,venue,starts_at,call_time,checkin_lat,checkin_lng,checkin_radius_m)
    VALUES (?,'Check-in test','Venue',?,?,?,?,?)`).run(eventId,startsAt,now,latitude,longitude,radius);
  db.prepare("INSERT INTO event_roles (id,event_id,title,tier,capacity) VALUES (100,?,'Crew',?,4)").run(eventId,roleTier);
  if(confirmed){
    db.prepare("INSERT INTO shift_assignments (event_id,role_id,user_id,status) VALUES (?,100,?,'confirmed')").run(eventId,userId);
  }

  const env = { DB: { prepare(sql) {
    const statement = db.prepare(sql);
    const bind=(...values)=>({
      first:async()=>statement.get(...values)??null,
      all:async()=>({results:statement.all(...values)}),
      run:async()=>({meta:statement.run(...values)})
    });
    return {...bind(),bind};
  } } };
  const request = (suffix = '', body) => worker.fetch(new Request('https://troopcloud.test'+(suffix.startsWith('/api/')?suffix:'/api/events/'+eventId+suffix), {
    method: body ? 'POST' : 'GET',
    headers: { Cookie: 'tc_session='+sessionToken, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  }),env,{});
  return { db, request };
}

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
