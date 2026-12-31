// Amp's own cabinet IRs on a connected OP-1 (kennel devupd HELLO byte 5 bit value 64, docs/sysex-update.md): a .wav of a
// cabinet impulse response is converted here to a .cab file and sent to user/amp/. Same lane as the scales (scl-files.js):
// the files go in at the restart (T1 on the OP-1), Amp reads the first 16 by name when it first runs, and the OP-1 has no
// list of them, so the page remembers the names it sent from this browser (names only).
// The converter is synth_sdk/plugins/amp/gen_cabs.py (cab_from_wav, the one that made the six built-ins) step for step:
//   1 read: RIFF WAVE, 16 or 24 bit PCM or 32 bit float, the first channel; 44.1, 48, 88.2 or 96 kHz
//   2 resample to 44.1 kHz: polyphase, scipy's resample_poly (Kaiser window, beta 5; up / down by their gcd)
//   3 minimum phase by the real cepstrum (NFFT: next power of two >= max(8 x length, 16,384); floor 1e-6 of the peak)
//   4 512 taps with a raised-cosine fade over the last 64
//   5 level: the power mean of |H| over 64 log-spaced frequencies from 150 Hz to 4 kHz is 1 (NFFT 16,384)
//   6 Q15: round half to even (numpy's), a tap at or past full scale refuses the file
// File (CAB1): "CAB1", u16 taps (512), u16 rate (44100), u32 CRC-32 of the source file, u32 0, then 512 int16 taps (LE).
// Copyright (C) 2026 Hundekraft. GPL-3.0-or-later.
import {cabPath, CAB_NAME, CAB_BYTES, CAB_MAX_FILES} from './op1push.js?v=3.4-shortcuts-20261230';

export const CAB_TAPS = 512, CAB_RATE = 44100, MAX_SECONDS = 5, RATES = [44100, 48000, 88200, 96000];
const NFFT_GAIN = 16384;
export class Refused extends Error {}
const no = why => { throw new Refused(why); };

// ---- step 1: the WAV ----
export function readWav(bytes, all = false) {                                       // all: also `chs`, every channel (x is channel 0)
  const d = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), v = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const tag4 = o => String.fromCharCode(d[o], d[o + 1], d[o + 2], d[o + 3]);
  if (d.length < 12 || tag4(0) !== 'RIFF' || tag4(8) !== 'WAVE') no('not a WAV file (RIFF WAVE)');
  let pos = 12, fmt = null, data = null;
  while (pos + 8 <= d.length) {
    const id = tag4(pos), size = v.getUint32(pos + 4, true), end = Math.min(pos + 8 + size, d.length);
    if (id === 'fmt ' && end - pos - 8 >= 16) {
      fmt = {tag: v.getUint16(pos + 8, true), ch: v.getUint16(pos + 10, true), rate: v.getUint32(pos + 12, true), bits: v.getUint16(pos + 22, true)};
      if (fmt.tag === 0xFFFE && end - pos - 8 >= 26) fmt.tag = v.getUint16(pos + 8 + 24, true);   // WAVE_FORMAT_EXTENSIBLE: the sub-format
    } else if (id === 'data') data = [pos + 8, end];
    pos += 8 + size + (size & 1);
  }
  if (!fmt || !data) no('no fmt or data chunk');
  const {tag, ch, rate, bits} = fmt;
  if (!ch) no('no channels in the file');
  const [a, b] = data;
  let bytesPer, at;                                                                 // the sample size, and item k (a frame's channel) as a number
  if (tag === 1 && bits === 16) { bytesPer = 2; at = k => v.getInt16(a + 2 * k, true) / 32768; }
  else if (tag === 1 && bits === 24) { bytesPer = 3; at = k => { const o = a + 3 * k; return (((d[o] | d[o + 1] << 8 | d[o + 2] << 16) << 8) >> 8) / 8388608; }; }
  else if (tag === 3 && bits === 32) { bytesPer = 4; at = k => v.getFloat32(a + 4 * k, true); }
  else no(`${tag === 1 ? `${bits}-bit PCM` : tag === 3 ? `${bits}-bit float` : `format ${tag}`} isn’t read (16 or 24-bit PCM, or 32-bit float)`);
  const n = Math.floor((b - a) / bytesPer), frames = Math.ceil(n / ch);
  const chan = c => { const x = new Float64Array(frames); for (let i = 0; i < frames; i++) if (i * ch + c < n) x[i] = at(i * ch + c); return x; };
  const x = chan(0);
  return all ? {x, rate, chs: Array.from({length: ch}, (_, c) => (c ? chan(c) : x))} : {x, rate};
}

// ---- step 2: scipy.signal.resample_poly(x, up, down), computed directly ----
const gcd = (a, b) => b ? gcd(b, a % b) : a;
function i0(x) { let s = 1, t = 1; for (let k = 1; k < 60; k++) { t *= (x / (2 * k)) ** 2; s += t; if (t < 1e-18 * s) break; } return s; }
export function resample(x, rate) {
  if (rate === CAB_RATE) return x;
  const g = gcd(CAB_RATE, rate), up = CAB_RATE / g, down = rate / g, maxRate = Math.max(up, down), fc = 1 / maxRate, half = 10 * maxRate, N = 2 * half + 1;
  const h = new Float64Array(N), alpha = (N - 1) / 2, ib = i0(5);                   // firwin(N, fc, window=('kaiser', 5.0)), scaled to a DC gain of 1
  let sum = 0;
  for (let n = 0; n < N; n++) {
    const m = n - alpha, a = Math.PI * fc * m, s = a === 0 ? 1 : Math.sin(a) / a, r = (m / alpha);
    h[n] = fc * s * (i0(5 * Math.sqrt(Math.max(0, 1 - r * r))) / ib);
    sum += h[n];
  }
  for (let n = 0; n < N; n++) h[n] = h[n] / sum * up;
  const prePad = down - (half % down), preRemove = Math.floor((half + prePad) / down);
  const nOut = Math.ceil(x.length * up / down), y = new Float64Array(nOut);
  for (let n = 0; n < nOut; n++) {
    const top = (n + preRemove) * down - prePad;                                    // the filter index of input 0's neighbour: top - i * up
    let i = Math.max(0, Math.ceil((top - (N - 1)) / up)), acc = 0;
    for (; i <= Math.min(x.length - 1, Math.floor(top / up)); i++) acc += x[i] * h[top - i * up];
    y[n] = acc;
  }
  return y;
}

// ---- step 3: the FFT and the minimum phase ----
export function fft(re, im, inverse = false) {                                      // in place, radix 2; the inverse is scaled by 1 / n
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (inverse ? 2 : -2) * Math.PI / len, half = len >> 1, wr = new Float64Array(half), wi = new Float64Array(half);
    for (let k = 0; k < half; k++) { wr[k] = Math.cos(ang * k); wi[k] = Math.sin(ang * k); }
    for (let i = 0; i < n; i += len)
      for (let k = 0; k < half; k++) {
        const a = i + k, b = a + half, tr = re[b] * wr[k] - im[b] * wi[k], ti = re[b] * wi[k] + im[b] * wr[k];
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
      }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}
export function minPhase(x, keep = CAB_TAPS) {
  const n = 1 << Math.max(14, Math.ceil(Math.log2(8 * x.length)));
  const re = new Float64Array(n), im = new Float64Array(n);
  re.set(x); fft(re, im);
  const mag = new Float64Array(n);
  let peak = 0;
  for (let i = 0; i < n; i++) { mag[i] = Math.hypot(re[i], im[i]); if (mag[i] > peak) peak = mag[i]; }
  const floor = 1e-6 * peak;
  for (let i = 0; i < n; i++) { re[i] = Math.log(Math.max(mag[i], floor)); im[i] = 0; }
  fft(re, im, true);                                                                // the real cepstrum
  const fr = new Float64Array(n), fi = new Float64Array(n);                         // folded: c0, 2 c1.., c(n/2), 0
  fr[0] = re[0]; for (let i = 1; i < n / 2; i++) fr[i] = 2 * re[i]; fr[n / 2] = re[n / 2];
  fft(fr, fi);
  for (let i = 0; i < n; i++) { const e = Math.exp(fr[i]), a = fi[i]; fr[i] = e * Math.cos(a); fi[i] = e * Math.sin(a); }
  fft(fr, fi, true);
  return fr.slice(0, keep);
}

// ---- step 5: the level ----
export function firLevel(h) {
  const re = new Float64Array(NFFT_GAIN), im = new Float64Array(NFFT_GAIN);
  re.set(h); fft(re, im);
  const mag = k => Math.hypot(re[k], im[k]), df = CAB_RATE / NFFT_GAIN;
  let acc = 0;
  for (let i = 0; i < 64; i++) {                                                    // np.geomspace(150, 4000, 64), np.interp on the rfft bins
    const f = i === 0 ? 150 : i === 63 ? 4000 : 150 * Math.exp(Math.log(4000 / 150) * i / 63), k = Math.min(Math.floor(f / df), NFFT_GAIN / 2 - 1), t = f / df - k;
    const m = mag(k) + (mag(k + 1) - mag(k)) * t;
    acc += m * m;
  }
  return Math.sqrt(acc / 64);
}
const roundEven = v => { const r = Math.round(v); return Math.abs(v % 1) === 0.5 && r % 2 ? r - 1 : r; };   // numpy's round: .5 goes to the even neighbour

// samples at any rate -> {taps: Int16Array(512), peak}; throws Refused
export function cabFromSamples(x0, rate) {
  const x = resample(x0, rate);
  if (!x.some(v => Math.abs(v) > 1e-9)) no('the file is silent');
  const h = minPhase(x);
  const nf = CAB_TAPS / 8;
  for (let i = 0; i < nf; i++) h[CAB_TAPS - nf + i] *= 0.5 + 0.5 * Math.cos(Math.PI * i / nf);
  const lv = firLevel(h);
  if (!(lv > 0) || !isFinite(lv)) no('the response has no level between 150 Hz and 4 kHz');
  let peak = 0;
  for (let i = 0; i < CAB_TAPS; i++) { h[i] /= lv; if (Math.abs(h[i]) > peak) peak = Math.abs(h[i]); }
  if (!(peak < 32767 / 32768)) no(`a tap is at ${peak.toFixed(2)} of full scale after levelling, so it can’t be stored. The file is probably not a cabinet IR`);
  return {taps: Int16Array.from(h, v => roundEven(v * 32768)), peak};
}

// ---- the file ----
export function crc32(d) {
  let c = ~0;
  for (let i = 0; i < d.length; i++) { c ^= d[i]; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1)); }
  return ~c >>> 0;
}
export function cabFile(taps, srcCrc) {
  const f = new Uint8Array(CAB_BYTES), v = new DataView(f.buffer);
  f.set([0x43, 0x41, 0x42, 0x31]);
  v.setUint16(4, CAB_TAPS, true); v.setUint16(6, CAB_RATE, true); v.setUint32(8, srcCrc >>> 0, true);
  for (let i = 0; i < CAB_TAPS; i++) v.setInt16(16 + 2 * i, taps[i], true);
  return f;
}
// the magnitude response in dB at `n` log-spaced points from 40 Hz to 20 kHz (what the page draws)
export function cabCurve(taps, n = 48) {
  const re = new Float64Array(NFFT_GAIN), im = new Float64Array(NFFT_GAIN);
  for (let i = 0; i < taps.length; i++) re[i] = taps[i] / 32768;
  fft(re, im);
  return Array.from({length: n}, (_, i) => {
    const f = 40 * Math.exp(Math.log(20000 / 40) * i / (n - 1)), k = Math.min(Math.round(f * NFFT_GAIN / CAB_RATE), NFFT_GAIN / 2);
    return 20 * Math.log10(Math.hypot(re[k], im[k]) + 1e-9);
  });
}

// what a .wav is as a cab: {file, taps, curve, rate, seconds} when the converter takes it, else {error: why not}
export function cabInfo(bytes) {
  const d = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  try {
    if (!d.length) no('the file is empty');
    const {x, rate} = readWav(d);
    if (!RATES.includes(rate)) no(`${(rate / 1000).toLocaleString('en-US')} kHz isn’t read. Use 44.1, 48, 88.2 or 96 kHz`);
    if (!x.length) no('there is no audio in the file');
    if (x.length > MAX_SECONDS * rate) no(`longer than ${MAX_SECONDS} seconds, which is too long for a cabinet IR`);
    const {taps, peak} = cabFromSamples(x, rate);
    return {file: cabFile(taps, crc32(d)), taps, peak, curve: cabCurve(taps), rate, seconds: x.length / rate};
  } catch (e) {
    if (e instanceof Refused) return {error: e.message};
    throw e;
  }
}

// a name the OP-1 takes: lower case, a-z 0-9 _ -, at most 13 characters
export function cabName(s) {
  const t = String(s ?? '').toLowerCase().replace(/\.(wav|cab)$/, '').replace(/[øœæßþð]/g, c => ({ø: 'o', œ: 'oe', æ: 'ae', ß: 'ss', þ: 'th', ð: 'd'})[c])
    .normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9_-]+/g, '_').replace(/^[_-]+|[_-]+$/g, '').slice(0, CAB_NAME).replace(/[_-]+$/, '');
  return t || 'cab';
}
export const cabFilePath = name => `user/amp/${name}.cab`;

// the names sent from this browser (localStorage; may be unavailable: then nothing is remembered)
const STORE = 'hundekraft-cab-files';
export function loadSent(storage) {
  try { const v = JSON.parse((storage ?? globalThis.localStorage)?.getItem(STORE) || '[]'); return Array.isArray(v) ? v.filter(n => cabPath(cabFilePath(n))) : []; }
  catch { return []; }
}
export function saveSent(names, storage) {
  try { (storage ?? globalThis.localStorage)?.setItem(STORE, JSON.stringify([...new Set(names)].sort())); } catch { /* blocked: not remembered */ }
}
// what a send would leave: the problem with each add (or '' when it can go), and the file count after it
export function planCabs(adds, sent, removing = []) {
  const names = adds.map(a => a.name), keep = sent.filter(n => !removing.includes(n));
  const problems = adds.map((a, i) => a.info.error || (!cabPath(cabFilePath(a.name)) ? 'name not allowed' : names.indexOf(a.name) !== i ? 'same name as another file here' : ''));
  const total = new Set([...keep, ...adds.filter((a, i) => !problems[i]).map(a => a.name)]).size;
  return {problems, total, tooMany: total > CAB_MAX_FILES};
}

// ---- the Amp cabs part of the presets section (presets.js draws it, as it does the scales) ----
// a small response curve for a cab row: 40 Hz to 20 kHz, -30 to +15 dB
export const curveSvg = curve => {
  const w = 72, h = 20, pts = curve.map((db, i) => `${(i * w / (curve.length - 1)).toFixed(1)},${(h - (Math.max(-30, Math.min(15, db)) + 30) / 45 * h).toFixed(1)}`).join(' ');
  return `<svg class="cab-curve" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="Frequency response, 40 Hz to 20 kHz"><polyline points="${pts}" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>`;
};
// the files sent from this browser, their marks, and the send path. `onChange` redraws the section. Files go in at the
// restart, so a send ends with the OP-1 restarting (T1), the same as the scales.
export function initCabFiles({log = () => {}, onChange = () => {}} = {}) {
  const state = {sent: loadSent(), marked: new Set(), available: false};
  return {
    // after the page connected: this OP-1 takes cab files (the HELLO bit)
    connected(inv) { state.available = !!inv?.ampCab; onChange(); return state.available; },
    available: () => state.available,
    sent: () => state.sent,
    marked: () => state.marked,
    mark(name, on) { if (on) state.marked.add(name); else state.marked.delete(name); onChange(); },
    clearMarks() { state.marked.clear(); },
    async fromFile(f) {
      const bytes = new Uint8Array(await f.arrayBuffer());
      return [{kind: 'cab', bytes, info: cabInfo(bytes), name: cabName(f.name)}];
    },
    plan: (adds, removing = []) => planCabs(adds, state.sent, removing),
    // what a send puts in the push: the converted .cab files and the paths to delete (presets.js joins the lanes in one push)
    files: ({adds, dels}) => ({files: adds.map(a => [cabFilePath(a.name), a.info.file]), deletes: dels.map(cabFilePath)}),
    // after the push went through: remember what was sent and removed (only these names)
    commit({adds, dels}) {
      state.sent = [...new Set([...state.sent.filter(n => !dels.includes(n)), ...adds.map(a => a.name)])].sort();
      for (const n of dels) state.marked.delete(n);
      saveSent(state.sent);
      onChange();
    },
  };
}
