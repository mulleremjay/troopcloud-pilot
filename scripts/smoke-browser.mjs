import assert from 'node:assert/strict';
import { pbkdf2Sync } from 'node:crypto';
import worker from '../worker.js';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root=resolve(join(fileURLToPath(new URL('.',import.meta.url)),'..'));
const publicDir=join(root,'public');
const user={id:91,name:'Sam',surname:'Supervisor',role:'supervisor',tier:3,status:'active'};
const otherSupervisor={id:93,name:'Alex',surname:'Supervisor',role:'supervisor',status:'active'};
const events=[
  {id:1,hasImage:true,title:'Open board event',startsAt:'2027-01-15T10:00:00.000Z',city:'Cape Town',venue:'Harbour Hall',status:'open',roles:[{id:11,title:'Guest services',tier:1,capacity:3,assigned:0},{id:14,title:'Box office',tier:4,capacity:1,assigned:0},{id:15,title:'Running Supervisor',tier:2,capacity:2,assigned:0}]},
  {id:2,title:'Cancelled board event',startsAt:'2027-01-16T10:00:00.000Z',city:'Cape Town',venue:'Harbour Hall',status:'cancelled',roles:[{id:12,title:'Guest services',tier:1,capacity:3,assigned:0}]},
  {id:3,title:'Completed board event',startsAt:'2027-01-17T10:00:00.000Z',city:'Cape Town',venue:'Harbour Hall',status:'completed',roles:[{id:13,title:'Guest services',tier:1,capacity:3,assigned:0}]}
];
const shifts=[
  {event_id:1,hasImage:true,title:'Refined active shift',starts_at:'2027-01-15T10:00:00.000Z',role_title:'Guest services',status:'open',assignment_status:'confirmed',supervisor_id:91,is_supervisor:1,crew_peer_total:0,crew_rating_complete:0,supervisor_rating_complete:0},
  {event_id:2,title:'Refined completed shift',starts_at:'2026-12-01T10:00:00.000Z',role_title:'Floor crew',status:'completed',assignment_status:'confirmed',supervisor_id:91,is_supervisor:1,crew_peer_total:1,crew_rating_complete:0,supervisor_rating_complete:0},
  {event_id:8,title:'Standby shift',starts_at:'2027-01-15T10:00:00.000Z',role_title:'Crew',status:'open',assignment_status:'standby'}
];
const profile={id:91,name:'Sam',surname:'Supervisor',profile_completed:true,region:'Cape Town'};
const staffUser={id:92,name:'Test',surname:'Crew',role:'staff',tier:1};
const managedStaff={...staffUser,status:'active',email:'staff@example.invalid',mobile:'082 111-2233',region:'Cape Town',has_push:1};
const managedStaffShifts=[
  {event_id:3,title:'Assessed shift',starts_at:'2026-12-15T10:00:00.000Z',event_status:'completed',assignment_status:'confirmed',assessment_complete:1},
  {event_id:10,title:'Unrated shift',starts_at:'2026-12-14T10:00:00.000Z',event_status:'completed',assignment_status:'confirmed',assessment_complete:0}
];
const quietStaff={...managedStaff,id:95,name:'Noah',surname:'Crew',email:'noah@example.invalid',has_push:0};
const now=new Date().toISOString();
const eventEnd=new Date(Date.parse(now)+5*3600000).toISOString();
const supervisorTodayShift={id:1,hasImage:true,starts_at:now,ends_at:eventEnd,assignment_status:'confirmed',is_supervisor:1};
const todayShift={id:4,hasImage:true,title:'Unfenced shift',venue:'Harbour Hall',starts_at:now,ends_at:eventEnd,assignment_status:'confirmed',is_supervisor:0,role_title:'Crew'};
const unfencedEvent={id:4,hasImage:true,title:todayShift.title,venue:'Harbour Hall',call_time:now,ends_at:eventEnd,checkin_required:false,
  supervisor_name:user.name,supervisor_mobile:'082 123-4567'};
const replacement={id:92,user_id:92,role_id:11,name:'Jamie',surname:'Replacement',mobile:'082 333-4455',tier:1,role_title:'Guest services',available:1,region_match:1,overlap:0};
const rosterAttendance={id:19,user_id:96,name:'Jules',surname:'Crew',mobile:'082 111-2233',role_title:'Crew',tier:1,status:'confirmed',
  attendance_status:'checked_in',checked_in_at:'2027-01-15 09:30:00',checked_out_at:'2027-01-15T13:00:00Z',hours_worked:3.5};
const attendanceChanges=[];
const additionalSupervisor={id:226,name:'Morgan',surname:'Supervisor'};
let rosterSupervisorAdded=false;
const notificationHistory=Array.from({length:55},(_,index)=>({
  id:55-index,subject:'Staffing update '+(55-index),body:'An update for the crew.',created_at:now,target:{view:'shifts'}
}));
notificationHistory[0].target={view:'event',eventId:1};
notificationHistory[1].target={view:'roster',eventId:1};
const unexpectedApi=[],notFound=[];
const uploadedImages=[];
const staffAnnouncements=[];
const incidents=[];
const supervisorIncidents=[];
const incidentText=value=>value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
let documentReads=0;
const testEmail='turnstile@example.invalid',testPassword='correct test password';
const salt=Buffer.alloc(16,1),loginUser={
  ...user,email:testEmail,password_salt:salt.toString('base64'),
  password_hash:pbkdf2Sync(testPassword,salt,100000,32,'sha256').toString('base64')
};
let rateLimitsCleared=false,sessionsCreated=0,loginSession;
const tokenAttempts=[];
const loginEnv={
  TURNSTILE_SITE_KEY:' test-site-key ',TURNSTILE_SECRET_KEY:' test-secret-key ',
  DB:{prepare(sql){return {bind(...params){return {
    async all(){
      if(sql.startsWith('SELECT key,hits,expires'))return {results:rateLimitsCleared?[]:[
        {key:'login-failed-email:'+testEmail,hits:5,expires:Date.now()/1000+600}
      ]};
      if(sql.startsWith('INSERT INTO rate_limits'))return {results:[{hits:6}]};
      throw new Error('Unexpected test SELECT: '+sql);
    },
    async first(){
      if(sql.startsWith('SELECT * FROM users')&&params[0]===testEmail)return loginUser;
      if(sql.startsWith('SELECT u.* FROM sessions')){
        return loginSession?.token===params[0]&&Date.parse(loginSession.expires)>Date.now()?loginUser:null;
      }
      throw new Error('Unexpected test user query: '+sql);
    },
    async run(){
      if(sql.startsWith('DELETE FROM rate_limits')){rateLimitsCleared=true;return;}
      if(sql.startsWith('INSERT INTO sessions')){
        sessionsCreated++;
        loginSession={token:params[0],expires:params[2]};
        return;
      }
      throw new Error('Unexpected test write: '+sql);
    }
  };}};}}
};
const originalFetch=globalThis.fetch;
globalThis.fetch=async(input,options)=>{
  if(input!=='https://challenges.cloudflare.com/turnstile/v0/siteverify')return originalFetch(input,options);
  assert.equal(options.body.get('secret'),'test-secret-key');
  const token=options.body.get('response');
  tokenAttempts.push(token);
  if(token==='challenge-1')return Response.json({success:false,'error-codes':['timeout-or-duplicate']});
  assert.match(token,/^challenge-[23]$/);
  return Response.json({success:true,hostname:'127.0.0.1'});
};
const mime={'.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.html':'text/html; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.webp':'image/webp','.webmanifest':'application/manifest+json'};
const json=(response,payload,status=200)=>{response.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});response.end(JSON.stringify(payload));};
async function readRequest(request){
  const chunks=[];
  for await(const chunk of request)chunks.push(chunk);
  return Buffer.concat(chunks).toString();
}
const photo='<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#071d49"/></svg>';

const server=createServer(async(request,response)=>{
  const url=new URL(request.url||'/', 'http://localhost');
  if(url.pathname.startsWith('/api/')){
    if(request.method==='POST'&&['/api/profile/photo','/api/supervisor/events/1/image','/api/supervisor/events/7/image'].includes(url.pathname)){
      const chunks=[];
      for await(const chunk of request)chunks.push(chunk);
      const body=new Response(Buffer.concat(chunks),{headers:{'Content-Type':request.headers['content-type']}});
      const image=(await body.formData()).get('image');
      const png=Buffer.from(await image.arrayBuffer());
      uploadedImages.push({path:url.pathname,type:image.type,width:png.readUInt32BE(16),height:png.readUInt32BE(20)});
      return json(response,{ok:true});
    }
    if(request.method==='POST'&&url.pathname==='/api/supervisor/events')return json(response,{ok:true,id:7});
    if(request.method==='POST'&&url.pathname==='/api/supervisor/events/1/update')return json(response,{ok:true});
    if(url.pathname==='/api/login'){
      const chunks=[];
      for await(const chunk of request)chunks.push(chunk);
      const result=await worker.fetch(new Request('http://127.0.0.1/api/login',{
        method:'POST',body:Buffer.concat(chunks)
      }),loginEnv,{});
      const sessionCookie=result.headers.get('set-cookie');
      if(sessionCookie)response.setHeader('Set-Cookie',sessionCookie);
      return json(response,await result.json(),result.status);
    }
    if(url.pathname==='/api/me'&&request.headers['x-test-session']==='1'){
      const result=await worker.fetch(new Request('http://127.0.0.1/api/me',{
        headers:{cookie:request.headers.cookie||''}
      }),loginEnv,{});
      return json(response,await result.json(),result.status);
    }
    if(url.pathname==='/api/me')return json(response,{user});
    if(url.pathname==='/api/profile')return json(response,{profile,shifts,rating:{attendance:4.8,readiness:4.7,service:4.9},recognition:2,supervisorFeedback:{average:4.6,responses:7}});
    if(url.pathname==='/api/events')return json(response,{events});
    if(url.pathname==='/api/my-shifts')return json(response,{shifts});
    if(url.pathname==='/api/supervisor/incidents/counts'){
      const eventId=Number(url.searchParams.get('eventId'));
      const active=supervisorIncidents.filter(incident=>['open','acknowledged','in_progress'].includes(incident.status)&&
        (!eventId||incident.event_id===eventId));
      return json(response,{open:active.length,critical:active.filter(incident=>incident.priority==='critical').length});
    }
    if(url.pathname==='/api/supervisor/incidents'){
      const param=name=>url.searchParams.get(name);
      const records=supervisorIncidents.filter(incident=>(!param('eventId')||incident.event_id===Number(param('eventId')))&&
        (!param('priority')||incident.priority===param('priority'))&&(!param('category')||incident.category===param('category')));
      const count=state=>records.filter(incident=>incident.status===state).length;
      const statuses=param('status')?.split(',')||(param('openOnly')==='false'?
        ['open','acknowledged','in_progress','resolved','cancelled']:['open','acknowledged','in_progress']);
      const order=['critical','high','not_affecting','can_wait'];
      const rows=records.filter(incident=>statuses.includes(incident.status)).sort((a,b)=>
        order.indexOf(a.priority)-order.indexOf(b.priority)||a.created_at.localeCompare(b.created_at)||a.id-b.id);
      return json(response,{incidents:rows,events:events.slice(0,2),nextOffset:null,overview:{
        open:count('open'),acknowledged:count('acknowledged'),inProgress:count('in_progress'),resolvedToday:count('resolved'),
        averageAcknowledgeSeconds:records.some(row=>row.status==='acknowledged')?120:null,
        averageResolveSeconds:records.some(row=>row.status==='resolved')?600:null
      }});
    }
    const superviseIncident=url.pathname.match(/^\/api\/supervisor\/incidents\/(\d+)\/(options|acknowledge|assign|resolve)$/);
    if(superviseIncident){
      const incident=supervisorIncidents.find(item=>item.id===Number(superviseIncident[1]));
      const action=superviseIncident[2];
      if(action==='options')return json(response,{supervisors:[otherSupervisor,user],crew:[user,staffUser]});
      const body=JSON.parse(await readRequest(request));
      let update;
      if(action==='acknowledge'){
        incident.status='acknowledged';
        incident.acknowledged_at=new Date().toISOString();
        update='Incident acknowledged.';
      }
      if(action==='assign'){
        assert.equal(body.assignedTo,'me');
        incident.assigned_to=user.id;
        incident.assignee=user;
        update='Assigned to supervisor #'+user.id+'.';
      }
      if(action==='resolve'){
        assert.equal(body.fixedByUserId,otherSupervisor.id);
        assert.equal(body.resolution,'Replaced the loose barrier clamp.');
        incident.fixed_by_user_id=body.fixedByUserId;
        incident.fixedBy=otherSupervisor;
        incident.status='resolved';
        incident.resolved_at=new Date().toISOString();
        incident.resolution=body.resolution;
        update=body.resolution;
      }
      incident.timeline.push({body:update,author:user,created_at:new Date().toISOString()});
      return json(response,{ok:true});
    }
    if(url.pathname==='/api/incidents'&&request.method==='POST'){
      const body=JSON.parse(await readRequest(request));
      const id=incidents.length+1;
      incidents.unshift({
        ...body,id,reported_by:staffUser.id,status:'open',created_at:now,
        title:incidentText(body.title),description:incidentText(body.description),
        event_title:body.eventId===4?todayShift.title:body.eventId===1?events[0].title:null,
        assignee:{name:'Sam',surname:'Supervisor',mobile:'0821234567'},
        timeline:[{body:'Incident reported.',created_at:now}]
      });
      return json(response,{ok:true,id,status:'open'},201);
    }
    if(url.pathname==='/api/incidents/mine')return json(response,{incidents,nextBefore:null});
    const incidentRoute=url.pathname.match(/^\/api\/incidents\/(\d+)(?:\/(notes|reopen|photo))?$/);
    if(incidentRoute){
      const incident=[...incidents,...supervisorIncidents].find(item=>item.id===Number(incidentRoute[1]));
      if(!incident)return json(response,{error:'Incident not found.'},404);
      const action=incidentRoute[2];
      if(action==='photo'&&request.method==='POST'){
        assert.match(request.headers['content-type'],/^multipart\/form-data; boundary=/);
        assert.match(await readRequest(request),/name="photo"; filename="incident.png"/);
        incident.hasPhoto=true;
        return json(response,{ok:true},201);
      }
      if(action==='photo'){
        response.writeHead(200,{'Content-Type':'image/svg+xml'});
        response.end(photo);
        return;
      }
      if(action==='notes'){
        const {body}=JSON.parse(await readRequest(request));
        incident.timeline.push({body:incidentText(body),author:staffUser,created_at:now});
        return json(response,{ok:true},201);
      }
      if(action==='reopen'){
        incident.status='open';
        incident.resolved_at=null;
        incident.resolution=null;
        incident.fixedBy=null;
        incident.timeline.push({body:'Incident reopened.',author:incident.id>=71?user:staffUser,created_at:now});
        return json(response,{ok:true,status:'open'});
      }
      return json(response,{incident});
    }
    if(url.pathname==='/api/events/1/messages')return json(response,{
      messages:[],presence:[{user_id:staffUser.id,name:staffUser.name,surname:staffUser.surname,status:'available'}],readOnly:true
    });
    if(url.pathname==='/api/events/1/chat/live')return json(response,{error:'WebSocket upgrade required.'},426);
    if(url.pathname==='/api/notifications'){
      const all=url.searchParams.get('mode')==='all',before=Number(url.searchParams.get('before'));
      const limit=all?50:20;
      const matching=notificationHistory.filter(item=>!before||item.id<before);
      const notifications=matching.slice(0,limit);
      return json(response,{notifications,nextBefore:all&&matching.length>limit?notifications.at(-1).id:null});
    }
    if(url.pathname==='/api/supervisor/pending')return json(response,{users:[]});
    if(url.pathname==='/api/supervisor/staff')return json(response,{staff:[managedStaff,quietStaff]});
    if(url.pathname==='/api/supervisor/operations')return json(response,{pending:0,gaps:[],noShows:0});
    if(url.pathname==='/api/supervisor/reports')return json(response,{staff:[],events:[
      {id:3,title:'A long completed event title with the venue, box office and staffing details',starts_at:events[2].startsAt,status:'completed'}
    ]});
    if(url.pathname==='/api/supervisor/audit')return json(response,{entries:[],hasMore:false});
    if(url.pathname==='/api/supervisor/documents')return json(response,{configured:true,documents:[]});
    if(url.pathname==='/api/supervisor/staff-announcements'&&request.method==='POST'){
      staffAnnouncements.push(JSON.parse(await readRequest(request)));
      return json(response,{ok:true,queued:3},202);
    }
    if(url.pathname==='/api/supervisor/users/92/history')return json(response,{staff:managedStaff,shifts:managedStaffShifts});
    if(url.pathname==='/api/supervisor/accounts')return json(response,{ownerId:user.id,isOwner:true,canManage:true,staff:[],supervisors:[
      {...user,mobile:'082 123-4567'},{id:93,name:'Alex',surname:'Admin',role:'supervisor',status:'active',email:'alex@example.invalid',mobile:'+27 82 234-5678'}
    ]});
    if(url.pathname==='/api/supervisor/finance-document-access')return json(response,{canManage:false});
    if(url.pathname==='/api/mfa/status')return json(response,{required:false,enabled:false,configured:false});
    if(url.pathname==='/api/supervisor/users/92/tier'&&request.method==='POST'){
      const chunks=[];
      for await(const chunk of request)chunks.push(chunk);
      managedStaff.tier=JSON.parse(Buffer.concat(chunks).toString()).tier;
      return json(response,{ok:true});
    }
    if(/^\/api\/events\/(1|4)\/image$/.test(url.pathname)){
      response.writeHead(200,{'Content-Type':'image/svg+xml'});
      response.end(photo);
      return;
    }
    if(url.pathname==='/api/documents'){
      documentReads++;
      return json(response,{configured:true,documents:[{status:'stored',uploaded_at:now}]});
    }
    if(url.pathname==='/api/push/status')return json(response,{configured:false,subscribed:false,preferenceEnabled:false});
    if(url.pathname==='/api/events/1')return json(response,{event:{
      id:1,hasImage:true,title:events[0].title,starts_at:events[0].startsAt,venue:events[0].venue,city:events[0].city,
      roles:events[0].roles,map_location:'https://maps.app.goo.gl/TroopCloudVenue',ends_at:'2027-01-15T15:00:00.000Z',checkin_required:false,
      supervisor_name:user.name,supervisor_surname:user.surname,supervisor_mobile:'082 123-4567'
    }});
    if(url.pathname==='/api/supervisor/events/1/attendance.csv'){
      response.writeHead(200,{
        'Content-Type':'text/csv; charset=utf-8',
        'Content-Disposition':"attachment; filename=\"Open board event - 2027-01-15.csv\"; filename*=UTF-8''Open%20board%20event%20%E2%80%93%202027-01-15.csv"
      });
      response.end('\uFEFFName,Surname\r\nJamie,Replacement\r\n');
      return;
    }
    if(url.pathname==='/api/supervisor/events/1/roster')return json(response,{
      event:{id:1,title:events[0].title,starts_at:events[0].startsAt,supervisor_id:user.id,supervisor_name:user.name,supervisor_surname:user.surname},
      crew:[
        {id:17,user_id:92,name:'Test',surname:'Crew',mobile:managedStaff.mobile,role_title:'Crew',tier:1,status:'confirmed',attendance_status:'no_show',has_push:1},
        {id:18,user_id:94,name:'Casey',surname:'Applicant',mobile:'+27 82 555-6677',role_title:'Crew',tier:1,status:'requested'},
        rosterAttendance
      ],supervisors:[user,additionalSupervisor],suggestions:[replacement],teamAvailable:true,canEditSupervisorTeam:true,
      additionalSupervisors:rosterSupervisorAdded?[additionalSupervisor]:[]
    });
    if(url.pathname==='/api/supervisor/events/1/additional-supervisors'&&request.method==='POST'){
      const change=JSON.parse(await readRequest(request));
      assert.equal(change.supervisorId,additionalSupervisor.id);
      assert.ok(['add','remove'].includes(change.action));
      rosterSupervisorAdded=change.action==='add';
      return json(response,{ok:true});
    }
    if(url.pathname==='/api/supervisor/events/1/attendance/times'&&request.method==='POST'){
      const change=JSON.parse(await readRequest(request));
      attendanceChanges.push(change);
      if(change.undoCheckOut){
        rosterAttendance.checked_out_at=null;
        rosterAttendance.hours_worked=null;
      }else{
        const checkedIn=new Date(change.checkedInAt),checkedOut=change.checkedOutAt?new Date(change.checkedOutAt):null;
        rosterAttendance.checked_in_at=checkedIn.toISOString();
        rosterAttendance.checked_out_at=checkedOut?.toISOString()??null;
        rosterAttendance.hours_worked=checkedOut?(checkedOut-checkedIn)/3600000:null;
      }
      return json(response,{ok:true});
    }
    if(url.pathname==='/api/supervisor/events/1/crew-contacts')return json(response,{
      event:{id:1,title:events[0].title,startsAt:events[0].startsAt},emergencyContactsAvailable:true,
      crew:[{...managedStaff,role_title:'Crew',emergency_name:'Jamie Contact',emergency_phone:'082 777-8899'}]
    });
    if(url.pathname==='/api/calendar'){
      const supervisor=request.headers['x-smoke-viewer']==='supervisor';
      const shift=supervisor?{...supervisorTodayShift,title:events[0].title,venue:events[0].venue,call_time:now}:
        {...todayShift,...unfencedEvent};
      return json(response,{shifts:[shift]});
    }
    if(url.pathname==='/api/events/4')return json(response,{event:unfencedEvent});
    if(url.pathname==='/api/events/2/crew')return json(response,{crew:[]});
    if(url.pathname==='/api/profile/photo'){response.writeHead(200,{'Content-Type':'image/svg+xml'});response.end(photo);return;}
    unexpectedApi.push(url.pathname);
    return json(response,{error:'Unexpected smoke-test API request: '+url.pathname},500);
  }
  let pathname;
  try{pathname=decodeURIComponent(url.pathname)}catch{response.writeHead(400);response.end('Bad path');return}
  if(pathname==='/')pathname='/index.html';
  const target=resolve(publicDir,'.'+pathname),fromPublic=relative(publicDir,target);
  if(fromPublic.startsWith('..'+sep)||isAbsolute(fromPublic)){response.writeHead(403);response.end('Forbidden');return}
  const info=await stat(target).catch(()=>null);
  if(!info?.isFile()){response.writeHead(404);response.end('Not found');return}
  const body=await readFile(target);
  response.writeHead(200,{'Content-Type':mime[extname(target)]||'application/octet-stream'});
  response.end(body);
});

await new Promise((resolveStart,rejectStart)=>{server.once('error',rejectStart);server.listen(0,'127.0.0.1',resolveStart);});
const address=server.address();
if(!address||typeof address==='string')throw new Error('Smoke server did not expose a TCP port');
const origin='http://127.0.0.1:'+address.port;
let browser, signInContext, signInProfile;
async function assertEventCard(page,selector,eventId,title,minSize){
  const card=page.locator(selector).filter({hasText:title});
  const thumbnail=card.locator('img.event-art[src="/api/events/'+eventId+'/image"]');
  await thumbnail.scrollIntoViewIfNeeded();
  await page.waitForFunction(img=>img.naturalWidth>0,await thumbnail.elementHandle());
  const box=await thumbnail.boundingBox();
  assert.ok(box && box.width>=minSize && box.height===box.width,selector+' has a larger square thumbnail');
  const heading=card.locator('.event-card-title');
  assert.equal(await heading.textContent(),title);
  assert.ok(await heading.evaluate(node=>parseFloat(getComputedStyle(node).fontSize))>=19,selector+' has a larger title');
}
async function confirmImageCrop(page,input,title,file,{zoom=false}={}){
  await input.setInputFiles(file);
  const dialog=page.getByRole('dialog',{name:title,exact:true});
  await dialog.getByRole('slider',{name:'Horizontal position'}).press('Home');
  if(zoom)await dialog.getByRole('slider',{name:'Zoom',exact:true}).press('End');
  const pixel=await dialog.locator('canvas').evaluate(canvas=>Array.from(canvas.getContext('2d').getImageData(180,180,1,1).data));
  assert.deepEqual(pixel,[255,0,0,255]);
  await dialog.getByRole('button',{name:'Use cropped image'}).click();
  await dialog.waitFor({state:'hidden'});
}
async function assertSupervisorControlsFit(page,screen,controls){
  const viewport=page.viewportSize();
  const theme=await page.evaluate(()=>document.documentElement.getAttribute('data-theme'));
  try{
    for(const width of [320,390,681,1280]){
      await page.setViewportSize({...viewport,width});
      for(const mode of ['dark','light']){
        await page.evaluate(value=>{document.documentElement.dataset.theme=value},mode);
        const issues=await page.locator(screen).evaluate((section,selector)=>{
          const issues=[];
          for(const el of section.querySelectorAll(selector)){
            if(!el.getClientRects().length)continue;
            const card=el.closest('.roster-crew,.form-section,.panel');
            const bounds=el.getBoundingClientRect(),parent=card.getBoundingClientRect(),style=getComputedStyle(card);
            const label=el.id||el.getAttribute('aria-label')||el.textContent.trim();
            if(bounds.left<parent.left+parseFloat(style.paddingLeft)-1 ||
              bounds.right>parent.right-parseFloat(style.paddingRight)+1){
              issues.push(label+' exceeds the card width');
            }
            if(el.tagName==='SELECT'&&bounds.height<44)issues.push(label+' has a short touch target');
          }
          return issues;
        },controls);
        assert.deepEqual(issues,[],screen+' controls fit at '+width+'px in '+mode+' mode');
      }
    }
  }finally{
    await page.setViewportSize(viewport);
    await page.evaluate(value=>{
      if(value===null)document.documentElement.removeAttribute('data-theme');
      else document.documentElement.setAttribute('data-theme',value);
    },theme);
  }
}
try{
  browser=await chromium.launch({headless:true});
  const page=await browser.newPage();
  await page.clock.install();
  await page.addInitScript(()=>Object.defineProperty(navigator,'serviceWorker',{configurable:true,value:{register:()=>Promise.resolve({})}}));
  page.on('response',response=>{if(response.url().startsWith(origin)&&response.status()===404)notFound.push(response.url())});
  await page.goto(origin+'/index.html',{waitUntil:'networkidle'});
  await page.locator('.event-list').waitFor();
  const board=await page.locator('.event-list').textContent();
  assert.match(board||'',/Open board event/);
  assert.doesNotMatch(board||'',/Cancelled board event|Completed board event/);
  await assertEventCard(page,'.event-list .event-upcoming',1,events[0].title,96);
  await page.locator('[data-view="supervisor"]').click();
  await assertEventCard(page,'.manage-event-card',1,events[0].title,96);
  await page.locator('#manageStaffDirectory summary').click();
  const subscribedStaff=page.getByRole('button',{name:'Open Test Crew staff profile',exact:true});
  await subscribedStaff.locator('[aria-label="Push alerts enabled"]').waitFor();
  const unsubscribedStaff=page.getByRole('button',{name:'Open Noah Crew staff profile',exact:true});
  await unsubscribedStaff.waitFor();
  assert.equal(await unsubscribedStaff.locator('[aria-label="Push alerts enabled"]').count(),0);
  await page.getByRole('button',{name:'Open Test Crew staff profile',exact:true}).click();
  const staffContact=page.locator('.manage-profile-head');
  assert.equal(await staffContact.getByRole('link',{name:'Call',exact:true}).getAttribute('href'),'tel:+27821112233');
  assert.equal(new URL(await staffContact.getByRole('link',{name:'WhatsApp',exact:true}).getAttribute('href')).searchParams.get('text'),
    'Hi Test, I’m contacting you from TroopCloud: ');
  const assessedShift=page.locator('.manage-profile-shift').filter({hasText:'Assessed shift'});
  assert.ok(await assessedShift.getByRole('button',{name:'Rating complete',exact:true}).isDisabled());
  assert.equal(await assessedShift.getByRole('button',{name:'Rate performance',exact:true}).count(),0);
  const unratedShift=page.locator('.manage-profile-shift').filter({hasText:'Unrated shift'});
  assert.ok(await unratedShift.getByRole('button',{name:'Rate performance',exact:true}).isEnabled());
  await page.locator('#manageStaffTierForm select[name="tier"]').selectOption('4');
  await page.getByRole('button',{name:'Save tier',exact:true}).click();
  await page.locator('.manage-profile-metrics').getByText('Tier 4',{exact:true}).waitFor();
  assert.equal(await page.locator('#notice').textContent(),'Tier changed.');
  await page.locator('[data-view="home"]').click();

  await page.locator('#createEvent').click();
  const testImageBase64=await page.evaluate(()=>{
    const canvas=document.createElement('canvas');
    canvas.width=160;
    canvas.height=80;
    const ctx=canvas.getContext('2d');
    ctx.fillStyle='#f00';
    ctx.fillRect(0,0,80,80);
    ctx.fillStyle='#00f';
    ctx.fillRect(80,0,80,80);
    return canvas.toDataURL().split(',')[1];
  });
  const cropFile={name:'crop.png',mimeType:'image/png',buffer:Buffer.from(testImageBase64,'base64')};
  const roleTier=page.locator('#eventForm select[name="roleTier"]');
  await roleTier.waitFor();
  await page.locator('#eventForm [name="startsAt"]').fill('2027-01-15T18:00');
  assert.equal(await page.locator('#eventForm [name="endsAt"]').inputValue(),'2027-01-15T22:00');
  assert.deepEqual(await roleTier.locator('option').allTextContents(),[
    'Tier 1 · Runner',
    'Tier 2 · Clearing Agent',
    'Tier 3 · Box Office Trooper',
    'Tier 4 · Box Office Lead'
  ]);
  const eventForm=page.locator('#eventForm'),newEventImage=eventForm.locator('input[name="image"]');
  await newEventImage.setInputFiles(cropFile);
  const cancelledCrop=page.getByRole('dialog',{name:'Crop event image',exact:true});
  await cancelledCrop.waitFor();
  const cropBounds=await cancelledCrop.locator('canvas').boundingBox();
  await page.mouse.move(cropBounds.x+cropBounds.width*0.5,cropBounds.y+cropBounds.height*0.5);
  await page.mouse.down();
  await page.mouse.move(cropBounds.x+cropBounds.width*0.8,cropBounds.y+cropBounds.height*0.5);
  await page.mouse.up();
  assert.ok(Number(await cancelledCrop.getByRole('slider',{name:'Horizontal position'}).inputValue())<0.5);
  await cancelledCrop.getByRole('button',{name:'Cancel',exact:true}).click();
  await cancelledCrop.waitFor({state:'hidden'});
  assert.equal(await eventForm.locator('.tc-cropped-image').isVisible(),false);
  await confirmImageCrop(page,newEventImage,'Crop event image',cropFile);
  await eventForm.getByRole('img',{name:'Selected event crop'}).waitFor();
  assert.equal(uploadedImages.length,0);
  await eventForm.getByRole('button',{name:'+ Add another role',exact:true}).click();
  const extraRole=eventForm.locator('.role-builder').last();
  await extraRole.locator('select[name="roleTier"]').selectOption('4');
  const eventViewport=page.viewportSize();
  for(const width of [1280,768,681,640,390,320]){
    await page.setViewportSize({...eventViewport,width});
    const overflowing=await eventForm.evaluate(form=>{
      const cards='.role-builder, .form-grid > section, .form-grid > div.full';
      const outside=(element,card)=>{
        const bounds=element.getBoundingClientRect(),parent=card.getBoundingClientRect();
        const style=getComputedStyle(card);
        return bounds.left<parent.left+parseFloat(style.paddingLeft)-1 ||
          bounds.right>parent.right-parseFloat(style.paddingRight)+1;
      };
      return [...form.querySelectorAll('input, select, textarea, button, .tc-cropped-image img, .role-builder')]
        .filter(element=>element.getClientRects().length)
        .filter(element=>outside(element,form)||outside(element,element.parentElement.closest(cards)||form))
        .map(element=>element.getAttribute('name')||element.id||element.textContent.trim()||element.className);
    });
    assert.deepEqual(overflowing,[],'Create event fields and actions fit their cards at '+width+'px');
  }
  await page.setViewportSize(eventViewport);
  await extraRole.getByRole('button',{name:'Remove',exact:true}).click();
  await eventForm.locator('[name="title"]').fill('Crop smoke test');
  await eventForm.locator('[name="city"]').fill('Cape Town');
  await eventForm.locator('[name="venue"]').fill('Harbour Hall');
  await eventForm.locator('[name="roleTitle"]').fill('Crew');
  await eventForm.getByRole('button',{name:'Create event and roles'}).click();
  await page.locator('.event-list').waitFor();
  assert.deepEqual(uploadedImages.at(-1),{path:'/api/supervisor/events/7/image',type:'image/png',width:80,height:80});

  await page.locator('[data-event-details="1"]').click();
  await page.getByRole('button',{name:'Edit event',exact:true}).click();
  const editForm=page.locator('#editInfo');
  await confirmImageCrop(page,editForm.locator('input[name="image"]'),'Crop event image',cropFile,{zoom:true});
  await editForm.getByRole('button',{name:'Save event details'}).click();
  await page.getByRole('button',{name:'Edit event',exact:true}).waitFor();
  assert.deepEqual(uploadedImages.at(-1),{path:'/api/supervisor/events/1/image',type:'image/png',width:26,height:26});

  await page.setExtraHTTPHeaders({'x-smoke-viewer':'supervisor'});
  await page.locator('[data-view="shifts"]').click();
  await page.getByRole('button',{name:'Today',exact:true}).click();
  const rosterResponse=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/supervisor/events/1/roster');
  await page.getByRole('button',{name:'Open roster',exact:true}).click();
  assert.equal((await rosterResponse).status(),200);
  await page.getByRole('img',{name:'Push alerts enabled',exact:true}).waitFor();
  await page.getByText(/Crew · Tier 1 · No show/).waitFor();
  const rosterContact=page.locator('.shift').filter({hasText:'Test Crew'});
  const rosterMessage='Hi Test, about Open board event on 15 January 2027: ';
  assert.equal(await rosterContact.getByRole('link',{name:'WhatsApp',exact:true}).getAttribute('href'),
    'https://wa.me/27821112233?text='+encodeURIComponent(rosterMessage));
  assert.equal(await rosterContact.getByRole('link',{name:'Call',exact:true}).getAttribute('href'),'tel:+27821112233');
  assert.equal(await rosterContact.getByRole('button',{name:'Edit times',exact:true}).count(),0);
  const correctionRow=page.locator('.shift').filter({hasText:'Jules Crew'});
  await correctionRow.getByText('Check-in: 2027-01-15 11:30:00',{exact:true}).waitFor();
  await correctionRow.getByText('Check-out: 2027-01-15 15:00:00',{exact:true}).waitFor();
  await page.getByLabel('Additional supervisor',{exact:true}).selectOption(String(additionalSupervisor.id));
  await page.getByRole('button',{name:'Add supervisor',exact:true}).click();
  const removeSupervisor=page.getByRole('button',{name:'Remove Morgan Supervisor',exact:true});
  await removeSupervisor.waitFor();
  await removeSupervisor.click();
  await page.getByRole('dialog',{name:'Remove supervisor',exact:true}).getByRole('button',{name:'Remove supervisor',exact:true}).click();
  await removeSupervisor.waitFor({state:'detached'});
  await assertSupervisorControlsFit(page,'.roster-page','select, .roster-actions .action, #assignSupervisor, #downloadAttendanceCsv');
  await correctionRow.getByRole('button',{name:'Edit times',exact:true}).click();
  const attendanceForm=page.getByRole('form',{name:'Edit attendance times',exact:true});
  assert.match(await attendanceForm.getByLabel('Check-in time',{exact:true}).inputValue(),/^2027-01-15T11:30/);
  const correctedOut=attendanceForm.getByLabel('Check-out time',{exact:true});
  assert.match(await correctedOut.inputValue(),/^2027-01-15T15:00/);
  await correctedOut.fill('2027-01-15T15:30');
  await attendanceForm.getByLabel('Reason',{exact:true}).fill('Updated from venue records');
  await attendanceForm.getByRole('button',{name:'Save times',exact:true}).click();
  await correctionRow.getByText(/4\.00 h worked/).waitFor();
  await correctionRow.getByText('Check-out: 2027-01-15 15:30:00',{exact:true}).waitFor();
  assert.equal(attendanceChanges[0].staffUserId,96);
  assert.equal(attendanceChanges[0].reason,'Updated from venue records');
  assert.equal(new Date(attendanceChanges[0].checkedOutAt).toISOString(),'2027-01-15T13:30:00.000Z');
  const undoCheckOut=correctionRow.getByRole('button',{name:'Undo check-out',exact:true});
  await undoCheckOut.click();
  await undoCheckOut.waitFor({state:'hidden'});
  await correctionRow.getByText('Check-in: 2027-01-15 11:30:00',{exact:true}).waitFor();
  await correctionRow.getByText('Check-out: —',{exact:true}).waitFor();
  assert.equal(attendanceChanges[1].undoCheckOut,true);
  assert.equal(rosterAttendance.checked_in_at,'2027-01-15T09:30:00.000Z');
  assert.equal(rosterAttendance.checked_out_at,null);
  const requestedLink=page.locator('.shift').filter({hasText:'Casey Applicant'}).getByRole('link',{name:'WhatsApp',exact:true});
  assert.equal(new URL(await requestedLink.getAttribute('href')).searchParams.get('text'),
    'Hi Casey, about Open board event on 15 January 2027: ');
  const replacementLink=page.locator('.audit-list li').filter({hasText:'Jamie Replacement'}).getByRole('link',{name:'WhatsApp',exact:true});
  assert.equal(new URL(await replacementLink.getAttribute('href')).searchParams.get('text'),
    'Hi Jamie, are you available for Guest services at Open board event on 15 January 2027?');
  const attendanceDownload=page.getByRole('button',{name:'Download attendance (CSV)',exact:true});
  const rosterHeading=page.getByRole('heading',{name:events[0].title+' roster',exact:true});
  const rosterUrl=page.url(),csvFilename='Open board event – 2027-01-15.csv';
  const downloaded=page.waitForEvent('download');
  await attendanceDownload.click();
  const csvDownload=await downloaded;
  assert.equal(csvDownload.suggestedFilename(),csvFilename);
  const csvBytes=await readFile(await csvDownload.path());
  assert.ok(csvBytes.equals(Buffer.from('\uFEFFName,Surname\r\nJamie,Replacement\r\n')));
  assert.equal(page.url(),rosterUrl);

  await page.evaluate(()=>{
    Object.defineProperties(navigator,{
      standalone:{configurable:true,value:true},
      canShare:{configurable:true,value:data=>data.files?.[0]?.type==='text/csv'},
      share:{configurable:true,value:async data=>{
        window.sharedAttendance={name:data.files[0].name,type:data.files[0].type,contents:await data.files[0].text()};
        throw new DOMException('Share sheet dismissed','AbortError');
      }}
    });
  });
  await attendanceDownload.click();
  const saveCsv=page.getByRole('dialog',{name:'Attendance CSV',exact:true});
  await saveCsv.getByRole('button',{name:'Save or share CSV',exact:true}).click();
  await page.waitForFunction(()=>Boolean(window.sharedAttendance));
  assert.deepEqual(await page.evaluate(()=>window.sharedAttendance),{
    name:csvFilename,type:'text/csv',contents:'Name,Surname\r\nJamie,Replacement\r\n'
  });
  await rosterHeading.waitFor();
  assert.equal(page.url(),rosterUrl);
  await page.evaluate(()=>{
    delete navigator.standalone;
    delete navigator.canShare;
    delete navigator.share;
    delete window.sharedAttendance;
  });
  const suggestion=page.locator('[data-assign-suggestion="0"]');
  try{
    await suggestion.waitFor();
    const row=await suggestion.evaluate(button=>({
      name:button.closest('li')?.querySelector('b')?.textContent,
      details:button.closest('li')?.textContent,
      action:button.textContent.trim()
    }));
    assert.equal(row.name,'Jamie Replacement');
    assert.match(row.details||'',/eligible for Guest services/);
    assert.equal(row.action,'Assign');
  }catch(error){
    const screen=await page.evaluate(()=>({
      headings:[...document.querySelectorAll('#app h1, #app h2')].map(node=>node.textContent),
      notice:document.querySelector('#notice')?.textContent,
      suggestions:document.querySelector('.audit-list')?.textContent
    }));
    throw new Error('Roster suggestion did not render: '+JSON.stringify(screen),{cause:error});
  }

  await page.locator('[data-view="shifts"]').click();
  await page.locator('.tc-my-shifts .tc-shift-card').first().waitFor();
  assert.match(await page.locator('.tc-my-shifts').textContent()||'',/Refined active shift/);
  await assertEventCard(page,'.tc-my-shifts .tc-shift-card',1,shifts[0].title,96);
  const standbyCard=page.locator('.tc-shift-group-active .tc-shift-pending').filter({hasText:'Standby shift'});
  await standbyCard.getByText('Standby',{exact:true}).waitFor();
  await standbyCard.getByRole('button',{name:'Cancel',exact:true}).waitFor();
  const lastTheme=await page.evaluate(()=>document.documentElement.dataset.theme);
  await page.evaluate(()=>{document.documentElement.dataset.theme='light'});
  const standbyColours=await standbyCard.getByText('Standby',{exact:true}).evaluate(badge=>[
    getComputedStyle(badge).backgroundColor,getComputedStyle(badge).color
  ]);
  assert.deepEqual(standbyColours,['rgb(255, 244, 220)','rgb(105, 66, 0)']);
  await page.evaluate(theme=>{document.documentElement.dataset.theme=theme},lastTheme);
  const activeShift=page.locator('.tc-shift-group-active .tc-shift-card').filter({hasText:shifts[0].title});
  const completedArchive=page.locator('details.tc-shift-group-completed');
  const completedSummary=completedArchive.locator('summary');
  const completedShift=completedArchive.locator('.tc-shift-card').filter({hasText:shifts[1].title});
  await completedSummary.getByText('1 event',{exact:true}).waitFor();
  assert.equal(await completedArchive.evaluate(archive=>archive.open),false);
  assert.equal(await completedShift.isVisible(),false);
  await completedSummary.press('Enter');
  await completedShift.waitFor();
  const image=await activeShift.locator('img.event-art').elementHandle();
  const shiftTools=await page.locator('#tcShiftTools').elementHandle();
  const startsAt=new Date(Date.now()+7*86400000).toISOString();
  let nextShifts=shifts,shiftPolls=0,imageRequests=0;
  await page.route('**/api/my-shifts',route=>{
    shiftPolls++;
    return route.fulfill({json:{shifts:nextShifts}});
  });
  page.on('request',request=>{if(new URL(request.url()).pathname==='/api/events/1/image')imageRequests++});
  await page.clock.fastForward(20000);
  assert.equal(shiftPolls,0,'My shifts skips the 20-second polling cycle');

  const shiftResponse=()=>page.waitForResponse(response=>new URL(response.url()).pathname==='/api/my-shifts');
  const unchanged=shiftResponse();
  await page.clock.fastForward(60000);
  await (await unchanged).finished();

  nextShifts=[
    {...shifts[0],starts_at:startsAt,assignment_status:'requested'},
    shifts[1],
    {...shifts[1],event_id:9,title:'Another completed shift',crew_peer_total:0}
  ];
  const updated=shiftResponse();
  await page.clock.fastForward(60000);
  await updated;
  await activeShift.getByText('Awaiting approval',{exact:true}).waitFor();
  await completedSummary.getByText('2 events',{exact:true}).waitFor();
  await completedArchive.getByText('Another completed shift',{exact:true}).waitFor();

  for(const width of [1280,360]){
    await page.setViewportSize({width,height:900});
    const layout=await activeShift.evaluate(card=>({
      image:card.querySelector('img').getBoundingClientRect().left,
      badge:card.querySelector('.tc-shift-status').getBoundingClientRect().left,
      cancel:card.querySelector('[data-cancel]').getBoundingClientRect().left,
      align:getComputedStyle(card.querySelector('.event-card-title')).textAlign
    }));
    assert.equal(layout.align,'left');
    assert.ok(Math.abs(layout.badge-layout.image)<1 && Math.abs(layout.cancel-layout.image)<1,
      'the picture, status and action should share the left edge at '+width+'px');
    for(const theme of ['dark','light']){
      await page.evaluate(mode=>{document.documentElement.dataset.theme=mode},theme);
      const completedLayout=await completedShift.evaluate(card=>({
        image:card.querySelector('.event-art').getBoundingClientRect().left,
        badge:card.querySelector('.tc-shift-status').getBoundingClientRect().left,
        rate:card.querySelector('[data-rate]').getBoundingClientRect().left,
        align:getComputedStyle(card.querySelector('.event-card-title')).textAlign
      }));
      assert.equal(completedLayout.align,'left');
      assert.ok(Math.abs(completedLayout.badge-completedLayout.image)<1 && Math.abs(completedLayout.rate-completedLayout.image)<1,
        'the completed shift picture, status and rating action should share the left edge at '+width+'px in '+theme+' mode');
    }
    await page.evaluate(mode=>{document.documentElement.dataset.theme=mode},lastTheme);
  }
  await page.setViewportSize({width:1280,height:900});
  assert.ok(await image.evaluate(node=>node.isConnected),'background updates keep the existing image');
  assert.ok(await shiftTools.evaluate(node=>node.isConnected),'background updates keep the My shifts toolbar');
  assert.equal(imageRequests,0,'unchanged photos are not fetched again');
  await page.unroute('**/api/my-shifts');
  await completedSummary.click();
  await completedShift.waitFor({state:'hidden'});
  await completedSummary.click();
  await page.locator('[data-rate="2"]').click();
  await page.locator('#back').waitFor();
  await page.locator('#back').click();
  await page.locator('.tc-my-shifts .tc-shift-card').first().waitFor();

  await page.locator('[data-view="home"]').click();
  await page.evaluate(()=>Object.defineProperty(window,'Notification',{configurable:true,value:{permission:'denied'}}));
  await page.locator('#openProfile').click();
  await page.locator('.supervisor-profile-dashboard').waitFor();
  await confirmImageCrop(page,page.locator('#changeProfilePhoto'),'Crop profile photo',cropFile);
  await page.locator('#notice').filter({hasText:'Profile picture updated.'}).waitFor();
  assert.deepEqual(uploadedImages.at(-1),{path:'/api/profile/photo',type:'image/png',width:80,height:80});
  const supervisorAlerts=page.locator('#notificationSettings');
  await supervisorAlerts.getByText('Blocked in browser settings',{exact:true}).waitFor();
  await supervisorAlerts.getByRole('button',{name:'Send me a test',exact:true}).waitFor();
  await page.getByRole('button',{name:'Manage bank confirmation',exact:true}).waitFor();
  assert.match(await page.locator('.supervisor-feedback-summary').textContent()||'',/Leadership rating/);

  const updates=page.getByRole('button',{name:'Notifications',exact:true});
  await updates.click();
  const filter=page.getByRole('combobox',{name:'Show notifications'});
  const notificationList=page.getByRole('region',{name:'Notification history'});
  const notificationCards=notificationList.locator('.notification-item');
  await notificationList.locator('[data-notification-id="36"]').waitFor();
  assert.equal(await filter.inputValue(),'recent');
  assert.equal(await notificationCards.count(),20);
  await filter.selectOption('all');
  await notificationList.locator('[data-notification-id="6"]').waitFor();
  assert.equal(await notificationCards.count(),50);
  assert.ok(await notificationList.evaluate(list=>list.scrollHeight>list.clientHeight),'notification history scrolls');
  await notificationList.evaluate(list=>{list.scrollTop=list.scrollHeight});
  await notificationList.locator('[data-notification-id="1"]').waitFor();
  assert.equal(await notificationCards.count(),55);
  await filter.selectOption('recent');
  await notificationList.locator('[data-notification-id="36"]').waitFor();
  assert.equal(await notificationCards.count(),20);
  await notificationList.locator('[data-notification-id="55"]').click();
  await page.locator('.event-detail-hero').getByText(events[0].title,{exact:true}).waitFor();
  assert.equal(await page.getByRole('link',{name:'Open in Google Maps',exact:true}).getAttribute('href'),'https://maps.app.goo.gl/TroopCloudVenue');
  assert.equal(await page.locator('iframe.event-map').count(),0);
  await updates.click();
  await notificationList.locator('[data-notification-id="54"]').click();
  await page.getByRole('heading',{name:events[0].title+' roster',exact:true}).waitFor();

  signInProfile=await mkdtemp(join(tmpdir(),'troopcloud-sign-in-'));
  const openSignInProfile=()=>chromium.launchPersistentContext(signInProfile,{
    headless:true,extraHTTPHeaders:{'x-test-session':'1'}
  });
  const trackSignInResponses=page=>page.on('response',response=>{
    if(response.url().startsWith(origin)&&response.status()===404)notFound.push(response.url());
  });
  signInContext=await openSignInProfile();
  let signIn=await signInContext.newPage();
  trackSignInResponses(signIn);
  await signIn.addInitScript(()=>{
    let sequence=0,updateToken;
    window.turnstile={
      render(holder,{sitekey,callback}){
        if(sitekey!=='test-site-key')throw new Error('Unexpected site key');
        updateToken=()=>{
          const token='challenge-'+ ++sequence;
          holder.textContent=token;
          callback(token);
        };
        updateToken();
        return 'test-widget';
      },
      reset(){updateToken();},
      remove(){}
    };
  });
  await signIn.goto(origin+'/index.html');
  await signIn.locator('#loginForm input[name="email"]').fill(testEmail);
  const password=signIn.locator('#loginForm input[name="password"]');
  const submit=signIn.locator('#loginSubmit');
  const challenge=text=>signIn.locator('#loginTurnstile').filter({hasText:text});
  await password.fill('wrong test password');
  await submit.click();
  await challenge('challenge-1').waitFor();

  await submit.click();
  await challenge('challenge-2').waitFor();
  await signIn.locator('#notice').filter({hasText:'Cloudflare did not accept the verification.'}).waitFor();

  await submit.click();
  await challenge('challenge-3').waitFor();
  await signIn.locator('#notice').filter({hasText:'Incorrect email or password.'}).waitFor();

  await password.fill(testPassword);
  const successfulLogin=signIn.waitForResponse(response=>response.url()===origin+'/api/login'&&response.status()===200);
  await submit.click();
  await signIn.locator('.event-list').waitFor();
  assert.deepEqual(tokenAttempts,['challenge-1','challenge-2','challenge-3']);
  assert.equal(sessionsCreated,1);
  assert.equal(rateLimitsCleared,true);
  const cookieHeader=await (await successfulLogin).headerValue('set-cookie');
  assert.ok(cookieHeader.includes('; Max-Age=1209600; Expires='+new Date(loginSession.expires).toUTCString()));
  // Playwright's URL filter excludes secure cookies for the HTTP loopback URL.
  const sessionCookie=(await signIn.context().cookies()).find(cookie=>cookie.name==='tc_session');
  assert.ok(sessionCookie?.httpOnly&&sessionCookie.secure&&sessionCookie.expires>Date.now()/1000);
  await signIn.reload();
  await signIn.locator('.event-list').waitFor();

  const sessionUnavailable=route=>route.fulfill({status:503,json:{error:'Temporarily unavailable.'}});
  await signIn.route('**/api/me',sessionUnavailable);
  await signIn.reload();
  await signIn.getByRole('heading',{name:'Could not check your sign-in'}).waitFor();
  assert.equal(await signIn.locator('#loginForm').count(),0);
  await signIn.unroute('**/api/me',sessionUnavailable);
  await signIn.getByRole('button',{name:'Try again',exact:true}).click();
  await signIn.locator('.event-list').waitFor();
  assert.equal(sessionsCreated,1);

  await signInContext.close();
  signInContext=await openSignInProfile();
  signIn=await signInContext.newPage();
  trackSignInResponses(signIn);
  await signIn.goto(origin+'/index.html');
  await signIn.locator('.event-list').waitFor();
  assert.equal(sessionsCreated,1);

  await signIn.context().clearCookies({name:'tc_session'});
  await signIn.reload();
  await signIn.locator('#loginForm').waitFor();
  assert.equal(await signIn.getByRole('button',{name:'Set up the first supervisor account'}).count(),0);
  assert.equal(await signIn.evaluate(()=>localStorage.getItem('troopcloud_offline_shift_brief')),null);
  await signIn.getByRole('button',{name:'Join TroopCloud',exact:true}).click();
  const registration=signIn.locator('#registerForm');
  const registerPassword=registration.locator('input[name="password"]');
  const showPassword=registration.getByRole('button',{name:'Show password',exact:true});
  await showPassword.first().waitFor();
  assert.equal(await showPassword.count(),1);
  assert.equal(await registerPassword.getAttribute('autocomplete'),'new-password');
  await showPassword.click();
  assert.equal(await registerPassword.getAttribute('type'),'text');
  await registration.getByRole('button',{name:'Hide password',exact:true}).click();
  assert.equal(await registerPassword.getAttribute('type'),'password');
  await signInContext.close();
  signInContext=null;

  const pushPage=await browser.newPage({viewport:{width:430,height:932},isMobile:true,hasTouch:true});
  const pushEndpoint='https://push.example.invalid/android';
  const pushSubscription={endpoint:pushEndpoint,keys:{p256dh:'key',auth:'auth'}};
  await pushPage.addInitScript(subscription=>{
    let current=null;
    Object.defineProperty(window,'Notification',{configurable:true,value:{
      permission:'granted',
      requestPermission:()=>{throw new Error('Recovery must not prompt for permission')}
    }});
    window.PushManager??=class {};
    const registration={
      active:{},
      pushManager:{
        getSubscription:async()=>current,
        subscribe:async options=>{
          if(!options.userVisibleOnly||options.applicationServerKey[0]!==4)throw new Error('Unexpected push options');
          current={...subscription,toJSON:()=>subscription,unsubscribe:async()=>{current=null;return true}};
          return current;
        }
      }
    };
    Object.defineProperty(navigator,'serviceWorker',{configurable:true,value:{
      register:async()=>registration,getRegistration:async()=>registration,ready:Promise.resolve(registration)
    }});
  },pushSubscription);
  let registered=false;
  let otherDevices=1;
  const pushRegistrations=[];
  await pushPage.route('**/api/me',route=>route.fulfill({json:{user:staffUser}}));
  await pushPage.route('**/api/push/status',route=>route.fulfill({json:{
    configured:true,publicKey:'BA',preferenceEnabled:true,otherDevices,
    subscribed:registered&&route.request().postDataJSON().endpoint===pushEndpoint
  }}));
  await pushPage.route('**/api/push/subscribe',route=>{
    pushRegistrations.push(route.request().postDataJSON());
    registered=true;
    return route.fulfill({json:{ok:true}});
  });
  await pushPage.route('**/api/push/unsubscribe',route=>{
    assert.deepEqual(route.request().postDataJSON(),{endpoint:pushEndpoint});
    registered=false;
    return route.fulfill({json:{ok:true}});
  });
  const restoredPush=pushPage.waitForResponse('**/api/push/subscribe');
  await pushPage.goto(origin+'/index.html');
  assert.equal((await restoredPush).ok(),true);
  assert.deepEqual(pushRegistrations,[pushSubscription]);
  const openPushProfile=()=>pushPage.getByRole('button',{name:'View profile',exact:true}).click();
  const pushStatus=pushPage.locator('#devicePushStatus');
  await openPushProfile();
  await pushStatus.filter({hasText:/^On for this browser$/}).waitFor();
  await pushPage.getByRole('button',{name:'Turn off',exact:true}).click();
  await pushPage.getByRole('dialog',{name:'Turn off notifications'}).getByRole('button',{name:'Turn off',exact:true}).click();
  await pushStatus.filter({hasText:/^Off on this browser – on for 1 other device$/}).waitFor();
  otherDevices=2;
  await pushPage.reload();
  await openPushProfile();
  await pushStatus.filter({hasText:/^Off on this browser – on for 2 other devices$/}).waitFor();
  assert.equal(pushRegistrations.length,1,'turning off push stays off in this browser');
  await pushPage.getByRole('button',{name:'Turn on',exact:true}).click();
  await pushStatus.filter({hasText:/^On for this browser$/}).waitFor();
  assert.deepEqual(pushRegistrations,[pushSubscription,pushSubscription]);
  await pushPage.evaluate(()=>Reflect.deleteProperty(window,'PushManager'));
  await pushPage.locator('[data-view="home"]').click();
  await openPushProfile();
  await pushPage.getByText('Open TroopCloud in Chrome or from the installed app icon to receive notifications',{exact:true}).waitFor();
  await pushPage.close();

  const staffPage=await browser.newPage({viewport:{width:430,height:932},isMobile:true,hasTouch:true});
  staffPage.on('response',response=>{if(response.url().startsWith(origin)&&response.status()===404)notFound.push(response.url())});
  await staffPage.route('**/api/me',route=>route.fulfill({json:{user:staffUser}}));
  await staffPage.goto(origin+'/index.html');
  const tierTwoButton=staffPage.getByRole('button',{
    name:'Needs Tier 2',exact:true
  });
  await tierTwoButton.waitFor();
  for(const width of [430,320]){
    await staffPage.setViewportSize({width,height:932});
    const refreshButton=await staffPage.locator('#refreshLive').evaluate(button=>({
      width:button.offsetWidth,height:button.offsetHeight,corner:getComputedStyle(button).borderTopLeftRadius
    }));
    assert.deepEqual(refreshButton,{width:42,height:42,corner:'50%'});
    const layout=await tierTwoButton.evaluate(button=>{
      const role=button.closest('.role');
      const title=role.querySelector('strong').getBoundingClientRect();
      const availability=role.querySelector('small').getBoundingClientRect();
      const card=role.getBoundingClientRect();
      const action=button.getBoundingClientRect();
      return {titleWidth:title.width,cardWidth:card.width,availabilityBottom:availability.bottom,
        actionTop:action.top,actionRight:action.right,cardRight:card.right};
    });
    assert.ok(layout.titleWidth>layout.cardWidth*0.75,'role copy should keep most of the card width at '+width+'px');
    assert.ok(layout.actionTop>=layout.availabilityBottom-1,'the tier action should sit below the availability at '+width+'px');
    assert.ok(layout.actionRight<=layout.cardRight+1,'the tier action should fit inside the card at '+width+'px');
  }
  await staffPage.setViewportSize({width:430,height:932});
  await tierTwoButton.press('Enter');
  const tierTwoDialog=staffPage.getByRole('dialog',{name:'Tier 2 · Clearing Agent'});
  await tierTwoDialog.getByText(/minimal direction/).waitFor();
  const closeTierDialog=tierTwoDialog.getByRole('button',{name:'Close',exact:true});
  await staffPage.keyboard.press('Tab');
  assert.equal(await closeTierDialog.evaluate(button=>button===document.activeElement),true);
  await staffPage.keyboard.press('Shift+Tab');
  assert.equal(await closeTierDialog.evaluate(button=>button===document.activeElement),true);
  await staffPage.keyboard.press('Escape');
  assert.equal(await tierTwoButton.evaluate(button=>button===document.activeElement),true);

  await staffPage.getByRole('button',{name:'Needs Tier 4',exact:true}).click();
  const tierDialog=staffPage.getByRole('dialog',{name:'Tier 4 · Box Office Lead'});
  await tierDialog.getByText(/Handles escalations and complex issues/).waitFor();
  await tierDialog.getByRole('button',{name:'Close',exact:true}).click();
  await staffPage.evaluate(()=>Object.defineProperty(window,'Notification',{configurable:true,value:{permission:'default'}}));
  await staffPage.getByRole('button',{name:'View profile',exact:true}).click();
  await confirmImageCrop(staffPage,staffPage.locator('#changeProfilePhoto'),'Crop profile photo',cropFile,{zoom:true});
  await staffPage.locator('#notice').filter({hasText:'Profile picture updated.'}).waitFor();
  assert.deepEqual(uploadedImages.at(-1),{path:'/api/profile/photo',type:'image/png',width:26,height:26});
  const ratingCards=staffPage.locator('.profile-performance .stats-grid > div');
  const colours=()=>ratingCards.evaluateAll(cards=>cards.map(card=>({
    label:card.querySelector('small').textContent,
    background:getComputedStyle(card).backgroundColor,
    score:getComputedStyle(card.querySelector('b')).color,
    labelColour:getComputedStyle(card.querySelector('small')).color
  })));
  const darkMode=staffPage.getByRole('button',{name:'Dark',exact:true});
  await darkMode.click();
  const darkRatings=await colours();
  await staffPage.getByRole('button',{name:'Light',exact:true}).click();
  const lightRatings=await colours();
  assert.deepEqual(lightRatings,['Attendance','Readiness','Service','Recognition'].map(label=>({
    label,background:'rgb(246, 250, 255)',score:'rgb(16, 45, 74)',labelColour:'rgb(85, 113, 139)'
  })));
  assert.ok(darkRatings.every((card,index)=>card.background!==lightRatings[index].background));
  await darkMode.click();
  assert.deepEqual(await colours(),darkRatings);

  await staffPage.getByRole('heading',{name:'Your tier: Tier 1 · Runner',exact:true}).waitFor();
  const staffAlerts=staffPage.locator('#notificationSettings');
  await staffAlerts.getByText('Off on this browser',{exact:true}).waitFor();
  await staffAlerts.getByRole('button',{name:'Turn on',exact:true}).waitFor();
  await staffAlerts.getByRole('button',{name:'Turn off',exact:true}).waitFor();
  const tierGuide=staffPage.locator('.form-section').filter({has:staffPage.getByRole('heading',{name:'How tiers work',exact:true})});
  assert.equal(await tierGuide.locator('li').count(),4);
  await tierGuide.getByText('Tier 4 · Box Office Lead',{exact:true}).waitFor();
  const documentsButton=staffPage.getByRole('button',{name:'Manage bank confirmation',exact:true});
  await documentsButton.waitFor();
  assert.equal(documentReads,0,'opening either profile must not fetch documents');
  await documentsButton.click();
  const uploadForm=staffPage.locator('#bankDocument');
  await uploadForm.locator('input[type="file"]').waitFor();
  await uploadForm.locator('input[type="checkbox"][name="privacyAcknowledged"]').waitFor();
  await staffPage.getByRole('button',{name:/Back to profile/}).click();
  await documentsButton.waitFor();
  await staffPage.getByText(/Latest document: stored/).waitFor();
  assert.equal(documentReads,1,'returning to the profile uses the status already fetched');

  await staffPage.locator('[data-view="shifts"]').click();
  await staffPage.getByRole('button',{name:'Today',exact:true}).click();
  const checkIn=staffPage.locator('.tc-today-card').filter({hasText:todayShift.title})
    .getByRole('button',{name:'Check in',exact:true});
  await checkIn.waitFor();
  assert.equal(await checkIn.getAttribute('data-tc-geofence'),'no');
  const todayContact=staffPage.locator('.tc-today-card .tc-today-actions');
  assert.equal(await todayContact.getByRole('link',{name:'Call supervisor',exact:true}).getAttribute('href'),'tel:+27821234567');
  assert.match(new URL(await todayContact.getByRole('link',{name:'WhatsApp',exact:true}).getAttribute('href')).searchParams.get('text'),
    /^Hi Sam, about Unfenced shift on .+: $/);
  await assertEventCard(staffPage,'.tc-today-card',4,todayShift.title,64);
  await staffPage.locator('#tcBack').click();
  await staffPage.getByRole('button',{name:'Calendar',exact:true}).click();
  await assertEventCard(staffPage,'.event-schedule-card',4,todayShift.title,64);
  const calendarDownload=staffPage.waitForEvent('download');
  await staffPage.getByRole('button',{name:'Add to calendar',exact:true}).click();
  const calendarContents=await readFile(await (await calendarDownload).path(),'utf8');
  assert.ok(calendarContents.includes('DTEND:'+eventEnd.replace(/[-:]/g,'').replace(/\.\d{3}Z/,'Z')));

  await staffPage.locator('#tcBack').click();
  await staffPage.getByRole('button',{name:'Today',exact:true}).click();
  await staffPage.locator('.tc-today-card').getByRole('button',{name:'Report an issue',exact:true}).click();
  const report=staffPage.locator('#incidentReport');
  assert.equal(await report.getByLabel('Event',{exact:true}).inputValue(),'4');
  assert.equal(await report.locator('#incidentSafety').isVisible(),false);
  await report.getByLabel('Category').selectOption({label:'Safety & security'});
  await report.getByText('If anyone is in danger, call 10111 (police) or 10177 (ambulance), or 112 from a mobile, first.',{exact:true}).waitFor();
  await report.getByRole('radio',{name:'Critical – work has stopped or there is a safety risk',exact:true}).check();
  await report.getByLabel('Short title').fill('Queue barrier <loose>');
  await report.getByLabel('What happened').fill('Barrier came loose near the entrance.');
  await report.getByLabel('Location').fill('Main entrance');
  await report.locator('input[type="file"]').setInputFiles({
    name:'incident.png',mimeType:'image/png',
    buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1sAAAAASUVORK5CYII=','base64')
  });
  await report.getByRole('button',{name:'Submit report'}).click();
  await staffPage.getByRole('heading',{name:'Incident #1 reported'}).waitFor();
  assert.equal(incidents.find(item=>item.id===1)?.eventId,4);
  await staffPage.getByRole('button',{name:'View incident',exact:true}).click();
  await staffPage.getByRole('heading',{name:'Queue barrier <loose>',exact:true}).waitFor();
  await staffPage.getByRole('img',{name:'Photo attached to incident #1'}).waitFor();

  await staffPage.locator('[data-view="home"]').click();
  const homeReport=staffPage.locator('.profile-strip').getByRole('button',{name:'Report an issue'});
  await homeReport.click();
  assert.equal(await report.getByLabel('Event',{exact:true}).inputValue(),'');
  await staffPage.getByRole('button',{name:/Back to events/}).click();
  const detailsButton=staffPage.locator('[data-event-details="1"]');
  await detailsButton.click();
  await staffPage.locator('.event-detail').waitFor();
  assert.equal(await staffPage.locator('.event-detail [data-report-issue]').count(),0);
  await staffPage.getByRole('button',{name:/Back to Upcoming Events/}).click();
  await staffPage.route('**/api/events/1',async route=>{
    const {event}=await (await route.fetch()).json();
    await route.fulfill({json:{event:{...event,assignment:{status:'confirmed'}}}});
  });
  await detailsButton.click();
  const eventContact=staffPage.locator('.event-detail').getByRole('link',{name:'WhatsApp',exact:true});
  assert.equal(new URL(await eventContact.getAttribute('href')).searchParams.get('text'),
    'Hi Sam, about Open board event on 15 January 2027: ');
  assert.equal(await eventContact.getAttribute('class'),null);
  await staffPage.locator('.event-detail').getByRole('button',{name:'Report an issue'}).click();
  assert.equal(await report.getByLabel('Event',{exact:true}).inputValue(),'1');
  await staffPage.getByRole('button',{name:/Back to event details/}).click();
  await staffPage.getByRole('button',{name:/Back to Upcoming Events/}).click();
  await staffPage.route('**/api/events',route=>route.fulfill({
    json:{events:events.map(event=>event.id===1?{...event,myStatus:'confirmed'}:event)}
  }));
  await staffPage.locator('#refreshLive').click();
  await staffPage.getByRole('button',{name:'Chat with peers for Open board event'}).click();
  const chatReport=staffPage.locator('.chat-header').getByRole('button',{name:'Report an issue'});
  for(const width of [430,320]){
    await staffPage.setViewportSize({width,height:932});
    const bounds=await chatReport.boundingBox();
    assert.ok(bounds.x>=0&&bounds.x+bounds.width<=width,'chat reporting should fit at '+width+'px');
  }
  await chatReport.click();
  const reportEvent=report.getByLabel('Event',{exact:true});
  assert.equal(await reportEvent.inputValue(),'1');
  await reportEvent.selectOption({label:'Not event related'});
  await report.getByLabel('Category').selectOption({label:'Equipment'});
  await report.getByRole('radio',{name:'Can wait until after the event',exact:true}).check();
  await report.getByLabel('Short title').fill('Spare radio charger');
  await report.getByLabel('What happened').fill('One of the spare chargers is missing.');
  await report.getByLabel('Location').fill('Equipment desk');
  await report.getByRole('button',{name:'Submit report'}).click();
  await staffPage.getByRole('heading',{name:'Incident #2 reported'}).waitFor();
  assert.equal(incidents.find(item=>item.id===2)?.eventId,null);

  await staffPage.locator('[data-view="home"]').click();
  await staffPage.getByRole('button',{name:'View profile',exact:true}).click();
  const mine=staffPage.locator('#myIncidents');
  await mine.getByRole('button',{name:/Spare radio charger/}).waitFor();
  const barrier=mine.getByRole('button',{name:/Queue barrier <loose>/});
  assert.equal(await barrier.locator('.tc-status-chip.is-pending').textContent(),'Open');
  await barrier.click();
  await staffPage.getByRole('heading',{name:'Timeline'}).waitFor();
  const staffIncidentWhatsApp=new URL(await staffPage.getByRole('link',{name:'WhatsApp'}).getAttribute('href'));
  assert.equal(staffIncidentWhatsApp.origin+staffIncidentWhatsApp.pathname,'https://wa.me/27821234567');
  assert.equal(staffIncidentWhatsApp.searchParams.get('text'),
    "Hi Sam, about the incident 'Queue barrier <loose>' (TroopCloud #1) at Unfenced shift: ");
  assert.equal(await staffPage.getByRole('link',{name:'Call',exact:true}).getAttribute('href'),'tel:+27821234567');
  await staffPage.getByRole('textbox',{name:'Note',exact:true}).fill('Barrier moved & secured.');
  await staffPage.getByRole('button',{name:'Add a note',exact:true}).click();
  await staffPage.locator('.incident-timeline').getByText('Barrier moved & secured.',{exact:true}).waitFor();

  const charger=incidents.find(item=>item.id===2);
  charger.status='resolved';
  charger.resolved_at=new Date().toISOString();
  notificationHistory.unshift({id:56,subject:'Incident resolved #2',body:'Your incident has an update.',created_at:now,target:{view:'incident',incidentId:2}});
  await staffPage.getByRole('button',{name:'Notifications',exact:true}).click();
  await staffPage.getByRole('button',{name:/Incident resolved #2/}).click();
  await staffPage.getByRole('heading',{name:'Spare radio charger',exact:true}).waitFor();
  await staffPage.getByRole('button',{name:'Reopen',exact:true}).click();
  await staffPage.locator('.incident-timeline').getByText('Incident reopened.',{exact:true}).waitFor();
  charger.status='resolved';
  charger.resolved_at=new Date(Date.now()-49*60*60*1000).toISOString();
  await staffPage.goto(origin+'/?view=incident&incidentId=2');
  await staffPage.getByRole('heading',{name:'Spare radio charger',exact:true}).waitFor();
  assert.equal(await staffPage.getByRole('button',{name:'Reopen',exact:true}).count(),0);

  await staffPage.clock.setFixedTime(new Date('2026-12-17T01:30:00Z'));
  const overnightRequests=[];
  const captureOvernight=request=>{
    const url=new URL(request.url());
    if(url.pathname==='/api/calendar'||url.pathname==='/api/events/4') overnightRequests.push(url.pathname+url.search);
  };
  staffPage.on('request',captureOvernight);
  let checkoutCount=0;
  await staffPage.route('**/api/events/4/check-out',route=>{
    assert.equal(route.request().method(),'POST');
    checkoutCount++;
    return route.fulfill({json:{ok:true,hoursWorked:5.58}});
  });
  await staffPage.route(/\/api\/calendar\?view=today$/,route=>route.fulfill({json:{shifts:checkoutCount?[]:[{
    ...todayShift,title:'Overnight crew shift',status:'completed',attendance_status:'checked_in',
    starts_at:'2026-12-16T20:00:00Z',ends_at:'2026-12-17T01:00:00Z',checked_in_at:'2026-12-16T19:55:00Z'
  }]}}));
  await staffPage.locator('[data-view="shifts"]').click();
  await staffPage.getByRole('button',{name:'Today',exact:true}).click();
  await staffPage.locator('.tc-today-card').getByRole('heading',{name:'Overnight crew shift'}).waitFor();
  await staffPage.getByRole('button',{name:'Check out',exact:true}).waitFor();
  assert.deepEqual(overnightRequests,['/api/calendar?view=today']);
  staffPage.off('request',captureOvernight);
  const checkOut=staffPage.getByRole('button',{name:'Check out',exact:true});
  await checkOut.click();
  const checkOutDialog=staffPage.getByRole('dialog',{name:'Check out',exact:true});
  await checkOutDialog.getByText('Check out now? This ends your working time for this event.',{exact:true}).waitFor();
  await checkOutDialog.getByRole('button',{name:'Cancel',exact:true}).click();
  assert.equal(await checkOut.isEnabled(),true);
  assert.equal(checkoutCount,0);
  await checkOut.click();
  await checkOutDialog.getByRole('button',{name:'Check out',exact:true}).click();
  await staffPage.getByRole('heading',{name:'No confirmed shift today',exact:true}).waitFor();
  assert.equal(checkoutCount,1);

  const reportedAt=minutes=>new Date(Date.now()-minutes*60000).toISOString();
  const supervisorReport=(id,title,priority,event,minutes,status='open')=>({
    id,title,priority,status,event_id:event.id,event_title:event.title,category:'safety',
    reporter:{...staffUser,mobile:'0821234567'},reported_by:staffUser.id,location:'Main entrance',
    description:'The queue barrier needs attention.',created_at:reportedAt(minutes),assigned_to:null,
    timeline:[{body:'Incident reported.',author:staffUser,created_at:reportedAt(minutes)}]
  });
  supervisorIncidents.push(
    supervisorReport(73,'Loose queue sign','high',events[0],40),
    supervisorReport(72,'New critical report','critical',events[1],20),
    {...supervisorReport(71,'Queue barrier','critical',events[0],35),hasPhoto:true,
      escalationDelivery:{status:'accepted',channel:'email',attempts:2}},
    {...supervisorReport(74,'Spare gate fixed','can_wait',events[0],70,'resolved'),resolved_at:reportedAt(60)}
  );
  const supervisorPage=await browser.newPage();
  await supervisorPage.addInitScript(()=>Object.defineProperty(navigator,'serviceWorker',{configurable:true,value:{register:()=>Promise.resolve({})}}));
  supervisorPage.on('response',response=>{if(response.url().startsWith(origin)&&response.status()===404)notFound.push(response.url())});
  await supervisorPage.goto(origin+'/index.html');
  await supervisorPage.getByRole('button',{name:'Operations centre',exact:true}).click();
  await supervisorPage.locator('#deleteEventSelect').selectOption('3');
  await assertSupervisorControlsFit(supervisorPage,'.operations-page','.tc-event-delete-controls :is(select,input,button)');
  const announcement=supervisorPage.locator('#staffAnnouncement');
  await announcement.getByLabel('Title',{exact:true}).fill('Staff briefing');
  await announcement.getByLabel('Message',{exact:true}).fill('Training starts at 9.');
  await announcement.getByRole('checkbox',{name:'Email a copy to all active staff'}).check();
  const send=announcement.getByRole('button',{name:'Send announcement',exact:true});
  const confirmation=supervisorPage.getByRole('dialog',{name:'Send staff announcement',exact:true});
  await send.click();
  await confirmation.getByRole('button',{name:'Cancel',exact:true}).click();
  assert.equal(staffAnnouncements.length,0);
  await send.click();
  await confirmation.getByRole('button',{name:'Send announcement',exact:true}).click();
  await announcement.getByText('Announcement queued.',{exact:true}).waitFor();
  assert.deepEqual(staffAnnouncements.map(({title,message,email})=>({title,message,email})),
    [{title:'Staff briefing',message:'Training starts at 9.',email:true}]);
  await supervisorPage.getByRole('button',{name:/Back to events/}).click();
  const openQueue=supervisorPage.getByRole('button',{name:'Incidents (3 open · 2 critical)',exact:true});
  await openQueue.locator('..').getByRole('button',{name:'Operations centre',exact:true}).waitFor();
  await supervisorPage.locator('[data-view="supervisor"]').click();
  await supervisorPage.locator('.manage-workspace-head').getByRole('button',{name:'Operations centre',exact:true}).waitFor();
  await supervisorPage.locator('.manage-workspace-head').getByRole('button',{name:'Incidents (3 open · 2 critical)',exact:true}).click();
  const supervisorQueue=supervisorPage.locator('.incident-queue');
  await supervisorQueue.getByRole('heading',{name:'Loose queue sign'}).waitFor();
  assert.deepEqual(await supervisorQueue.getByRole('heading').allTextContents(),['Queue barrier','New critical report','Loose queue sign']);
  const summary=supervisorPage.getByRole('region',{name:'Incident summary'});
  assert.equal(await summary.getByText('Resolved today',{exact:true}).locator('..').locator('b').textContent(),'1');
  const filters=supervisorPage.locator('#incidentFilters');
  await filters.getByLabel('Priority',{exact:true}).selectOption({label:'Critical'});
  await supervisorQueue.getByRole('heading',{name:'New critical report'}).waitFor();
  assert.equal(await supervisorQueue.getByRole('heading').count(),2);
  await filters.getByLabel('Event',{exact:true}).selectOption({label:events[0].title});
  await supervisorQueue.getByRole('button',{name:/Open incident #71/}).waitFor();
  assert.equal(await supervisorQueue.getByRole('heading').count(),1);
  await supervisorQueue.getByRole('button',{name:/Open incident #71/}).click();
  await supervisorPage.getByRole('img',{name:'Photo attached to incident #71'}).waitFor();
  await supervisorPage.getByText('Accepted by email provider',{exact:true}).waitFor();
  const wa=await supervisorPage.getByRole('link',{name:'WhatsApp',exact:true}).getAttribute('href');
  assert.equal(new URL(wa).searchParams.get('text'),"Hi Test, about the incident 'Queue barrier' (TroopCloud #71) at Open board event: ");
  assert.equal(await supervisorPage.getByRole('link',{name:'Call',exact:true}).getAttribute('href'),'tel:+27821234567');

  const confirmSupervisorAction=async (action,title=action)=>{
    await supervisorPage.getByRole('button',{name:action,exact:true}).click();
    await supervisorPage.getByRole('dialog',{name:title,exact:true}).getByRole('button',{name:title,exact:true}).click();
  };
  await confirmSupervisorAction('Acknowledge');
  await supervisorPage.locator('.tc-status-chip').filter({hasText:/^Acknowledged$/}).waitFor();
  await confirmSupervisorAction('Assign to me');
  await supervisorPage.locator('#incidentDetail').getByText('Sam Supervisor',{exact:true}).first().waitFor();
  await supervisorPage.getByRole('button',{name:'Resolve',exact:true}).click();
  const resolution=supervisorPage.getByRole('form',{name:'Resolve incident'});
  await resolution.getByLabel('Resolution note').fill('Replaced the loose barrier clamp.');
  const fixedBy=resolution.getByLabel('Fixed by',{exact:true});
  assert.deepEqual(await fixedBy.locator('option').allTextContents(),
    ['Choose a person','Sam Supervisor','Test Crew','Alex Supervisor','Outside help']);
  await fixedBy.selectOption({label:'Alex Supervisor'});
  await resolution.getByRole('button',{name:'Resolve incident',exact:true}).click();
  await supervisorPage.getByRole('dialog',{name:'Resolve incident'}).getByRole('button',{name:'Resolve incident',exact:true}).click();
  await supervisorPage.locator('.tc-status-chip').filter({hasText:/^Resolved$/}).waitFor();
  await supervisorPage.locator('.incident-details dd').filter({hasText:/^Alex Supervisor$/}).waitFor();
  await confirmSupervisorAction('Reopen');
  await supervisorPage.locator('.incident-timeline').getByText('Incident reopened.',{exact:true}).waitFor();

  await supervisorPage.getByRole('button',{name:/Back to Incidents/}).click();
  assert.equal(await filters.getByLabel('Event',{exact:true}).inputValue(),'1');
  assert.equal(await filters.getByLabel('Priority',{exact:true}).inputValue(),'critical');
  await supervisorPage.getByRole('button',{name:/Back to Manage/}).click();
  const managedEvent=supervisorPage.locator('.manage-event-card').filter({hasText:events[0].title});
  await managedEvent.getByRole('button',{name:'Roster',exact:true}).click();
  await supervisorPage.getByRole('link',{name:'2 open incidents',exact:true}).click();
  assert.equal(await filters.getByLabel('Event',{exact:true}).inputValue(),'1');
  await supervisorPage.getByRole('button',{name:/Back to roster/}).click();
  await supervisorPage.getByRole('button',{name:/Supervisor tools/}).click();
  await managedEvent.getByRole('button',{name:'Event details',exact:true}).click();
  await supervisorPage.getByRole('link',{name:'2 open incidents',exact:true}).click();
  assert.equal(await filters.getByLabel('Event',{exact:true}).inputValue(),'1');

  await supervisorPage.getByRole('button',{name:/Back to event details/}).click();
  await supervisorPage.getByRole('button',{name:'Crew contacts',exact:true}).click();
  const contactCard=supervisorPage.locator('.panel').filter({hasText:'Test Crew'});
  assert.equal(new URL(await contactCard.getByRole('link',{name:'WhatsApp',exact:true}).getAttribute('href')).searchParams.get('text'),
    'Hi Test, about Open board event on 15 January 2027: ');
  assert.equal(await contactCard.getByRole('link',{name:'WhatsApp',exact:true}).count(),1);
  assert.equal(await contactCard.getByRole('link',{name:'082 777-8899',exact:true}).getAttribute('href'),'tel:+27827778899');
  await supervisorPage.locator('[data-view="home"]').click();
  await supervisorPage.getByRole('button',{name:'Supervisor accounts',exact:true}).click();
  const accountRow=supervisorPage.locator('.supervisor-accounts-page .shift').filter({hasText:'Alex Admin'});
  const accountWhatsApp=new URL(await accountRow.getByRole('link',{name:'WhatsApp',exact:true}).getAttribute('href'));
  assert.equal(accountWhatsApp.pathname,'/27822345678');
  assert.equal(accountWhatsApp.searchParams.get('text'),'Hi Alex, I’m contacting you from TroopCloud: ');

  await page.waitForTimeout(100);
  assert.deepEqual(unexpectedApi,[], 'unexpected API requests');
  assert.deepEqual(notFound,[], 'same-origin resources returned 404');
  console.log('Browser smoke test passed with zero same-origin 404 responses.');
}finally{
  globalThis.fetch=originalFetch;
  await signInContext?.close();
  if(signInProfile)await rm(signInProfile,{recursive:true,force:true});
  await browser?.close();
  await new Promise(resolveClose=>server.close(resolveClose));
}

