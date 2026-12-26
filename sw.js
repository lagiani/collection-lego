// Service worker : application installable et interface disponible hors ligne. Les données Supabase ne passent pas ici.
// L'adresse GitHub Pages est partagée avec la collection Pokémon : ne toucher qu'aux caches « lego- ».
const CACHE = 'lego-v10';
const SHELL = ['./', 'index.html', 'styles.css', 'lego.css', 'app.js', 'chart.js', 'prix.js', 'csv.js', 'config.js', 'vendor/supabase.js', 'icon.svg?v=2', 'icon-192.png?v=2', 'icon-512.png?v=2', 'manifest.webmanifest'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)));
  self.skipWaiting();
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('lego-') && k !== CACHE).map((k) => caches.delete(k)))));
  self.clients.claim();
});
// Réseau d'abord, pour recevoir les mises à jour ; copie en secours
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== self.location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fetch(e.request.mode === 'navigate' ? new Request(e.request.url, { cache: 'no-cache' }) : new Request(e.request, { cache: 'no-cache' }));
      if (res.ok) cache.put(e.request, res.clone());
      return res;
    } catch {
      return (await cache.match(e.request)) ?? (await cache.match('./')) ?? Response.error();
    }
  })());
});
