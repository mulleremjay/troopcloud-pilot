const CACHE='troopcloud-shell-v39';
const APP_SHELL=['/','/index.html','/styles.css','/pilot.css','/troopcloud-forms.css','/troopcloud-ops.css','/troopcloud-night.css','/troopcloud-premium.css','/troopcloud-mobile.css','/troopcloud-loader.css','/troopcloud-auth-polish.css','/troopcloud-final.css','/troopcloud-live.css','/troopcloud-chat.css','/troopcloud-nav.css','/app.js','/troopcloud-events.js','/troopcloud-logo.webp','/manifest.webmanifest?v=2','/icons/troopcloud-icon-v2.svg','/icons/troopcloud-icon-192-v2.png','/icons/troopcloud-icon-512-v2.png','/icons/troopcloud-cloud-vector.svg','/icons/troopcloud-cloud-left-mask.svg','/icons/troopcloud-cloud-centre-mask.svg','/icons/troopcloud-cloud-right-mask.svg','/offline.html'];
self.addEventListener('install',event=>event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll(APP_SHELL)).then(()=>self.skipWaiting())));
self.addEventListener('activate',event=>event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(key=>key!==CACHE).map(key=>caches.delete(key)))).then(()=>self.clients.claim())));
self.addEventListener('push',event=>{let payload={title:'TroopCloud',body:'You have a new staffing update.',url:'/',icon:'/icons/troopcloud-icon-192-v2.png'};try{payload={...payload,...event.data.json()}}catch{}event.waitUntil(self.registration.showNotification(payload.title,{body:payload.body,icon:payload.icon,badge:'/icons/troopcloud-icon-192-v2.png',data:{url:payload.url},tag:'troopcloud-'+Date.now(),renotify:false}))});
self.addEventListener('notificationclick',event=>{event.notification.close();const target=new URL(event.notification.data?.url||'/',self.location.origin).href;event.waitUntil(clients.matchAll({type:'window',includeUncontrolled:true}).then(list=>{for(const client of list){if(client.url===target&&'focus'in client)return client.focus()}return clients.openWindow(target)}))});
self.addEventListener('fetch',event=>{
  const request=event.request;
  if(request.method!=='GET'||new URL(request.url).pathname.startsWith('/api/'))return;
  if(request.mode==='navigate'){
    event.respondWith(fetch(request).catch(async()=>{const cached=await caches.match('/index.html');if(cached){const body=await cached.clone().arrayBuffer();return new Response(body,{status:200,statusText:'OK',headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'}})}return caches.match('/offline.html')}));
    return;
  }
  event.respondWith(fetch(request).then(response=>{if(response.ok&&new URL(request.url).origin===self.location.origin){const copy=response.clone();caches.open(CACHE).then(cache=>cache.put(request,copy));}return response}).catch(()=>caches.match(request)));
});
