const CACHE='troopcloud-shell-v23';
const APP_SHELL=['/','/index.html','/styles.css','/pilot.css','/troopcloud-forms.css','/troopcloud-ops.css','/troopcloud-night.css','/troopcloud-premium.css','/troopcloud-mobile.css','/troopcloud-loader.css','/troopcloud-auth-polish.css','/app.js','/troopcloud-logo.webp','/manifest.webmanifest?v=2','/icons/troopcloud-icon-v2.svg','/icons/troopcloud-icon-192-v2.png','/icons/troopcloud-icon-512-v2.png','/icons/troopcloud-cloud-vector.svg','/icons/troopcloud-cloud-left-mask.svg','/icons/troopcloud-cloud-centre-mask.svg','/icons/troopcloud-cloud-right-mask.svg','/offline.html'];
self.addEventListener('install',event=>event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll(APP_SHELL)).then(()=>self.skipWaiting())));
self.addEventListener('activate',event=>event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(key=>key!==CACHE).map(key=>caches.delete(key)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',event=>{
  const request=event.request;
  if(request.method!=='GET'||new URL(request.url).pathname.startsWith('/api/'))return;
  if(request.mode==='navigate'){
    event.respondWith(fetch(request).then(response=>{const copy=response.clone();caches.open(CACHE).then(cache=>cache.put('/index.html',copy));return response}).catch(()=>caches.match('/offline.html')));
    return;
  }
  event.respondWith(fetch(request).then(response=>{if(response.ok&&new URL(request.url).origin===self.location.origin){const copy=response.clone();caches.open(CACHE).then(cache=>cache.put(request,copy));}return response}).catch(()=>caches.match(request)));
});
