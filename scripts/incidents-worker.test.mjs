import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import webpush from 'web-push';
import worker from '../worker.js';

const schema = readFileSync(new URL('../schema.sql',import.meta.url),'utf8');
const migration = readFileSync(new URL('../migrations/0005_incidents.sql',import.meta.url),'utf8');
const launchMigration = readFileSync(new URL('../migrations/0006_launch_audit.sql',import.meta.url),'utf8');
const api = '/api/incidents';
const dashboard = '/api/supervisor/incidents';
const report = {category:'printer_tickets',priority:'high',title:'Printer is offline',description:'Cannot print',location:'Box office 2'};
const png = new Uint8Array([137,80,78,71,13,10,26,10,0]);
const ids = {owner:1, supervisor:2, standbySupervisor:3, reporter:4, other:5, disabled:6};

function fixture(t,{push=false,hasMigration=true,hasLaunchMigration=true}={}) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const withIncidents = hasMigration ? schema : schema.replace(migration,'');
  db.exec(hasLaunchMigration ? withIncidents : withIncidents.replace(launchMigration,''));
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

function testRecoveryCode(db,userId=ids.owner) {
  const code='ABCD-EFGH';
  db.prepare("INSERT INTO user_mfa (user_id,secret_ciphertext,enabled) VALUES (?,'test recovery enrolment',1)").run(userId);
  db.prepare('INSERT INTO mfa_recovery_codes (user_id,code_hash) VALUES (?,?)')
    .run(userId,createHash('sha256').update(code.replace('-','')).digest('base64'));
  return code;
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

test('the launch audit migration is idempotent and matches fresh schema',t=>{
  const {db} = fixture(t,{hasLaunchMigration:false});
  assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE name='incident_escalation_deliveries'").get(),undefined);
  db.exec(launchMigration);
  db.exec(launchMigration);
  const sql="SELECT name,sql FROM sqlite_master WHERE tbl_name='incident_escalation_deliveries' OR name='idx_staff_documents_retention' ORDER BY name";
  assert.deepEqual(db.prepare(sql).all(),fixture(t).db.prepare(sql).all());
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

test('lower-priority incidents without an event email only the Owner',async t=>{
  const {db,create,delivered} = fixture(t,{push:true});
  const labels = {not_affecting:'Not affecting work',can_wait:'Can wait'};
  for (const [priority,label] of Object.entries(labels)) {
    const id = await create({priority});
    const rows = db.prepare("SELECT user_id,channel,subject,body FROM notification_log WHERE json_extract(body,'$.incidentId')=?").all(id);
    assert.deepEqual(rows.map(row=>[row.user_id,row.channel,row.subject,JSON.parse(row.body).text]),[
      [ids.owner,'email',label+' incident #'+id,'An incident needs your attention. Sign in to see the report.']
    ]);
  }
  assert.deepEqual(delivered,[]);
});

test('an assignment notifies only the new supervisor when someone else makes the change',async t=>{
  const {env,create,request,delivered} = fixture(t,{push:true});
  const id = await create({eventId:10,priority:'can_wait'});
  env.BREVO_API_KEY = 'test';
  env.BREVO_FROM_EMAIL = 'alerts@example.invalid';
  const emails = [];
  t.mock.method(globalThis,'fetch',async (_url,options)=>{
    emails.push(JSON.parse(options.body));
    return new Response(null,{status:202});
  });
  const assign = assignedTo => request(dashboard+'/'+id+'/assign',{user:'supervisor',body:{assignedTo}});
  assert.equal((await assign('me')).status,200);
  assert.equal((await assign(ids.disabled)).status,400);
  assert.equal((await assign(ids.standbySupervisor)).status,200);
  assert.equal((await assign(ids.standbySupervisor)).status,409);
  assert.equal((await assign(ids.supervisor)).status,200);

  const subject = 'Incident #'+id+' assigned to you';
  const body = 'An incident has been assigned to you. Sign in to review it.';
  const path = '/?view=incident&incidentId='+id;
  assert.deepEqual(delivered.map(({to,title,body,url})=>[to,title,body,url]),[[ids.standbySupervisor,subject,body,path]]);
  assert.deepEqual(emails.map(({to,subject,textContent})=>[to,subject,textContent]),[
    [[{email:'standbySupervisor@example.invalid'}],subject,
      'Hello, standbySupervisor,\n\n'+body+'\n\nView incident: https://troopcloud.test'+path+'\n\nKind regards,\nThe TroopCloud team']
  ]);
});

test('reporter notes alert the assignee or the incident leadership with generic wording',async t=>{
  const {db,create,request,delivered} = fixture(t,{push:true});
  const assigned = await create({eventId:10,priority:'can_wait'});
  const unassigned = await create({eventId:10,priority:'can_wait'});
  const noEvent = await create({priority:'can_wait'});
  const ownerLeadsEvent = await create({eventId:10,priority:'can_wait'});
  assert.equal((await request(dashboard+'/'+assigned+'/assign',{user:'standbySupervisor',body:{assignedTo:'me'}})).status,200);
  const cases = [
    [assigned,[ids.standbySupervisor]],
    [unassigned,[ids.owner,ids.supervisor]],
    [noEvent,[ids.owner]],
    [ownerLeadsEvent,[ids.owner]]
  ];
  for (const [id,recipients] of cases) {
    if (id === ownerLeadsEvent) db.prepare('UPDATE events SET supervisor_id=? WHERE id=10').run(ids.owner);
    const response = await request(api+'/'+id+'/notes',{body:{body:'Private note about the clamp behind Gate 7.'}});
    assert.equal(response.status,201);
    const subject = 'New update on incident #'+id;
    const body = 'A new update is available. Sign in to review it.';
    const path = '/?view=incident&incidentId='+id;
    const emails = db.prepare("SELECT user_id,body FROM notification_log WHERE channel='email' AND subject=? ORDER BY user_id").all(subject);
    assert.deepEqual(emails.map(row=>[row.user_id,JSON.parse(row.body)]),recipients.map(userId=>[userId,{incidentId:id,text:body}]));
    const pushes = delivered.filter(message=>message.title===subject).sort((a,b)=>a.to-b.to);
    assert.deepEqual(pushes.map(message=>[message.to,message.body,message.url]),recipients.map(userId=>[userId,body,path]));
  }
});

test('reporter note alerts use a rolling ten-minute cooldown per incident and recipient',async t=>{
  const {db,create,request} = fixture(t,{push:true});
  const incident = await create({eventId:10,priority:'can_wait'});
  const otherIncident = await create({eventId:10,priority:'can_wait'});
  const note = id => request(api+'/'+id+'/notes',{body:{body:'Another note.'}});
  const recipientsFor = (id,channel) => db.prepare('SELECT user_id FROM notification_log WHERE channel=? AND subject=? ORDER BY user_id')
    .all(channel,'New update on incident #'+id).map(row=>row.user_id);

  const responses = await Promise.all(Array.from({length:6},()=>note(incident)));
  assert.ok(responses.every(response=>response.status===201));
  assert.equal(db.prepare("SELECT COUNT(*) AS total FROM incident_updates WHERE incident_id=? AND kind='note'").get(incident).total,6);
  for (const channel of ['email','push']) assert.deepEqual(recipientsFor(incident,channel),[ids.owner,ids.supervisor]);

  db.prepare('UPDATE events SET supervisor_id=? WHERE id=10').run(ids.standbySupervisor);
  assert.equal((await note(incident)).status,201);
  assert.equal((await note(otherIncident)).status,201);
  const ownerKey = 'incident-note-notify:'+incident+':'+ids.owner;
  assert.equal(db.prepare('SELECT expires-window AS seconds FROM rate_limits WHERE key=?').get(ownerKey).seconds,600);
  db.prepare('UPDATE rate_limits SET expires=unixepoch()+60 WHERE key=?').run(ownerKey);
  assert.equal((await note(incident)).status,201);
  for (const channel of ['email','push']) {
    assert.deepEqual(recipientsFor(incident,channel),[ids.owner,ids.supervisor,ids.standbySupervisor]);
    assert.deepEqual(recipientsFor(otherIncident,channel),[ids.owner,ids.standbySupervisor]);
  }

  db.prepare('UPDATE rate_limits SET expires=unixepoch()-1 WHERE key=?').run(ownerKey);
  assert.equal((await note(incident)).status,201);
  for (const channel of ['email','push']) {
    assert.deepEqual(recipientsFor(incident,channel),[ids.owner,ids.owner,ids.supervisor,ids.standbySupervisor]);
  }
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
  const mfaCode=testRecoveryCode(db);
  assert.equal((await request('/api/supervisor/users/'+ids.reporter,{user:'owner',method:'DELETE',body:{mfaCode}})).status,200);
  assert.equal(db.prepare('SELECT id FROM incidents WHERE id=?').get(id),undefined);
  assert.equal(db.prepare('SELECT id FROM incident_updates WHERE incident_id=?').get(id),undefined);
  assert.equal(db.prepare('SELECT fixed_by_user_id FROM incidents WHERE id=?').get(retained).fixed_by_user_id,null);
  assert.equal(db.prepare("SELECT user_id FROM incident_updates WHERE body='Existing note'").get().user_id,null);
  assert.equal(objects.size,0);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('incident rollout can wait for the migration without breaking cron or staff deletion',async t=>{
  const {db,request,cron} = fixture(t,{hasMigration:false,hasLaunchMigration:false});
  assert.equal((await request(api+'/mine')).status,503);
  await cron();
  assert.equal((await request('/api/supervisor/users/'+ids.other,{user:'owner',method:'DELETE',body:{mfaCode:testRecoveryCode(db)}})).status,200);
});

test('permanent deletion requires Owner or Co-owner access and fresh MFA',async t=>{
  const {db,env,request} = fixture(t);
  const path='/api/supervisor/users/'+ids.reporter;
  const mfaCode=testRecoveryCode(db);
  env.MFA_ENCRYPTION_KEY=Buffer.alloc(32,1).toString('base64');
  const remove=(user,code)=>request(path,{user,method:'DELETE',body:{mfaCode:code}});
  assert.equal((await remove('supervisor',mfaCode)).status,403);
  assert.equal((await remove('owner','')).status,403);
  assert.equal((await request('/api/mfa/setup',{user:'owner',body:{}})).status,403);
  assert.equal(db.prepare('SELECT enabled FROM user_mfa WHERE user_id=?').get(ids.owner).enabled,1);
  const history=async user=>(await (await request(path+'/history',{user})).json()).canDeleteStaff;
  assert.equal(await history('supervisor'),false);
  assert.equal(await history('owner'),true);
  db.prepare("INSERT INTO owner_access (user_id,role,granted_by) VALUES (?,'co_owner',?)").run(ids.supervisor,ids.owner);
  assert.equal(await history('supervisor'),true);
  assert.equal((await remove('supervisor',testRecoveryCode(db,ids.supervisor))).status,200);
  assert.ok(db.prepare('SELECT used_at FROM mfa_recovery_codes WHERE user_id=?').get(ids.supervisor).used_at);
});

test('critical escalation retries and records provider acceptance through fallback email',async t=>{
  const {db,env,create,request,cron}=fixture(t);
  const id=await create({eventId:10,priority:'critical'});
  db.prepare("UPDATE incidents SET created_at=datetime('now','-11 minutes') WHERE id=?").run(id);
  const delivery=()=>db.prepare('SELECT * FROM incident_escalation_deliveries WHERE incident_id=?').get(id);
  await Promise.all([cron(),cron()]);
  assert.equal(delivery().attempts,1);
  assert.equal(delivery().status,'pending');
  assert.equal(delivery().accepted_count,0);
  assert.equal(db.prepare("SELECT COUNT(*) total FROM incident_updates WHERE kind='escalation'").get().total,1);
  env.BREVO_API_KEY='test';
  env.BREVO_FROM_EMAIL='alerts@example.invalid';
  let emailAttempts=0;
  t.mock.method(globalThis,'fetch',async()=>{
    emailAttempts++;
    return new Response(null,{status:202});
  });
  await cron();
  assert.equal(emailAttempts,0);
  db.prepare("UPDATE incident_escalation_deliveries SET next_attempt_at=datetime('now','-1 minute') WHERE incident_id=?").run(id);
  await Promise.all([cron(),cron()]);
  assert.equal(emailAttempts,3);
  assert.equal(delivery().status,'accepted');
  assert.equal(delivery().attempts,2);
  assert.equal(delivery().channel,'email');
  assert.equal(delivery().accepted_count,3);
  const {incident}=await (await request(api+'/'+id,{user:'supervisor'})).json();
  assert.equal(incident.escalationDelivery.status,'accepted');
  const own=await (await request(api+'/'+id)).json();
  assert.equal(own.incident.escalationDelivery,undefined);
});

test('critical escalation eventually shows failure and stops retrying acknowledged incidents',async t=>{
  const {db,create,request,cron}=fixture(t);
  const failed=await create({priority:'critical'});
  const stopped=await create({priority:'critical'});
  db.prepare("UPDATE incidents SET created_at=datetime('now','-11 minutes')").run();
  await cron();
  await request(dashboard+'/'+stopped+'/acknowledge',{user:'supervisor',body:{}});
  await cron();
  assert.equal(db.prepare('SELECT status FROM incident_escalation_deliveries WHERE incident_id=?').get(stopped).status,'cancelled');
  for(let retry=0;retry<4;retry++){
    db.prepare("UPDATE incident_escalation_deliveries SET next_attempt_at=datetime('now','-1 minute')").run();
    await cron();
  }
  const rows=db.prepare('SELECT incident_id,status,attempts FROM incident_escalation_deliveries ORDER BY incident_id').all();
  assert.deepEqual(rows.map(row=>[row.incident_id,row.status,row.attempts]),[[failed,'failed',4],[stopped,'cancelled',1]]);
});

test('critical alerts still send before the durable delivery migration',async t=>{
  const {db,create,request,cron,delivered}=fixture(t,{hasLaunchMigration:false,push:true});
  const id=await create({priority:'critical'});
  delivered.length=0;
  db.prepare("UPDATE incidents SET created_at=datetime('now','-11 minutes')").run();
  await cron();
  assert.equal(delivered.length,3);
  const {incident}=await (await request(api+'/'+id,{user:'supervisor'})).json();
  assert.equal(incident.escalationDelivery.status,'unverified');
});

test('the five-minute job removes expired bank documents while retaining current retry files',async t=>{
  const {db,env,request,cron,objects}=fixture(t);
  const insert=db.prepare("INSERT INTO staff_documents (user_id,kind,object_key,original_name,content_type,size_bytes,status,uploaded_at,downloaded_at) VALUES (?,'bank_confirmation',?,'bank.pdf','application/pdf',1,?,datetime('now',?),datetime('now',?))");
  for(const [key,status,uploadAge,downloadAge] of [
    ['expired-retry','downloaded','-2 days','-24 hours'],
    ['recent-retry','downloaded','-2 days','-23 hours'],
    ['unprocessed','stored','-30 days',null]
  ]){
    insert.run(ids.reporter,key,status,uploadAge,downloadAge);
    objects.set(key,{body:new Uint8Array(1)});
  }
  const listing=await (await request('/api/supervisor/documents',{user:'owner'})).json();
  assert.equal(listing.documents.length,1);
  assert.equal(listing.documents[0].id,2);
  const remove=env.DOCUMENTS.delete;
  let retryFailed=false;
  t.mock.method(env.DOCUMENTS,'delete',async key=>{
    if(key==='expired-retry'&&!retryFailed){retryFailed=true;throw new Error('Temporary R2 failure')}
    return remove(key);
  });
  await cron();
  assert.deepEqual([...objects.keys()],['expired-retry','recent-retry']);
  await cron();
  assert.deepEqual([...objects.keys()],['recent-retry']);
  assert.deepEqual(db.prepare('SELECT status FROM staff_documents ORDER BY id').all().map(row=>row.status),
    ['downloaded_deleted','downloaded','expired_deleted']);
});
