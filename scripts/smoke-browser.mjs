import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root=resolve(join(fileURLToPath(new URL('.',import.meta.url)),'..'));
const publicDir=join(root,'public');
const user={id:91,name:'Sam',surname:'Supervisor',role:'supervisor',tier:3,status:'active'};
const events=[
  {id:1,title:'Open board event',startsAt:'2027-01-15T10:00:00.000Z',city:'Cape Town',venue:'Harbour Hall',status:'open',roles:[{id:11,title:'Guest services',tier:1,capacity:3,assigned:0}]},
  {id:2,title:'Cancelled board event',startsAt:'2027-01-16T10:00:00.000Z',city:'Cape Town',venue:'Harbour Hall',status:'cancelled',roles:[{id:12,title:'Guest services',tier:1,capacity:3,assigned:0}]},
  {id:3,title:'Completed board event',startsAt:'2027-01-17T10:00:00.000Z',city:'Cape Town',venue:'Harbour Hall',status:'completed',roles:[{id:13,title:'Guest services',tier:1,capacity:3,assigned:0}]}
];
const shifts=[
  {event_id:1,title:'Refined active shift',starts_at:'2027-01-15T10:00:00.000Z',role_title:'Guest services',status:'open',assignment_status:'confirmed',supervisor_id:91,is_supervisor:1,crew_peer_total:0,crew_rating_complete:0,supervisor_rating_complete:0},
  {event_id:2,title:'Refined completed shift',starts_at:'2026-12-01T10:00:00.000Z',role_title:'Floor crew',status:'completed',assignment_status:'confirmed',supervisor_id:91,is_supervisor:1,crew_peer_total:1,crew_rating_complete:0,supervisor_rating_complete:0}
];
const profile={id:91,name:'Sam',surname:'Supervisor',profile_completed:true,region:'Cape Town'};
const unexpectedApi=[],notFound=[];
const mime={'.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.html':'text/html; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.webp':'image/webp','.webmanifest':'application/manifest+json'};
const json=(response,payload,status=200)=>{response.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});response.end(JSON.stringify(payload));};
const photo='<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#071d49"/></svg>';

const server=createServer(async(request,response)=>{
  const url=new URL(request.url||'/', 'http://localhost');
  if(url.pathname.startsWith('/api/')){
    if(url.pathname==='/api/me')return json(response,{user});
    if(url.pathname==='/api/profile')return json(response,{profile,shifts,rating:{attendance:4.8,readiness:4.7,service:4.9},recognition:2,supervisorFeedback:{average:4.6,responses:7}});
    if(url.pathname==='/api/events')return json(response,{events});
    if(url.pathname==='/api/my-shifts')return json(response,{shifts});
    if(url.pathname==='/api/push/status')return json(response,{configured:false,subscribed:false,preferenceEnabled:false});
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
let browser;
try{
  browser=await chromium.launch({headless:true});
  const page=await browser.newPage();
  await page.addInitScript(()=>Object.defineProperty(navigator,'serviceWorker',{configurable:true,value:{register:()=>Promise.resolve({})}}));
  page.on('response',response=>{if(response.url().startsWith(origin)&&response.status()===404)notFound.push(response.url())});
  await page.goto(origin+'/index.html',{waitUntil:'networkidle'});
  await page.locator('.event-list').waitFor();
  const board=await page.locator('.event-list').textContent();
  assert.match(board||'',/Open board event/);
  assert.doesNotMatch(board||'',/Cancelled board event|Completed board event/);

  await page.locator('[data-view="shifts"]').click();
  await page.locator('.tc-my-shifts .tc-shift-card').first().waitFor();
  assert.match(await page.locator('.tc-my-shifts').textContent()||'',/Refined active shift/);
  await page.locator('[data-rate="2"]').click();
  await page.locator('#back').waitFor();
  await page.locator('#back').click();
  await page.locator('.tc-my-shifts .tc-shift-card').first().waitFor();

  await page.locator('[data-view="home"]').click();
  await page.locator('#openProfile').click();
  await page.locator('.supervisor-profile-dashboard').waitFor();
  assert.match(await page.locator('.supervisor-feedback-summary').textContent()||'',/Leadership rating/);

  await page.waitForTimeout(100);
  assert.deepEqual(unexpectedApi,[], 'unexpected API requests');
  assert.deepEqual(notFound,[], 'same-origin resources returned 404');
  console.log('Browser smoke test passed with zero same-origin 404 responses.');
}finally{
  await browser?.close();
  await new Promise(resolveClose=>server.close(resolveClose));
}
