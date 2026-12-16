import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import webpush from 'web-push';
import worker from '../worker.js';

const schema = readFileSync(new URL('../schema.sql',import.meta.url),'utf8');
const migration = readFileSync(new URL('../migrations/0005_incidents.sql',import.meta.url),'utf8');
const api = '/api/incidents';
const dashboard = '/api/supervisor/incidents';
const report = {category:'printer_tickets',priority:'high',title:'Printer is offline',description:'Cannot print',location:'Box office 2'};
const png = new Uint8Array([137,80,78,71,13,10,26,10,0]);
const ids = {owner:1, supervisor:2, standbySupervisor:3, reporter:4, other:5, disabled:6};

function fixture(t,{push=false,hasMigration=true}={}) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(hasMigration ? schema : schema.replace(migration,''));
  for (const [name,id] of Object.entries(ids)) {
    const role = id <= 3 || name === 'disabled' ? 'supervisor' : 'staff';
    const status = name === 'disabled' ? 'disabled' : 'active';
    db.prepare("INSERT INTO users (id,name,surname,mobile,email,password_hash,password_salt,role,status) VALUES (?,?,'Test',?,?,'','',?,?)")
      .run(id,name,'080000000'+id,name+'@example.invalid',role,status);
    db.prepare("INSERT INTO sessions (token,user_id,expires_at) VALUES (?,?,datetime('now','+1 day'))")
      .run(createHash('sha256').update(name).digest('base64'),id);
    if (push) db.prepare('INSERT INTO push_subscriptions (user_id,endpoint,p256dh,auth) VALUES (?,?,?,?)')
      .run(id,'https://push.example.invalid/'+id,'mock','mock');
  }
  db.exec("INSERT INTO events (id,title,venue,starts_at,created_by,supervisor_id)" +
    " VALUES (10,'Cup & Final','Stadium',datetime('now'),1,2);" +
    " INSERT INTO event_roles(id,event_id,title,tier,capacity) VALUES (20,10,'Crew',1,2);" +
    " INSERT INTO shift_assignments (event_id,role_id,user_id,status) VALUES (10,20,4,'confirmed'),(10,20,5,'requested');");
  const objects = new Map(), delivered = [];
  function prepare(sql) {
    const statement = db.prepare(sql);
    function bind(...values) {
      const execute = () => {
        const results = statement.all(...values);
        const meta = db.prepare('SELECT changes() AS changes,last_insert_rowid() AS last_row_id').get();
        return {results,meta};
      };
      return {first:()=>statement.get(...values)??null,all:execute,run:execute};
    }
    return {...bind(),bind};
  }
  const env = {
    DB:{prepare,batch(statements) {
      db.exec('BEGIN');
      try {
        const results = statements.map(statement => statement.run());
        db.exec('COMMIT');
        return results;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }},
    DOCUMENTS:{
      async put(key,body,metadata) {objects.set(key,{body:await new Response(body).arrayBuffer(),...metadata});},
      get:key=>objects.get(key),
      delete:async key=>objects.delete(key)
    }
  };
  if (push) {
    Object.assign(env,{VAPID_PUBLIC_KEY:'mock',VAPID_PRIVATE_KEY:'mock',VAPID_SUBJECT:'mailto:test@example.invalid'});
    t.mock.method(webpush,'setVapidDetails',()=>{});
    t.mock.method(webpush,'sendNotification',async ({endpoint},payload) => {
      delivered.push({to:Number(endpoint.split('/').at(-1)),...JSON.parse(payload)});
      return {statusCode:201};
    });
  }
  async function request(path,{user='reporter',body,method=body===undefined?'GET':'POST',ip='203.0.113.1'}={}) {
    const pending = [];
    const headers = new Headers({'CF-Connecting-IP':ip});
    if (user) headers.set('Cookie','tc_session='+user);
    if (body !== undefined && !(body instanceof FormData)) {
      headers.set('Content-Type','application/json');
      body = JSON.stringify(body);
    }
    const response = await worker.fetch(new Request('https://troopcloud.test'+path,{method,headers,body}),
      env,{waitUntil:promise=>pending.push(promise)});
    while (pending.length) await Promise.all(pending.splice(0));
    return response;
  }
  async function create(fields={},user='reporter') {
    const response = await request(api,{user,body:{...report,...fields}});
    const result = await response.json();
    assert.equal(response.status,201,result.error);
    return result.id;
  }
  async function cron() {
    const pending = [];
    await worker.scheduled({cron:'*/5 * * * *'},env,{waitUntil:promise=>pending.push(promise)});
    await Promise.all(pending);
  }
  return {db,env,request,create,cron,objects,delivered};
}

function photo(bytes,type) {
  const form = new FormData();
  form.set('photo',new File([bytes],'photo',{type}));
  return form;
}

test('the incident migration is idempotent and matches fresh schema',t=>{
  const {db} = fixture(t,{hasMigration:false});
  assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE name='incidents'").get(),undefined);
  db.exec(migration);
  db.exec(migration);
  const fresh = fixture(t).db;
  const sql = "SELECT name,sql FROM sqlite_master WHERE tbl_name IN ('incidents','incident_updates') ORDER BY name";
  assert.deepEqual(db.prepare(sql).all(),fresh.prepare(sql).all());
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('incident creation validates input and event membership and records a timeline and audit',async t=>{
  const {db,create,request} = fixture(t);
  assert.equal((await request(api,{user:null,body:report})).status,401);
  assert.equal((await request(api,{user:'other',body:{...report,eventId:10}})).status,403);
  assert.equal((await request(api,{body:{...report,eventId:999}})).status,404);
  for (const fields of [{category:'unknown'},{priority:'urgent'},{title:'xx'},{title:'x'.repeat(121)},{location:'x'.repeat(121)},
    {description:'x'.repeat(2001)},{title:{text:'Bad input'}},{eventId:true}]) {
    assert.equal((await request(api,{body:{...report,...fields}})).status,400);
  }
  const id = await create({eventId:10,category:'safety',priority:undefined,title:'Report <tag> & location'});
  assert.equal(db.prepare('SELECT priority FROM incidents WHERE id=?').get(id).priority,'critical');
  await create({eventId:10,priority:'can_wait'},'standbySupervisor');
  const {incidents} = await (await request(api+'/mine')).json();
  assert.deepEqual(incidents.map(row => row.id),[id]);
  assert.equal(incidents[0].title,'Report &lt;tag&gt; &amp; location');
  assert.equal(incidents[0].latestUpdate.kind,'status');
  assert.equal(incidents[0].event_title,'Cup &amp; Final');
  assert.deepEqual(db.prepare('SELECT target_id FROM audit_log WHERE action=?').all('incident.created').map(row=>row.target_id),[id,id+1]);
});

test('incidents restrict staff access and disclose mobiles by role',async t=>{
  const {create,request} = fixture(t);
  const id = await create({eventId:10});
  assert.equal((await request(api+'/'+id,{user:'other'})).status,404);
  assert.equal((await request(api+'/'+id+'/notes',{user:'other',body:{body:'Other user'}})).status,404);
  assert.equal((await request(api+'/'+id+'/reopen',{user:'other',body:{}})).status,404);
  assert.equal((await request(dashboard)).status,403);
  for (const action of ['acknowledge','status','priority','assign','resolve']) {
    assert.equal((await request(dashboard+'/'+id+'/'+action,{body:{}})).status,403);
  }
  let response = await request(dashboard+'/'+id+'/assign',{user:'supervisor',body:{assignedTo:ids.disabled}});
  assert.equal(response.status,400);
  response = await request(dashboard+'/'+id+'/assign',{user:'supervisor',body:{assignedTo:'me'}});
  assert.equal(response.status,200);
  const {incident:own} = await (await request(api+'/'+id)).json();
  const {incident:review} = await (await request(api+'/'+id,{user:'standbySupervisor'})).json();
  assert.equal(own.assignee.mobile,'0800000002');
  assert.equal(own.reporter.mobile,undefined);
  assert.equal(review.reporter.mobile,'0800000004');
  assert.equal(review.assignee.mobile,undefined);
  assert.equal(review.timeline.at(-1).author.mobile,undefined);
});

test('incident lifecycle tracks notes, acknowledgement, work, resolution and a time-limited reopen',async t=>{
  const {db,create,request} = fixture(t);
  const id = await create({eventId:10,priority:'can_wait'});
  const path = api+'/'+id;
  const manage = (action,body={})=>request(dashboard+'/'+id+'/'+action,{user:'supervisor',body});
  assert.equal((await request(path+'/reopen',{body:{}})).status,409);
  assert.equal((await request(path+'/notes',{body:{body:'  '}})).status,400);
  assert.equal((await request(path+'/notes',{body:{body:'Only <this> is affected'}})).status,201);
  assert.equal((await manage('acknowledge')).status,200);
  assert.equal((await manage('acknowledge')).status,409);
  assert.equal((await manage('priority',{priority:'high'})).status,200);
  assert.equal((await manage('status',{status:'in_progress'})).status,200);
  assert.equal((await manage('resolve',{resolution:'Restarted'})).status,400);
  assert.equal((await manage('resolve',{fixedByUserId:ids.reporter})).status,400);
  assert.equal((await manage('resolve',{resolution:'Restarted',fixedByUserId:999})).status,400);
  assert.equal((await manage('resolve',{resolution:'Restarted',fixedByText:'x'.repeat(121)})).status,400);
  assert.equal((await manage('resolve',{resolution:'Restarted',fixed_by_text:'Venue technician'})).status,200);
  const detail = async ()=> (await (await request(path)).json()).incident;
  const resolved = await detail();
  assert.equal(resolved.resolution,'Restarted');
  assert.equal(resolved.fixed_by_text,'Venue technician');
  assert.equal(resolved.resolved_by,ids.supervisor);
  assert.ok(resolved.acknowledged_at);
  assert.equal(resolved.acknowledged_by,ids.supervisor);
  assert.equal(resolved.timeline[1].body,'Only &lt;this&gt; is affected');
  db.prepare("UPDATE incidents SET resolved_at=datetime('now','-47 hours') WHERE id=?").run(id);
  assert.equal((await request(path+'/reopen',{body:{}})).status,200);
  assert.equal((await detail()).status,'open');
  assert.equal((await manage('resolve',{resolution:'Replaced',fixedByUserId:ids.reporter})).status,200);
  db.prepare("UPDATE incidents SET resolved_at=datetime('now','-49 hours') WHERE id=?").run(id);
  assert.equal((await request(path+'/reopen',{user:'supervisor',body:{}})).status,409);
  const closed = await detail();
  assert.equal(closed.fixed_by_user_id,ids.reporter);
  assert.deepEqual(closed.timeline.map(row=>row.kind),['status','note','status','priority','status','resolution','reopen','resolution']);
  assert.equal(db.prepare("SELECT COUNT(*) AS total FROM audit_log WHERE target_type='incident' AND target_id=?").get(id).total,closed.timeline.length);
  const cancelled = await create({priority:'can_wait'});
  const cancel = body=>request(dashboard+'/'+cancelled+'/status',{user:'supervisor',body});
  assert.equal((await cancel({status:'cancelled'})).status,400);
  assert.equal((await cancel({status:'cancelled',reason:'Duplicate report'})).status,200);
  const duplicate = (await (await request(api+'/'+cancelled)).json()).incident;
  assert.match(duplicate.timeline.at(-1).body,/Duplicate report/);
});

test('the supervisor dashboard filters rows and metrics together',async t=>{
  const {db,create,request} = fixture(t);
  const resolved = await create({eventId:10});
  const open = await create({eventId:10,category:'network',priority:'can_wait'});
  await create({category:'other',priority:'not_affecting'});
  db.prepare("UPDATE incidents SET status='resolved',created_at='2026-01-01 10:00:00',acknowledged_at='2026-01-01 10:05:00',resolved_at='2026-01-01 10:15:00' WHERE id=?").run(resolved);
  const list = async suffix => (await (await request(dashboard+suffix,{user:'supervisor'})).json());
  let data = await list('?eventId=10');
  assert.deepEqual(data.incidents.map(row=>row.id),[open]);
  assert.equal(data.counts.byStatus.resolved,0);
  assert.equal(data.averageAcknowledgeSeconds,null);
  data = await list('?eventId=10&status=resolved,open&priority=high&category=printer_tickets');
  assert.deepEqual(data.incidents.map(row=>row.id),[resolved]);
  assert.equal(data.counts.byStatus.resolved,1);
  assert.equal(data.counts.byPriority.high,1);
  assert.equal(data.averageAcknowledgeSeconds,300);
  assert.equal(data.averageResolveSeconds,900);
  data = await list('?openOnly=false&limit=1');
  assert.equal(data.nextOffset,1);
  assert.equal(Object.values(data.counts.byStatus).reduce((a,b)=>a+b,0),3);
  assert.equal((await request(dashboard+'?status=invented',{user:'supervisor'})).status,400);
});

test('supervisor queue sorts oldest within priority and keeps summaries, choices and reasons available',async t=>{
  const {db,create,request} = fixture(t);
  const first = await create({eventId:10,priority:'critical',title:'First critical report'});
  const second = await create({eventId:10,priority:'critical',title:'Second critical report'});
  const high = await create({priority:'high'});
  const resolved = await create({eventId:10,priority:'can_wait'});
  db.prepare("UPDATE incidents SET created_at=datetime('now','-1 day') WHERE id=?").run(first);
  db.prepare("UPDATE incidents SET status='resolved',created_at=datetime('now','-10 minutes'),"+
    " acknowledged_at=datetime('now','-5 minutes'),resolved_at=CURRENT_TIMESTAMP WHERE id=?").run(resolved);
  const read = async path => (await (await request(dashboard+path,{user:'supervisor'})).json());
  assert.deepEqual(await read('/counts'),{open:3,critical:2});
  assert.deepEqual(await read('/counts?eventId=10'),{open:2,critical:2});
  assert.equal((await request(dashboard+'/counts')).status,403);
  let data = await read('?eventId=10&status=open');
  assert.deepEqual(data.incidents.map(row=>row.id),[first,second]);
  assert.equal(data.incidents[0].reporter.name,'reporter');
  assert.equal(data.incidents[0].reporter.mobile,undefined);
  assert.deepEqual(data.events,[{id:10,title:'Cup &amp; Final'}]);
  assert.equal(data.overview.resolvedToday,1);
  assert.equal(data.overview.averageAcknowledgeSeconds,300);
  assert.equal(data.overview.averageResolveSeconds,600);
  assert.equal(data.counts.byStatus.resolved,0);
  data = await read('');
  assert.deepEqual(data.incidents.map(row=>row.id),[first,second,high]);

  const choices = await read('/'+first+'/options');
  assert.deepEqual(choices.crew.map(person=>person.id),[ids.reporter]);
  assert.deepEqual(choices.supervisors.map(person=>person.id).sort(),[ids.owner,ids.supervisor,ids.standbySupervisor]);
  assert.equal((await request(dashboard+'/'+first+'/options')).status,403);
  const priority = reason => request(dashboard+'/'+first+'/priority',{user:'supervisor',body:{priority:'high',reason}});
  assert.equal((await priority(' ')).status,400);
  assert.equal((await priority('Venue backup restored.')).status,200);
  const {incident} = await (await request(api+'/'+first)).json();
  assert.match(incident.timeline.at(-1).body,/Venue backup restored\./);
});

test('incident notifications use the correct audiences and incident targets',async t=>{
  const {db,create,request,delivered} = fixture(t,{push:true});
  const usersNotified = (channel,id) => db.prepare('SELECT user_id FROM notification_log WHERE channel=? AND json_extract(body,?)=? ORDER BY user_id')
    .all(channel,'$.incidentId',id).map(row => row.user_id);
  const high = await create({eventId:10});
  assert.deepEqual(usersNotified('email',high),[ids.owner,ids.supervisor]);
  assert.deepEqual(usersNotified('push',high),[ids.owner,ids.supervisor]);
  assert.deepEqual(delivered.map(row=>row.url),Array(2).fill('/?view=incident&incidentId='+high));
  const low = await create({eventId:10,priority:'can_wait'});
  assert.deepEqual(usersNotified('email',low),[ids.owner,ids.supervisor]);
  assert.deepEqual(usersNotified('push',low),[]);
  const noEvent = await create({priority:'critical'});
  assert.deepEqual(usersNotified('email',noEvent),[ids.owner,ids.supervisor,ids.standbySupervisor]);
  assert.deepEqual(usersNotified('push',noEvent),[ids.owner,ids.supervisor,ids.standbySupervisor]);
  await request(dashboard+'/'+high+'/acknowledge',{user:'supervisor',body:{}});
  await request(api+'/'+high+'/notes',{user:'supervisor',body:{body:'Checking with the venue.'}});
  await request(dashboard+'/'+high+'/resolve',{user:'supervisor',body:{resolution:'Fixed',fixedByUserId:ids.reporter}});
  await request(api+'/'+high+'/reopen',{body:{}});
  assert.equal(usersNotified('push',high).filter(id=>id===ids.reporter).length,4);
  assert.equal(usersNotified('email',high).filter(id=>id===ids.reporter).length,4);
  const {notifications} = await (await request('/api/notifications')).json();
  assert.equal(notifications.length,8);
  assert.ok(notifications.every(row=>row.target.view==='incident'&&row.target.incidentId===high));
});

test('cron escalates a critical unacknowledged incident only once',async t=>{
  const {db,create,request,cron,delivered} = fixture(t,{push:true});
  const old = await create({eventId:10,priority:'critical'});
  const acknowledged = await create({eventId:10,priority:'critical'});
  const high = await create({eventId:10});
  await create({eventId:10,priority:'critical'});
  await request(dashboard+'/'+acknowledged+'/acknowledge',{user:'supervisor',body:{}});
  db.prepare("UPDATE incidents SET created_at=datetime('now','-11 minutes') WHERE id IN (?,?,?)").run(old,acknowledged,high);
  delivered.length = 0;
  await Promise.all([cron(),cron()]);
  await cron();
  assert.deepEqual(delivered.map(row=>[row.to,row.url]).sort(),[ids.owner,ids.supervisor,ids.standbySupervisor]
    .map(id=>[id,'/?view=incident&incidentId='+old]));
  assert.deepEqual(db.prepare('SELECT id FROM incidents WHERE escalated_at IS NOT NULL').all().map(row=>row.id),[old]);
  assert.equal(db.prepare("SELECT COUNT(*) AS total FROM incident_updates WHERE kind='escalation'").get().total,1);
  assert.equal(db.prepare("SELECT COUNT(*) AS total FROM audit_log WHERE action='incident.escalated'").get().total,1);
});

test('the incident creation limit is an atomic rolling limit per account',async t=>{
  const {db,create,request} = fixture(t);
  const results = await Promise.all(Array.from({length:12},(_,index)=>request(api,{
    body:{...report,priority:'can_wait'},ip:'203.0.113.'+(index+1)
  })));
  assert.equal(results.filter(row=>row.status===201).length,10);
  assert.equal(results.filter(row=>row.status===429).length,2);
  await create({priority:'can_wait'},'other');
  db.prepare("UPDATE incidents SET created_at=datetime('now','-61 minutes') WHERE id=(SELECT MIN(id) FROM incidents WHERE reported_by=?)").run(ids.reporter);
  await create({priority:'can_wait'});
});

test('incident photos validate content and size, stay private and log replacements',async t=>{
  const {create,request,objects} = fixture(t);
  const id = await create({priority:'can_wait'});
  const path = api+'/'+id+'/photo';
  const upload = (file,user='reporter')=>request(path,{user,body:file});
  assert.equal((await upload(photo(png,'image/gif'))).status,400);
  assert.equal((await upload(photo(new Uint8Array([1,2,3]),'image/png'))).status,400);
  const over = new Uint8Array(5*1024*1024+1);
  over.set(png);
  assert.equal((await upload(photo(over,'image/png'))).status,400);
  assert.equal((await upload(photo(png,'image/png'),'other')).status,404);
  assert.equal((await upload(photo(png,'image/png'),'supervisor')).status,403);
  assert.equal((await upload(photo(png,'image/png'))).status,201);
  assert.equal((await request(path,{user:'other'})).status,404);
  const image = await request(path,{user:'supervisor'});
  assert.equal(image.headers.get('Cache-Control'),'private, no-store');
  assert.equal(image.headers.get('Content-Type'),'image/png');
  assert.deepEqual(new Uint8Array(await image.arrayBuffer()),png);
  assert.equal((await upload(photo(new Uint8Array([255,216,255,0]),'image/jpeg'))).status,201);
  assert.equal(objects.size,1);
  const {incident} = await (await request(api+'/'+id)).json();
  assert.equal(incident.photo_key,undefined);
  assert.equal(incident.photoUrl,path);
  assert.deepEqual(incident.timeline.slice(-2).map(row=>row.body),['Photo attached.','Photo replaced.']);
});

test('deleting events unlinks incidents, and deleting staff cleans up incidents and de-identifies other updates',async t=>{
  const {db,create,request,objects} = fixture(t);
  const id = await create({eventId:10,priority:'can_wait'});
  const retained = await create({priority:'can_wait'},'other');
  db.prepare('UPDATE incidents SET event_id=?,fixed_by_user_id=? WHERE id=?').run(10,ids.reporter,retained);
  db.prepare("INSERT INTO incident_updates (incident_id,user_id,kind,body) VALUES (?,?,'note','Existing note')").run(retained,ids.reporter);
  assert.equal((await request(api+'/'+id+'/photo',{body:photo(png,'image/png')})).status,201);
  assert.equal((await request('/api/supervisor/events/10',{user:'supervisor',method:'DELETE'})).status,200);
  assert.deepEqual(db.prepare('SELECT event_id FROM incidents').all().map(row=>row.event_id),[null,null]);
  assert.equal(db.prepare("SELECT COUNT(*) AS total FROM incident_updates WHERE body='Linked event removed.'").get().total,2);
  assert.equal((await request('/api/supervisor/users/'+ids.reporter,{user:'owner',method:'DELETE'})).status,200);
  assert.equal(db.prepare('SELECT id FROM incidents WHERE id=?').get(id),undefined);
  assert.equal(db.prepare('SELECT id FROM incident_updates WHERE incident_id=?').get(id),undefined);
  assert.equal(db.prepare('SELECT fixed_by_user_id FROM incidents WHERE id=?').get(retained).fixed_by_user_id,null);
  assert.equal(db.prepare("SELECT user_id FROM incident_updates WHERE body='Existing note'").get().user_id,null);
  assert.equal(objects.size,0);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('incident rollout can wait for the migration without breaking cron or staff deletion',async t=>{
  const {request,cron} = fixture(t,{hasMigration:false});
  assert.equal((await request(api+'/mine')).status,503);
  await cron();
  assert.equal((await request('/api/supervisor/users/'+ids.other,{user:'owner',method:'DELETE'})).status,200);
});
