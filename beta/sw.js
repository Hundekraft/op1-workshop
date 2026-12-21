// Published as beta/sw.js when the beta has no password lock (beta_site.py without --lock). A browser that opened a
// locked beta still has the lock's service worker; its next update check fetches this file, which removes the worker
// and reloads the beta pages it had open, so they load the plain files from then on.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil((async () => {
  await self.registration.unregister();
  for (const client of await self.clients.matchAll({type: 'window'})) client.navigate(client.url);
})()));
