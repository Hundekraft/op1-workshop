// HITS's own samples on a connected OP-1 (kennel devupd HELLO byte 5 bit value 128, docs/sysex-update.md): a .wav is
// converted here to plain 16-bit mono 44.1 kHz, at most 2 s, and sent to user/hits/NN_<name>.wav (NN = the pad, 01..06).
// Same lane as the Amp cabinets (cab-files.js): the files go in at the restart (T1 on the OP-1), the OP-1 has no list of
// them, so the page remembers the names it sent from this browser (names only). HITS reads one file per pad: sending a
// new name for a pad also deletes the name that pad had from here.
//   1 read: RIFF WAVE, 16 or 24 bit PCM or 32 bit float, every channel
//   2 mono: (L + R) / 2 (more than two channels: the mean of all)
//   3 resample to 44.1 kHz (cab-files.js resample, the same Kaiser polyphase filter)
//   4 cut to 2.0 s, with a 5 ms fade out at the cut (a shorter file is left as it is)
//   5 16-bit, rounded, nothing limited or normalised
// initWavFiles() is the "cab" controller of the presets section for both kinds of .wav: a row's pad is 0 for an Amp cabinet
// and 1..6 for a HITS pad.
// Copyright (C) 2026 Hundekraft. GPL-3.0-or-later.
import {hitsPath, HITS_NAME, HITS_MAX_BYTES, HITS_PADS} from './op1push.js?v=3.4-shortcuts-20261230';
import {readWav, resample, cabName, cabInfo, initCabFiles, Refused} from './cab-files.js?v=3.4-b34-20270101';

export const HITS_RATE = 44100, HITS_SECONDS = 2, FADE_MS = 5, SRC_MIN_RATE = 8000, SRC_MAX_RATE = 192000;
const CUT = HITS_RATE * HITS_SECONDS;
const no = why => { throw new Refused(why); };

// the plain RIFF WAVE: 16-bit mono 44.1 kHz
export function wavFile(pcm) {
  const f = new Uint8Array(44 + 2 * pcm.length), v = new DataView(f.buffer);
  f.set([0x52, 0x49, 0x46, 0x46]); v.setUint32(4, 36 + 2 * pcm.length, true); f.set([0x57, 0x41, 0x56, 0x45, 0x66, 0x6D, 0x74, 0x20], 8);
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, HITS_RATE, true);
  v.setUint32(28, HITS_RATE * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  f.set([0x64, 0x61, 0x74, 0x61], 36); v.setUint32(40, 2 * pcm.length, true);
  for (let i = 0; i < pcm.length; i++) v.setInt16(44 + 2 * i, pcm[i], true);
  return f;
}

// what a .wav is as a HITS sample: {file, seconds, srcSeconds, cut, rate, channels} when the converter takes it, else {error: why not}
export function hitsInfo(bytes) {
  const d = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  try {
    if (!d.length) no('the file is empty');
    const {chs, rate} = readWav(d, true);
    if (rate < SRC_MIN_RATE || rate > SRC_MAX_RATE) no(`${(rate / 1000).toLocaleString('en-US')} kHz isn’t read. Use 8 to 192 kHz`);
    const len = chs[0].length;
    if (!len) no('there is no audio in the file');
    const take = Math.min(len, Math.ceil(HITS_SECONDS * rate) + Math.ceil(rate / 100));   // no need to convert what the cut throws away
    const mono = new Float64Array(take);
    for (let i = 0; i < take; i++) {
      let s = 0;
      for (const c of chs) s += c[i];
      mono[i] = chs.length === 2 ? s / 2 : s / chs.length;
    }
    let y = resample(mono, rate);
    const cut = len > Math.ceil(HITS_SECONDS * rate) && y.length > CUT;
    if (y.length > CUT) y = y.subarray(0, CUT);
    const out = new Int16Array(y.length), fade = Math.round(HITS_RATE * FADE_MS / 1000);
    for (let i = 0; i < y.length; i++) {
      const g = cut && i >= y.length - fade ? (y.length - 1 - i) / fade : 1;
      out[i] = Math.max(-32768, Math.min(32767, Math.round(y[i] * g * 32768)));
    }
    const file = wavFile(out);
    if (file.length > HITS_MAX_BYTES) no('the converted file is too big');
    return {file, seconds: out.length / HITS_RATE, srcSeconds: len / rate, cut, rate, channels: chs.length};
  } catch (e) {
    if (e instanceof Refused) return {error: e.message};
    throw e;
  }
}

// a name the OP-1 takes (the part after NN_): lower case, a-z 0-9 _ -, at most 13 characters; "sample" when nothing is left
export function hitsName(s) {
  const t = cabName(String(s ?? '').replace(/^\s*0?[1-6][_ -]+(?=.)/, ''));
  return (t === 'cab' && !/cab/i.test(String(s ?? ''))) || t === 'hits' ? 'sample' : t;   // HITS skips a sample named hits
}
export const hitsFilePath = (pad, name) => `user/hits/0${pad}_${name}.wav`;
export const hitsKey = (pad, name) => `0${pad}_${name}.wav`;                        // how a sent file is kept and ticked: no '.' in a cab name, so it can't clash with one
export const isHitsKey = k => /^0[1-6]_[a-z0-9_-]+\.wav$/.test(k || '');
export const keyPad = k => +k[1];
export const keyName = k => k.slice(3, -4);

// the names sent from this browser (localStorage; may be unavailable: then nothing is remembered). One per pad.
const STORE = 'hundekraft-hits-files';
export function loadSent(storage) {
  try {
    const v = JSON.parse((storage ?? globalThis.localStorage)?.getItem(STORE) || '[]');
    if (!Array.isArray(v)) return [];
    const by = new Map();
    for (const k of v) if (isHitsKey(k) && hitsPath(`user/hits/${k}`)) by.set(keyPad(k), k);
    return [...by.values()].sort();
  } catch { return []; }
}
export function saveSent(keys, storage) {
  try { (storage ?? globalThis.localStorage)?.setItem(STORE, JSON.stringify([...new Set(keys)].sort())); } catch { /* blocked: not remembered */ }
}
export const padText = pad => `HITS pad ${pad}`;

// the "Use as" choices of a row
export function padSelect(pad, {amp = true, hits = true} = {}) {
  const o = (v, t, on) => `<option value="${v}"${v === pad ? ' selected' : ''}${on ? '' : ' disabled'}>${t}</option>`;
  return `<select class="chip" data-f="pad" aria-label="Use as">${o(0, 'Amp cabinet', amp)}${Array.from({length: HITS_PADS}, (_, i) => o(i + 1, padText(i + 1), hits)).join('')}</select>`;
}

// ---- the controller the presets section uses for the .wav lane (as cab-files.js initCabFiles, for both kinds) ----
// hitsTicked / ampTicked: () => boolean, whether HITS / Amp is ticked in the plugin list (the default use of a short file)
export function initWavFiles({log = () => {}, onChange = () => {}, hitsTicked = () => false, ampTicked = () => false, storage} = {}) {
  const cab = initCabFiles({log, onChange});
  const state = {sentHits: loadSent(storage), hitsAvailable: false, ampAvailable: false};
  const used = (pads = []) => new Set([...state.sentHits.map(keyPad), ...pads]);
  const freePad = existing => {
    const taken = used(existing.filter(p => p.kind === 'cab' && p.pad).map(p => p.pad));
    for (let i = 1; i <= HITS_PADS; i++) if (!taken.has(i)) return i;
    return 1;                                                                       // all six are in use: pad 1 gets replaced
  };
  const row = (bytes, name, pad) => ({
    kind: 'cab', bytes, name, pad,
    get hitsInfo() { return this._h ??= hitsInfo(this.bytes); },
    get info() { return this.pad ? this.hitsInfo : (this._c ??= cabInfo(this.bytes)); },
  });
  const ctl = {
    ...cab,
    connected(inv) { state.ampAvailable = !!inv?.ampCab; state.hitsAvailable = !!inv?.hitsWav; cab.connected(inv); onChange(); return ctl.available(); },
    available: () => state.ampAvailable || state.hitsAvailable,
    ampAvailable: () => state.ampAvailable,
    hitsAvailable: () => state.hitsAvailable,
    sent: () => [...cab.sent(), ...state.sentHits],
    kindOf: n => (isHitsKey(n) ? 'hits' : 'amp'),
    label: n => (isHitsKey(n) ? `${padText(keyPad(n))}: ${keyName(n)}` : n),
    title: () => (state.ampAvailable && state.hitsAvailable ? 'Amp cabs and HITS samples' : state.hitsAvailable ? 'HITS samples' : 'Amp cabs'),
    laneName(lane) {
      const names = [...lane.adds.map(a => (a.pad ? 'hits' : 'amp')), ...lane.dels.map(n => ctl.kindOf(n))];
      return names.includes('hits') && names.includes('amp') ? 'Amp cabs and HITS samples' : names.includes('hits') ? 'HITS samples' : 'Amp cabs';
    },
    mark(name, on) { cab.mark(name, on); },
    // a .wav as a row; the pad is HITS's next free one for a file over half a second, or when HITS is ticked and Amp is not
    async fromFile(f, existing = []) {
      const bytes = new Uint8Array(await f.arrayBuffer());
      const r = row(bytes, cabName(f.name), 0);
      r.name = hitsName(f.name.replace(/\.wav$/i, ''));
      const h = r.hitsInfo;
      const hitsDefault = !h.error && (h.srcSeconds > 0.5 || (hitsTicked() && !ampTicked()));
      if (state.hitsAvailable && (hitsDefault || !state.ampAvailable)) r.pad = freePad(existing);
      if (!r.pad) r.name = cabName(f.name);
      return [r];
    },
    // the Use as choice changed
    setPad(p, pad) { p.pad = pad; if (!pad && p.name === 'sample') p.name = 'cab'; },
    plan(adds, removing = []) {
      const amp = adds.filter(a => !a.pad), base = cab.plan(amp, removing.filter(n => !isHitsKey(n)));
      const problems = adds.map((a, i) => {
        if (a.pad) {
          if (!state.hitsAvailable) return 'needs a newer core';
          if (a.info.error) return a.info.error;
          if (!hitsPath(hitsFilePath(a.pad, a.name)) || a.name === 'hits') return 'name not allowed';
          return adds.findIndex(b => b.pad === a.pad) !== i ? 'same pad as another file here' : '';
        }
        return !state.ampAvailable ? 'needs a newer core' : base.problems[amp.indexOf(a)];
      });
      return {problems, total: base.total, tooMany: base.tooMany};
    },
    // what a send puts in the push: the converted files, and the paths to delete (a pad's earlier name goes with its new file)
    files({adds, dels}) {
      const amp = cab.files({adds: adds.filter(a => !a.pad), dels: dels.filter(n => !isHitsKey(n))});
      const files = [...amp.files, ...adds.filter(a => a.pad).map(a => [hitsFilePath(a.pad, a.name), a.info.file])];
      const newKeys = new Set(adds.filter(a => a.pad).map(a => hitsKey(a.pad, a.name)));
      const old = state.sentHits.filter(k => adds.some(a => a.pad === keyPad(k)) && !newKeys.has(k));
      const gone = [...dels.filter(isHitsKey), ...old].filter((k, i, all) => all.indexOf(k) === i);
      return {files, deletes: [...amp.deletes, ...gone.map(k => `user/hits/${k}`)]};
    },
    commit({adds, dels}) {
      cab.commit({adds: adds.filter(a => !a.pad), dels: dels.filter(n => !isHitsKey(n))});
      const pads = new Set(adds.filter(a => a.pad).map(a => a.pad));
      state.sentHits = [...state.sentHits.filter(k => !dels.includes(k) && !pads.has(keyPad(k))), ...adds.filter(a => a.pad).map(a => hitsKey(a.pad, a.name))].sort();
      for (const n of dels) cab.mark(n, false);
      saveSent(state.sentHits, storage);
      onChange();
    },
  };
  return ctl;
}
