import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root=process.cwd(),publicDir=join(root,'public');
const fail=message=>{throw new Error('Build verification failed: '+message)};
const read=path=>readFileSync(path,'utf8');
if(!existsSync(join(publicDir,'index.html')))fail('public/index.html was not prepared');

const index=read(join(publicDir,'index.html'));
const references=[...index.matchAll(/(?:src|href)="([^"]+)"/g)].map(match=>{const path=match[1].split('?')[0];return path.startsWith('/')?path.slice(1):path}).filter(path=>path&&path!=='/'&&!/^https?:/.test(path));
for(const path of references)if(!existsSync(join(publicDir,path)))fail('index.html references missing asset '+path);

for(const path of references.filter(path=>path.endsWith('.js'))){
  try{new Function(read(join(publicDir,path)))}catch(error){fail(path+' has invalid JavaScript: '+error.message)}
}
for(const path of ['sw.js']){
  try{new Function(read(join(publicDir,path)))}catch(error){fail(path+' has invalid JavaScript: '+error.message)}
}
let worker=read(join(root,'worker.js')).replace(/^import .*;$/gm,'').replace('export default','const workerDefault=').replace('export class EventChatRoom','class EventChatRoom');
try{new Function(worker)}catch(error){fail('worker.js has invalid JavaScript: '+error.message)}

console.log('Verified TroopCloud public assets and Worker syntax.');
