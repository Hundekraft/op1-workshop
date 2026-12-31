// Virus patches for the INFEKT synth, in the Presets section (docs/sysex-update.md "INFEKT Virus patches"): single dumps
// (.syx, one or a bank of up to 128 back to back) and Standard MIDI Files carrying them as sysex events are read here,
// checked, and turned into INFEKT preset .aif files that go over the live preset path like any other .aif.
// The single format is the 256-byte one InfeKt-FM1 reads; virus-layout.js (generated from kennel's infekt_layout.json) says
// which of its bytes the sound keeps. Nothing in this file touches the page: tests run it in node.
// Copyright (C) 2026 Hundekraft. GPL-3.0-or-later (the generated virus-layout.js it imports is GPL-3.0-only, from InfeKt-FM1).
import {ENGINE, LAYOUT_VERSION, NAME_AT, NAME_LEN, DATA_SIZE, LAYOUT_BYTES, TAIL, OLD_FIX} from './virus-layout.js?v=3.4-kitpatch-20261126';
import {PRESET_FOLDER, PRESET_NAME, PRESET_BATCH} from './op1push.js?v=3.4-shortcuts-20261230';

export const SINGLE_LEN = 267;                       // F0 00 20 33 01 dd 10 bb pp <256> cs F7
export const BANK_SIZE = PRESET_BATCH;               // singles in one folder: a bank is 128; more are split into folders of 128

// the InfeKt engine in an inventory record: a synth called infekt (a loadable engine is found by its saved name)
export const hasInfektEngine = r => r?.kind === 'synth' && r?.name === ENGINE;

// ---- reading -------------------------------------------------------------------------------------------------------

// the sysex frames (F0 .. F7) of a Standard MIDI file: {frames, cut}. Throws Error(why) when it isn't a readable SMF.
export function smfFrames(bytes) {
  const b = bytes, n = b.length, frames = [];
  const u32 = i => (b[i] << 24 | b[i + 1] << 16 | b[i + 2] << 8 | b[i + 3]) >>> 0, tag = i => String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3]);
  if (n < 14 || tag(0) !== 'MThd' || u32(4) < 6) throw Error('not a MIDI file');
  let cut = 0, i = 8 + u32(4);
  while (i + 8 <= n) {
    const len = u32(i + 4), end = Math.min(n, i + 8 + len);
    if (tag(i) !== 'MTrk') { i += 8 + len; continue; }
    let j = i + 8, run = 0, cur = null;
    const vl = () => {                               // a variable-length number (at most 4 bytes)
      let v = 0;
      for (let k = 0; k < 4; k++) {
        if (j >= end) throw Error('the MIDI file is cut short');
        const c = b[j++]; v = v * 128 + (c & 0x7F);
        if (!(c & 0x80)) return v;
      }
      throw Error('the MIDI file has a bad event length');
    };
    while (j < end) {
      vl();                                          // delta time
      let st = b[j];
      if (st < 0x80) { if (!run) throw Error('the MIDI file has a bad event'); st = run; } else j++;
      if (st === 0xFF) {                             // meta event: type, length, data (cancels running status)
        run = 0; if (j >= end) throw Error('the MIDI file is cut short'); j++;
        const l = vl(); if (j + l > end) throw Error('the MIDI file is cut short'); j += l;
      } else if (st === 0xF0 || st === 0xF7) {      // sysex: F0 starts a dump, F7 continues it (or is an escape when none is open)
        run = 0;
        const l = vl(); if (j + l > end) throw Error('the MIDI file is cut short');
        const d = b.subarray(j, j + l); j += l;
        if (st === 0xF0) { if (cur) cut++; cur = [0xF0, ...d]; } else if (cur) cur.push(...d); else continue;
        if (cur[cur.length - 1] === 0xF7) { frames.push(Uint8Array.from(cur)); cur = null; }
      } else if (st >= 0xF1) throw Error('the MIDI file has a bad event');
      else { run = st; j += (st >> 4) === 0xC || (st >> 4) === 0xD ? 1 : 2; if (j > end) throw Error('the MIDI file is cut short'); }
    }
    if (cur) cut++;
    i += 8 + len;
  }
  return {frames, cut};
}

// the sysex frames of a raw .syx byte stream: {frames, cut}. Realtime bytes inside are dropped; another status byte ends
// a frame as cut.
export function syxFrames(b) {
  const frames = []; let cur = null, cut = 0;
  for (const c of b) {
    if (c === 0xF0) { if (cur) cut++; cur = [c]; }
    else if (!cur || c >= 0xF8) continue;
    else if (c === 0xF7) { cur.push(c); frames.push(Uint8Array.from(cur)); cur = null; }
    else if (c & 0x80) { cut++; cur = null; }
    else cur.push(c);
  }
  if (cur) cut++;
  return {frames, cut};
}

const sum = f => { let s = 0; for (let i = 5; i < 265; i++) s += f[i]; return s & 0x7F; };
const isVirus = f => f.length > 7 && f[0] === 0xF0 && f[1] === 0x00 && f[2] === 0x20 && f[3] === 0x33 && f[4] === 0x01;

// the name field (single 240..249) as text: printable ASCII, anything else a space, trimmed
export const nameOf = d => String.fromCharCode(...Array.from(d.subarray(NAME_AT, NAME_AT + NAME_LEN), c => (c >= 32 && c < 127 ? c : 32))).trim();

const BANKS = 'ABCDEFGH';
const where = (f, k) => (f.length > 8 ? `${f[7] >= 1 && f[7] <= 8 ? BANKS[f[7] - 1] : '?'}${String(f[8] + 1).padStart(3, '0')}` : `dump ${k + 1}`);

// What a file holds: {singles: [{name, data (256 bytes), bank, program, version}], refused: [{what, why}], skipped}.
// A file that isn't a readable .syx or .mid comes back as one refused row with `what` = the file.
// skipped: {other: frames that aren't Virus singles, multi: multi-dump frames, dup: repeats of a part's sound in a multi dump}.
export function parseVirus(input, file = 'the file') {
  const b = input instanceof Uint8Array ? input : new Uint8Array(input), refused = [], singles = [], skipped = {other: 0, multi: 0, dup: 0};
  const all = why => ({singles: [], refused: [{what: file, why, file: true}], skipped});
  let r;
  if (b.length >= 4 && b[0] === 0x4D && b[1] === 0x54 && b[2] === 0x68 && b[3] === 0x64) { try { r = smfFrames(b); } catch (e) { return all(e.message); } }
  else if (b.includes(0xF0)) r = syxFrames(b);
  else return all(b.length ? 'not a SysEx or MIDI file' : 'the file is empty');
  if (r.cut) refused.push({what: file, file: true, why: `${r.cut === 1 ? 'a dump is' : `${r.cut} dumps are`} cut short`});
  const multi = r.frames.some(f => isVirus(f) && f[6] === 0x11), seen = new Set();
  r.frames.forEach((f, k) => {
    if (!isVirus(f)) { skipped.other++; return; }
    if (f[6] === 0x11) { skipped.multi++; return; }
    if (f[6] !== 0x10) { skipped.other++; return; }
    const w = where(f, k);
    if (f.length !== SINGLE_LEN) {
      refused.push({what: w, why: f.length >= 500 && f.length <= 530 ? 'a 512-byte sound (Virus TI): INFEKT reads only the 256-byte format' : `a single should be ${SINGLE_LEN} bytes, this is ${f.length}`});
      return;
    }
    const d = f.slice(9, 265);
    if (d.some(c => c > 0x7F)) { refused.push({what: w, why: 'the sound data has bytes over 127'}); return; }
    const s = sum(f);
    if (f[265] !== s && f[265] !== ((s + 0x54) & 0x7F)) { refused.push({what: w, why: 'the checksum doesn’t match'}); return; }
    if (multi) {                                     // a multi dump repeats its parts' sounds: each once
      const key = d.join(','); if (seen.has(key)) { skipped.dup++; return; } seen.add(key);
    }
    singles.push({name: nameOf(d), data: d, bank: f[7], program: f[8], version: d[0]});
  });
  return {singles, refused, skipped};
}

// ---- converting ----------------------------------------------------------------------------------------------------

// the single as InfeKt loads it: an old version's missing parameters set to the values that version meant (OLD_FIX)
export function fixedSingle(d) {
  const o = Uint8Array.from(d);
  for (const [v, at, val] of OLD_FIX) if (d[0] <= v) o[at] = val;
  return o;
}

// the sound's engine data (DATA_SIZE bytes): layout version, the kept single bytes, the name, the tail bytes
export function engineData(d) {
  const s = fixedSingle(d), out = new Uint8Array(DATA_SIZE);
  out[0] = LAYOUT_VERSION;
  LAYOUT_BYTES.forEach((at, k) => { out[1 + k] = s[at]; });
  out.set(d.subarray(NAME_AT, NAME_AT + NAME_LEN), 1 + LAYOUT_BYTES.length);
  TAIL.forEach((at, j) => { out[1 + LAYOUT_BYTES.length + NAME_LEN + j] = s[at]; });
  return out;
}

// kennel's "eng_data" p array (kn_lfo_rec.c): [byte count, then the bytes as a little-endian bit stream, 15 bits a value],
// padded with zeros to ED_N = 1 + 137 values (the cache's size; the core's in-place writer wants exactly that many)
export const ED_N = 138;
export function packWords(bytes) {
  const p = new Array(ED_N).fill(0);
  p[0] = bytes.length;
  bytes.forEach((v, i) => {
    const b = 8 * i, w = Math.floor(b / 15), sh = b % 15;
    p[1 + w] = (p[1 + w] | v << sh) & 0x7FFF;
    if (sh > 7) p[2 + w] = v >> (15 - sh);
  });
  return p;
}

// ---- the .aif (OP-1 synth preset: AIFC, 16-bit mono 44.1 kHz, APPL "op-1" + JSON, an empty SSND; tools/op1r_presets.py aifc) ----
const chunk = (id, body) => {
  const o = new Uint8Array(8 + body.length + (body.length & 1));
  o.set([...id].map(c => c.charCodeAt(0)));
  new DataView(o.buffer).setUint32(4, body.length);
  o.set(body, 8);
  return o;
};
const cat = parts => { const o = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let i = 0; for (const p of parts) { o.set(p, i); i += p.length; } return o; };
const ascii = s => Uint8Array.from(s, c => c.charCodeAt(0));
const COMM = Uint8Array.from([0, 1, 0, 0, 0, 0, 0, 16, 0x40, 0x0E, 0xAC, 0x44, 0, 0, 0, 0, 0, 0, ...ascii('sowt'), ...ascii(')Signed integer (little-endian) linear PCM')]);
export const SELECTOR = 0x5300;                      // OP1_ENGINE_MAGIC: a file plugin has no fixed number, kennel finds it by name

// the patch JSON of one INFEKT sound, keys in the order Python's sort_keys writes them. ADSR and FX are inside the factory
// ranges; INFEKT has its own envelope and no FX of its own, so they stay neutral. knobs: the four macros at the centre
// (the single as stored), then the selector, then page 2's three words at 0 (the single's own values).
export function virusMeta(single, name) {
  return {
    adsr: [64, 9000, 32767, 13500, 2048, 5568, 4000, 4000],
    eng_data: {e: ENGINE, p: packWords(engineData(single.data))},
    fx_active: false, fx_params: [8000, 8000, 8000, 8000, 0, 0, 0, 0], fx_type: 'delay',
    knobs: [16384, 16384, 16384, 16384, SELECTOR, 0, 0, 0],
    lfo_active: false, lfo_params: [16000, 0, 0, 16000, 0, 0, 0, 0], lfo_type: 'tremolo',
    name, octave: 0, synth_version: 2, type: ENGINE,
  };
}

export function virusAif(single, name) {
  let js = ascii(JSON.stringify(virusMeta(single, name)) + '\n');
  if (js.length & 1) js = cat([js, ascii(' ')]);
  const body = cat([chunk('FVER', Uint8Array.from([0xA2, 0x80, 0x51, 0x40])), chunk('COMM', COMM), chunk('APPL', cat([ascii('op-1'), js])),
    chunk('SSND', new Uint8Array(8))]);
  const head = new Uint8Array(12);
  head.set(ascii('FORM')); new DataView(head.buffer).setUint32(4, body.length + 4); head.set(ascii('AIFC'), 8);
  return cat([head, body]);
}

// ---- rows for the Presets list ---------------------------------------------------------------------------------------

// A name not yet in `taken` (a Set of "folder/name"), within the 32-character limit: "init", "init 2", "init 3", ...
// The path decides what an add replaces, so two patches with one name must not share a path.
export function uniqueName(folder, name, taken, max = PRESET_NAME) {
  let n = name, k = 1;
  while (taken.has(`${folder}/${n}`)) { k++; const t = ` ${k}`; n = name.slice(0, max - t.length).trim() + t; }
  taken.add(`${folder}/${n}`);
  return n;
}

// The folders a file's patches go to: a bank (2 or more) goes to a folder named like the file, a lone single to "infekt" (with INFEKT's own presets);
// more than a bank's 128 split into <name>-1, <name>-2, ...
// names: {usbName, usbFolder} from presets.js. -> [{folder, singles}]
export function folderPlan(singles, file, {usbFolder}) {
  const base = usbFolder(String(file).replace(/\.(syx|mid|midi)$/i, ''));
  if (singles.length < 2) return singles.length ? [{folder: 'infekt', singles}] : [];
  if (singles.length <= BANK_SIZE) return [{folder: base, singles}];
  const out = [];
  for (let i = 0; i < singles.length; i += BANK_SIZE) {
    const tail = `-${i / BANK_SIZE + 1}`;
    out.push({folder: usbFolder(base.slice(0, PRESET_FOLDER - tail.length) + tail), singles: singles.slice(i, i + BANK_SIZE)});
  }
  return out;
}

// A file as rows for the files list (the same row shape as an .aif the user dropped: {bytes, info, kind, folder, name}),
// plus what was refused. `taken`: the "folder/name" keys already in the list, kept up to date here.
export function virusRows(input, file, names, taken = new Set()) {
  const r = parseVirus(input, file), rows = [];
  for (const {folder, singles} of folderPlan(r.singles, file, names)) {
    for (const s of singles) {
      const name = uniqueName(folder, names.usbName(s.name), taken);
      rows.push({bytes: virusAif(s, name), info: {type: ENGINE, name}, kind: 'synth', folder, name, virus: true});
    }
  }
  return {rows, refused: r.refused, skipped: r.skipped};
}

// the refusals in words, grouped by reason, at most three: "bank.syx: 12 patches not added, the checksum doesn’t match."
export function refusedText(file, refused) {
  const by = new Map(), lines = [];
  for (const x of refused) { if (x.file) lines.push(`${file}: ${x.why}.`); else by.set(x.why, (by.get(x.why) || 0) + 1); }
  for (const [why, n] of by) lines.push(`${file}: ${n === 1 ? '1 patch' : `${n} patches`} not added, ${why}.`);
  return lines.slice(0, 3).join(' ') + (lines.length > 3 ? ` ${lines.length - 3} more problems.` : '');
}

// controller for the page: whether the connected OP-1 has the INFEKT synth
export function initVirus() {
  const state = {available: false};
  return {
    connected(inv) { state.available = !!inv?.records?.some(hasInfektEngine); return state.available; },
    available: () => state.available,
  };
}
