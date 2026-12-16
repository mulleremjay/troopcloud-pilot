import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { transform } from 'esbuild';
import { RELEASE_ID, RELEASE_TOKEN } from '../release.mjs';

const root=process.cwd(),publicDir=join(root,'public'),assetsDir=join(publicDir,'assets');
const cssSources=["styles.css","pilot.css","troopcloud-forms.css","troopcloud-ops.css","troopcloud-night.css","troopcloud-premium.css","troopcloud-mobile.css","troopcloud-loader.css","troopcloud-auth-polish.css","troopcloud-final.css","troopcloud-live.css","troopcloud-chat.css","troopcloud-nav.css","troopcloud-event-day.css","troopcloud-supervisor-polish.css","troopcloud-recording-polish.css","troopcloud-manage-workspace.css","troopcloud-theme.css","troopcloud-release.css","troopcloud-light-mode.css","troopcloud-mobile-card-refinement.css"];
const jsSources=["app.js","troopcloud-events.js","troopcloud-event-day.js","troopcloud-supervisor-polish.js","troopcloud-recording-polish.js","troopcloud-manage-workspace.js","troopcloud-incidents.js","troopcloud-supervisor-incidents.js","troopcloud-contacts.js"];
const staticFiles=['offline.html','manifest.webmanifest','troopcloud-logo.webp','troopcloud-logo-transparent.png','_headers'];
const staticDirectories=['icons'];
const read=path=>readFileSync(join(root,path),'utf8');
const release=source=>source.split(RELEASE_TOKEN).join(RELEASE_ID);
const digest=source=>createHash('sha256').update(source).digest('hex').slice(0,16);

rmSync(publicDir,{recursive:true,force:true});
mkdirSync(assetsDir,{recursive:true});
for(const file of staticFiles)cpSync(join(root,file),join(publicDir,file));
for(const directory of staticDirectories)cpSync(join(root,directory),join(publicDir,directory),{recursive:true});

const css=(await transform(cssSources.map(read).join('\n'),{loader:'css',minify:true,legalComments:'none'})).code;
const js=(await transform(jsSources.map(path=>release(read(path))).join('\n;\n'),{loader:'js',format:'iife',minifyWhitespace:true,minifySyntax:false,minifyIdentifiers:false,legalComments:'none',target:'es2020'})).code;
const cssFile='app.'+digest(css)+'.css';
const jsFile='app.'+digest(js)+'.js';
writeFileSync(join(assetsDir,cssFile),css);
writeFileSync(join(assetsDir,jsFile),js);

const index=release(read('index.html')).replace('__TC_CSS_BUNDLE__',cssFile).replace('__TC_JS_BUNDLE__',jsFile);
const serviceWorker=release(read('sw.js')).replace('__TC_CSS_BUNDLE__',cssFile).replace('__TC_JS_BUNDLE__',jsFile);
if(index.includes('__TC_')||serviceWorker.includes('__TC_'))throw new Error('Bundle placeholders were not resolved');
writeFileSync(join(publicDir,'index.html'),index);
writeFileSync(join(publicDir,'sw.js'),serviceWorker);
console.log('Prepared TroopCloud '+cssFile+' and '+jsFile+' for release '+RELEASE_ID+'.');
