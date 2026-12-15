import { createHash } from 'node:crypto';
import { transform } from 'esbuild';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RELEASE_ID, RELEASE_TOKEN } from '../release.mjs';

const root=process.cwd(),publicDir=join(root,'public'),assetsDir=join(publicDir,'assets');
const fail=message=>{throw new Error('Build verification failed: '+message)};
const read=path=>readFileSync(path,'utf8');
const digest=source=>createHash('sha256').update(source).digest('hex').slice(0,16);
if(!existsSync(join(publicDir,'index.html'))||!existsSync(join(publicDir,'_headers')))fail('public shell was not prepared');
if(!existsSync(assetsDir))fail('hashed assets were not prepared');

const assetFiles=readdirSync(assetsDir).filter(name=>/^app\.[a-f0-9]{16}\.(?:js|css)$/.test(name));
const jsFiles=assetFiles.filter(name=>name.endsWith('.js')),cssFiles=assetFiles.filter(name=>name.endsWith('.css'));
if(jsFiles.length!==1||cssFiles.length!==1)fail('exactly one hashed JavaScript and CSS bundle is required');
const jsFile=jsFiles[0],cssFile=cssFiles[0],bundle=read(join(assetsDir,jsFile)),css=read(join(assetsDir,cssFile));
if(!jsFile.startsWith('app.'+digest(bundle)+'.'))fail('JavaScript filename is not its content hash');
if(!cssFile.startsWith('app.'+digest(css)+'.'))fail('CSS filename is not its content hash');
try{new Function(bundle)}catch(error){fail(jsFile+' has invalid JavaScript: '+error.message)}
if(existsSync(join(publicDir,'app.js'))||existsSync(join(publicDir,'styles.css')))fail('unbundled application assets were published');

const index=read(join(publicDir,'index.html'));
if(index.includes(RELEASE_TOKEN)||index.includes('__TC_'))fail('public/index.html contains an unresolved build token');
if(!index.includes('/assets/'+jsFile)||!index.includes('/assets/'+cssFile))fail('index.html does not reference the hashed bundles');
if(/(?:src|href)=["'][^"']+(?:app\.js|styles\.css)/.test(index))fail('index.html still references an unbundled asset');
for(const match of index.matchAll(/\b(?:href|src)\s*=\s*["']([^"']+)["']/gi)){
  const value=match[1].trim();
  if(!value||/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(value))continue;
  const path=value.split(/[?#]/,1)[0].replace(/^\/+/, '')||'index.html';
  if(!existsSync(join(publicDir,path)))fail('index.html references missing local asset '+value);
}

const serviceWorker=read(join(publicDir,'sw.js'));
if(serviceWorker.includes(RELEASE_TOKEN)||serviceWorker.includes('__TC_'))fail('service worker contains an unresolved build token');
if(!serviceWorker.includes("const RELEASE='"+RELEASE_ID+"'"))fail('service worker release does not match the build release');
if(!serviceWorker.includes('/index.html')||!serviceWorker.includes('cacheFirst'))fail('service worker lacks the offline index fallback or cache-first bundles');
if(!serviceWorker.includes('/assets/'+jsFile)||!serviceWorker.includes('/assets/'+cssFile))fail('service worker does not cache the hashed bundles');
try{new Function(serviceWorker)}catch(error){fail('sw.js has invalid JavaScript: '+error.message)}

const headers=read(join(publicDir,'_headers'));
if(!headers.includes('/assets/*')||!headers.includes('max-age=31536000, immutable'))fail('hashed assets are not immutable at the edge');

const worker=read(join(root,'worker.js'));
try{await transform(worker,{loader:'js',format:'esm',target:'es2022',legalComments:'none'})}catch(error){fail('worker.js has invalid JavaScript: '+error.message)}
if(/CREATE TABLE IF NOT EXISTS|ALTER TABLE/i.test(worker))fail('worker.js still contains runtime schema changes');
for(const marker of ['id="privacyAccepted"','id="sendRegistrationOtp"','id="showRegisterPassword"','id="showResetPassword"','id="showSetupPassword"','navigator.geolocation.getCurrentPosition','data-tc-geofence']){
  if(!bundle.includes(marker))fail('application bundle is missing '+marker);
}
for(const marker of ['event_action_locks','checkin_radius_m','eventDayKey(event.starts_at)!==eventDayKey(new Date().toISOString())']){
  if(!worker.includes(marker))fail('worker.js is missing release-safety control '+marker);
}
if(!bundle.includes('/sw.js?r='+RELEASE_ID))fail('application bundle does not register this release service worker');
if(!read(join(root,'troopcloud-events.js')).includes('function breakIsActive'))fail('active event chat source is missing');
if(read(join(root,'troopcloud-events.js')).includes('legacyEventChat'))fail('dead legacy chat renderer remains');
for(const path of ['troopcloud-fixes.css','troopcloud-fixes.js','troopcloud-missing-src-folder']){
  if(existsSync(join(root,path)))fail('dead source remains: '+path);
}
console.log('Verified hashed TroopCloud bundles, offline shell, Worker syntax and migration-only schema setup.');
