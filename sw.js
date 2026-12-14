const CACHE='troopcloud-shell-v75';
const APP_SHELL=[
  '/','/index.html','/offline.html','/manifest.webmanifest?v=2',
  '/app.js?v=75','/troopcloud-events.js?v=75','/troopcloud-event-day.js?v=75','/troopcloud-supervisor-polish.js?v=75','/troopcloud-recording-polish.js?v=75','/troopcloud-manage-workspace.js?v=75',
  '/styles.css?v=75','/pilot.css?v=75','/troopcloud-forms.css?v=75','/troopcloud-ops.css?v=75','/troopcloud-night.css?v=75',
  '/troopcloud-premium.css?v=75','/troopcloud-mobile.css?v=75','/troopcloud-loader.css?v=75','/troopcloud-auth-polish.css?v=75',
  '/troopcloud-final.css?v=75','/troopcloud-live.css?v=75','/troopcloud-chat.css?v=75','/troopcloud-nav.css?v=75',
  '/troopcloud-event-day.css?v=75','/troopcloud-supervisor-polish.css?v=75','/troopcloud-recording-polish.css?v=75','/troopcloud-manage-workspace.css?v=75',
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
    const cached=await caches.match('/index.html');
    if(cached){const body=await cached.clone().arrayBuffer();return new Response(body,{status:200,statusText:'OK',headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'}})}
    return (await caches.match('/offline.html'))||Response.error();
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
