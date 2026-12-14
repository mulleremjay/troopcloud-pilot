import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root=process.cwd(),publicDir=join(root,'public');
const fail=message=>{throw new Error('Build verification failed: '+message)};
const read=path=>readFileSync(path,'utf8');
const localPath=value=>{
  const path=value.split('?')[0].split('#')[0];
  if(path==='/'||path==='')return 'index.html';
  return path.startsWith('/')?path.slice(1):path;
};
const isLocal=value=>value&&!/^(?:https?:|data:|blob:|mailto:|tel:|#)/i.test(value);

if(!existsSync(join(publicDir,'index.html')))fail('public/index.html was not prepared');
if(!existsSync(join(publicDir,'_headers')))fail('public/_headers was not prepared');

const index=read(join(publicDir,'index.html'));
const references=[...index.matchAll(/(?:src|href)\s*=\s*["']([^"']+)["']/g)]
  .map(match=>match[1]).filter(isLocal).map(localPath);
for(const path of references)if(!existsSync(join(publicDir,path)))fail('index.html references missing asset '+path);

for(const path of references.filter(path=>path.endsWith('.js'))){
  try{new Function(read(join(publicDir,path)))}catch(error){fail(path+' has invalid JavaScript: '+error.message)}
}

const serviceWorker=read(join(publicDir,'sw.js'));
try{new Function(serviceWorker)}catch(error){fail('sw.js has invalid JavaScript: '+error.message)}
const shellMatch=serviceWorker.match(/const APP_SHELL\s*=\s*\[([\s\S]*?)\];/);
if(!shellMatch)fail('sw.js does not declare APP_SHELL');
const shellAssets=[...shellMatch[1].matchAll(/['"]([^'"]+)['"]/g)]
  .map(match=>match[1]).filter(isLocal).map(localPath);
for(const path of shellAssets)if(!existsSync(join(publicDir,path)))fail('sw.js APP_SHELL references missing asset '+path);

let worker=read(join(root,'worker.js'))
  .replace(/^import .*;$/gm,'')
  .replace('export default','const workerDefault=')
  .replace('export class EventChatRoom','class EventChatRoom');
try{new Function(worker)}catch(error){fail('worker.js has invalid JavaScript: '+error.message)}

const app=read(join(publicDir,'app.js'));
const registration=read(join(publicDir,'troopcloud-events.js'));
const eventDayTools=read(join(publicDir,'troopcloud-event-day.js'));
for(const marker of ['id="privacyAccepted"','id="sendRegistrationOtp"','id="showRegisterPassword"'])if(!registration.includes(marker))fail('troopcloud-events.js is missing active registration control '+marker);
for(const marker of ['id="showResetPassword"','id="showSetupPassword"'])if(!app.includes(marker))fail('app.js is missing password visibility control '+marker);
for(const marker of ['navigator.geolocation.getCurrentPosition','data-tc-geofence'])if(!eventDayTools.includes(marker))fail('troopcloud-event-day.js is missing venue check-in control '+marker);
for(const marker of ['event_action_locks','checkin_radius_m','eventDayKey(event.starts_at)!==eventDayKey(new Date().toISOString())'])if(!worker.includes(marker))fail('worker.js is missing release-safety control '+marker);
const registrationVersion=app.match(/\/sw\.js\?v=(\d+)/),cacheVersion=serviceWorker.match(/const CACHE=['"]troopcloud-shell-v(\d+)['"]/);
if(!registrationVersion||!cacheVersion||registrationVersion[1]!==cacheVersion[1])fail('app.js and sw.js service-worker cache versions do not match');
console.log('Verified TroopCloud public assets, active registration flow, venue check-in safeguards, service-worker shell and Worker syntax.');

// Release checks run on every build.
