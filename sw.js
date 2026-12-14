const RELEASE='__TC_RELEASE__';
const CACHE='troopcloud-release-'+RELEASE;
const APP_SHELL=[
  '/offline.html?r='+RELEASE,'/manifest.webmanifest?r='+RELEASE,
  '/app.js?r='+RELEASE,'/troopcloud-events.js?r='+RELEASE,'/troopcloud-event-day.js?r='+RELEASE,'/troopcloud-supervisor-polish.js?r='+RELEASE,'/troopcloud-recording-polish.js?r='+RELEASE,'/troopcloud-manage-workspace.js?r='+RELEASE,
  '/styles.css?r='+RELEASE,'/pilot.css?r='+RELEASE,'/troopcloud-forms.css?r='+RELEASE,'/troopcloud-ops.css?r='+RELEASE,'/troopcloud-night.css?r='+RELEASE,
  '/troopcloud-premium.css?r='+RELEASE,'/troopcloud-mobile.css?r='+RELEASE,'/troopcloud-loader.css?r='+RELEASE,'/troopcloud-auth-polish.css?r='+RELEASE,
  '/troopcloud-final.css?r='+RELEASE,'/troopcloud-live.css?r='+RELEASE,'/troopcloud-chat.css?r='+RELEASE,'/troopcloud-nav.css?r='+RELEASE,
  '/troopcloud-event-day.css?r='+RELEASE,'/troopcloud-supervisor-polish.css?r='+RELEASE,'/troopcloud-recording-polish.css?r='+RELEASE,'/troopcloud-manage-workspace.css?r='+RELEASE,'/troopcloud-theme.css?r='+RELEASE,'/troopcloud-release.css?r='+RELEASE,'/troopcloud-light-mode.css?r='+RELEASE,
  '/troopcloud-logo.webp','/troopcloud-logo-transparent.png',
  '/icons/troopcloud-icon-v2.svg','/icons/troopcloud-icon-192-v2.png','/icons/troopcloud-icon-512-v2.png',
  '/icons/troopcloud-cloud-vector.svg','/icons/troopcloud-cloud-left-mask.svg',
  '/icons/troopcloud-cloud-centre-mask.svg','/icons/troopcloud-cloud-right-mask.svg'
];
const withTimeout=(promise,ms)=>new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('timeout')),ms);promise.then(value=>{clearTimeout(timer);resolve(value)},error=>{clearTimeout(timer);reject(error)})});

// One missing file no longer blocks the whole install (cache.addAll fails if any single request fails).
self.addEventListener('install',event=>event.waitUntil(caches.open(CACHE).then(cache=>Promise.allSettled(APP_SHELL.map(url=>cache.add(url)))).then(()=>self.skipWaiting())));
self.addEventListener('activate',event=>event.waitUntil(Promise.all([
  caches.keys().then(keys=>Promise.all(keys.filter(key=>key!==CACHE).map(key=>caches.delete(key)))),
  self.registration.navigationPreload?self.registration.navigationPreload.enable():Promise.resolve()
]).then(()=>self.clients.claim())));
self.addEventListener('push',event=>{let payload={title:'TroopCloud',body:'You have a new staffing update.',url:'/',icon:'/icons/troopcloud-icon-192-v2.png'};try{payload={...payload,...event.data.json()}}catch{}event.waitUntil(self.registration.showNotification(payload.title,{body:payload.body,icon:payload.icon,badge:'/icons/troopcloud-icon-192-v2.png',data:{url:payload.url},tag:'troopcloud-'+Date.now(),renotify:false}))});
self.addEventListener('notificationclick',event=>{event.notification.close();const target=new URL(event.notification.data?.url||'/',self.location.origin).href;event.waitUntil(clients.matchAll({type:'window',includeUncontrolled:true}).then(list=>{for(const client of list){if(client.url===target&&'focus'in client)return client.focus()}return clients.openWindow(target)}))});

// Page loads: the live page when the network answers within 5 seconds, otherwise the cached app shell.
async function navigate(event){
  try{
    const preloaded=await event.preloadResponse;
    if(preloaded)return preloaded;
    return await withTimeout(fetch(event.request),5000);
  }catch{
    return (await caches.match('/offline.html?r='+RELEASE))||Response.error();
  }
}
// Scripts, styles and images: answer instantly from cache and refresh the copy in the background.
// After a deploy the first load may show the previous version; the next load is current.
async function staleWhileRevalidate(event){
  const cache=await caches.open(CACHE),cached=await cache.match(event.request);
  const refresh=fetch(event.request).then(response=>{if(response.ok&&response.type==='basic')cache.put(event.request,response.clone()).catch(()=>{});return response}).catch(()=>null);
  if(cached){event.waitUntil(refresh);return cached}
  return (await refresh)||Response.error();
}
async function freshCode(event){
  const cache=await caches.open(CACHE);
  try{
    const response=await withTimeout(fetch(new Request(event.request,{cache:'no-store'})),2500);
    if(response.ok&&response.type==='basic')cache.put(event.request,response.clone()).catch(()=>{});
    return response;
  }catch{return (await cache.match(event.request))||Response.error()}
}
self.addEventListener('fetch',event=>{
  const request=event.request,url=new URL(request.url);
  if(request.method!=='GET'||url.origin!==self.location.origin||url.pathname.startsWith('/api/'))return;
  if(request.mode==='navigate'){event.respondWith(navigate(event));return}
  if(/\.(?:js|css)$/.test(url.pathname)){event.respondWith(freshCode(event));return}
  event.respondWith(staleWhileRevalidate(event));
});
