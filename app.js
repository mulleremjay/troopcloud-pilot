const TIER_INFO = {
  1: {
    name: 'Runner',
    summary: 'New to the crew, works with close support on site.',
    description: "Learning the ropes on the ground. Takes on clear runner and clearing tasks with a supervisor or senior crew member nearby. Doesn't set up equipment and isn't expected to work alone yet."
  },
  2: {
    name: 'Clearing Agent',
    summary: 'Experienced on the ground, needs little supervision.',
    description: "An experienced runner and clearing agent who knows how events flow and gets on with the job with minimal direction. Reliable, confident with guests and quick to help wherever needed. May support the box office under supervision, but doesn't set up or configure box office systems."
  },
  3: {
    name: 'Box Office Trooper',
    summary: 'Fully independent, from setup to serving customers.',
    description: 'Works on their own from start to finish. Sets up and runs a box office station, resolves complex customer queries and steps in to help colleagues. Trusted to work without supervision.'
  },
  4: {
    name: 'Box Office Lead',
    summary: 'Leads the box office on site.',
    description: 'Everything a Trooper does, plus setting up the full box office and giving operational support on site without outside help. Handles escalations and complex issues, guides the crew and keeps the operation running smoothly.'
  }
};
const TIER_INTRO = "Your tier shows the kind of work you're ready to do on your own. You can request any role at your tier or below. Supervisors set your tier based on your experience, ratings and event performance.";

function tierLabel(tier){
  const number=Number(tier),info=TIER_INFO[number];
  return 'Tier '+number+(info?' · '+info.name:'');
}

function tierOptions(selectedTier){
  return Object.keys(TIER_INFO).map(tier=>
    '<option value="'+tier+'"'+(Number(tier)===Number(selectedTier)?' selected':'')+'>'+esc(tierLabel(tier))+'</option>'
  ).join('');
}

function tiersGuide(){
  const tiers=Object.entries(TIER_INFO).map(([tier,info])=>
    '<li><b>'+esc(tierLabel(tier))+'</b><p>'+esc(info.description)+'</p></li>'
  ).join('');
  return '<section class="form-section"><h2>How tiers work</h2><p>'+esc(TIER_INTRO)+'</p><ul>'+tiers+'</ul></section>';
}

const root=document.querySelector('#app');let state={user:null,events:[],view:'home'},noticeTimer,pwaPrompt;
const offlineShiftKey='troopcloud_offline_shift_brief';
const themeStorageKey='troopcloud_theme';
const themePreference=()=>{try{const saved=localStorage.getItem(themeStorageKey);return ['dark','light','system'].includes(saved)?saved:'dark'}catch{return 'dark'}};
const applyTheme=(preference=themePreference())=>{const resolved=preference==='system'?(window.matchMedia?.('(prefers-color-scheme: light)').matches?'light':'dark'):preference;document.documentElement.dataset.theme=resolved;document.documentElement.dataset.themePreference=preference;document.querySelector('meta[name="theme-color"]')?.setAttribute('content',resolved==='light'?'#f3f8ff':'#071d49');return resolved};
const syncThemeControls=preference=>{document.querySelectorAll?.('[data-theme-preference]').forEach(option=>{const active=option.dataset.themePreference===preference;option.classList.toggle('selected',active);option.setAttribute('aria-pressed',String(active))})};
const setThemePreference=preference=>{if(!['dark','light','system'].includes(preference))return;try{localStorage.setItem(themeStorageKey,preference)}catch{};applyTheme(preference);syncThemeControls(preference)};
applyTheme();
window.matchMedia?.('(prefers-color-scheme: light)').addEventListener?.('change',()=>{if(themePreference()==='system')applyTheme('system')});

const saveOfflineShifts=shifts=>{try{localStorage.setItem(offlineShiftKey,JSON.stringify({user:state.user,updatedAt:new Date().toISOString(),shifts:(shifts||[]).filter(s=>s.status==='open'||s.assignment_status==='confirmed').map(s=>({title:s.title,venue:s.venue,starts_at:s.starts_at,role_title:s.role_title,status:s.status,assignment_status:s.assignment_status,supervisor_name:s.supervisor_name,supervisor_surname:s.supervisor_surname,supervisor_email:s.supervisor_email}))}))}catch{}};
const readOfflineShifts=()=>{try{return JSON.parse(localStorage.getItem(offlineShiftKey)||'null')}catch{return null}};
const clearOfflineShifts=()=>{try{localStorage.removeItem(offlineShiftKey)}catch{}};
const resetScroll=()=>{window.scrollTo(0,0);document.documentElement.scrollTop=0;document.body.scrollTop=0};
if('scrollRestoration' in history)history.scrollRestoration='manual';
resetScroll();
const splashStarted=performance.now();
const splashMinimum=(()=>{try{const repeat=localStorage.getItem('tc-splash-seen')==='1';localStorage.setItem('tc-splash-seen','1');return repeat?450:1000}catch{return 1000}})();
function finishBoot(){const splash=document.querySelector('#splash');if(!splash)return;setTimeout(()=>{splash.classList.add('splash-out');setTimeout(()=>{splash.remove();resetScroll();requestAnimationFrame(resetScroll);setTimeout(resetScroll,180)},360)},Math.max(0,splashMinimum-(performance.now()-splashStarted)))}
window.addEventListener('pageshow',()=>{resetScroll();setTimeout(resetScroll,140)});
const installedApp=()=>window.matchMedia('(display-mode: standalone)').matches||window.navigator.standalone===true;
const syncBrowserViewport=()=>{const phone=window.matchMedia('(max-width:680px)').matches,browser=phone&&!installedApp(),root=document.documentElement;root.classList.toggle('tc-browser-mode',browser);if(!browser){root.style.removeProperty('--tc-browser-bottom');return}const viewport=window.visualViewport,visibleHeight=viewport?.height||window.innerHeight,screenHeight=window.screen?.height||visibleHeight,offsetTop=viewport?.offsetTop||0,chrome=Math.max(0,Math.min(120,Math.round(screenHeight-visibleHeight-offsetTop-44)));root.style.setProperty('--tc-browser-bottom',chrome+'px')};
syncBrowserViewport();window.addEventListener('resize',syncBrowserViewport,{passive:true});window.addEventListener('orientationchange',syncBrowserViewport,{passive:true});window.visualViewport?.addEventListener('resize',syncBrowserViewport,{passive:true});window.visualViewport?.addEventListener('scroll',syncBrowserViewport,{passive:true});
window.addEventListener('beforeinstallprompt',event=>{event.preventDefault();pwaPrompt=event});
window.addEventListener('appinstalled',()=>{pwaPrompt=null;notice('TroopCloud is installed on this device.');});
if('serviceWorker' in navigator)window.addEventListener('load',()=>navigator.serviceWorker.register('/sw.js?r=__TC_RELEASE__').catch(()=>{}));
const h=a=>a.join('');
const dismissNotice=()=>{const n=document.querySelector('#notice');n.classList.remove('show');n.textContent=''};
const notice=t=>{const n=document.querySelector('#notice');clearTimeout(noticeTimer);n.textContent=t;n.classList.remove('show');requestAnimationFrame(()=>n.classList.add('show'));noticeTimer=setTimeout(dismissNotice,3500)};
function tcDialog(options={}) {
  return new Promise(resolve=>{
    const opener=document.activeElement;
    const rootWasInert=root.inert;
    const backdrop=document.createElement('div'),panel=document.createElement('section');
    const title=document.createElement('h2'),message=document.createElement('p'),actions=document.createElement('div');
    const cancel=document.createElement('button'),confirm=document.createElement('button');
    const input=options.choices?document.createElement('select'):options.input?document.createElement('input'):null;
    backdrop.className='tc-dialog-backdrop';
    backdrop.setAttribute('role','presentation');
    panel.className='tc-dialog';
    panel.setAttribute('role','dialog');
    panel.setAttribute('aria-modal','true');
    panel.setAttribute('aria-labelledby','tcDialogTitle');
    title.id='tcDialogTitle';
    title.textContent=options.title||'TroopCloud';
    message.id='tcDialogMessage';
    message.textContent=options.message||'';
    if(message.textContent)panel.setAttribute('aria-describedby',message.id);
    cancel.type=confirm.type='button';
    cancel.className='action outline';
    confirm.className='action'+(options.danger?' danger-action':'');
    cancel.textContent=options.cancelLabel||'Cancel';
    confirm.textContent=options.confirmLabel||'Continue';
    panel.append(title,message);
    if(input){
      input.className='tc-dialog-input';
      if(options.choices){
        for(const {value,label} of options.choices)input.add(new Option(label,value));
      }else{
        input.placeholder=options.placeholder||'';
        input.maxLength=options.maxLength||500;
      }
      input.value=options.value||'';
      input.setAttribute('aria-label',options.inputLabel||options.title||'Input');
      panel.append(input);
    }
    if(!options.hideCancel)actions.append(cancel);
    actions.append(confirm);
    panel.append(actions);
    const focusable=[input,options.hideCancel?null:cancel,confirm].filter(Boolean);
    function close(value){
      document.removeEventListener('keydown',key);
      backdrop.remove();
      root.inert=rootWasInert;
      if(opener?.isConnected)opener.focus({preventScroll:true});
      resolve(value);
    }
    function key(event){
      if(event.key==='Escape'){
        event.preventDefault();
        close(null);
        return;
      }
      if(event.key!=='Tab')return;
      const index=focusable.indexOf(document.activeElement);
      if(index===-1||(event.shiftKey?index===0:index===focusable.length-1)){
        event.preventDefault();
        (event.shiftKey?focusable.at(-1):focusable[0]).focus();
      }
    }
    cancel.onclick=()=>close(null);
    confirm.onclick=()=>close(input?input.value:true);
    backdrop.onclick=event=>{if(event.target===backdrop)close(null)};
    document.addEventListener('keydown',key);
    backdrop.append(panel);
    document.body.append(backdrop);
    root.inert=true;
    (input||confirm).focus({preventScroll:true});
  });
}
window.tcConfirm=(message,options={})=>tcDialog({...options,message});
window.tcPrompt=(message,options={})=>tcDialog({...options,message,input:true});
window.tcInfo=(title,message)=>tcDialog({title,message,confirmLabel:'Close',hideCancel:true});

async function cropUploadImage(file,{profile=false}={}){
  const extensions={'image/jpeg':'jpg','image/png':'png','image/webp':'webp'};
  const maxMB=profile?3:5;
  if(!Object.hasOwn(extensions,file.type)||file.size>maxMB*1024*1024){
    throw new Error('Choose a JPG, PNG or WebP image up to '+maxMB+' MB.');
  }
  const source=URL.createObjectURL(file);
  try{
    const image=new Image();
    image.src=source;
    try{await image.decode()}catch{throw new Error('This image could not be opened. Choose another image.')}
    return await showImageCrop(image,file,profile,extensions);
  }finally{
    URL.revokeObjectURL(source);
  }
}

function showImageCrop(image,file,profile,extensions){
  const title=profile?'Crop profile photo':'Crop event image';
  const dialog=document.createElement('dialog');
  dialog.className='tc-dialog tc-image-crop'+(profile?' tc-image-crop-profile':'');
  dialog.setAttribute('aria-labelledby','imageCropTitle');
  dialog.innerHTML='<h2 id="imageCropTitle">'+title+'</h2><p>Drag to position the image, or use the controls below.</p>'+
    '<canvas width="360" height="360" role="img" aria-label="Crop preview"></canvas>'+
    '<form><div class="tc-image-crop-controls">'+
    '<label>Zoom<input name="zoom" type="range" min="1" max="3" step="0.01" value="1" autofocus></label>'+
    '<label>Horizontal position<input name="horizontal" type="range" min="0" max="1" step="0.01" value="0.5"></label>'+
    '<label>Vertical position<input name="vertical" type="range" min="0" max="1" step="0.01" value="0.5"></label></div>'+
    '<p class="field-help" role="alert" hidden></p><div class="form-actions">'+
    '<button class="action outline" type="button">Cancel</button><button class="action" type="submit">Use cropped image</button></div></form>';
  const preview=dialog.querySelector('canvas'),form=dialog.querySelector('form');
  const {zoom,horizontal,vertical}=form.elements;
  const submit=form.querySelector('[type="submit"]'),error=form.querySelector('[role="alert"]');
  const width=image.naturalWidth,height=image.naturalHeight;
  const cropSize=()=>Math.min(width,height)/Number(zoom.value);
  let cropped=null,drag=null;
  function drawCrop(canvas){
    const size=cropSize(),context=canvas.getContext('2d');
    context.clearRect(0,0,canvas.width,canvas.height);
    context.drawImage(image,(width-size)*Number(horizontal.value),(height-size)*Number(vertical.value),size,size,
      0,0,canvas.width,canvas.height);
  }
  function updatePreview(){
    const size=cropSize();
    horizontal.disabled=width<=size;
    vertical.disabled=height<=size;
    drawCrop(preview);
  }
  updatePreview();
  form.oninput=updatePreview;
  preview.onpointerdown=event=>{
    if(event.button!==0||drag)return;
    drag={id:event.pointerId,x:event.clientX,y:event.clientY,horizontal:Number(horizontal.value),vertical:Number(vertical.value)};
    preview.setPointerCapture(event.pointerId);
  };
  preview.onpointermove=event=>{
    if(drag?.id!==event.pointerId)return;
    const size=cropSize(),scale=size/preview.clientWidth;
    if(width>size)horizontal.value=drag.horizontal-(event.clientX-drag.x)*scale/(width-size);
    if(height>size)vertical.value=drag.vertical-(event.clientY-drag.y)*scale/(height-size);
    updatePreview();
  };
  preview.onlostpointercapture=()=>{drag=null};
  form.querySelector('[type="button"]').onclick=()=>dialog.close();
  form.onsubmit=async event=>{
    event.preventDefault();
    if(submit.disabled)return;
    submit.disabled=true;
    error.hidden=true;
    try{
      const output=document.createElement('canvas');
      output.width=output.height=Math.max(1,Math.min(profile?640:1000,Math.floor(cropSize())));
      drawCrop(output);
      const blob=await new Promise(resolve=>output.toBlob(resolve,file.type,0.9));
      if(!dialog.open)return;
      const extension=extensions[blob?.type];
      if(!extension)throw new Error('Could not save the crop.');
      cropped=new File([blob],file.name.replace(/\.[^.]+$/,'')+'.'+extension,{type:blob.type});
      dialog.close();
    }catch{
      error.textContent='Could not save the crop. Try again or choose another image.';
      error.hidden=false;
    }finally{
      submit.disabled=false;
    }
  };
  return new Promise((resolve,reject)=>{
    dialog.addEventListener('close',()=>{
      dialog.remove();
      resolve(cropped);
    },{once:true});
    document.body.append(dialog);
    try{dialog.showModal()}catch(error){
      dialog.remove();
      reject(error);
    }
  });
}

function uploadCroppedImage(path,image){
  const form=new FormData();
  form.set('image',image);
  return api(path,'POST',form);
}

document.querySelector('#notice').addEventListener('click',dismissNotice);
const pause=milliseconds=>new Promise(resolve=>setTimeout(resolve,milliseconds));
const isTransientApiError=error=>Boolean(error&&(Number(error.status)>=500||/failed to fetch|networkerror|network request failed|temporarily updating|timed out|could not be reached/i.test(String(error.message||error))));
async function api(path,method='GET',body){
  const safeRead=method==='GET'||method==='HEAD',attempts=safeRead?3:1,deadline=Date.now()+20000,offlineError=()=>new Error('You are offline. Check your connection and try again.'),timeoutError=()=>new Error('The request timed out. Check your connection and try again.'),networkError=()=>new Error('TroopCloud could not be reached. Check your connection and try again.');
  let lastError;
  for(let attempt=0;attempt<attempts;attempt++){
    if(navigator.onLine===false)throw offlineError();
    const remaining=deadline-Date.now();
    if(remaining<=0)throw timeoutError();
    const controller=new AbortController();
    let timedOut=false,timeoutId=setTimeout(()=>{timedOut=true;controller.abort()},remaining);
    try{
      const multipart=body instanceof FormData;
      const r=await fetch(path,{method,headers:body&&!multipart?{'Content-Type':'application/json'}:{},body:multipart?body:body?JSON.stringify(body):undefined,signal:controller.signal}),d=await r.json().catch(()=>({error:r.status>=500?'TroopCloud is temporarily updating.':'Request failed'}));
      if(!r.ok){
        const error=new Error(d.error||'Request failed');
        error.status=r.status;
        error.turnstileRequired=Boolean(d.turnstileRequired);
        error.turnstileSiteKey=String(d.turnstileSiteKey||'');
        if(r.status===401&&state.user){
          error.sessionExpired=true;
          state.user=null;
          clearOfflineShifts();
          auth();
          notice('Your session expired. Please sign in again.');
        }
        throw error;
      }
      if(safeRead)try{localStorage.setItem('tc-last-live-at',new Date().toISOString())}catch{}
      return d;
    }catch(error){
      if(timedOut||error?.name==='AbortError')lastError=timeoutError();
      else if(navigator.onLine===false&&!error?.status)lastError=offlineError();
      else if(!error?.status&&/failed to fetch|networkerror|network request failed/i.test(String(error.message||error)))lastError=networkError();
      else lastError=error;
      if(error?.sessionExpired)lastError.sessionExpired=true;
      if(lastError.sessionExpired||!safeRead||attempt===attempts-1||!isTransientApiError(lastError)||navigator.onLine===false)throw lastError;
      await pause([500,1500][attempt]||1500);
    }finally{clearTimeout(timeoutId)}
  }
  throw lastError;
}
root.addEventListener('click',event=>{if(event.target.closest('#logout'))clearOfflineShifts()},{capture:true});
function updateConnectionBanner(){let banner=document.querySelector('#connectionBanner');if(!banner){banner=document.createElement('div');banner.id='connectionBanner';banner.className='connection-banner';banner.setAttribute('role','status');document.body.append(banner)}const offline=!navigator.onLine;banner.hidden=!offline;const updated=(()=>{try{const value=localStorage.getItem('tc-last-live-at');return value?new Date(value).toLocaleTimeString('en-ZA',{hour:'2-digit',minute:'2-digit'}):''}catch{return ''}})();banner.textContent=offline?'You are offline — saved shift information remains available, but live changes will wait for a connection.'+(updated?' Last live update: '+updated+'.':''):''}
window.addEventListener('offline',()=>{updateConnectionBanner();notice('You are offline. Live staffing changes are unavailable.')});
window.addEventListener('online',()=>{updateConnectionBanner();notice('Back online. Refresh when you are ready for live data.')});
updateConnectionBanner();
const fromPushKey=value=>{const padded=value.replace(/-/g,'+').replace(/_/g,'/')+'='.repeat((4-value.length%4)%4),raw=atob(padded);return Uint8Array.from(raw,c=>c.charCodeAt(0))};
async function pushEndpoint(){if(!('serviceWorker' in navigator))return '';try{const registration=await navigator.serviceWorker.getRegistration(),subscription=registration&&await registration.pushManager.getSubscription();return subscription?.endpoint||''}catch{return ''}}
const pushHomeScreenGuide='Open TroopCloud in Safari, tap Share, choose Add to Home Screen, then open TroopCloud from its icon.';
const pushSettingsGuide='Allow notifications for TroopCloud in your browser settings, or in Settings → Notifications on iPhone, then reopen TroopCloud.';
const pushUnsupportedGuide='Open TroopCloud in Chrome or from the installed app icon to receive notifications';
function pushDeviceMode(){
  const appleMobile=typeof navigator.standalone==='boolean'||/iPad|iPhone|iPod/i.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
  if(appleMobile&&!installedApp())return 'install';
  if(!('Notification' in window)||!('PushManager' in window)||!('serviceWorker' in navigator))return 'unsupported';
  return Notification.permission==='denied'?'blocked':'off';
}
async function devicePushStatus(restore=false){
  const user=state.user,mode=pushDeviceMode();
  const worker=mode==='off'?navigator.serviceWorker:null;
  let registration=await worker?.getRegistration?.();
  let subscription=await registration?.pushManager?.getSubscription();
  const status=await api('/api/push/status','POST',{endpoint:subscription?.endpoint||''});
  if(mode!=='off')return {...status,mode};
  if(restore&&status.configured&&status.preferenceEnabled&&!status.subscribed&&canRestorePush(user)){
    if(!subscription){
      if(!registration?.active)registration=await worker.ready;
      if(!canRestorePush(user))return {...status,mode};
      subscription=await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:fromPushKey(status.publicKey)});
    }
    if(canRestorePush(user)){
      await api('/api/push/subscribe','POST',subscription.toJSON());
      status.subscribed=true;
    }
  }
  return {...status,subscription,mode:status.subscribed&&subscription?'on':'off'};
}
function canRestorePush(user){
  if(!user||state.user!==user||Notification.permission!=='granted')return false;
  try{return localStorage.getItem('tc-push-off:'+user.id)!=='1'}catch{return true}
}
function rememberPushChoice(user,enabled){
  try{
    const key='tc-push-off:'+user.id;
    if(enabled)localStorage.removeItem(key);
    else localStorage.setItem(key,'1');
  }catch{}
}
async function enablePush(status){
  if(status.mode!=='off'||!status.configured)return false;
  const user=state.user;
  try{
    const permission=Notification.permission==='granted'?'granted':await Notification.requestPermission();
    if(permission!=='granted'||state.user!==user)return false;
    const registration=await navigator.serviceWorker.ready;
    let subscription=await registration.pushManager.getSubscription();
    if(state.user!==user)return false;
    if(!subscription)subscription=await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:fromPushKey(status.publicKey)});
    if(state.user!==user)return false;
    await api('/api/push/subscribe','POST',subscription.toJSON());
    rememberPushChoice(user,true);
    notice('TroopCloud notifications are on for this device.');
    return true;
  }catch(error){notice(error.message||'Could not set up notifications.');return false}
}
async function offerPushPrompt(anchor,message){
  const user=state.user;
  if(!anchor?.isConnected||!user||document.querySelector('#pushOptIn'))return;
  const key='tc-push-opt-in:'+user.id;
  const read=()=>{
    try{return JSON.parse(localStorage.getItem(key)||'{}')||{}}
    catch{return {count:3}}
  };
  const write=record=>{
    try{localStorage.setItem(key,JSON.stringify(record));return true}catch{return false}
  };
  const allowed=record=>!(record.count>=3||record.until>Date.now());
  if(!allowed(read()))return;
  try{
    const status=await devicePushStatus(true);
    const record=read();
    if(!anchor.isConnected||state.user!==user||document.querySelector('#pushOptIn')||!allowed(record))return;
    if(status.mode==='on'||status.mode==='unsupported'||(status.mode==='off'&&!status.configured))return;
    if(!write({...record,count:(Number(record.count)||0)+1}))return;
    const card=document.createElement('section');
    card.id='pushOptIn';
    card.className='form-section';
    const heading=document.createElement('h3'),copy=document.createElement('p'),actions=document.createElement('div');
    heading.textContent='Get TroopCloud alerts';
    copy.textContent=status.mode==='install'?pushHomeScreenGuide:status.mode==='blocked'?pushSettingsGuide:message;
    actions.className='profile-action-row';
    const dismiss=document.createElement('button');
    dismiss.type='button';
    dismiss.className='action outline';
    dismiss.textContent='Not now';
    dismiss.onclick=()=>{
      write({...read(),until:Date.now()+7*24*60*60*1000});
      card.remove();
    };
    if(status.mode==='off'){
      const enable=document.createElement('button');
      enable.type='button';
      enable.className='action';
      enable.textContent='Turn on';
      enable.onclick=async()=>{
        enable.disabled=dismiss.disabled=true;
        if(await enablePush(status)){card.remove();return}
        if(pushDeviceMode()==='blocked'){copy.textContent=pushSettingsGuide;enable.remove()}
        else enable.disabled=false;
        dismiss.disabled=false;
      };
      actions.append(enable);
    }
    actions.append(dismiss);
    card.append(heading,copy,actions);
    anchor.before(card);
  }catch{}
}
function notificationSettings(){
  return '<section class="form-section" id="notificationSettings"><p><b>Notifications:</b> <span id="devicePushStatus" role="status">Checking this device…</span></p>'+
    '<p class="muted" id="devicePushHelp"></p><div class="profile-action-row"><button type="button" class="action" id="turnOnPush" disabled>Turn on</button>'+
    '<button type="button" class="action outline" id="turnOffPush" disabled>Turn off</button><button type="button" class="action outline" id="testPush" disabled>Send me a test</button></div></section>';
}
function mountNotificationSettings(){
  const section=document.querySelector('#notificationSettings'),user=state.user;
  if(!section||!user)return;
  const label=section.querySelector('#devicePushStatus'),help=section.querySelector('#devicePushHelp');
  const on=section.querySelector('#turnOnPush'),off=section.querySelector('#turnOffPush'),test=section.querySelector('#testPush'),buttons=[on,off,test];
  let status;
  function render(){
    const other=status.otherDevices||0;
    const offLabel='Off on this browser'+(other?' – on for '+other+' other '+(other===1?'device':'devices'):'');
    const labels={on:'On for this browser',off:offLabel,blocked:other?offLabel:'Blocked in browser settings',
      install:other?offLabel:'Add TroopCloud to your Home Screen to enable (iPhone)',unsupported:offLabel};
    label.textContent=labels[status.mode];
    help.textContent=status.mode==='blocked'?pushSettingsGuide:status.mode==='install'?pushHomeScreenGuide:
      status.mode==='unsupported'?pushUnsupportedGuide:status.mode==='off'&&!status.configured?'Notifications are currently unavailable.':'';
    on.disabled=status.mode!=='off'||!status.configured;
    off.disabled=test.disabled=status.mode!=='on';
  }
  async function refresh(){
    buttons.forEach(button=>button.disabled=true);
    try{
      status=await devicePushStatus(true);
      if(section.isConnected&&state.user===user)render();
    }catch(error){
      if(section.isConnected&&state.user===user){label.textContent='Off on this browser';help.textContent=pushDeviceMode()==='unsupported'?pushUnsupportedGuide:error.message}
    }
  }
  on.onclick=async()=>{
    buttons.forEach(button=>button.disabled=true);
    await enablePush(status);
    if(section.isConnected&&state.user===user)await refresh();
  };
  off.onclick=async()=>{
    buttons.forEach(button=>button.disabled=true);
    if(!await tcConfirm('Turn off TroopCloud push alerts on this device?',{title:'Turn off notifications',confirmLabel:'Turn off'})){
      render();
      return;
    }
    if(!section.isConnected||state.user!==user)return;
    try{
      const subscription=status.subscription;
      rememberPushChoice(user,false);
      await subscription.unsubscribe();
      await api('/api/push/unsubscribe','POST',{endpoint:subscription.endpoint});
      notice('Notifications turned off for this device.');
    }catch(error){notice(error.message)}
    if(section.isConnected&&state.user===user)await refresh();
  };
  test.onclick=async()=>{
    test.disabled=true;
    try{
      await api('/api/push/test','POST');
      notice('Test notification requested. Check your subscribed devices.');
    }catch(error){notice(error.message)}
    finally{if(section.isConnected&&state.user===user)render()}
  };
  refresh();
}
function documentDownloadReason(){return new Promise(resolve=>{document.querySelector('#documentDownloadReason')?.remove();document.body.insertAdjacentHTML('beforeend','<div class="tc-dialog-backdrop" id="documentDownloadReason" role="presentation"><section class="tc-dialog document-reason-dialog" role="dialog" aria-modal="true" aria-labelledby="documentReasonTitle"><h2 id="documentReasonTitle">Download secure document</h2><p>State why this bank confirmation is needed. The download is recorded. The encrypted original is available for one 24-hour retry window, then scheduled for automatic deletion.</p><label>Processing reason<textarea id="documentReasonInput" maxlength="250" required placeholder="For example: Verified banking details for payment processing"></textarea></label><div><button class="back" type="button" id="cancelDocumentDownload">Cancel</button><button class="action" type="button" id="confirmDocumentDownload">Download once</button></div></section></div>');const dialog=document.querySelector('#documentDownloadReason'),input=document.querySelector('#documentReasonInput'),finish=value=>{dialog.remove();resolve(value)};document.querySelector('#cancelDocumentDownload').onclick=()=>finish('');document.querySelector('#confirmDocumentDownload').onclick=()=>{const value=input.value.trim();if(value.length<8){notice('Enter a short processing reason before downloading.');input.focus();return}finish(value)};dialog.addEventListener('click',event=>{if(event.target===dialog)finish('')});input.focus()})}
document.addEventListener('click',async event=>{const link=event.target.closest('a[href^="/api/supervisor/documents/"][href$="/download"]');if(!link||link.getAttribute('aria-disabled')==='true')return;event.preventDefault();const reason=await documentDownloadReason();if(!reason)return;const mfaCode=await mfaCodeFor('Enter your authenticator code or an unused recovery code to download this bank confirmation.');if(mfaCode===null)return;link.setAttribute('aria-disabled','true');link.textContent='Downloading…';try{const response=await fetch(link.href,{headers:{'X-Document-Download-Reason':reason,'X-TroopCloud-MFA':mfaCode}});if(!response.ok){const data=await response.json().catch(()=>({}));throw new Error(data.error||'Download failed.')}const file=await response.blob(),download=Object.assign(document.createElement('a'),{href:URL.createObjectURL(file),download:'bank-confirmation'});document.body.append(download);download.click();download.remove();setTimeout(()=>URL.revokeObjectURL(download.href),1000);link.classList.add('document-downloaded');link.textContent='Downloaded'}catch(error){link.removeAttribute('aria-disabled');link.textContent='Try download again';notice(error.message||'Download failed.')}});

async function setupMfa(){try{
  const status=await api('/api/mfa/status');
  const existingCode=status.enabled?await tcPrompt('Enter your current authenticator code or a recovery code to replace it.',{
    title:'Verify current security code',inputLabel:'Authenticator or recovery code',maxLength:20,confirmLabel:'Verify'
  }):'';
  if(existingCode===null)return false;
  const setup=await api('/api/mfa/setup','POST',{mfaCode:existingCode});
  const code=await tcPrompt('In your authenticator app, add a new TOTP account using this setup key:\n\n'+setup.secret+'\n\nThen enter its current six-digit code.',{title:'Set up security code',placeholder:'123456',inputLabel:'Authenticator code',maxLength:6,confirmLabel:'Confirm security code'});
  if(code===null)return false;
  const confirmed=await api('/api/mfa/confirm','POST',{code});
  await tcInfo('Save recovery codes','These codes are shown only once. Store them offline, separately from your device.\n\n'+confirmed.recoveryCodes.join('\n'));
  return true;
}catch(error){notice(error.message);return false}}
async function mfaCodeFor(message){
  const status=await api('/api/mfa/status');
  if(!status.required)return '';
  if(!status.configured){notice('MFA encryption is not configured yet. Ask the Owner to complete the security setup.');return null}
  if(!status.enabled){const ready=await setupMfa();if(!ready)return null}
  return tcPrompt(message,{title:'Security code required',placeholder:'123456 or recovery code',inputLabel:'Authenticator or recovery code',maxLength:20,confirmLabel:'Verify'});
}

const installSurface=()=>/Windows|Macintosh|Linux/i.test(navigator.userAgent)?'desktop':'phone';
function auth(){resetScroll();root.innerHTML=h(['<div class="auth-wrap"><div class="auth-brand auth-lockup"><i class="auth-cloud" aria-hidden="true"></i><div class="auth-brand-copy"><strong>troop<span>cloud</span></strong><p>THE EVENT CREW OPERATING SYSTEM</p></div></div><div class="auth-card"><span class="eyebrow">Welcome back</span><h1>Great teams make great events.</h1><p class="muted">Select your shifts, stay connected and build a reputation you can be proud of.</p><div class="tabs"><button class="active" id="signInTab">Sign in</button><button id="registerTab">Join TroopCloud</button></div><div id="authBody"></div></div><button class="install-link" id="installApp">⌄ Install TroopCloud on this ',installSurface(),'</button><p class="auth-foot">Built for people who make events happen. <button class="privacy-link" id="authPrivacyNotice" type="button">Privacy notice</button></p></div>']);requestAnimationFrame(resetScroll);loginForm();document.querySelector('#signInTab').onclick=loginForm;document.querySelector('#registerTab').onclick=verifiedRegisterForm;document.querySelector('#authPrivacyNotice').onclick=privacyNotice;bindInstall()}

const loginTurnstileWidgets=new WeakMap();
let loginTurnstileLoader=null;
function loadTurnstile(){
  if(window.turnstile)return Promise.resolve(window.turnstile);
  if(loginTurnstileLoader)return loginTurnstileLoader;
  loginTurnstileLoader=new Promise((resolve,reject)=>{const script=document.createElement('script');script.src='https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';script.async=true;script.defer=true;script.onload=()=>window.turnstile?resolve(window.turnstile):reject(new Error('Security verification could not load.'));script.onerror=()=>reject(new Error('Security verification could not load.'));document.head.append(script)});
  return loginTurnstileLoader;
}
async function showLoginTurnstile(form,siteKey){
  const holder=form.querySelector('#loginTurnstile');
  holder.hidden=false;
  delete form.dataset.turnstileToken;
  const widget=loginTurnstileWidgets.get(form);
  if(!siteKey){
    if(widget!==undefined)window.turnstile?.remove(widget);
    loginTurnstileWidgets.delete(form);
    holder.textContent='Security verification is unavailable. Please contact the TroopCloud Owner.';
    return;
  }
  if(widget!==undefined){
    window.turnstile.reset(widget);
    return;
  }
  holder.textContent='Loading security verification…';
  try{
    const turnstile=await loadTurnstile();
    if(!form.isConnected)return;
    holder.replaceChildren();
    const id=turnstile.render(holder,{
      sitekey:siteKey,
      callback:token=>{if(form.isConnected)form.dataset.turnstileToken=token},
      'expired-callback':()=>{delete form.dataset.turnstileToken},
      'error-callback':()=>{delete form.dataset.turnstileToken}
    });
    loginTurnstileWidgets.set(form,id);
  }catch{
    holder.textContent='Security verification could not load. Refresh to try again.';
  }
}

function loginForm(){tabs('signInTab');document.querySelector('#authBody').innerHTML=h(['<form id="loginForm"><label class="field">Email address<input required type="email" name="email" autocomplete="email"></label><label class="field">Password<span class="password-entry"><input required type="password" name="password" autocomplete="current-password"><button type="button" class="password-visibility" id="showLoginPassword" aria-label="Show password" aria-pressed="false">◉</button></span></label><button class="action login-submit" id="loginSubmit"><span>Sign in</span><i aria-hidden="true"></i></button><div class="manage-block" id="loginTurnstile" hidden></div><button class="back" type="button" id="forgotPassword">Forgot password?</button><p class="muted">New staff register first, then wait for supervisor approval.</p></form>']);const form=document.querySelector('#loginForm'),submit=document.querySelector('#loginSubmit');form.onsubmit=async event=>{
  event.preventDefault();
  if(submit.disabled)return;
  const fields=new FormData(form),turnstileToken=form.dataset.turnstileToken||'';
  delete form.dataset.turnstileToken;
  submit.disabled=true;
  submit.classList.add('is-loading');
  submit.setAttribute('aria-busy','true');
  try{
    const endpoint=await pushEndpoint();
    const data=await api('/api/login','POST',{email:fields.get('email'),password:fields.get('password'),pushEndpoint:endpoint,turnstileToken});
    state.user=data.user;
    notice('Login successful. Loading your dashboard…');
    await pause(140);
    await openDashboard();
  }catch(error){
    notice(error.message);
    if(error.turnstileRequired){
      await showLoginTurnstile(form,error.turnstileSiteKey);
    }else if(turnstileToken&&loginTurnstileWidgets.has(form)){
      window.turnstile.reset(loginTurnstileWidgets.get(form));
    }
  }finally{
    submit.disabled=false;
    submit.classList.remove('is-loading');
    submit.removeAttribute('aria-busy');
  }
};document.querySelector('#forgotPassword').onclick=passwordResetRequest;passwordControls()}
function setupForm(){
  root.innerHTML='<section class="form-page"><div class="form-head"><h1>Set up the first supervisor account</h1>'+
    '<p>Use the Bootstrap key configured for this development environment.</p></div>'+
    '<form class="form-section" id="setupForm"><label class="field">Name<input required name="name"></label>'+
    '<label class="field">Surname<input required name="surname"></label><label class="field">Mobile number<input required type="tel" name="mobile"></label>'+
    '<label class="field">Email address<input required type="email" name="email"></label>'+
    '<label class="field">Password<span class="password-entry"><input required minlength="10" type="password" name="password" autocomplete="new-password">'+
    '<button type="button" class="password-visibility" id="showSetupPassword" aria-label="Show password" aria-pressed="false"></button></span></label>'+
    '<label class="field">Bootstrap key<input required type="password" name="bootstrapKey"></label>'+
    '<div class="form-actions"><button class="action" type="submit">Create supervisor account</button><a class="back" href="/">Back to sign in</a></div></form></section>';
  const form=root.querySelector('#setupForm'),submit=form.querySelector('button[type="submit"]');
  form.onsubmit=async event=>{
    event.preventDefault();
    submit.disabled=true;
    try{
      const {message}=await api('/api/dev/setup','POST',Object.fromEntries(new FormData(form)));
      history.replaceState(null,'','/');
      auth();
      notice(message);
    }catch(error){
      notice(error.message);
    }finally{
      submit.disabled=false;
    }
  };
  passwordControls();
}
function tabs(id){document.querySelectorAll('.tabs button').forEach(b=>b.classList.toggle('active',b.id===id))}
async function load(){const [profile,d]=await Promise.all([api('/api/profile'),api('/api/events')]);saveOfflineShifts(profile.shifts);if(!profile.profile.profile_completed){manageProfile(profile.profile);return}state.events=d.events;if(!openIncidentLink())home()}
function deploymentRecoveryScreen(attempt){root.innerHTML=h(['<section class="form-page tc-deployment-recovery"><div class="form-head"><div class="logo"><i>✦</i>TroopCloud</div><span class="tc-recovery-spinner" aria-hidden="true"></span><h1>Updating TroopCloud…</h1><p>We are safely reconnecting your dashboard. Your account remains signed in.</p><small>Connection check ',String(attempt),' of 3</small></div></section>'])}
async function openDashboard(){let lastError;for(let attempt=1;attempt<=3;attempt++){try{await load();if(pushDeviceMode()==='off'&&canRestorePush(state.user))devicePushStatus(true).catch(()=>{});return}catch(error){if(error?.sessionExpired)return;lastError=error;if(attempt===3||!isTransientApiError(error)||navigator.onLine===false)break;deploymentRecoveryScreen(attempt);await pause([1200,2500][attempt-1]||2500)}}console.error('Dashboard load failed',lastError);root.innerHTML=h(['<section class="form-page"><div class="form-head"><div class="logo"><i>✦</i>TroopCloud</div><h1>You are signed in</h1><p>We could not load your dashboard just yet. Your session is still secure — please try again.</p><div class="form-actions"><button class="action" id="retryDashboard">Try again</button><button class="back" type="button" id="signOutAfterLoadFail">Sign out</button></div></div></section>']);document.querySelector('#retryDashboard').onclick=()=>openDashboard();document.querySelector('#signOutAfterLoadFail').onclick=async()=>{try{await api('/api/logout','POST',{pushEndpoint:await pushEndpoint()})}catch{}state.user=null;auth()}}
function profileForm(p={}){root.innerHTML='<section class="form-page"><div class="form-head"><div class="logo"><i>✦</i>TroopCloud</div><h1>Complete your staffing profile</h1><p>This helps supervisors plan safe, suitable event teams. You can update these details with a supervisor later.</p></div><form id="profileForm"><section class="form-section"><h2>Work readiness</h2><p>Tell us what is useful when assigning event shifts.</p><div class="form-grid"><label>Region<select required name="region"><option value="">Select your area</option><option>Cape Town</option><option>Johannesburg</option><option>Pretoria</option><option>Durban</option><option>Other</option></select><span class="field-help">Which area are you happy to work in?</span></label><label>Do you have your own transport?<select required name="hasTransport"><option value="">Select</option><option value="yes">Yes</option><option value="no">No</option></select><span class="field-help">This helps with early, late or remote shifts.</span></label><label class="full">Event experience<textarea name="experience" maxlength="1200" placeholder="Briefly describe events or customer-service work you have done."></textarea><span class="field-help">Leave blank if this will be your first event role.</span></label></div></section><section class="form-section"><h2>Emergency contact</h2><p>Used only if something happens while you are working an event.</p><div class="form-grid"><label>Contact name<input '+(state.user.role==='supervisor'?'':'required')+' name="emergencyName" value="'+(p.emergency_name||'')+'"></label><label>Contact phone number<input '+(state.user.role==='supervisor'?'':'required')+' name="emergencyPhone" value="'+(p.emergency_phone||'')+'"></label></div></section><section class="form-section"><h2>Working with TroopCloud</h2><div class="policy"><strong>Supervisor ratings and conduct</strong>5 — Trooper standard: consistently reliable, proactive and excellent with guests.<br>4 — Strong: dependable and goes the extra mile.<br>3 — Reliable: completes the role as required.<br>2 — Development needed: needs support, training or consistency.<br>1 — Not ready for future shifts at this stage.<br><br>Ratings guide future assignments. You may ask a supervisor for feedback and development guidance.</div><label class="check"><input required type="checkbox" name="termsAccepted"><span>I understand the rating approach and will follow confirmed-shift cancellation requirements.</span></label></section><button class="action">Save staffing profile</button></form></section>';let form=document.querySelector('#profileForm');form.region.value=p.region||'';form.hasTransport.value=p.has_transport===1?'yes':p.has_transport===0&&p.region?'no':'';form.onsubmit=async e=>{e.preventDefault();let f=new FormData(form);try{await api('/api/profile','POST',{region:f.get('region'),hasTransport:f.get('hasTransport')==='yes',emergencyName:f.get('emergencyName'),emergencyPhone:f.get('emergencyPhone'),experience:f.get('experience'),termsAccepted:f.get('termsAccepted')==='on'});notice('Staffing profile saved.');await load()}catch(x){notice(x.message)}}}
function ratingMood(rating){let scores=[rating.attendance,rating.readiness,rating.service].filter(Number),avg=scores.length?scores.reduce((a,b)=>a+Number(b),0)/scores.length:0;if(!avg)return{emoji:'🌱',label:'Building your record',tone:''};if(avg>=4.5)return{emoji:'🤩',label:'Trooper standard',tone:''};if(avg>=3.5)return{emoji:'😊',label:'Strong and dependable',tone:''};if(avg>=2.5)return{emoji:'🙂',label:'Steady progress',tone:'warn'};if(avg>=1.5)return{emoji:'😕',label:'Needs support',tone:'warn'};return{emoji:'⚠️',label:'Needs attention',tone:'alert'}}
function bindInstall(){const button=document.querySelector('#installApp');if(!button||installedApp())return;if(/iphone|ipad|ipod/i.test(navigator.userAgent)){button.onclick=()=>notice('On iPhone: open TroopCloud in Safari, tap Share, then Add to Home Screen.');return}button.onclick=async()=>{if(!pwaPrompt){notice('Open your browser menu and choose Install app or Add to Home screen.');return}pwaPrompt.prompt();await pwaPrompt.userChoice;pwaPrompt=null}}
function shell(content){if(window.__troopcloudLeaveChat)window.__troopcloudLeaveChat();resetScroll();root.innerHTML=h(['<header class="header"><div class="header-brand"><div class="header-mark auth-lockup" aria-label="TroopCloud"><i class="auth-cloud" aria-hidden="true"></i><div class="auth-brand-copy"><strong>troop<span>cloud</span></strong></div></div><span class="eyebrow">CREW OPERATIONS</span><h1>Hi, ',state.user.name,'</h1></div><div class="header-actions"><button class="install-mini" id="refreshLive" title="Refresh live staffing data">Refresh</button><button class="install-mini" id="installApp">Install app</button><button class="badge" id="logout">Sign out <span>↗</span></button></div></header>',content,'<footer class="brand-footer"><img src="troopcloud-logo.webp" alt="TroopCloud"><div><b>Better crews. Better events.</b><span class="footer-links"><button class="privacy-link" id="footerPrivacyNotice" type="button">Privacy notice</button><button class="about-link" id="footerAbout" type="button">About TroopCloud</button></span></div></footer><nav class="bottom"><button class="',state.view==='home'?'active':'','" data-view="home"><span>⌂</span>Home</button><button class="',state.view==='shifts'?'active':'','" data-view="shifts"><span>◫</span>My shifts</button><button class="',state.view==='supervisor'?'active':'','" data-view="supervisor"><span>✦</span>Manage</button><button class="',state.view==='about'?'active':'','" data-view="about"><span>◎</span>About</button></nav>']);requestAnimationFrame(resetScroll);setTimeout(resetScroll,80);document.querySelector('#logout').onclick=async()=>{await api('/api/logout','POST',{pushEndpoint:await pushEndpoint()});state.user=null;auth()};document.querySelector('#footerPrivacyNotice').onclick=privacyNotice;document.querySelector('#footerAbout').onclick=about;bindInstall();document.querySelectorAll('[data-view]').forEach(b=>b.onclick=()=>{state.view=b.dataset.view;if(state.view==='home')home();else if(state.view==='shifts')myShifts();else if(state.view==='supervisor')supervisor();else about()});upgradeNotificationTab();upgradeNavigationIcons();document.querySelector('#refreshLive').onclick=refreshLiveData;polishRenderedShifts(root)}
async function privacyNotice(options={}){let contact={name:'TroopCloud Privacy Contact',email:''};try{contact=await api('/api/privacy-contact')}catch{}const email=String(contact.email||''),safeEmail=/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)?email:'',contactName=String(contact.name||'TroopCloud Privacy Contact'),contactLine=safeEmail?'<a href="mailto:'+safeEmail+'">'+safeEmail+'</a>':'your TroopCloud supervisor',backText=options.fromRegistration?'Back to registration':state.user?'Back':'Back to sign in',consentAction=options.fromRegistration?'<div class="privacy-consent-action"><p>When you are ready, confirm that you have read this notice and return to your registration.</p><button class="action" type="button" id="acceptPrivacyNotice">I have read this notice</button></div>':'';const content='<button class="back privacy-back" id="privacyBack">← '+backText+'</button><main class="privacy-page privacy-standard"><header class="privacy-standard-head"><h1>Privacy Notice</h1><p>Last updated: 14 December 2026</p></header><article class="privacy-document"><p class="privacy-intro">This Privacy Notice explains how TroopCloud collects, uses, stores and protects personal information when you use the TroopCloud crew-operations application.</p><section><h2>1. Responsible party and contact</h2><p>TroopCloud is an independent crew-operations application operated by Emjay Muller. The dedicated privacy contact is <strong>'+contactName+'</strong> · '+contactLine+'.</p></section><section><h2>2. Information we collect</h2><p>We may collect your name, surname, mobile number, email address, profile information, availability, shift requests, attendance, event feedback, chat messages, profile photos, incident reports and attachments, and notification subscription details.</p><p>Bank confirmation documents are optional and are collected only where needed for payment administration. TroopCloud does not process payroll or make financial decisions.</p></section><section><h2>3. Why we use your information</h2><p>We use personal information to register and manage accounts, allocate and manage event staff, communicate about shifts and events, maintain crew records, support event-day operations and meet legitimate administrative requirements.</p></section><section><h2>4. Access to information</h2><p>Authorised supervisors can access information needed for crew operations. Bank confirmation documents have stricter controls: only the Owner, Co-owner and specifically authorised finance-document administrators may access them. Each document download is recorded; the stored original is deleted 24 hours after the first download.</p></section><section><h2>5. Retention and security</h2><p>TroopCloud keeps personal information only for legitimate crew-operations purposes. When an account is permanently deleted, relevant personal data is removed or de-identified. An unprocessed bank confirmation expires after 30 days. After the first authorised download, retry access ends after 24 hours. The expiry job runs every five minutes and retries failed deletions. Incident reports and photos are held with the incident for operational follow-up. When the reporter’s account is permanently deleted, their incidents are removed and their attachments are deleted. Updates authored by that person on retained incidents are de-identified. Event-chat messages and shared event-day photos are deleted 30 days after an event is completed. Sensitive document actions are access restricted and audit logged.</p></section><section><h2>6. Your rights</h2><p>Subject to applicable law, you may request access to, correction of, deletion of, or object to the processing of your personal information. Contact '+contactLine+' to make a request. You may also lodge a complaint with the <a href="https://inforegulator.org.za/" target="_blank" rel="noopener">Information Regulator</a>.</p></section><section><h2>7. Changes to this notice</h2><p>We may update this notice when TroopCloud changes its information practices. The latest version will always be available from the app sign-in screen and footer.</p></section>'+consentAction+'</article></main>';const returnToRegistration=()=>{auth();verifiedRegisterForm(options.draft||{})};if(state.user){shell(content);document.querySelector('#privacyBack').onclick=()=>home()}else{root.innerHTML='<div class="auth-wrap privacy-auth">'+content+'</div>';document.querySelector('#privacyBack').onclick=options.fromRegistration?returnToRegistration:auth;document.querySelector('#acceptPrivacyNotice')?.addEventListener('click',()=>{auth();verifiedRegisterForm({...options.draft,privacyAccepted:'yes'})})}}
function about(){state.view='about';shell('<section class="about-page"><span class="eyebrow">ABOUT TROOPCLOUD</span><h2>Event staffing, made clear for every crew.</h2><p>TroopCloud brings event teams, shift planning and live crew operations into one straightforward workspace.</p><section class="about-build"><span class="eyebrow">BUILT WITH PURPOSE</span><h3>Built for real event operations.</h3><p>Codex builds and maintains TroopCloud. Emjay Muller leads the UI/UX and coding prompts, keeping the product practical for crews, supervisors and busy event days. TroopCloud is protected through Cloudflare, with secure delivery and controls designed around the work teams do every day.</p></section><div class="about-grid"><article><span>01</span><h3>Opportunity</h3><p>Staff see the roles they qualify for and request work with confidence.</p></article><article><span>02</span><h3>Control</h3><p>Supervisors can plan events, build teams and keep every decision visible.</p></article><article><span>03</span><h3>Connection</h3><p>Live updates, crew chat and event-day tools keep the right people informed.</p></article></div><section class="about-howto"><span class="eyebrow">HOW TO USE TROOPCLOUD</span><h3>From account to event day</h3><ol class="about-steps"><li><span>1</span><div><b>Set up your profile</b><p>Add your availability, contact details and experience so your crew record is ready.</p></div></li><li><span>2</span><div><b>Find or create an event</b><p>Staff browse open roles and request a shift. Supervisors create events, roles and crew requirements.</p></div></li><li><span>3</span><div><b>Manage the crew</b><p>Supervisors approve requests, send updates and use the event workspace to coordinate the team.</p></div></li><li><span>4</span><div><b>Be ready on the day</b><p>Check your event details, use crew chat and complete check-in when you arrive at the venue.</p></div></li></ol></section>'+tiersGuide()+'<section class="about-callout"><img src="troopcloud-logo.webp" alt="TroopCloud"><p>Made for the people who make great events happen.</p></section></section>')}
function roleRow(){return '<div class="role-builder"><label>Role<input required name="roleTitle" placeholder="e.g. Guest Services"></label><label>Tier<select name="roleTier">'+tierOptions(1)+'</select></label><label>Places<input required min="1" type="number" name="roleCapacity" value="4"></label><button type="button" class="action outline remove-role">Remove</button></div>'}
async function join(eventId,roleId){
  try{
    const result=await api('/api/events/'+eventId+'/join','POST',{roleId:Number(roleId)});
    notice(result.warning?'Shift request sent. '+result.warning:'Shift request sent for supervisor approval.');
    await load();
    if(result.firstRequest&&state.user?.role==='staff'&&state.view==='home'){
      offerPushPrompt(document.querySelector('.event-list'),'Get an alert when your supervisor responds to your shift request.');
    }
  }catch(error){notice(error.message)}
}
async function cancel(eventId,lateCancelFrom){
  const late=lateCancelFrom!==undefined&&Number.isFinite(Number(lateCancelFrom))&&Date.now()>=Number(lateCancelFrom);
  const message=(late?'This will count as a late cancellation. ':'')+'Tell your supervisor why you need to cancel. This is optional.';
  const reason=await tcPrompt(message,{title:'Cancel shift',placeholder:'Reason (optional)',confirmLabel:'Cancel shift',danger:true});
  if(reason===null)return;
  try{
    await api('/api/events/'+eventId+'/cancel','POST',{reason});
    notice('Shift cancelled. Your supervisor has been notified.');
    myShifts();
  }catch(error){notice(error.message)}
}
async function rateCrew(eventId){try{let d=await api('/api/events/'+eventId+'/crew'),people=d.crew.filter(x=>x.id!==state.user.id),rows=people.map(p=>'<div class="shift"><div><strong>'+p.name+' '+p.surname+'</strong><span>'+p.role_title+'</span></div><span><button class="action outline" data-peer="'+p.id+'" data-kind="trooper">✦ Trooper</button> <button class="action outline" data-peer="'+p.id+'" data-kind="needs_support">Needs support</button></span></div>').join('')||'<p class="muted">No co-workers are available for feedback.</p>';shell('<button class="back" id="back">← My shifts</button><section class="section"><h2>Anonymous peer feedback</h2><p class="muted">This is visible only as anonymous event-based recognition.</p><div class="panel">'+rows+'</div></section>');document.querySelector('#back').onclick=myShifts;document.querySelectorAll('[data-peer]').forEach(b=>b.onclick=async()=>{try{await api('/api/events/'+eventId+'/peer-feedback','POST',{toUserId:Number(b.dataset.peer),kind:b.dataset.kind});notice('Anonymous feedback saved.')}catch(x){notice(x.message)}})}catch(x){notice(x.message)}}
function attendanceCsvFilename(disposition){
  const encoded=disposition?.match(/filename\*=UTF-8''([^;]+)/i);
  if(encoded){
    try{return decodeURIComponent(encoded[1])}catch{}
  }
  return disposition?.match(/filename="([^"]+)"/i)?.[1]||'attendance.csv';
}

async function downloadAttendanceCsv(eventId,button){
  const label=button.textContent,controller=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),20000);
  button.disabled=true;
  button.textContent='Preparing CSV…';
  try{
    if(navigator.onLine===false)throw new Error('You are offline. Check your connection and try again.');
    const response=await fetch('/api/supervisor/events/'+eventId+'/attendance.csv',{cache:'no-store',signal:controller.signal});
    if(response.status===401){
      state.user=null;
      auth();
      notice('Your session expired. Please sign in again.');
      return;
    }
    if(!response.ok){
      const error=await response.json().catch(()=>({}));
      throw new Error(error.error||'Could not download attendance. Please try again.');
    }
    if(!/^text\/csv\b/i.test(response.headers.get('Content-Type')||''))throw new Error('TroopCloud did not return the attendance CSV.');
    const filename=attendanceCsvFilename(response.headers.get('Content-Disposition'));
    const file=new File([await response.blob()],filename,{type:'text/csv'});
    clearTimeout(timeout);
    if(!button.isConnected)return;

    const appleMobile=typeof navigator.standalone==='boolean'||/iPad|iPhone|iPod/.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
    if(appleMobile){
      const shareData={files:[file]};
      if(typeof navigator.share==='function'&&navigator.canShare?.(shareData)){
        // Open the share sheet from the next tap, after the file has finished loading.
        const save=await tcConfirm('Choose Save to Files to keep the CSV. Close the share sheet to return to the roster.',{
          title:'Attendance CSV',confirmLabel:'Save or share CSV'
        });
        if(save&&button.isConnected)await navigator.share(shareData);
        return;
      }
      if(navigator.standalone===true){
        notice('Open TroopCloud in Safari to download this CSV.');
        return;
      }
    }

    const href=URL.createObjectURL(file),link=Object.assign(document.createElement('a'),{href,download:filename});
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(()=>URL.revokeObjectURL(href),30000);
  }catch(error){
    if(controller.signal.aborted)notice('The download timed out. Please try again.');
    else if(error.name!=='AbortError')notice(error instanceof TypeError?'Could not download attendance. Please try again.':error.message);
  }finally{
    clearTimeout(timeout);
    button.disabled=false;
    button.textContent=label;
  }
}

const SHIFT_STATUS_LABELS=new Map([
  ['checked_in','Checked in'],['late','Late'],['no_show','No show'],['standby','Standby'],
  ['requested','Awaiting approval'],['pending','Awaiting approval'],['declined','Not selected'],
  ['cancelled','Cancelled'],['confirmed','Confirmed'],['completed','Completed']
]);
function shiftStatusLabel(code,fallback='Shift update'){
  return SHIFT_STATUS_LABELS.get(String(code??'').toLowerCase())||fallback;
}

const attendanceTimeFormatter=new Intl.DateTimeFormat('en-ZA',{
  timeZone:'Africa/Johannesburg',year:'numeric',month:'2-digit',day:'2-digit',
  hour:'2-digit',minute:'2-digit',second:'2-digit',fractionalSecondDigits:3,hourCycle:'h23'
});
function attendanceLocalTime(value){
  if(!value)return '';
  const iso=value.includes('T')?value:value.replace(' ','T')+'Z';
  const date=new Date(iso);
  if(!Number.isFinite(date.getTime()))return '';
  const parts=Object.fromEntries(attendanceTimeFormatter.formatToParts(date).map(({type,value})=>[type,value]));
  return parts.year+'-'+parts.month+'-'+parts.day+'T'+parts.hour+':'+parts.minute+':'+parts.second+'.'+parts.fractionalSecond;
}
function editAttendanceTimes(eventId,crew,button){
  document.querySelector('#attendanceTimesForm')?.remove();
  button.closest('.shift').insertAdjacentHTML('afterend',
    '<form class="form-section" id="attendanceTimesForm" aria-labelledby="attendanceTimesTitle">'+
    '<h2 id="attendanceTimesTitle">Edit attendance times</h2><p>'+esc((crew.name+' '+crew.surname).trim())+
    ' · South African time (SAST). Leave check-out blank if the staff member is still working.</p>'+
    '<div class="form-grid"><label>Check-in time<input name="checkedInAt" type="datetime-local" step="0.001" required></label>'+
    '<label>Check-out time<input name="checkedOutAt" type="datetime-local" step="0.001"></label>'+
    '<label class="full">Reason<textarea name="reason" required maxlength="500"></textarea></label></div>'+
    '<div class="form-actions"><button class="action" type="submit">Save times</button>'+
    '<button class="action outline" type="button" data-cancel-times>Cancel</button></div></form>');
  const form=document.querySelector('#attendanceTimesForm'),checkIn=form.elements.namedItem('checkedInAt');
  const checkOut=form.elements.namedItem('checkedOutAt'),reason=form.elements.namedItem('reason');
  const save=form.querySelector('[type="submit"]'),cancel=form.querySelector('[data-cancel-times]');
  checkIn.value=attendanceLocalTime(crew.checked_in_at);
  checkOut.value=attendanceLocalTime(crew.checked_out_at);
  checkIn.focus();
  cancel.onclick=()=>{form.remove();button.focus()};
  form.onsubmit=async event=>{
    event.preventDefault();
    if(save.disabled)return;
    save.disabled=cancel.disabled=true;
    try{
      await saveAttendanceTimes(eventId,crew,{
        checkedInAt:checkIn.value+'+02:00',
        checkedOutAt:checkOut.value?checkOut.value+'+02:00':null,
        reason:reason.value
      });
      notice('Attendance times updated.');
      if(form.isConnected)await showRoster(eventId);
    }catch(error){
      notice(error.message);
      save.disabled=cancel.disabled=false;
    }
  };
}
function saveAttendanceTimes(eventId,crew,changes){
  return api('/api/supervisor/events/'+eventId+'/attendance/times','POST',{
    staffUserId:Number(crew.user_id),
    previousTimes:{checkedInAt:crew.checked_in_at,checkedOutAt:crew.checked_out_at??null},
    ...changes
  });
}

async function showRoster(id){
  try{
    const d=await api('/api/supervisor/events/'+id+'/roster');
    const eventLabel=contactEventLabel(d.event.title,d.event.starts_at);
    const crew=(d.crew||[]).map(c=>{
      const assignmentId=Number(c.id),userId=Number(c.user_id),hours=c.hours_worked===null||c.hours_worked===undefined?'':' · '+Number(c.hours_worked).toFixed(2)+' h worked';
      const actions=c.status==='requested'?
        (c.standby?'<button class="action" data-promote-standby="'+assignmentId+'">Promote</button> <button class="action outline" data-decline-request="'+assignmentId+'">Decline</button>':'<button class="action" data-approve-request="'+assignmentId+'">Approve</button> <button class="action outline" data-standby="'+assignmentId+'">Standby</button> <button class="action outline" data-decline-request="'+assignmentId+'">Decline</button>'):
        c.status==='confirmed'?'<select aria-label="Attendance" data-attendance="'+userId+'"><option value="">Attendance</option><option value="checked_in">Checked in</option><option value="late">Late</option><option value="no_show">No show</option></select> <button class="action outline" data-remove-assignment="'+assignmentId+'">Remove</button>':esc(shiftStatusLabel(c.status));
      const bell=pushStatusBell(c.has_push);
      const contact=['requested','confirmed'].includes(c.status)?contactButtons(c.mobile,'Hi '+(c.name||'there')+', about '+eventLabel+': '):'';
      const canEditTimes=c.status==='confirmed'&&Boolean(c.checked_in_at);
      const editTimes=canEditTimes?' <button class="action outline" type="button" data-edit-times="'+userId+'">Edit times</button>':'';
      const undo=canEditTimes&&c.checked_out_at?' <button class="action outline" type="button" data-undo-checkout="'+userId+'">Undo check-out</button>':'';
      const checkIn=attendanceLocalTime(c.checked_in_at).slice(0,19).replace('T',' ')||'—';
      const checkOut=attendanceLocalTime(c.checked_out_at).slice(0,19).replace('T',' ')||'—';
      return '<div class="shift roster-crew"><div><strong>'+esc((c.name||'')+' '+(c.surname||''))+bell+(c.standby?' · Standby':'')+'</strong><span>'+esc(c.role_title||'Role')+' · Tier '+Number(c.tier)+' · '+esc(shiftStatusLabel(c.attendance_status,'Not checked in'))+hours+'</span>'+
        '<span class="tc-friendly-date" data-tc-friendly="true">Check-in: '+checkIn+'</span>'+
        '<span class="tc-friendly-date" data-tc-friendly="true">Check-out: '+checkOut+'</span></div><div class="roster-actions">'+actions+editTimes+undo+(contact?' '+contact:'')+'</div></div>';
    }).join('')||'<p class="muted">No staff requests yet.</p>';
    const supervisorName=person=>[person.name,person.surname].filter(Boolean).join(' ');
    const leadId=Number(d.event.supervisor_id);
    const team=d.additionalSupervisors||[];
    const assignedIds=new Set([leadId,...team.map(person=>Number(person.id))]);
    const candidates=(d.supervisors||[]).filter(person=>!assignedIds.has(Number(person.id)));
    const supervisorOption=person=>'<option value="'+Number(person.id)+'">'+esc(supervisorName(person))+'</option>';
    const leadOptions=(d.supervisors||[]).filter(person=>Number(person.id)!==leadId).map(supervisorOption).join('');
    const leadControls=d.canEditSupervisorTeam?'<div class="roster-supervisor-controls"><label>New lead supervisor<select id="eventSupervisor"><option value="">Choose active supervisor</option>'+leadOptions+'</select></label><button class="action outline" id="assignSupervisor">Change lead supervisor</button></div>':'';
    const canEditTeam=d.canEditSupervisorTeam&&d.teamAvailable&&leadId>0;
    const teamRows=team.map(person=>'<div class="shift"><span>'+esc(supervisorName(person))+'</span>'+
      (canEditTeam?'<button class="action outline" type="button" aria-label="Remove '+esc(supervisorName(person))+'" data-remove-event-supervisor="'+Number(person.id)+'">Remove</button>':'')+'</div>').join('');
    const additionalControls=canEditTeam&&candidates.length?'<form id="addEventSupervisor" class="roster-supervisor-controls"><label>Additional supervisor<select required name="supervisorId" aria-label="Additional supervisor"><option value="">Choose active supervisor</option>'+candidates.map(supervisorOption).join('')+'</select></label><button class="action outline">Add supervisor</button></form>':'';
    const supervision='<section class="form-section"><h2>On-site supervisors</h2><p><strong>Lead supervisor</strong> · '+
      esc([d.event.supervisor_name,d.event.supervisor_surname].filter(Boolean).join(' ')||'Unassigned')+'</p>'+leadControls+
      (d.teamAvailable?'<h3>Additional supervisors</h3>'+(teamRows||'<p class="muted">No additional supervisors assigned.</p>')+additionalControls:'')+'</section>';
    const suggestions=(d.suggestions||[]).map((s,index)=>{
      const phone=rosterCallNumber(s.mobile),mobile=String(s.mobile||'').trim(),availability=Number(s.available)?'Available that day':'Marked unavailable that day',region=Number(s.region_match)?'Region match':'Region differs',overlap=Number(s.overlap)?'Overlaps another confirmed shift':'No confirmed overlap',assignDisabled=Number(s.overlap)?' disabled title="This person has an overlapping confirmed shift"':'';
      const call=phone?'<a class="action outline" href="tel:+'+phone+'">Call</a>':'';
      const whatsapp=whatsappButton(s.mobile,'Hi '+(s.name||'there')+', are you available for '+(s.role_title||'this role')+' at '+eventLabel+'?');
      return '<li><div><b>'+esc((s.name||'')+' '+(s.surname||''))+'</b><small>Tier '+Number(s.tier)+' · eligible for '+esc(s.role_title||'this role')+'</small><small>Mobile: '+esc(mobile||'Not available')+' · '+availability+' · '+region+' · '+overlap+'</small></div><div class="roster-actions"><button class="action" data-assign-suggestion="'+index+'"'+assignDisabled+'>Assign</button> '+call+(whatsapp?' '+whatsapp:'')+'</div></li>';
    }).join('')||'<li>No eligible replacement suggestions right now.</li>';
    shell('<button class="back" id="back">← Supervisor tools</button><section class="form-page roster-page"><div class="form-head"><h1>'+esc(d.event.title)+' roster</h1><p>Requests are ranked by tier and application time. Confirmed crew can be checked in live.</p><p>Venue location verification is '+(d.event.checkin_required?'required':'off')+'.</p>'+eventIncidentLink()+'</div>'+
      supervision+
      '<section class="form-section"><h2>Applications, standby and attendance</h2>'+
      '<p>Times are shown in SAST. Marking someone Checked in keeps their original check-in and any recorded check-out.</p>'+
      '<button type="button" class="action outline" id="downloadAttendanceCsv">Download attendance (CSV)</button><div class="roster-crew-list">'+crew+'</div></section>'+
      '<section class="form-section"><h2>Replacement suggestions</h2><ul class="audit-list roster-suggestions">'+suggestions+'</ul></section></section>');
    document.querySelector('#back').onclick=supervisor;
    bindEventIncidentLink(id,()=>showRoster(id),'Back to roster');
    document.querySelector('#downloadAttendanceCsv').onclick=event=>downloadAttendanceCsv(id,event.currentTarget);
    const leadButton=document.querySelector('#assignSupervisor');
    if(leadButton)leadButton.onclick=async()=>{
      const supervisorId=Number(document.querySelector('#eventSupervisor').value);
      const person=(d.supervisors||[]).find(candidate=>Number(candidate.id)===supervisorId);
      if(!person){notice('Choose an active supervisor.');return}
      const name=supervisorName(person);
      if(!await tcConfirm('Make '+name+' the lead supervisor? The previous lead will come off the supervisor team.',{title:'Change lead supervisor',confirmLabel:'Change lead'}))return;
      leadButton.disabled=true;
      try{
        await api('/api/supervisor/events/'+id+'/supervisor','POST',{supervisorId});
        notice(name+' is now the lead supervisor.');
        await showRoster(id);
      }catch(error){notice(error.message)}finally{leadButton.disabled=false}
    };
    const changeTeam=async(action,supervisorId,button)=>{
      button.disabled=true;
      try{
        await api('/api/supervisor/events/'+id+'/additional-supervisors','POST',{action,supervisorId});
        notice(action==='add'?'Supervisor added to this event.':'Supervisor removed from this event.');
        await showRoster(id);
      }catch(error){notice(error.message)}finally{button.disabled=false}
    };
    const addForm=document.querySelector('#addEventSupervisor');
    if(addForm)addForm.onsubmit=event=>{
      event.preventDefault();
      const supervisorId=Number(new FormData(addForm).get('supervisorId'));
      return changeTeam('add',supervisorId,addForm.querySelector('button'));
    };
    document.querySelectorAll('[data-remove-event-supervisor]').forEach(button=>button.onclick=async()=>{
      const supervisorId=Number(button.dataset.removeEventSupervisor);
      const person=team.find(candidate=>Number(candidate.id)===supervisorId);
      if(await tcConfirm('Remove '+supervisorName(person)+' from this event’s supervisor team?',{title:'Remove supervisor',confirmLabel:'Remove supervisor',danger:true})){
        await changeTeam('remove',supervisorId,button);
      }
    });
    document.querySelectorAll('[data-approve-request]').forEach(button=>button.onclick=()=>reviewRequest(id,button.dataset.approveRequest,'approve'));
    document.querySelectorAll('[data-decline-request]').forEach(button=>button.onclick=()=>reviewRequest(id,button.dataset.declineRequest,'decline'));
    document.querySelectorAll('[data-standby]').forEach(button=>button.onclick=async()=>{try{await api('/api/supervisor/assignments/'+button.dataset.standby+'/standby','POST',{});notice('Staff member added to standby and notified.');showRoster(id)}catch(error){notice(error.message)}});
    document.querySelectorAll('[data-promote-standby]').forEach(button=>button.onclick=()=>promoteStandby(id,button.dataset.promoteStandby));
    document.querySelectorAll('[data-assign-suggestion]').forEach(button=>button.onclick=()=>assignRosterSuggestion(id,(d.suggestions||[])[Number(button.dataset.assignSuggestion)]));
    document.querySelectorAll('[data-remove-assignment]').forEach(button=>button.onclick=()=>removeCrewMember(id,button.dataset.removeAssignment));
    document.querySelectorAll('[data-edit-times]').forEach(button=>{
      const person=d.crew.find(member=>Number(member.user_id)===Number(button.dataset.editTimes));
      button.onclick=()=>editAttendanceTimes(id,person,button);
    });
    document.querySelectorAll('[data-undo-checkout]').forEach(button=>{
      const person=d.crew.find(member=>Number(member.user_id)===Number(button.dataset.undoCheckout));
      button.onclick=async()=>{
        if(button.disabled)return;
        button.disabled=true;
        try{
          await saveAttendanceTimes(id,person,{undoCheckOut:true});
          notice('Check-out undone.');
          if(button.isConnected)await showRoster(id);
        }catch(error){
          notice(error.message);
        }finally{
          button.disabled=false;
        }
      };
    });
    document.querySelectorAll('[data-attendance]').forEach(select=>select.onchange=async()=>{if(!select.value)return;try{await api('/api/supervisor/events/'+id+'/attendance','POST',{staffUserId:Number(select.dataset.attendance),status:select.value});notice('Attendance recorded.');showRoster(id)}catch(error){notice(error.message)}});
  }catch(error){notice(error.message)}
}
function rosterCallNumber(value){const number=String(value||'').replace(/\D/g,'');return number.startsWith('0')?'27'+number.slice(1):number}
async function assignRosterSuggestion(eventId,suggestion){
  if(!suggestion)return;
  const name=((suggestion.name||'')+' '+(suggestion.surname||'')).trim(),role=suggestion.role_title||'this role';
  if(!await tcConfirm('Confirm '+name+' for '+role+'. They will be notified immediately.',{title:'Assign crew member',confirmLabel:'Assign'}))return;
  try{await api('/api/supervisor/events/'+eventId+'/assign','POST',{userId:Number(suggestion.id),roleId:Number(suggestion.role_id)});notice(name+' is confirmed and has been notified.');showRoster(eventId)}catch(error){notice(error.message)}
}
async function promoteStandby(eventId,assignmentId){
  try{await api('/api/supervisor/assignments/'+assignmentId+'/promote','POST',{});notice('Standby crew member promoted and notified.');showRoster(eventId)}catch(error){notice(error.message)}
}

async function removeCrewMember(eventId,assignmentId){const reason=await tcPrompt('Explain why this confirmed crew member is being removed. They will receive this reason.',{title:'Remove confirmed crew member',placeholder:'Reason for removal',inputLabel:'Removal reason',maxLength:200,confirmLabel:'Remove crew member',danger:true});if(reason===null)return;if(!reason.trim()){notice('Enter a removal reason.');return}try{await api('/api/supervisor/assignments/'+assignmentId+'/remove','POST',{reason:reason.trim()});notice('Crew member removed and notified.');showRoster(eventId)}catch(error){notice(error.message)}}
async function reviewRequest(eventId,assignmentId,action){if(action==='decline'&&!await tcConfirm('The staff member will be notified that they were not selected for this role.',{title:'Decline shift request',confirmLabel:'Decline request',danger:true}))return;try{await api('/api/supervisor/assignments/'+assignmentId+'/'+action,'POST',{});notice(action==='approve'?'Staff member confirmed.':'Shift request declined.');showRoster(eventId)}catch(x){notice(x.message)}}
async function changeTier(id,currentTier){
  const choices=Object.keys(TIER_INFO).map(value=>({value,label:tierLabel(value)}));
  const tier=await tcDialog({
    title:'Set staff tier',message:'Choose the staff member’s access tier.',
    choices,value:currentTier||'1',inputLabel:'Staff tier',confirmLabel:'Save tier'
  });
  if(tier===null)return;
  try{
    await api('/api/supervisor/users/'+id+'/tier','POST',{tier:Number(tier)});
    notice('Tier changed.');
    supervisor();
  }catch(error){notice(error.message)}
}
async function changeStatus(id,current){let next=current==='disabled'?'active':'disabled';if(!await tcConfirm((next==='disabled'?'This prevents the staff member from signing in until you reactivate them.':'This restores the staff member’s TroopCloud access.'),{title:(next==='disabled'?'Deactivate':'Reactivate')+' staff account',confirmLabel:next==='disabled'?'Deactivate':'Reactivate',danger:next==='disabled'}))return;try{await api('/api/supervisor/users/'+id+'/status','POST',{status:next});notice('Staff account updated.');supervisor()}catch(x){notice(x.message)}}
function pushStatusBell(hasPush){
  if(Number(hasPush)!==1)return '';
  return ' <span role="img" aria-label="Push alerts enabled" title="Push alerts enabled">'+
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">'+
    '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"/></svg></span>';
}

async function approve(id){try{await api('/api/supervisor/users/'+id+'/approve','POST');notice('Staff member approved and notified.');supervisor()}catch(x){notice(x.message)}}
async function declinePendingStaff(id){if(!await tcConfirm('Decline this registration? The applicant will receive a polite email and their pending account will be removed.',{title:'Decline staff registration',confirmLabel:'Decline registration',danger:true}))return;try{await api('/api/supervisor/users/'+id+'/decline','POST');notice('Staff registration declined.');supervisor()}catch(x){notice(x.message)}}
async function completeEvent(id){if(!await tcConfirm('This opens crew and leadership feedback for the completed event. It cannot be reopened afterwards.',{title:'Complete event',confirmLabel:'Complete event'}))return;try{await api('/api/supervisor/events/'+id+'/complete','POST');notice('Event completed. Peer feedback is now open for the crew.');await load()}catch(x){notice(x.message)}}
async function rateStaff(eventId){try{let d=await api('/api/events/'+eventId+'/crew'),event=state.events.find(e=>String(e.id)===String(eventId)),people=d.crew.filter(p=>Number(p.id)!==Number(event?.supervisorId)),rows=people.map(p=>'<div class="shift"><div><strong>'+esc(p.name)+' '+esc(p.surname)+'</strong><span>'+esc(p.role_title)+'</span></div>'+(p.assessment_complete?'<button class="action outline tc-rating-complete" disabled>Rating complete</button>':'<button class="action outline" data-super-rate="'+p.id+'">Rate</button>')+'</div>').join('')||'<p class="muted">No confirmed crew for this event.</p>';if(event)event.assessmentComplete=people.length>0&&people.every(p=>p.assessment_complete);shell('<button class="back" id="back">← Supervisor tools</button><section class="section"><h2>Supervisor assessment</h2><p class="muted">Score attendance, readiness and service from 1 to 5. This is separate from peer feedback.</p><div class="panel">'+rows+'</div></section>');document.querySelector('#back').onclick=supervisor;document.querySelectorAll('[data-super-rate]').forEach(b=>b.onclick=()=>saveRating(eventId,b.dataset.superRate))}catch(x){notice(x.message)}}
async function saveRating(eventId,staffUserId){let person=(await api('/api/events/'+eventId+'/crew')).crew.find(p=>p.id==staffUserId);const scale=(name,label,help)=>'<div class="rating-field"><b>'+label+'</b><small>'+help+'</small><div class="rating-scale">'+[1,2,3,4,5].map(n=>'<label><input required type="radio" name="'+name+'" value="'+n+'">'+n+'</label>').join('')+'</div></div>';shell('<button class="back" id="back">← Back to crew</button><section class="form-page"><div class="form-head"><h1>Supervisor assessment</h1><p>Record a clear, fair assessment for this completed event.</p></div><form class="form-section" id="ratingForm"><p class="rating-name">'+person.name+' '+person.surname+' · '+person.role_title+'</p>'+scale('attendance','Attendance','Punctuality and reliability for the confirmed shift.')+scale('readiness','Readiness','Uniform, preparation, briefing and willingness to help.')+scale('service','Service','Guest interaction, teamwork and delivery of the role.')+'<label>Private supervisor note<textarea name="note" maxlength="1000" placeholder="Constructive feedback or recognition (optional)"></textarea></label><span class="field-help">This note is not visible to other staff members.</span><button class="action">Save supervisor assessment</button></form></section>');document.querySelector('#back').onclick=()=>rateStaff(eventId);document.querySelector('#ratingForm').onsubmit=async e=>{e.preventDefault();let f=new FormData(e.target);try{await api('/api/supervisor/events/'+eventId+'/ratings','POST',{staffUserId:Number(staffUserId),attendance:Number(f.get('attendance')),readiness:Number(f.get('readiness')),service:Number(f.get('service')),note:f.get('note')});notice('Supervisor assessment saved.');rateStaff(eventId)}catch(x){notice(x.message)}}}
function manageProfile(p={}){profileForm(p);const form=document.querySelector('#profileForm');form.insertAdjacentHTML('afterbegin','<section class="form-section"><h2>Account details</h2><div class="form-grid"><label>Name<input required name="name" value="'+state.user.name+'"></label><label>Surname<input required name="surname" value="'+state.user.surname+'"></label><label class="full">Mobile number'+(state.user.role==='supervisor'?' (optional)':'')+'<input '+(state.user.role==='supervisor'?'':'required')+' name="mobile" value="'+esc(state.user.mobile||'')+'"></label></div></section>');form.onsubmit=async e=>{e.preventDefault();let f=new FormData(form);try{await api('/api/profile','POST',{name:f.get('name'),surname:f.get('surname'),mobile:f.get('mobile'),region:f.get('region'),hasTransport:f.get('hasTransport')==='yes',emergencyName:f.get('emergencyName'),emergencyPhone:f.get('emergencyPhone'),experience:f.get('experience'),termsAccepted:f.get('termsAccepted')==='on'||!!p.terms_accepted_at});state.user.name=f.get('name');state.user.surname=f.get('surname');state.user.mobile=f.get('mobile');notice('Profile updated.');await load()}catch(x){notice(x.message)}}}
function staffAnnouncementForm(){
  return '<section class="form-section" aria-labelledby="staffAnnouncementHeading">'+
    '<h3 id="staffAnnouncementHeading">Staff announcement</h3>'+
    '<p>Send a push to active staff who have notifications on.</p>'+
    '<form id="staffAnnouncement"><div class="form-grid">'+
    '<label class="full">Title<input type="text" name="title" maxlength="80" required></label>'+
    '<label class="full">Message<textarea name="message" rows="3" maxlength="500" required></textarea></label></div>'+
    '<label class="check"><input type="checkbox" name="email"><span>Email a copy to all active staff</span></label>'+
    '<div class="form-actions"><button class="action" type="submit">Send announcement</button></div>'+
    '<p class="muted" role="status"></p></form></section>';
}

function bindStaffAnnouncement(){
  const form=document.querySelector('#staffAnnouncement'),submit=form.querySelector('button'),status=form.querySelector('[role="status"]');
  const controls=[...form.elements];
  let requestKey;
  form.oninput=()=>{requestKey=null;status.textContent='';};
  form.onsubmit=async event=>{
    event.preventDefault();
    if(submit.disabled)return;
    const fields=new FormData(form),title=fields.get('title').trim(),message=fields.get('message').trim(),email=fields.has('email');
    if(!title||!message){
      status.textContent='Enter a title and a message.';
      return;
    }
    controls.forEach(control=>control.disabled=true);
    try{
      const audience='Send this push to all active staff with notifications enabled?'+(email?' All active staff will also get an email copy.':'');
      if(!await tcConfirm(audience,{title:'Send staff announcement',confirmLabel:'Send announcement'})||!form.isConnected)return;
      submit.textContent='Queuing…';
      requestKey??=crypto.randomUUID();
      await api('/api/supervisor/staff-announcements','POST',{title,message,email,requestKey});
      form.reset();
      requestKey=null;
      status.textContent='Announcement queued.';
    }catch(error){
      status.textContent=error.message;
    }finally{
      submit.textContent='Send announcement';
      controls.forEach(control=>control.disabled=false);
    }
  };
}

async function operationsCentre(){try{const [d,r,a,docs]=await Promise.all([api('/api/supervisor/operations'),api('/api/supervisor/reports'),api('/api/supervisor/audit?limit=20'),api('/api/supervisor/documents').then(data=>({ok:true,...data})).catch(error=>({ok:false,error}))]);const gaps=d.gaps.map(g=>'<div class="shift"><div><strong>'+g.title+' · '+g.role_title+'</strong><span>Tier '+g.tier+' · '+(g.capacity-g.confirmed)+' place'+(g.capacity-g.confirmed===1?'':'s')+' still needed</span></div><button class="action outline" data-roster="'+g.event_id+'">Roster</button></div>').join('')||'<p class="muted">Every upcoming role is fully staffed.</p>';const staff=r.staff.map(s=>'<tr><td>'+s.name+' '+s.surname+'</td><td>T'+s.tier+'</td><td>'+s.shifts+'</td><td>'+(s.rating||'—')+'</td><td>'+(s.attended||0)+' / '+(s.no_show||0)+'</td><td>'+Number(s.late_cancellations||0)+'</td></tr>').join('')||'<tr><td colspan="6">No reporting data yet.</td></tr>';const escapeAudit=value=>String(value||'').replace(/[&<>"']/g,character=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[character])),auditEntry=x=>'<li>'+escapeAudit(new Date(x.created_at).toLocaleString('en-ZA'))+' · '+escapeAudit(x.name?(x.name+' '+(x.surname||'')):'System')+' · '+escapeAudit(String(x.action||'').replace(/_/g,' '))+'</li>',audit=(a.entries||[]).map(auditEntry).join('')||'<li>No audit entries yet.</li>';const documents=docs.ok?((docs.documents||[]).map(doc=>'<div class="shift"><span><b>'+doc.name+' '+doc.surname+'</b><br><small>'+doc.original_name+' · uploaded '+new Date(doc.uploaded_at).toLocaleString('en-ZA')+'</small></span><a class="action outline" href="/api/supervisor/documents/'+doc.id+'/download">Download</a></div>').join('')||'<p class="muted">No bank confirmations waiting.</p>'):'<p class="muted">Finance documents are restricted to the Owner, Co-owner and authorised finance-document administrators.</p>';const eventOptions=(r.events||[]).map(event=>'<option value="'+event.id+'">'+event.title+' · '+new Date(event.starts_at).toLocaleString('en-ZA',{day:'numeric',month:'short',year:'numeric'})+' · '+event.status+'</option>').join('');shell('<button class="back" id="back">← Back to events</button><section class="section operations-page"><span class="eyebrow">SUPERVISOR COMMAND CENTRE</span><h2>Operations overview</h2><div class="stats-grid"><div><b>'+d.pending+'</b><small>Requests to review</small></div><div><b>'+d.gaps.length+'</b><small>Staffing gaps</small></div><div><b>'+d.noShows+'</b><small>Attendance follow-ups</small></div></div>'+staffAnnouncementForm()+'<section class="panel"><h3>Roles needing crew</h3>'+gaps+'</section><section class="panel"><h3>Staff reliability</h3><div style="overflow:auto"><table class="ops-table"><thead><tr><th>Staff</th><th>Tier</th><th>Shifts</th><th>Rating</th><th>Attended / no-show</th><th>Late cancellations</th></tr></thead><tbody>'+staff+'</tbody></table></div></section><section class="panel"><h3>Secure finance documents</h3><p class="muted">'+(docs.ok?(docs.configured?'Authorised downloads are recorded and retain the encrypted original for one 24-hour retry window before deletion.':'Private R2 storage is not connected yet.'):'This restricted area stays hidden from operational staff management.')+'</p>'+documents+'</section><section class="panel tc-event-delete"><span class="eyebrow">PERMANENT ACTION</span><h3>Delete an event</h3><p class="muted">This permanently deletes the selected event, its staffing, attendance, ratings, chat messages, uploaded images and reminders. It cannot be undone.</p><div class="tc-event-delete-controls"><label>Event to delete<select id="deleteEventSelect"><option value="">Choose an event</option>'+eventOptions+'</select></label><label>Type <b>DELETE</b> to confirm<input id="deleteEventConfirm" autocomplete="off" placeholder="DELETE"></label><button class="action" id="deleteEventButton" disabled>Delete event permanently</button></div></section><section class="panel"><h3>Audit trail</h3><ul class="audit-list" id="auditTrailList">'+audit+'</ul>'+(a.hasMore?'<button class="action outline" id="loadOlderAudit">Load older activity</button>':'')+'</section></section>');document.querySelector('#back').onclick=home;bindStaffAnnouncement();document.querySelectorAll('[data-roster]').forEach(b=>b.onclick=()=>showRoster(b.dataset.roster));const eventSelect=document.querySelector('#deleteEventSelect'),deleteConfirm=document.querySelector('#deleteEventConfirm'),deleteButton=document.querySelector('#deleteEventButton'),syncDeleteButton=()=>{deleteButton.disabled=!eventSelect.value||deleteConfirm.value.trim()!=='DELETE'};eventSelect.onchange=syncDeleteButton;deleteConfirm.oninput=syncDeleteButton;deleteButton.onclick=async()=>{deleteButton.disabled=true;try{await api('/api/supervisor/events/'+eventSelect.value,'DELETE');notice('Event permanently deleted.');await operationsCentre()}catch(error){notice(error.message);syncDeleteButton()}};let auditBefore=a.nextBefore;const auditMore=document.querySelector('#loadOlderAudit');if(auditMore)auditMore.onclick=async()=>{if(!auditBefore)return;auditMore.disabled=true;auditMore.textContent='Loading…';try{const page=await api('/api/supervisor/audit?before='+auditBefore+'&limit=20'),list=document.querySelector('#auditTrailList');if(list)list.insertAdjacentHTML('beforeend',(page.entries||[]).map(auditEntry).join(''));auditBefore=page.nextBefore;if(!page.hasMore)auditMore.remove();else{auditMore.disabled=false;auditMore.textContent='Load older activity'}}catch(error){auditMore.disabled=false;auditMore.textContent='Try loading older activity';notice(error.message)}}}catch(x){notice(x.message)}}function passwordResetRequest(){document.querySelector('#authBody').innerHTML='<form id="resetRequest"><p class="muted">Enter your account email and we will send a secure reset link. It expires after 30 minutes.</p><label class="field">Email address<input required type="email" name="email"></label><button class="action">Send reset link</button><button class="back" type="button" id="backSignIn">Back to sign in</button></form>';document.querySelector('#backSignIn').onclick=loginForm;document.querySelector('#resetRequest').onsubmit=async e=>{e.preventDefault();try{await api('/api/password-reset/request','POST',{email:new FormData(e.target).get('email')});notice('If the account exists, a reset link has been sent.');loginForm()}catch(x){notice(x.message)}}}
function passwordResetConfirm(token){document.querySelector('#authBody').innerHTML='<form id="resetConfirm"><p class="muted">Choose a new password for your TroopCloud account.</p><label class="field">New password<span class="password-entry"><input required minlength="10" type="password" name="password" placeholder="At least 10 characters"><button type="button" class="password-visibility" id="showResetPassword" aria-label="Show password" aria-pressed="false">◉</button></span></label><button class="action">Set new password</button></form>';const resetForm=document.querySelector('#resetConfirm');resetForm.onsubmit=async e=>{e.preventDefault();try{await api('/api/password-reset/confirm','POST',{token,password:new FormData(e.target).get('password')});history.replaceState({},'',location.pathname);notice('Password updated. You can now sign in.');loginForm()}catch(x){notice(x.message)}};passwordControls()}
function offlineShiftView(cache){const shifts=(cache.shifts||[]).filter(s=>s.assignment_status==='confirmed'||s.status==='open').map(s=>'<div class="shift"><div><strong>'+s.title+'</strong><span>'+s.role_title+' · '+new Date(s.starts_at).toLocaleString('en-ZA')+'</span><small>'+s.venue+(s.supervisor_name?' · '+s.supervisor_name+' '+(s.supervisor_surname||''):'')+'</small></div><span>'+shiftStatusLabel(s.assignment_status)+'</span></div>').join('')||'<p class="muted">No confirmed shifts were saved on this device.</p>';root.innerHTML='<section class="form-page"><div class="form-head"><div class="logo"><i>◌</i>TroopCloud</div><h1>Offline shift details</h1><p>You are viewing your last synced confirmed shifts. Changes can only be made once you are back online.</p></div><section class="form-section"><p class="muted">Last updated: '+new Date(cache.updatedAt).toLocaleString('en-ZA')+'</p>'+shifts+'</section><button class="action" id="offlineRefresh">Refresh live data</button><button class="action outline" id="offlineSignOut">Sign out from this device</button></section>';document.querySelector('#offlineRefresh').onclick=()=>{
  if(!navigator.onLine){notice('Still offline. Your saved shift details are shown above.');return}
  location.reload();
};polishRenderedShifts(root);document.querySelector('#offlineSignOut').onclick=()=>{clearOfflineShifts();state.user=null;auth()}}
function upgradeNotificationTab(){const button=document.querySelector('.bottom button[data-view="about"]');if(!button||button.dataset.upgraded)return;button.dataset.upgraded='true';button.dataset.view='notifications';button.classList.toggle('active',state.view==='notifications');button.setAttribute('aria-label','Notifications');button.innerHTML='<span class="nav-cloud" aria-hidden="true"></span><small>Updates</small>';button.onclick=notificationCentre}
function upgradeNavigationIcons(){const icons={home:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1V10Z"/></svg>',shifts:'<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 12h18M10 12v2h4v-2"/></svg>',supervisor:'<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="17" rx="2"/><path d="M8 2v4M16 2v4M3 9h18M8 15l2.3 2.3L16 12"/></svg>',notifications:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18h6M10 21h4M8.2 15.4C6.8 14.3 6 12.6 6 10.7a6 6 0 1 1 12 0c0 1.9-.8 3.6-2.2 4.7-.6.5-.8 1.1-.8 1.6H9c0-.5-.2-1.1-.8-1.6Z"/><path d="M12 1v2M3.6 4.6 5 6M20.4 4.6 19 6"/></svg>'};document.querySelectorAll('.bottom button[data-view]').forEach(button=>{if(button.dataset.iconUpgraded)return;const icon=icons[button.dataset.view];if(!icon)return;button.dataset.iconUpgraded='true';const label=button.dataset.view==='home'?'Home':button.dataset.view==='shifts'?'My shifts':button.dataset.view==='supervisor'?'Manage':'Updates';button.innerHTML='<span class="nav-icon">'+icon+'</span><small>'+label+'</small>'})}
function openNotification(target={}){
  const eventId=Number(target.eventId),hasEvent=Number.isSafeInteger(eventId)&&eventId>0;
  switch(target.view){
    case 'incident': if(incidentNumber(target.incidentId))return openIncidentForRole(target.incidentId,notificationCentre,'Back to notifications');break;
    case 'event': if(hasEvent)return eventDetails(eventId);break;
    case 'chat': if(hasEvent)return eventChat(eventId);break;
    case 'roster': if(hasEvent&&state.user.role==='supervisor')return showRoster(eventId);break;
    case 'manage': if(state.user.role==='supervisor')return supervisor();break;
    case 'operations': if(state.user.role==='supervisor')return operationsCentre();break;
    case 'documents': return documentManager();
    case 'profile': return profileDashboard();
    case 'home': return home();
  }
  return myShifts();
}

function notificationCentre(){
  state.view='notifications';
  shell('<section class="form-page notification-page"><div class="form-head"><h1>Notifications</h1></div>'+
    '<label class="notification-filter">Show notifications<select id="notificationMode"><option value="recent">Recent</option><option value="all">All</option></select></label>'+
    '<section class="form-section notification-list" aria-label="Notification history" tabindex="0"><div id="notificationItems"></div>'+
    '<p class="muted notification-status" role="status" hidden></p><button class="action outline notification-more" type="button" hidden>Load older notifications</button></section></section>');
  const page=document.querySelector('.notification-page'),mode=page.querySelector('#notificationMode'),list=page.querySelector('.notification-list'),
    items=page.querySelector('#notificationItems'),status=page.querySelector('.notification-status'),more=page.querySelector('.notification-more');
  const targets=new Map();
  let nextBefore=null,loading=false,request=0,retry=false;
  function setStatus(message){
    status.textContent=message;
    status.hidden=!message;
  }
  async function loadNotifications(reset){
    if(!reset&&(loading||!nextBefore))return;
    const requestId=++request;
    if(reset){
      targets.clear();
      items.replaceChildren();
      list.scrollTop=0;
      nextBefore=null;
    }
    loading=true;
    retry=false;
    more.hidden=true;
    setStatus('Loading notifications…');
    try{
      const cursor=nextBefore?'&before='+encodeURIComponent(nextBefore):'';
      const data=await api('/api/notifications?mode='+mode.value+cursor);
      if(!page.isConnected||requestId!==request)return;
      for(const item of data.notifications||[]){
        const id=Number(item.id);
        targets.set(id,item.target);
        const time=String(item.created_at||'').replace(' ','T'),date=new Date(/(?:Z|[+-]\d\d:\d\d)$/.test(time)?time:time+'Z');
        const when=Number.isNaN(date.getTime())?'':date.toLocaleString('en-ZA',{dateStyle:'medium',timeStyle:'short',timeZone:'Africa/Johannesburg'});
        items.insertAdjacentHTML('beforeend','<button class="notification-item" type="button" data-notification-id="'+id+'">'+
          '<span class="notification-cloud" aria-hidden="true"></span><span class="notification-copy"><b>'+esc(item.subject)+'</b><span class="notification-body">'+esc(item.body)+'</span><small>'+esc(when)+'</small></span></button>');
      }
      nextBefore=mode.value==='all'?data.nextBefore:null;
      setStatus(items.childElementCount?'':'You have no notifications yet.');
      more.textContent='Load older notifications';
      more.hidden=!nextBefore;
    }catch(error){
      if(!page.isConnected||requestId!==request)return;
      retry=true;
      setStatus(error.message);
      more.textContent='Try again';
      more.hidden=false;
    }finally{
      if(requestId===request)loading=false;
    }
  }

  mode.onchange=()=>loadNotifications(true);
  more.onclick=()=>loadNotifications(!nextBefore);
  list.addEventListener('scroll',()=>{
    if(!loading&&!retry&&nextBefore&&list.scrollHeight-list.scrollTop-list.clientHeight<100)loadNotifications(false);
  },{passive:true});
  items.addEventListener('click',event=>{
    const button=event.target.closest('[data-notification-id]');
    if(button)openNotification(targets.get(Number(button.dataset.notificationId)));
  });
  return loadNotifications(true);
}
async function availabilityManagerView(){try{const d=await api('/api/availability'),saved=new Map(d.availability.map(x=>[x.day_of_week,x])),names=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];shell('<button class="back" id="back">← Back</button><section class="form-page"><div class="form-head"><h1>My availability</h1><p>Keep this current so supervisors can choose reliable replacement staff quickly.</p></div><form class="form-section" id="availabilityForm">'+names.map((name,day)=>{let v=saved.get(day);return '<label class="check"><input type="checkbox" name="day" value="'+day+'" '+(!v||v.available?'checked':'')+'><span><b>'+name+'</b><small> Available for event work</small></span></label>'}).join('')+'<button class="action">Save availability</button></form></section>');document.querySelector('#back').onclick=home;document.querySelector('#availabilityForm').onsubmit=async e=>{e.preventDefault();const selected=new Set([...new FormData(e.target).getAll('day')].map(Number));try{await api('/api/availability','POST',{days:names.map((_,day)=>({day,available:selected.has(day)}))});notice('Availability saved.')}catch(x){notice(x.message)}}}catch(x){notice(x.message)}}
const profileDocumentStatus=new WeakMap();

function profileDocumentsSection(){
  const status=profileDocumentStatus.get(state.user);
  return '<section class="form-section"><h2>My documents</h2><p class="muted">Securely upload and manage your bank confirmation for payment administration.</p>'+
    (status?'<p class="muted">'+esc(status)+'</p>':'')+
    '<button type="button" class="action outline" id="manageDocuments">Manage bank confirmation</button></section>';
}

async function documentManager(){
  try{
    const user=state.user;
    if(!user)return;
    const docs=await api('/api/documents');
    if(state.user!==user)return;
    const latest=docs.documents[0];
    const status=latest?'Latest document: '+String(latest.status).replace(/_/g,' ')+' · '+new Date(latest.uploaded_at).toLocaleString('en-ZA'):'No document uploaded yet.';
    profileDocumentStatus.set(user,status);
    shell('<button class="back" id="back">← Back to profile</button><section class="form-page"><div class="form-head"><h1>My documents</h1><p>Payroll information is held privately and never appears in your public staff profile.</p></div><section class="form-section"><h2>Bank confirmation</h2><p class="muted">Upload a PDF, JPG or PNG (up to 8 MB). An authorised finance administrator can download it; the encrypted original is retained for one 24-hour retry window, then deleted.</p><form id="bankDocument"><input type="file" required accept="application/pdf,image/jpeg,image/png" name="file"><label class="document-ack"><input type="checkbox" required name="privacyAcknowledged"> I confirm this is my bank confirmation and authorise TroopCloud to process it for payment administration. It is stored privately, can be downloaded by an authorised finance administrator and is scheduled for automatic deletion after the 24-hour retry window.</label><button class="action">Upload bank confirmation</button></form><p class="muted">'+esc(status)+'</p></section></section>');document.querySelector('#back').onclick=profileDashboard;document.querySelector('#bankDocument').onsubmit=async e=>{e.preventDefault();try{const response=await fetch('/api/documents/bank-confirmation',{method:'POST',body:new FormData(e.target)}),data=await response.json();if(!response.ok)throw new Error(data.error);notice('Bank confirmation stored securely.');documentManager()}catch(x){notice(x.message)}}}catch(x){notice(x.message)}}
function supervisorAccountRow(person,{ownerId,canManage}){
  const owner=person.id===ownerId;
  const role=owner?'Owner':person.access_role==='co_owner'?'Co-owner':'Supervisor Level';
  const contact=person.status==='active'&&Number(person.id)!==Number(state.user.id)?
    contactButtons(person.mobile,troopcloudContactMessage(person.name)):'';
  const access=owner?'<span class="owner-status" aria-label="Owner access">Owner</span>':
    canManage?'<button class="action outline" data-demote-supervisor="'+Number(person.id)+'">Remove supervisor access</button>':'';
  const actions=[contact,access].filter(Boolean).join(' ');
  return '<div class="shift"><span><b>'+esc(person.name)+' '+esc(person.surname)+'</b><br><small>'+esc(person.email)+
    ' · '+role+'</small></span>'+(actions?'<span>'+actions+'</span>':'')+'</div>';
}
async function supervisorAccounts(){try{const [d,finance,mfa]=await Promise.all([api('/api/supervisor/accounts'),api('/api/supervisor/finance-document-access').catch(()=>null),api('/api/mfa/status').catch(()=>({required:false,enabled:false,configured:false}))]),supervisors=d.supervisors.map(s=>supervisorAccountRow(s,d)).join(''),staff=d.staff.map(s=>'<option value="'+s.id+'">'+s.name+' '+s.surname+' · Tier '+s.tier+'</option>').join(''),eligible=d.supervisors.filter(s=>s.id!==d.ownerId&&s.access_role!=='co_owner').map(s=>'<option value="'+s.id+'">'+s.name+' '+s.surname+'</option>').join(''),mfaTools=mfa.required?'<section class="form-section"><h2>Security code</h2><p class="muted">'+(mfa.enabled?'Your privileged account requires a six-digit authenticator code before document downloads and supervisor promotions.':'Set up an authenticator and save recovery codes before using sensitive controls.')+'</p><button class="action outline" id="setupMfa">'+(mfa.enabled?'Replace authenticator setup':'Set up security code')+'</button>'+(mfa.enabled?' <button class="action outline" id="renewMfaRecovery">Generate new recovery codes</button>':'')+'</section>':'',manage=d.canManage?'<section class="form-section"><h2>Promote an existing staff member</h2><p class="muted">The person must first have an active TroopCloud staff account.</p><form id="promoteSupervisor"><select required name="staff"><option value="">Choose staff member</option>'+staff+'</select><button class="action">Grant Supervisor Level</button></form></section>':'',ownerTools=d.isOwner?'<section class="form-section"><h2>Add a supervisor</h2><p class="muted">No phone number is required. After creation, the supervisor can use Forgot password to choose their own password.</p><form id="createSupervisor"><label>Name<input required name="name" maxlength="60"></label><label>Surname<input required name="surname" maxlength="60"></label><label>Email address<input required type="email" name="email" maxlength="254"></label><button class="action">Create supervisor account</button></form></section><section class="form-section"><h2>Grant Co-owner access</h2><p class="muted">Create a 5-digit code for a trusted supervisor. It expires after 10 minutes and they must enter it while signed in.</p><form id="createCoOwner"><select required name="supervisor"><option value="">Choose supervisor</option>'+eligible+'</select><button class="action">Create 5-digit code</button></form><button class="action outline" id="recoveryCodes">Generate emergency recovery codes</button></section>':'',financePeople=(finance?.supervisors||[]),financeEligible=financePeople.filter(s=>s.access_role==='supervisor').map(s=>'<option value="'+s.id+'">'+s.name+' '+s.surname+'</option>').join(''),financeAdmins=financePeople.filter(s=>s.access_role==='finance_admin').map(s=>'<div class="shift"><span><b>'+s.name+' '+s.surname+'</b><br><small>'+s.email+' · Finance-document administrator</small></span><button class="action outline" data-remove-finance="'+s.id+'">Remove access</button></div>').join('')||'<p class="muted">No additional finance-document administrators have been authorised.</p>',financeTools=finance?.canManage?'<section class="form-section"><h2>Finance document access</h2><p class="muted">The Owner and Co-owner always have access. Authorise only trusted supervisors who process bank confirmations. Every download is logged; the encrypted original is deleted 24 hours after the first download.</p><div class="finance-admin-list">'+financeAdmins+'</div><form id="grantFinanceAccess"><select required name="supervisor"><option value="">Choose supervisor</option>'+financeEligible+'</select><button class="action">Grant document access</button></form></section>':'',claim=!d.canManage?'<section class="form-section"><h2>Claim emergency access</h2><p class="muted">Enter a 5-digit code supplied by the Owner, or an emergency recovery code stored offline.</p><form id="claimCoOwner"><label>5-digit access code<input required inputmode="numeric" maxlength="5" name="code"></label><button class="action">Claim Co-owner access</button></form><form id="recoverCoOwner"><label>Emergency recovery code<input required name="code"></label><button class="action outline">Use recovery code</button></form></section>':'';shell('<button class="back" id="back">← Back</button><section class="form-page supervisor-accounts-page"><div class="form-head"><h1>Supervisor accounts</h1><p>Owner and Co-owner access protects continuity while keeping control auditable.</p></div><section class="form-section"><h2>Current supervisors</h2>'+supervisors+'</section>'+mfaTools+manage+ownerTools+financeTools+claim+'</section>');document.querySelector('#back').onclick=home;if(document.querySelector('#setupMfa'))document.querySelector('#setupMfa').onclick=async()=>{if(await setupMfa())supervisorAccounts()};if(document.querySelector('#renewMfaRecovery'))document.querySelector('#renewMfaRecovery').onclick=async()=>{const mfaCode=await mfaCodeFor('Enter your authenticator code or an unused recovery code to replace all recovery codes.');if(mfaCode===null)return;try{const result=await api('/api/mfa/recovery-codes','POST',{mfaCode});await tcInfo('Save new recovery codes','These replace every unused earlier code. Store them offline.\n\n'+result.recoveryCodes.join('\n'))}catch(error){notice(error.message)}};if(document.querySelector('#promoteSupervisor'))document.querySelector('#promoteSupervisor').onsubmit=async e=>{e.preventDefault();try{const id=new FormData(e.target).get('staff'),mfaCode=await mfaCodeFor('Enter your authenticator code or an unused recovery code to grant Supervisor Level access.');if(mfaCode===null)return;await api('/api/supervisor/accounts/'+id+'/promote','POST',{mfaCode});notice('Supervisor access granted.');supervisorAccounts()}catch(x){notice(x.message)}};document.querySelectorAll('[data-demote-supervisor]').forEach(b=>b.onclick=async()=>{if(!await tcConfirm('This person will return to a staff account and lose supervisor controls.',{title:'Remove supervisor access',confirmLabel:'Remove access',danger:true}))return;try{await api('/api/supervisor/accounts/'+b.dataset.demoteSupervisor+'/demote','POST',{});notice('Supervisor access removed.');supervisorAccounts()}catch(x){notice(x.message)}});if(document.querySelector('#createSupervisor'))document.querySelector('#createSupervisor').onsubmit=async e=>{e.preventDefault();const form=e.currentTarget,button=form.querySelector('button');button.disabled=true;try{const f=new FormData(form),mfaCode=await mfaCodeFor('Enter your authenticator code or an unused recovery code to create a supervisor.');if(mfaCode===null)return;await api('/api/supervisor/accounts','POST',{name:f.get('name'),surname:f.get('surname'),email:f.get('email'),mfaCode});await tcInfo('Supervisor account created','Ask the supervisor to select Forgot password on the sign-in screen and use their email address to set their password.');await supervisorAccounts()}catch(error){notice(error.message)}finally{button.disabled=false}};if(document.querySelector('#createCoOwner'))document.querySelector('#createCoOwner').onsubmit=async e=>{e.preventDefault();try{const d=await api('/api/supervisor/ownership/code','POST',{supervisorId:Number(new FormData(e.target).get('supervisor'))});await tcInfo('Share this 5-digit code',d.code+'\n\nGive it directly to the selected supervisor. It expires in 10 minutes.');supervisorAccounts()}catch(x){notice(x.message)}};if(document.querySelector('#recoveryCodes'))document.querySelector('#recoveryCodes').onclick=async()=>{if(!await tcConfirm('Any unused previous recovery codes will stop working. Store the new codes somewhere safe before closing them.',{title:'Generate recovery codes',confirmLabel:'Generate new codes',danger:true}))return;try{const d=await api('/api/supervisor/ownership/recovery-codes','POST',{});await tcInfo('Emergency recovery codes','Store these somewhere safe. They are shown only once.\n\n'+d.codes.join('\n'))}catch(x){notice(x.message)}};if(document.querySelector('#grantFinanceAccess'))document.querySelector('#grantFinanceAccess').onsubmit=async e=>{e.preventDefault();const button=e.currentTarget.querySelector('button');button.disabled=true;try{const id=Number(new FormData(e.currentTarget).get('supervisor'));await api('/api/supervisor/finance-document-access/'+id,'POST',{});notice('Finance-document access granted.');supervisorAccounts()}catch(error){notice(error.message);button.disabled=false}};document.querySelectorAll('[data-remove-finance]').forEach(button=>button.onclick=async()=>{if(!await tcConfirm('This removes access to bank confirmations but does not change their Supervisor Level permissions.',{title:'Remove finance-document access',confirmLabel:'Remove access',danger:true}))return;try{await api('/api/supervisor/finance-document-access/'+button.dataset.removeFinance,'DELETE');notice('Finance-document access removed.');supervisorAccounts()}catch(error){notice(error.message)}});if(document.querySelector('#claimCoOwner'))document.querySelector('#claimCoOwner').onsubmit=async e=>{e.preventDefault();try{await api('/api/supervisor/ownership/claim','POST',{code:new FormData(e.target).get('code')});notice('Co-owner access granted.');supervisorAccounts()}catch(x){notice(x.message)}};if(document.querySelector('#recoverCoOwner'))document.querySelector('#recoverCoOwner').onsubmit=async e=>{e.preventDefault();try{await api('/api/supervisor/ownership/recover','POST',{code:new FormData(e.target).get('code')});notice('Emergency Co-owner access granted.');supervisorAccounts()}catch(x){notice(x.message)}}}catch(x){notice(x.message)}}
async function restoreSession(){
  try{
    const {user}=await api('/api/me');
    if(!user?.id)throw new Error('Missing session details.');
    state.user=user;
  }catch(error){
    if(error.status===401){
      clearOfflineShifts();
      auth();
      return;
    }
    const cache=readOfflineShifts();
    if(!navigator.onLine&&cache?.user){
      state.user=cache.user;
      offlineShiftView(cache);
      return;
    }
    root.innerHTML='<section class="form-page"><div class="form-head"><div class="logo"><i>✦</i>TroopCloud</div>'+
      '<h1>Could not check your sign-in</h1><p>Check your connection or try again in a moment.</p>'+
      '<div class="form-actions"><button type="button" class="action" id="retrySessionCheck">Try again</button></div></div></section>';
    root.querySelector('#retrySessionCheck').onclick=event=>{
      event.currentTarget.disabled=true;
      event.currentTarget.textContent='Checking…';
      return restoreSession();
    };
    return;
  }
  await openDashboard();
}

(async()=>{
  try{
    if(location.pathname==='/dev/setup'){
      setupForm();
      return;
    }
    const resetToken=new URLSearchParams(location.search).get('reset');
    if(resetToken){
      auth();
      passwordResetConfirm(resetToken);
      return;
    }
    await restoreSession();
  }finally{
    resetScroll();
    requestAnimationFrame(resetScroll);
    setTimeout(resetScroll,180);
    finishBoot();
  }
})();

