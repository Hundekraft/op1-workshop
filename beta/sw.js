// The beta workshop's lock (tools/firmware/beta_site.py). One file for three users: the service worker that decrypts
// the site on fetch, the login page (index.html loads it as a plain script for hkDerive / hkOpenSite), and node
// (beta/crypt.mjs runs it in a vm context, so the round-trip test uses this exact decrypt code).
//
// site.bin: "HKB1", PBKDF2 iterations (u32 big-endian), salt (16), then IV (12) + AES-GCM ciphertext of the manifest
// JSON {v, build, files: {path: {f: blob path, t: content type}}}, additional data "HKB1 manifest".
// Every other file is a blob x/<random hex>: IV (12) + AES-GCM ciphertext, additional data its site path.
// The key is PBKDF2-SHA256(password, salt, iterations) -> 256 bits. The pages keep it in sessionStorage ('beta:key',
// base64) for the visit; this worker holds it in memory and asks an open page again after a restart.
const HK_BUILD = "91c71ae0d34ad2a9";
const HK_PLAIN = new Set(['sw.js', 'site.bin']);           // served as they are (index.html: see fetch below)
const hkText = new TextEncoder();
const hkB64 = bytes => btoa(String.fromCharCode(...bytes));
const hkUnB64 = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));

// site.bin's plain header: {iterations, salt}
function hkHeader(bytes) {
  bytes = new Uint8Array(bytes);
  if (bytes.length < 4 + 4 + 16 + 12 + 16 || String.fromCharCode(...bytes.slice(0, 4)) !== 'HKB1') throw Error('Not a beta site file');
  return {iterations: new DataView(bytes.buffer, bytes.byteOffset).getUint32(4), salt: bytes.slice(8, 24), body: bytes.slice(24)};
}
// password -> raw key bytes (Uint8Array, 32)
async function hkDerive(password, salt, iterations) {
  const base = await crypto.subtle.importKey('raw', hkText.encode(password), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({name: 'PBKDF2', hash: 'SHA-256', salt, iterations}, base, 256));
}
const hkKey = raw => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
// IV + ciphertext -> plaintext bytes; throws on a wrong key or changed bytes (AES-GCM's tag)
async function hkDecrypt(key, bytes, aad) {
  bytes = new Uint8Array(bytes);
  return new Uint8Array(await crypto.subtle.decrypt({name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData: hkText.encode(aad)},
                                                    key, bytes.slice(12)));
}
// site.bin + raw key -> {key, manifest}; throws when the key is wrong
async function hkOpenSite(siteBytes, raw) {
  const key = await hkKey(raw);
  const manifest = JSON.parse(new TextDecoder().decode(await hkDecrypt(key, hkHeader(siteBytes).body, 'HKB1 manifest')));
  if (manifest.v !== 1 || !manifest.files) throw Error('Unsupported beta site');
  return {key, manifest};
}

if (typeof ServiceWorkerGlobalScope !== 'undefined' && self instanceof ServiceWorkerGlobalScope) {
  let site = null, recovering = null;
  const scope = () => new URL(self.registration.scope);
  async function useKey(b64) {
    try {
      const response = await fetch(new URL('site.bin', scope()), {cache: 'no-cache'});
      if (!response.ok) return false;
      site = await hkOpenSite(await response.arrayBuffer(), hkUnB64(b64));
      return true;
    } catch { return false; }
  }
  // after a restart the key is gone: ask an open page of this site, which answers from its sessionStorage
  function ask(client) {
    return new Promise(resolve => {
      const channel = new MessageChannel(), timer = setTimeout(() => resolve(null), 1500);
      channel.port1.onmessage = e => { clearTimeout(timer); resolve(typeof e.data?.key === 'string' ? e.data.key : null); };
      client.postMessage({type: 'beta-key?'}, [channel.port2]);
    });
  }
  function recover() {
    recovering ??= (async () => {
      for (const client of await self.clients.matchAll({type: 'window'})) {
        const key = await ask(client);
        if (key && await useKey(key)) return true;
      }
      return false;
    })().finally(() => { recovering = null; });
    return recovering;
  }
  async function serve(request, path) {
    if (!site) await recover();
    if (!site) {
      // locked: a page shows the login page (index.html as published); anything else is refused
      if (request.mode === 'navigate') return fetch(new URL('index.html', scope()), {cache: 'no-cache'});
      return new Response('Locked', {status: 401});
    }
    const entry = Object.hasOwn(site.manifest.files, path) ? site.manifest.files[path] : null;
    if (!entry) return new Response('Not found', {status: 404});
    const response = await fetch(new URL(entry.f, scope()));
    if (!response.ok) return new Response('Could not load the file', {status: 502});
    let body;
    try { body = await hkDecrypt(site.key, await response.arrayBuffer(), path); }
    catch { site = null; return new Response('This beta was updated. Reload the page.', {status: 409}); }
    return new Response(body, {headers: {'Content-Type': entry.t, 'Cache-Control': 'no-store'}});
  }
  self.addEventListener('install', () => self.skipWaiting());
  self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
  self.addEventListener('message', e => {
    const port = e.ports[0];
    if (e.data?.type === 'key' && port) e.waitUntil(useKey(e.data.key).then(ok => port.postMessage({ok, build: HK_BUILD})));
    if (e.data?.type === 'lock' && port) { site = null; port.postMessage({ok: true}); }
  });
  self.addEventListener('fetch', e => {
    const url = new URL(e.request.url), base = scope();
    if (e.request.method !== 'GET' || url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) return;
    let path;
    try { path = decodeURIComponent(url.pathname.slice(base.pathname.length)); } catch { return; }
    if (path === '' || path.endsWith('/')) path += 'index.html';
    if (HK_PLAIN.has(path) || path.startsWith('x/')) return;  // the lock's own files
    e.respondWith(serve(e.request, path));
  });
}
