// The beta workshop's "OP–1 log" fold (beta_site.py injects it into the Update your OP–1 card; the stable workshop
// doesn't have it). Reads kennel's LOG request (19, kennel docs/inventory.md): op 0 -> u32 length, u32 CRC-32 of the
// log; op 1 + u32 offset -> the offset echoed and up to 64 bytes. It sends nothing else. The page's own MIDI port,
// session and CRC come in through window.betaDeviceLogHost (a hook beta_site.py adds to app.js: op1push.js's own
// session / crc32 / openWebMidi), so this file has no second SysEx stack and no imports.
export const LOG = 19, CAP2_DEBUG = 8;
const u32 = v => [v & 0xFF, v >>> 8 & 0xFF, v >>> 16 & 0xFF, v >>> 24 & 0xFF];
const rd32 = b => (b[0] | b[1] << 8 | b[2] << 16 | b[3] << 24) >>> 0;
const NONE = new Uint8Array(0);

// ask(payloadBytes) -> {status, data}. have: the bytes read so far (the log only grows, so they stay valid).
// -> {bytes, reset}; reset: the log is shorter or different now (the OP–1 restarted), so it was read again from 0.
export async function readLog(ask, crc32, have = NONE) {
  let reset = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    const h = await ask([0, ...u32(0)]);
    if (h.status !== 0 || h.data.length < 8) throw Error('The OP–1 did not give its log.');
    const len = rd32(h.data), crc = rd32(h.data.subarray(4));
    if (len < have.length) { have = NONE; reset = true; }
    const out = new Uint8Array(len);
    out.set(have);
    let at = have.length;
    while (at < len) {
      const r = await ask([1, ...u32(at)]);
      if (r.status !== 0 || r.data.length < 4 || rd32(r.data) !== at) throw Error('The OP–1 answered the log request out of order.');
      const chunk = r.data.subarray(4, 4 + Math.min(64, len - at));
      if (!chunk.length) break;
      out.set(chunk, at); at += chunk.length;
    }
    if (at === len && crc32(out) === crc) return {bytes: out, reset};
    have = NONE; reset = true;                  // the bytes we had (or got) don't match its checksum: start over
  }
  throw Error('The log did not match its checksum. Try again.');
}

export const whoOf = line => { const i = line.indexOf(':'); return i < 0 ? '' : line.slice(0, i).trim().toLowerCase(); };
export const FILTERS = {all: () => true, usb: line => whoOf(line) === 'usb host', other: line => whoOf(line) !== 'usb host'};
export function tone(line) {
  const t = line.toLowerCase();
  if (/low battery|dropped|failed|error/.test(t)) return 'warn';
  if (t.includes('charging back on')) return 'ok';
  return '';
}
export const sizeText = n => n < 1024 ? `${n} bytes` : `${(n / 1024).toFixed(1)} KB`;
export const logLines = bytes => { const t = new TextDecoder().decode(bytes).replace(/\r/g, ''); return t ? t.replace(/\n$/, '').split('\n') : []; };
export function header(info, now = new Date()) {
  const parts = ['OP–1 log', info.label, info.core ? `core ${info.core}` : '', now.toISOString().slice(0, 16).replace('T', ' ') + ' UTC'];
  return parts.filter(Boolean).join(', ');
}

export function init(doc = document, host = () => window.betaDeviceLogHost) {
  const $ = id => doc.getElementById(id), box = $('dlog');
  if (!box) return null;
  let bytes = NONE, filter = 'all', keeping = false, timer = 0, busy = false, supported = false, on = false;
  const say = (text) => { $('dlog-status').textContent = text || ''; $('dlog-status').hidden = !text; };
  function draw() {
    const pre = $('dlog-text'), lines = logLines(bytes).filter(FILTERS[filter]);
    pre.textContent = '';
    for (const line of lines) {
      const i = line.indexOf(':'), row = doc.createElement('div'), t = tone(line);
      if (i > 0) { const who = doc.createElement('b'); who.textContent = line.slice(0, i); row.append(who); }
      const rest = doc.createElement('span');
      rest.textContent = i > 0 ? line.slice(i) : line; if (t) rest.className = t;
      row.append(rest); pre.append(row);
    }
    $('dlog-size').textContent = bytes.length ? sizeText(bytes.length) : 'Nothing read yet';
  }
  const text = () => {
    const shown = logLines(bytes).filter(FILTERS[filter]).join('\n');
    return header(host()?.info?.() || {}) + (filter === 'all' ? '' : `, ${filter === 'usb' ? 'USB HOST' : 'OTHER'} only`) + '\n' + shown + '\n';
  };
  async function once() {                        // one read; false when it didn't run
    const h = host();
    if (busy || !h || !h.idle()) return false;
    busy = true; h.hold(true);
    let port;
    try {
      if (!navigator.locks?.request) throw Error('This browser cannot coordinate device access across tabs.');
      await navigator.locks.request('hundekraft-op1-midi', {ifAvailable: true}, async lock => {
        if (!lock) throw Error('Another workshop tab is using the OP–1.');
        const P = await h.load();
        port = await P.openWebMidi(navigator);
        const s = P.session(port);
        if (!supported) {
          const r = await s.ask(P.HELLO);
          if (!((r[3].length > 5 ? r[3][5] : 0) & CAP2_DEBUG)) throw Error('This OP–1’s firmware has no log. Update to the newest beta first.');
          supported = true;
        }
        const out = await readLog(async p => { const r = await s.ask(LOG, Uint8Array.from(p)); return {status: r[2], data: r[3]}; }, P.crc32, bytes);
        bytes = out.bytes; draw(); say(out.reset ? 'The OP–1 restarted, so the log was read again from the start.' : '');
      });
      return true;
    } catch (e) { say(e.message || 'Could not read the log.'); stop(); return false; }
    finally { port?.close(); h.hold(false); busy = false; }
  }
  function stop() { keeping = false; clearTimeout(timer); $('dlog-keep').setAttribute('aria-pressed', 'false'); }
  async function loop() { await once(); if (keeping) timer = setTimeout(loop, 2000); }
  $('dlog-read').onclick = () => { once().then(ok => { if (!ok && !$('dlog-status').textContent) say('The workshop is busy with the OP–1. Try again in a moment.'); }); };
  $('dlog-keep').onclick = () => {
    if (keeping) return stop();
    keeping = true; $('dlog-keep').setAttribute('aria-pressed', 'true'); say(''); loop();
  };
  $('dlog-copy').onclick = async () => {
    try { await navigator.clipboard.writeText(text()); say('Copied.'); } catch { say('Could not copy. Use Save .txt instead.'); }
  };
  $('dlog-save').onclick = () => {
    const a = doc.createElement('a'), url = URL.createObjectURL(new Blob([text()], {type: 'text/plain'}));
    a.href = url; a.download = `op1-log-${new Date().toISOString().slice(0, 10)}.txt`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  for (const b of box.querySelectorAll('.dlog-filter button')) b.onclick = () => {
    filter = b.dataset.f;
    for (const o of box.querySelectorAll('.dlog-filter button')) o.setAttribute('aria-pressed', String(o === b));
    draw();
  };
  const api = {
    connected(value) {                           // app.js: an OP–1 answered (true) or went away (false)
      on = !!value; box.hidden = !on;
      if (!on) { stop(); say(''); }
    },
    get on() { return on; }
  };
  draw();
  return api;
}

if (typeof document !== 'undefined' && document.getElementById('dlog')) {
  const api = init();
  window.betaDeviceLog = api;
  if (window.betaDeviceLogHost?.isConnected()) api.connected(true);
}
