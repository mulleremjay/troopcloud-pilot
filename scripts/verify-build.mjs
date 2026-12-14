import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RELEASE_ID, RELEASE_TOKEN } from '../release.mjs';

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
if(index.includes(RELEASE_TOKEN))fail('public/index.html contains an unresolved release token');
const references=[...index.matchAll(/(?:src|href)\s*=\s*["']([^"']+)["']/g)]
  .map(match=>match[1]).filter(isLocal).map(localPath);
for(const path of references)if(!existsSync(join(publicDir,path)))fail('index.html references missing asset '+path);
for(const value of [...index.matchAll(/(?:src|href)\s*=\s*["']([^"']+)/g)].map(match=>match[1]).filter(value=>/\.(?:css|js)(?:\?|$)/.test(value))){
  if(new URL(value,'https://troopcloud.invalid').searchParams.get('r')!==RELEASE_ID)fail('release query does not match '+value);
}

for(const path of references.filter(path=>path.endsWith('.js'))){
  try{new Function(read(join(publicDir,path)))}catch(error){fail(path+' has invalid JavaScript: '+error.message)}
}

const serviceWorker=read(join(publicDir,'sw.js'));
if(serviceWorker.includes(RELEASE_TOKEN))fail('public/sw.js contains an unresolved release token');
if(!serviceWorker.includes("const RELEASE='"+RELEASE_ID+"'"))fail('service worker release does not match the build release');
try{new Function(serviceWorker)}catch(error){fail('sw.js has invalid JavaScript: '+error.message)}
const shellMatch=serviceWorker.match(/const APP_SHELL\s*=\s*\[([\s\S]*?)\];/);
if(!shellMatch)fail('sw.js does not declare APP_SHELL');
const shellAssets=[...shellMatch[1].matchAll(/['"]([^'"]+)['"]/g)]
  .map(match=>match[1]).filter(isLocal).map(localPath);
for(const path of shellAssets)if(!existsSync(join(publicDir,path)))fail('sw.js APP_SHELL references missing asset '+path);
if(shellAssets.includes('index.html'))fail('sw.js must not precache a mutable index shell');

let worker=read(join(root,'worker.js'))
  .replace(/^import .*;$/gm,'')
  .replace('export default','const workerDefault=')
  .replace('export class EventChatRoom','class EventChatRoom');
try{new Function(worker)}catch(error){fail('worker.js has invalid JavaScript: '+error.message)}

const app=read(join(publicDir,'app.js'));
const registration=read(join(publicDir,'troopcloud-events.js'));
const eventDayTools=read(join(publicDir,'troopcloud-event-day.js'));
const manageWorkspace=read(join(publicDir,'troopcloud-manage-workspace.js'));
for(const marker of ['id="privacyAccepted"','id="sendRegistrationOtp"','id="showRegisterPassword"'])if(!registration.includes(marker))fail('troopcloud-events.js is missing active registration control '+marker);
for(const marker of ['id="showResetPassword"','id="showSetupPassword"'])if(!app.includes(marker))fail('app.js is missing password visibility control '+marker);
for(const marker of ['navigator.geolocation.getCurrentPosition','data-tc-geofence'])if(!eventDayTools.includes(marker))fail('troopcloud-event-day.js is missing venue check-in control '+marker);
for(const marker of ['event_action_locks','checkin_radius_m','eventDayKey(event.starts_at)!==eventDayKey(new Date().toISOString())'])if(!worker.includes(marker))fail('worker.js is missing release-safety control '+marker);
if(!app.includes('/sw.js?r='+RELEASE_ID))fail('app.js does not register this release service worker');
if(!serviceWorker.includes("const CACHE='troopcloud-release-'+RELEASE"))fail('service worker cache is not isolated by release');
if(registration.includes('Light mode enabled.')||registration.includes('Dark mode enabled.'))fail('appearance controls must not show mode-change notices');
if(!registration.includes('data-theme-preference'))fail('staff appearance controls are missing');
if(!manageWorkspace.includes('supervisor-profile-dashboard')||!manageWorkspace.includes('profile-appearance'))fail('supervisor and owner appearance controls are missing');
if(!app.includes('Emjay Muller leads the UI/UX and coding prompts')||!app.includes('protected through Cloudflare')||!app.includes('HOW TO USE TROOPCLOUD'))fail('About content is incomplete');
if(!app.includes('my-shifts-page')||!app.includes('my-shift-card'))fail('base My shifts workspace is incomplete');
if(!existsSync(join(publicDir,'troopcloud-release.css')))fail('release visual baseline was not prepared');
if(!existsSync(join(publicDir,'troopcloud-mobile-card-refinement.css')))fail('mobile card refinement was not prepared');
const mobileCards=read(join(publicDir,'troopcloud-mobile-card-refinement.css'));
for(const selector of ['@media (max-width:680px)','.event-summary-copy b','.manage-staff-main','.profile-performance .stats-grid','.tabs,.manage-tabs,.event-tabs'])if(!mobileCards.includes(selector))fail('mobile card refinement is missing '+selector);
const lightMode=read(join(publicDir,'troopcloud-light-mode.css'));
const lightTheme=read(join(publicDir,'troopcloud-theme.css'))+read(join(publicDir,'troopcloud-release.css'));
if(!lightMode.includes('background-position:calc(100% - 18px) 50%,calc(100% - 13px) 50%!important')||!lightMode.includes('background-size:6px 6px,6px 6px!important'))fail('light-mode location selector icon is incomplete');
if(!registration.includes('manage-workspace tc-my-shifts')||!lightMode.includes('.tc-shift-eyebrow'))fail('active My shifts light workspace is incomplete');
for(const selector of ['.manage-block','.event-filter select','.event-chat','.tabs button.active','.privacy-document','.section>:not(.event','.my-shift-card','.tc-shift-eyebrow'])if(!lightMode.includes(selector))fail('light mode coverage is missing '+selector);
if(!lightMode.includes('.back{'))fail('light mode must keep page back controls transparent');
if(/(?:#0b223d|#102b49|#0a1a30|#091b31|#0a1930|#142b4d)/i.test(lightMode))fail('light mode must not introduce a known dark surface shade');
if(/(?:#087c6d|#73aaa4|#d8f7f0|#d8f3eb|#ddf5ee|#e1f2ee|#b8ded6|#dff3ec|#123e37|#b8dfd5)/i.test(lightTheme))fail('light mode retains a legacy teal token');
console.log('Verified TroopCloud public assets, active registration flow, venue check-in safeguards, service-worker shell and Worker syntax.');

// Build configuration retry marker.
