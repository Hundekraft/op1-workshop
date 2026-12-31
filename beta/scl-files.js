// TUNER's Scala scales on a connected OP-1 (kennel devupd HELLO byte 5 bit 1, docs/sysex-update.md): .scl files sent to
// user/tuner/ and removed again. Same lane as the DX banks (dx-banks.js): they go in at the restart (T1 on the OP-1), the
// OP-1 keeps the first 16 and has no list of them, so the page remembers the names it sent from this browser (names only).
// sclInfo() is kennel's kn_tune_scl_parse (synth_sdk/kennel/kn_tune.c) in JS, with the reason when a file is refused.
// Copyright (C) 2026 Hundekraft. GPL-3.0-or-later.
import {push, sclPath, SCL_NAME, SCL_BYTES, SCL_MAX_FILES} from './op1push.js?v=3.4-shortcuts-20261230';

const DEG_MAX = 48;                                                // KN_TUNE_DEG_MAX: notes in one scale
class Refused extends Error {}
const no = why => { throw new Refused(why); };
const isSp = c => c === 0x20 || c === 0x09 || c === 0x0D;

// log2(a / b) in 0.01 cent, as scl_ratio: the integer part from the bit lengths, the fraction by squaring (26 bits)
function ratioCents(a, b) {
  const bits = x => x.toString(2).length;
  const la = bits(a), lb = bits(b);
  const A = BigInt(a) << BigInt(32 - la), B = BigInt(b) << BigInt(32 - lb);
  let e = la - lb, r, m = 1n;
  if (A >= B) r = A - B; else { r = 2n * A - B; e--; }
  for (let i = 0; i < 30; i++) { r <<= 1n; m <<= 1n; if (r >= B) { r -= B; m |= 1n; } }
  let frac = 0n;
  for (let j = 0; j < 26; j++) {
    m = (m * m) >> 30n; frac <<= 1n;
    if (m >> 31n) { m >>= 1n; frac |= 1n; }
  }
  return e * 120000 + Number((frac * 120000n + (1n << 25n)) >> 26n);
}

// one pitch line in 0.01 cent (scl_pitch): cents have a '.', else a ratio a/b or an integer n
function pitch(line) {
  let i = 0;
  while (i < line.length && isSp(line[i])) i++;
  let j = i, dot = 0, slash = 0;
  for (; j < line.length && !isSp(line[j]); j++) { if (line[j] === 0x2E) dot++; else if (line[j] === 0x2F) slash++; }
  const tok = String.fromCharCode(...line.subarray(i, Math.min(j, i + 20)));
  const bad = () => no(line[i] === 0x2D ? `a pitch is negative (${tok})` : `can’t read the pitch “${tok}”`);
  if (j === i || dot > 1 || slash > 1 || (dot && slash)) bad();
  let c;
  if (dot) {
    let ip = 0, fr = 0, nd = 0, k = 0;
    for (; i < j && line[i] !== 0x2E; i++, nd++) {
      if (line[i] < 0x30 || line[i] > 0x39 || (ip = ip * 10 + (line[i] - 0x30)) > 3277) { if (line[i] >= 0x30 && line[i] <= 0x39) no('a pitch is over 3276.7 cents'); bad(); }
    }
    if (i < j) i++;
    for (; i < j; i++, nd++, k++) {
      if (line[i] < 0x30 || line[i] > 0x39) bad();
      if (k < 2) fr = fr * 10 + (line[i] - 0x30); else if (k === 2 && line[i] >= 0x35) fr++;
    }
    if (!nd) bad();
    while (k < 2) { fr *= 10; k++; }
    c = ip * 100 + fr;
  } else {
    const v = [0, 1];
    let w = 0, nd = 0;
    for (; i < j; i++) {
      if (line[i] === 0x2F) { if (!nd) bad(); w = 1; v[1] = 0; nd = 0; continue; }
      if (line[i] < 0x30 || line[i] > 0x39) bad();
      v[w] = v[w] * 10 + (line[i] - 0x30);
      nd++;
      if (v[w] > 0xFFFFFFFF) no('a ratio has a number over 4,294,967,295');
    }
    if (!nd) bad();
    if (!v[0] || !v[1]) no(`a ratio has a zero in it (${tok})`);
    c = ratioCents(v[0], v[1]);
    if (c < 0) no(`a ratio is under 1, which is a negative pitch (${tok})`);
  }
  if (c > 327670) no('a pitch is over 3276.7 cents');
  return c;
}

// what a .scl file is: {notes: 1..48} when TUNER's parser takes it, else {error: why not}. Same rules as kn_tune_scl_parse:
// '!' comment lines, a description line (may be empty), the note count, then exactly that many pitches, one per line
// (text after a pitch is ignored); the last pitch is the period and has to be at least 0.1 cent.
export function sclInfo(bytes) {
  const t = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  try {
    if (t.length < 1) no('the file is empty');
    if (t.length > SCL_BYTES) no(`too big. The limit is ${SCL_BYTES.toLocaleString('en-US')} bytes, and this file is ${t.length.toLocaleString('en-US')}`);
    if (t.includes(0)) no('not a text file');
    let p = 0;
    const next = () => {                                           // the next line without its \r\n, or null at the end
      if (p >= t.length) return null;
      const st = p;
      while (p < t.length && t[p] !== 0x0A) p++;
      let e = p;
      if (p < t.length) p++;
      if (e > st && t[e - 1] === 0x0D) e--;
      return t.subarray(st, e);
    };
    const comment = l => l.length > 0 && l[0] === 0x21;
    const blank = l => l.every(isSp);
    let l;
    do { l = next(); if (!l) no('no description line'); } while (comment(l));
    do { l = next(); if (!l) no('no note count'); } while (comment(l));
    let i = 0, cnt = 0, nd = 0;
    while (i < l.length && isSp(l[i])) i++;
    for (; i < l.length && l[i] >= 0x30 && l[i] <= 0x39; i++, nd++) if ((cnt = cnt * 10 + (l[i] - 0x30)) > DEG_MAX) no(`more than ${DEG_MAX} notes`);
    if (!nd || cnt < 1 || (i < l.length && !isSp(l[i]))) no('the note count isn’t a number from 1 to 48');
    let last = 0;
    for (let k = 1; k <= cnt; k++) {
      do { l = next(); if (!l) no(`only ${k - 1} pitches, but the count says ${cnt}`); } while (comment(l) || blank(l));
      last = pitch(l);
    }
    while ((l = next())) if (!comment(l) && !blank(l)) no(`more pitches than the count says (${cnt})`);
    if (last < 10) no('the last pitch (the period) is under 0.1 cents');
    return {notes: cnt};
  } catch (e) {
    if (e instanceof Refused) return {error: e.message};
    throw e;
  }
}

// a scale name the OP-1 takes: lower case, a-z 0-9 _ -, at most 13 characters (as the DX bank names)
export function sclName(s) {
  const t = String(s ?? '').toLowerCase().replace(/\.scl$/, '').replace(/[øœæßþð]/g, c => ({ø: 'o', œ: 'oe', æ: 'ae', ß: 'ss', þ: 'th', ð: 'd'})[c])
    .normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9_-]+/g, '_').replace(/^[_-]+|[_-]+$/g, '').slice(0, SCL_NAME).replace(/[_-]+$/, '');
  return t || 'scale';
}
export const scalePath = name => `user/tuner/${name}.scl`;

// the names sent from this browser (localStorage; may be unavailable: then nothing is remembered)
const STORE = 'hundekraft-scl-files';
export function loadSent(storage) {
  try { const v = JSON.parse((storage ?? globalThis.localStorage)?.getItem(STORE) || '[]'); return Array.isArray(v) ? v.filter(n => sclPath(scalePath(n))) : []; }
  catch { return []; }
}
export function saveSent(names, storage) {
  try { (storage ?? globalThis.localStorage)?.setItem(STORE, JSON.stringify([...new Set(names)].sort())); } catch { /* blocked: not remembered */ }
}

// what a send would leave: the problem with each add (or '' when it can go), and the file count after it
export function planScales(adds, sent, removing = []) {
  const names = adds.map(a => a.name), keep = sent.filter(n => !removing.includes(n));
  const problems = adds.map((a, i) => a.info.error || (!sclPath(scalePath(a.name)) ? 'name not allowed' :
    names.indexOf(a.name) !== i ? 'same name as another file here' : ''));
  const total = new Set([...keep, ...adds.filter((a, i) => !problems[i]).map(a => a.name)]).size;
  return {problems, total, tooMany: total > SCL_MAX_FILES};
}

// The scale part of the presets section (presets.js draws it): the files sent from this browser, their marks, and the send
// path. `onChange` redraws the section. Files go in at the restart, so a send ends with the OP-1 restarting (T1).
export function initSclFiles({log = () => {}, onChange = () => {}} = {}) {
  const state = {sent: loadSent(), marked: new Set(), available: false};
  return {
    // after the page connected: this OP-1 takes scale files (TUNER is built in, so no engine check)
    connected(inv) { state.available = !!inv?.tunerScl; onChange(); return state.available; },
    available: () => state.available,
    sent: () => state.sent,
    marked: () => state.marked,
    mark(name, on) { if (on) state.marked.add(name); else state.marked.delete(name); onChange(); },
    clearMarks() { state.marked.clear(); },
    async fromFile(f) {
      const bytes = new Uint8Array(await f.arrayBuffer());
      return [{kind: 'scl', bytes, info: sclInfo(bytes), name: sclName(f.name)}];
    },
    plan: (adds, removing = []) => planScales(adds, state.sent, removing),
    // what a send puts in the push: [path, bytes] files and the paths to delete (presets.js joins both lanes in one push)
    files: ({adds, dels}) => ({files: adds.map(a => [scalePath(a.name), a.bytes]), deletes: dels.map(scalePath)}),
    // after the push went through: remember what was sent and removed (only these names)
    commit({adds, dels}) {
      state.sent = [...new Set([...state.sent.filter(n => !dels.includes(n)), ...adds.map(a => a.name)])].sort();
      for (const n of dels) state.marked.delete(n);
      saveSent(state.sent);
      onChange();
    },
    // send and/or remove on an open port on its own. Returns once the OP-1 has been told to restart.
    async send(port, job, status) {
      status('Sending the scales…');
      const {files, deletes} = this.files(job);
      await push(port, files, {deletes, log, confirm: () => status('Press T1 on the OP–1 to restart and finish. T2 cancels.')});
      this.commit(job);
      status(job.adds.length ? 'Sent. The OP–1 is restarting, and the scales are there when it’s back.' : 'Done. The OP–1 is restarting without those scales.');
    },
  };
}
