const RELEASE='__TC_RELEASE__';
const CACHE='troopcloud-release-'+RELEASE;
const APP_SHELL=[
  '/index.html','/offline.html?r='+RELEASE,'/manifest.webmanifest?r='+RELEASE,
  '/assets/__TC_JS_BUNDLE__','/assets/__TC_CSS_BUNDLE__',
  '/troopcloud-logo.webp','/troopcloud-logo-transparent.png',
  '/icons/troopcloud-icon-v2.svg','/icons/troopcloud-icon-192-v2.png','/icons/troopcloud-icon-512-v2.png',
  '/icons/troopcloud-cloud-vector.svg','/icons/troopcloud-cloud-left-mask.svg',
  '/icons/troopcloud-cloud-centre-mask.svg','/icons/troopcloud-cloud-right-mask.svg'
];
const withTimeout=(promise,ms)=>new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('timeout')),ms);promise.then(value=>{clearTimeout(timer);resolve(value)},error=>{clearTimeout(timer);reject(error)})});

self.addEventListener('install',event=>event.waitUntil(caches.open(CACHE).then(cache=>Promise.allSettled(APP_SHELL.map(url=>cache.add(url)))).then(()=>self.skipWaiting())));
self.addEventListener('activate',event=>event.waitUntil(Promise.all([
  caches.keys().then(keys=>Promise.all(keys.filter(key=>key!==CACHE).map(key=>caches.delete(key)))),
  self.registration.navigationPreload?self.registration.navigationPreload.enable():Promise.resolve()
]).then(()=>self.clients.claim())));
self.addEventListener('push',event=>{let payload={title:'TroopCloud',body:'You have a new staffing update.',url:'/',icon:'/icons/troopcloud-icon-192-v2.png'};try{payload={...payload,...event.data.json()}}catch{}event.waitUntil(self.registration.showNotification(payload.title,{body:payload.body,icon:payload.icon,badge:'/icons/troopcloud-icon-192-v2.png',data:{url:payload.url},tag:'troopcloud-'+Date.now(),renotify:false}))});
self.addEventListener('pushsubscriptionchange',event=>{
  event.waitUntil(renewPushSubscription(event.oldSubscription).catch(()=>{
    // An open dashboard can sync the subscription if the session or connection is unavailable here.
  }));
});

async function renewPushSubscription(oldSubscription){
  let applicationServerKey=oldSubscription?.options?.applicationServerKey;
  if(!applicationServerKey){
    const response=await fetch('/api/push/status',{credentials:'same-origin'});
    if(!response.ok)return;
    const {publicKey}=await response.json();
    if(!publicKey)return;
    applicationServerKey=publicKey;
  }
  const subscription=await self.registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey});
  await fetch('/api/push/subscribe',{
    method:'POST',
    credentials:'same-origin',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify({...subscription.toJSON(),oldEndpoint:oldSubscription?.endpoint||''})
  });
}

self.addEventListener('notificationclick',event=>{event.notification.close();const target=new URL(event.notification.data?.url||'/',self.location.origin).href;event.waitUntil(clients.matchAll({type:'window',includeUncontrolled:true}).then(list=>{for(const client of list){if(client.url===target&&'focus'in client)return client.focus()}return clients.openWindow(target)}))});

async function navigate(event){
  try{
    const preloaded=await event.preloadResponse;
    if(preloaded)return preloaded;
    const response=await withTimeout(fetch(event.request),5000);
    if(response.ok){const cache=await caches.open(CACHE);cache.put('/index.html',response.clone()).catch(()=>{});}
    return response;
  }catch{
    return (await caches.match('/index.html'))||(await caches.match('/offline.html?r='+RELEASE))||Response.error();
  }
}
async function cacheFirst(event){
  const cache=await caches.open(CACHE),cached=await cache.match(event.request);
  if(cached)return cached;
  try{
    const response=await fetch(event.request);
    if(response.ok&&response.type==='basic')cache.put(event.request,response.clone()).catch(()=>{});
    return response;
  }catch{return Response.error()}
}
async function staleWhileRevalidate(event){
  const cache=await caches.open(CACHE),cached=await cache.match(event.request);
  const refresh=fetch(event.request).then(response=>{if(response.ok&&response.type==='basic')cache.put(event.request,response.clone()).catch(()=>{});return response}).catch(()=>null);
  if(cached){event.waitUntil(refresh);return cached}
  return (await refresh)||Response.error();
}
self.addEventListener('fetch',event=>{
  const request=event.request,url=new URL(request.url);
  if(request.method!=='GET'||url.origin!==self.location.origin||url.pathname.startsWith('/api/')||url.pathname==='/dev/setup')return;
  if(request.mode==='navigate'){event.respondWith(navigate(event));return}
  if(/^\/assets\/app\.[a-f0-9]{16}\.(?:js|css)$/.test(url.pathname)){event.respondWith(cacheFirst(event));return}
  event.respondWith(staleWhileRevalidate(event));
});
