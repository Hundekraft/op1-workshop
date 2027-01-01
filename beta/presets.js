// Presets on a connected OP-1 (kennel devupd capability 32, docs/sysex-update.md "Presets"): list what's on it, add
// or replace .aif preset files and delete presets, all without a restart. Shown only when the OP-1 reports the
// capability. The same section also takes the DX banks (dx-banks.js: .syx files, sent from this browser, applied at the
// restart). Each update holds at most PRESET_BATCH files, so a bigger send goes as several updates, deletes first.
// FX presets (.json, HELLO byte 5 bit 32) go the same live way: presets/fx/<fx type>/<name>.json; with bit 4 too the LFO
// and sequencer presets: presets/lfo/<lfo type>/, presets/seq-synth/<sequencer>/ and presets/seq-drum/<sequencer>/.
// Copyright (C) 2026 Hundekraft. GPL-3.0-or-later.
import {push, session, presetPath, fxPresetPath, morePresetPath, PRESET_BATCH, PRESET_FOLDER, PRESET_NAME, PRESET_RESULT, DX_NAME, DX_MAX_BANKS, SCL_NAME, SCL_MAX_FILES, CAB_NAME, CAB_MAX_FILES} from './op1push.js?v=3.4-shortcuts-20261230';
import {bankName} from './dx-banks.js?v=3.4-b34-20270101';
import {sclName} from './scl-files.js?v=3.4-b34-20270101';
import {cabName, curveSvg} from './cab-files.js?v=3.4-b34-20270101';
import {padSelect, isHitsKey, hitsName} from './hits-files.js?v=3.4-b34-20270101';
import {keepFocus, returnFocus} from './focus.js?v=3.4-ux-20261230';
import {virusRows, refusedText} from './virus-banks.js?v=3.4-b34-20270101';

// a name the OP-1 accepts over USB: lower case, a-z 0-9 space _ -, no space at the ends, at most `max` characters
export function usbName(s, max = PRESET_NAME) {
  const t = String(s ?? '').toLowerCase().replace(/[øœæßþð]/g, c => ({ø: 'o', œ: 'oe', æ: 'ae', ß: 'ss', þ: 'th', ð: 'd'})[c])
    .normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9 _-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max).trim();
  return t || 'untitled';
}
export const usbFolder = s => { const f = usbName(s, PRESET_FOLDER); return f === 'user' ? 'user presets' : f; };
const JSON_KINDS = new Set(['fx', 'lfo', 'seq-synth', 'seq-drum']);
export const isJsonKind = k => JSON_KINDS.has(k);
export const devicePath = p => `presets/${p.kind}/${p.folder}/${p.name}.${isJsonKind(p.kind) ? 'json' : 'aif'}`;
// how a .json preset's kind is named on the page
export const jsonKindLabel = k => ({fx: 'FX', lfo: 'LFO', 'seq-synth': 'synth sequencer', 'seq-drum': 'drum sequencer'})[k] || k;
const key = p => `${p.kind}/${p.folder}/${p.name}`;
const DRUM_TYPES = new Set(['drum', 'dbox']);

// an FX preset file: {"kind":"fx","type":"<fx type>","name":"...","words":[8 ints]} -> {type, name, words}, or null.
// The type is the FX's saved name (stock or plugin), lower case, 1..24 of a-z 0-9 space _ -; the name may be missing
// (the file name is used then); words are 8 integers in -32768..32767 (the OP-1 clamps them to the FX's ranges on load).
export function fxPresetInfo(bytes) {
  const i = presetJsonInfo(bytes);
  return i && i.kind === 'fx' ? {type: i.type, name: i.name, words: i.words} : null;
}
// any .json preset (kennel kn_fxpre.c kn_pk_json): kind fx or lfo with "words" (8 ints; an LFO may add "rec", 64 ints:
// the setting of tilt, twist, flux or matrix), or seq-synth / seq-drum with "pattern" (the sequencer's row text, endless
// "E1;..." or finger "F1;..."). -> {kind, type, name, words, rec} / {kind, type, name, pattern}, or null.
const isWord = v => Number.isInteger(v) && v >= -32768 && v <= 32767;
export const PATTERN_MAX = 6144;
export function presetJsonInfo(bytes) {
  let j;
  try { j = JSON.parse(new TextDecoder().decode(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes))); } catch { return null; }
  if (!j || typeof j !== 'object' || !JSON_KINDS.has(j.kind) || typeof j.type !== 'string') return null;
  if (!/^[a-z0-9 _-]{1,24}$/.test(j.type) || j.type !== j.type.trim()) return null;
  const name = typeof j.name === 'string' ? j.name : '';
  if (j.kind === 'seq-synth' || j.kind === 'seq-drum') {
    const t = j.pattern, c = {endless: 'E', finger: 'F'}[j.type];
    if (!c || typeof t !== 'string' || t.length < 4 || t.length > PATTERN_MAX || !t.startsWith(`${c}1;`) || !/^[0-9A-Fx:.,/;-]+$/.test(t)) return null;
    return {kind: j.kind, type: j.type, name, pattern: t};
  }
  const w = j.words;
  if (!Array.isArray(w) || w.length !== 8 || !w.every(isWord)) return null;
  if (j.kind === 'lfo' && j.rec !== undefined) {
    if (!Array.isArray(j.rec) || j.rec.length !== 64 || !j.rec.every(isWord)) return null;
    return {kind: 'lfo', type: j.type, name, words: w.slice(), rec: j.rec.slice()};
  }
  return {kind: j.kind, type: j.type, name, words: w.slice()};
}
// what goes over USB for one: the same JSON, the name as it is in the list now
export const jsonPresetBytes = p => new TextEncoder().encode(JSON.stringify({kind: p.kind, type: p.folder, name: p.name,
  ...(p.info.pattern !== undefined ? {pattern: p.info.pattern} : {words: p.info.words}), ...(p.info.rec ? {rec: p.info.rec} : {})}));
export const fxPresetBytes = p => jsonPresetBytes({...p, kind: 'fx'});
const fileBytes = p => (isJsonKind(p.kind) ? jsonPresetBytes(p) : p.bytes);

// what an OP-1 preset file says: {type, name} from its APPL "op-1" JSON, or null when it isn't one
export function presetInfo(bytes) {
  const d = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), tag = o => String.fromCharCode(...d.subarray(o, o + 4));
  if (d.length < 12 || tag(0) !== 'FORM' || !['AIFF', 'AIFC'].includes(tag(8))) return null;
  for (let o = 12; o + 8 <= d.length;) {
    const n = (d[o + 4] << 24 | d[o + 5] << 16 | d[o + 6] << 8 | d[o + 7]) >>> 0;
    if (o + 8 + n > d.length) return null;
    if (tag(o) === 'APPL' && n > 4 && tag(o + 8) === 'op-1') {
      try {
        const j = JSON.parse(new TextDecoder().decode(d.subarray(o + 12, o + 8 + n)).replace(/[\0\s]+$/, ''));
        return {type: String(j.type || ''), name: String(j.name || '')};
      } catch { return null; }
    }
    o += 8 + n + (n & 1);
  }
  return null;
}

// why R246's import after disk mode would stop on this .aif (filesync_common.cpp:729, kennel kn_kit_guard.c), or null:
// a chunk past the end (an odd chunk without its pad byte reads the chunk list one byte off), sample data shorter
// than COMM's frame count, or a channel count that doesn't divide R246's 0x4000-sample reads. tools/kit_check.py too.
export function aifProblem(bytes) {
  const d = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), tag = o => String.fromCharCode(...d.subarray(o, o + 4));
  const u32 = o => (d[o] << 24 | d[o + 1] << 16 | d[o + 2] << 8 | d[o + 3]) >>> 0;
  if (d.length < 12 || tag(0) !== 'FORM' || !['AIFF', 'AIFC'].includes(tag(8))) return null;
  let comm = null, ssnd = null, words = true;
  for (let o = 12; o + 8 <= d.length;) {
    const n = u32(o + 4);
    if (o + 8 + n > d.length) return 'the file is damaged';
    if (tag(o) === 'COMM' && n >= 8) comm = {channels: d[o + 8] << 8 | d[o + 9], frames: u32(o + 10), bits: d[o + 14] << 8 | d[o + 15]};
    if (tag(o) === 'APPL' && n > 4 && tag(o + 8) === 'op-1') {         // a kit's pad words: R246's asInt asserts on others
      try {
        const j = JSON.parse(new TextDecoder().decode(d.subarray(o + 12, o + 8 + n)).replace(/[\0\s]+$/, ''));
        if (j.type === 'drum') words = ['start', 'end', 'pitch', 'playmode', 'reverse', 'volume'].every(k => !Array.isArray(j[k]) ||
          j[k].slice(0, 24).every(v => v === null || typeof v === 'boolean' || (typeof v === 'number' && Math.abs(v) < 2 ** 31)));
      } catch { /* presetInfo reports it */ }
    }
    if (tag(o) === 'SSND' && n >= 8) ssnd = n - 8 - u32(o + 8);
    o += 8 + n + (n & 1);
  }
  if (!words) return 'a value in its kit settings is out of range';
  if (!comm || !comm.frames) return null;
  if (ssnd === null) return 'the file is damaged';
  if (!comm.channels || 0x4000 % comm.channels) return `it has ${comm.channels} channels (use mono or stereo)`;
  const need = Math.min(comm.frames, 529200) * comm.channels * Math.ceil((comm.bits || 16) / 8);
  return ssnd < need ? 'its audio is shorter than its header says' : null;
}

// the files of a zip (stored or deflated, as runtime.preset_zip writes them): [{path, bytes}]
export async function readZip(bytes) {
  const d = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), v = new DataView(d.buffer, d.byteOffset, d.byteLength);
  let end = d.length - 22;
  while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw Error('The preset pack is not a zip file');
  const out = [];
  for (let i = 0, o = v.getUint32(end + 16, true), n = v.getUint16(end + 10, true); i < n; i++) {
    if (v.getUint32(o, true) !== 0x02014b50) throw Error('The preset pack is damaged');
    const method = v.getUint16(o + 10, true), packed = v.getUint32(o + 20, true), size = v.getUint32(o + 24, true), nl = v.getUint16(o + 28, true);
    const extra = v.getUint16(o + 30, true), note = v.getUint16(o + 32, true), at = v.getUint32(o + 42, true);
    const path = new TextDecoder().decode(d.subarray(o + 46, o + 46 + nl));
    const start = at + 30 + v.getUint16(at + 26, true) + v.getUint16(at + 28, true), raw = d.subarray(start, start + packed);
    let data;
    if (method === 0) data = raw.slice();
    else if (method === 8) data = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
    else throw Error('The preset pack uses a compression this page can’t read');
    if (data.length !== size) throw Error('The preset pack is damaged');
    out.push({path, bytes: data});
    o += 46 + nl + extra + note;
  }
  return out;
}

// the release's preset pack (synth/<engine>/<name>.aif) as synth presets to send, in the pack's folders (engines)
export async function packPresets(zip) {
  return (await readZip(zip)).filter(f => /^synth\/[^/]+\/[^/]+\.aif$/i.test(f.path)).map(f => {
    const [, folder, file] = f.path.split('/'), info = presetInfo(f.bytes);
    return {bytes: f.bytes, info, kind: 'synth', folder: usbFolder(folder), name: usbName(file.replace(/\.aif$/i, ''))};
  }).filter(p => p.info);
}

// which pack presets go: those not on the OP-1 (same kind, folder and name, compared as USB names: the list shows a
// preset's own name, "linn + tonic", which goes over USB as "linn tonic"), plus the ones there when `replace` is set
export function planPack(pack, device, {replace = false} = {}) {
  const fold = p => `${p.kind}/${usbFolder(p.folder)}/${usbName(p.name)}`;
  const there = new Set(device.map(fold));
  const existing = pack.filter(p => there.has(fold(p)));
  return {send: replace ? pack : pack.filter(p => !existing.includes(p)), existing};
}

// The workshop's own presets go with a synth an update takes off the OP-1, without asking (owner 2026-12-28). plan: planPlugins' result; device:
// the OP-1's preset list; pack: the release's whole preset pack (packPresets); catalog: the release's.
// A preset belongs to a synth by its folder, the synth's saved type name. A folder that any plugin still on the OP-1
// answers to is left alone (an old copy, or a replaced file), and so is a retired port with a replacement. A preset with
// the pack's folder and name counts as ours, whatever was changed in it since: the list has no contents to compare.
// Anything else saved in the folder is the player's and stays. Cut rows and names the update protocol can't carry are left out.
const catalogOf = (path, catalog) => {
  const file = String(path || '').replace(/^(content|plugins)\//, '');
  return !file || file === path ? [] : ['synths', 'effects', 'utilities', 'op1r_plugins'].flatMap(group => (catalog?.[group] || [])
    .filter(f => !f.reserved && [f.file, ...(f.files || [])].includes(file)).map(f => ({f, synth: group === 'synths' || f.kind === 'synth'})));
};
const typeNames = (e, catalog) => [...catalogOf(e.path, catalog).map(({f}) => f.saved || f.id),
  ...[e.name, e.id, e.savedName, e.was?.name, e.was?.id].filter(n => n && !n.includes('/'))].map(usbFolder);
export function removedSynths(plan, catalog) {
  const kept = new Set(plan.entries.flatMap(e => typeNames(e, catalog))), out = new Map();
  for (const r of plan.removed) {
    if (typeof r.retired === 'string') continue;
    const known = catalogOf(r.path, catalog);
    if (known.length ? !known.some(k => k.synth) : r.kind !== 'synth') continue;
    for (const folder of typeNames(r, catalog)) if (!kept.has(folder) && !out.has(folder))
      out.set(folder, known.find(k => k.synth)?.f.name || r.id || r.name);
  }
  return [...out].map(([folder, label]) => ({folder, label}));
}
export function goingPresets(synths, device, pack = []) {
  const ours = new Set(pack.map(p => `${usbFolder(p.folder)}/${usbName(p.name)}`)), going = new Set(synths.map(s => s.folder));
  return [...new Map(device.filter(p => p.kind === 'synth' && !p.cut && going.has(usbFolder(p.folder)) && ours.has(`${usbFolder(p.folder)}/${usbName(p.name)}`)
    && presetPath(devicePath(p))).map(p => [key(p), p])).values()];
}

// split adds and deletes into updates of at most `batch` files: every delete before any add, so room is made first
export function presetBatches(adds, deletes, batch = PRESET_BATCH) {
  const all = [...deletes.map(p => ({del: p})), ...adds.map(p => ({add: p}))], out = [];
  for (let i = 0; i < all.length; i += batch) out.push(all.slice(i, i + batch));
  return out;
}

// one update: send, apply, wait for the OP-1's results. Returns [{entry, code, text}] in the order sent
export async function applyPresets(port, entries, {log = () => {}, progress = () => {}, signal, timeoutMs = 120000} = {}) {
  const files = entries.filter(e => e.add).map(e => [devicePath(e.add), fileBytes(e.add)]);
  const deletes = entries.filter(e => e.del).map(e => devicePath(e.del));
  const {apply} = await push(port, files, {deletes, apply: true, log, progress, signal});
  const s = session(port, {log, signal}), until = Date.now() + timeoutMs;
  let r;
  for (;;) {
    // a preset with a long sample keeps the OP–1 busy for a while, so silence is waited out until the deadline
    try { r = await s.presetResults(); }
    catch (e) { if (e.code !== 'no-reply' || Date.now() > until) throw e; continue; }
    if (r.apply === apply && !r.running) break;
    if (Date.now() > until) throw Error('The OP–1 is still busy with the presets. Check the list again in a moment.');
    await new Promise(ok => setTimeout(ok, 400));
  }
  // the session's order: files first (BEGIN), then the deletes
  const sent = [...entries.filter(e => e.add), ...entries.filter(e => e.del)];
  return sent.map((entry, i) => ({entry, code: r.results[i] ?? 0, text: PRESET_RESULT[r.results[i]] || 'no answer'}));
}

// the counts line: the user's own presets (the list) and the room left. The OP-1's counts (PRESET_LIST what 3)
// include the factory samplers and kits, because the caps count those too, so they are shown only as room left.
export function countsText(c, device) {
  const own = {synth: 0, sampler: 0, drum: 0}, n = x => x.toLocaleString('en-US');
  for (const p of device) if (!isJsonKind(p.kind)) own[p.kind === 'drum' ? 'drum' : p.sampler ? 'sampler' : 'synth']++;
  const room = w => c[w].cap == null ? null : Math.max(0, c[w].cap - c[w].have);
  const left = [['synth', 'synth presets'], ['sampler', 'sampler presets'], ['drum', 'kits']].filter(([w]) => room(w) != null)
    .map(([w, what], i) => `${n(room(w))}${i ? '' : ' more'} ${what}`);
  const fx = device.filter(p => p.kind === 'fx').length, lfo = device.filter(p => p.kind === 'lfo').length;
  const seq = device.filter(p => p.kind === 'seq-synth' || p.kind === 'seq-drum').length;
  const mine = `Your own: ${n(own.synth)} synth, ${n(own.sampler)} sampler, ${n(own.drum)} ${own.drum === 1 ? 'kit' : 'kits'}${fx ? `, ${n(fx)} FX` : ''}` +
    `${lfo ? `, ${n(lfo)} LFO` : ''}${seq ? `, ${n(seq)} sequencer` : ''}.`;
  return left.length ? `${mine} Room for ${left.length > 1 ? left.slice(0, -1).join(', ') + ' and ' + left.at(-1) : left[0]}.` : mine;
}

// "12 presets and 4 kits", "1 preset", "3 kits"
export function sendText(list) {
  const kits = list.filter(p => p.kind === 'drum').length, synth = list.length - kits;
  const parts = [synth && `${synth} ${synth === 1 ? 'preset' : 'presets'}`, kits && `${kits} ${kits === 1 ? 'kit' : 'kits'}`].filter(Boolean);
  return parts.join(' and ');
}

// the select-all box of a group: 'all' when every selectable row is marked, 'some' when part of them are, else 'none'
export function groupState(rows, isMarked) {
  const n = rows.filter(isMarked).length;
  return !rows.length || !n ? 'none' : n === rows.length ? 'all' : 'some';
}

// what one press of Send or Delete does: the live presets first, then ONE push with every DX bank, scale and Amp cab add and
// delete (one restart). A lane the OP-1 can't take is left out and named in `refused`; the rest goes.
// job: {files, dels, banks, scales, cabs: {adds, dels} | null}; dx / scl / cab: the controllers
// (their files() gives a lane's paths)
export function planRun({files = [], dels = [], banks = null, scales = null, cabs = null}, {dx, scl, cab = null, dxOk = true, sclOk = true, cabOk = true}) {
  const refused = [], count = l => (l ? l.adds.length + l.dels.length : 0);
  if (count(banks) && !dxOk) { refused.push('DX banks not sent. DX voice banks need the DX engine on your OP–1.'); banks = null; }
  if (count(scales) && !sclOk) { refused.push('Scales not sent. This OP–1 can’t take scales over USB yet.'); scales = null; }
  if (count(cabs) && !cabOk) { refused.push('Amp cabs not sent. This OP–1 can’t take cabs over USB yet.'); cabs = null; }
  const lanes = [['DX banks', banks, dx], ['scales', scales, scl], [(cabs && cab?.laneName?.(cabs)) || 'Amp cabs', cabs, cab]].filter(([, l]) => count(l)).map(([w, l, c]) => ({w, l, p: c.files(l)}));
  const restart = lanes.length ? {files: lanes.flatMap(x => x.p.files), deletes: lanes.flatMap(x => x.p.deletes), banks: lanes.find(x => x.l === banks)?.l ?? null,
    scales: lanes.find(x => x.l === scales)?.l ?? null, cabs: lanes.find(x => x.l === cabs)?.l ?? null, what: lanes.map(x => x.w).join(' and '), adds: lanes.some(x => x.l.adds.length)} : null;
  return {live: {adds: files, dels}, restart, refused};
}

// the live part in words: "3 added, 1 removed, 2 didn’t go through" (shown after "Presets: ")
// a result line's text: the codes kennel shares by every .json kind (27: no such type here, 28: no room) named per kind
export function jsonResultText(kind, r) {
  if (!isJsonKind(kind) || kind === 'fx' || (r.code !== 27 && r.code !== 28)) return r.text;
  const what = kind === 'lfo' ? 'LFO' : 'sequencer';
  return r.code === 27 ? `this OP–1 doesn’t have that ${what}` : `no room for more ${what} presets`;
}
export function liveText(results) {
  const ok = r => r.code >= 1 && r.code <= 4, n = results.filter(r => r.entry.add && ok(r)).length, d = results.filter(r => r.entry.del && ok(r)).length;
  const bad = results.filter(r => !ok(r)).length;
  return [n && `${n} added`, d && `${d} removed`, bad && `${bad} didn’t go through`].filter(Boolean).join(', ');
}

// a Virus patch file by its first bytes: a Standard MIDI File (any .mid is taken for one here) or a sysex starting F0 00 20 33 01
export const isVirusFile = h => h.length >= 4 && (String.fromCharCode(h[0], h[1], h[2], h[3]) === 'MThd' || (h.length >= 5 && [0xF0, 0x00, 0x20, 0x33, 0x01].every((c, i) => h[i] === c)));

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'})[c]);
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;

// pack: async () => the preset pack for the selection in the plugin list (zip bytes), or null when there is none
// dx: the DX banks controller (dx-banks.js initDxBanks), or null; scl: the Scala files controller (scl-files.js initSclFiles), or null
// cab: the .wav lane's controller (hits-files.js initWavFiles), or null: a .wav becomes an Amp cabinet IR (user/amp/*.cab) or a HITS pad's sample (user/hits/NN_*.wav)
// virus: the Virus patch controller (virus-banks.js initVirus), or null; with the INFEKT synth on the OP-1 the files list also takes Virus patches (.syx, .mid)
// takeSong: file => true when the MIDI songs panel opened it, or null; a .mid without Virus patches goes there
// addPlugins: files => {added: [names], errors: [text]} | null, or null: a .knl, .op1p or .opmod dropped here goes to Your plugins (app.js addOwn), never into a push of this file
export function initPresets({withDevice, openDevice, pack = async () => null, dx = null, scl = null, cab = null, virus = null, addPlugins = null, takeSong = null, log = () => {}}) {
  const state = {device: [], counts: null, adds: [], plugins: [], installed: [], marked: new Set(), results: [], release: null, releaseNote: '', off: new Set(), loadingRelease: 0, open: new Set(), sending: false};
  const status = (text, error = false) => { $('presets-status').textContent = text; $('presets-status').classList.toggle('error', error); };
  const onDevice = p => state.device.some(d => key(d) === key(p));
  const hasDx = () => !!dx?.available();
  const dxMarked = () => (hasDx() ? dx.sent().filter(n => dx.marked().has(n)) : []);
  const hasScl = () => !!scl?.available();
  const hasVirus = () => !!virus?.available();
  const sclMarked = () => (hasScl() ? scl.sent().filter(n => scl.marked().has(n)) : []);
  const hasCab = () => !!cab?.available();
  const cabMarked = () => (hasCab() ? cab.sent().filter(n => cab.marked().has(n)) : []);
  const groupOf = p => `${p.kind === 'drum' ? 'Kits' : p.kind === 'fx' ? 'FX' : p.kind === 'lfo' ? 'LFO' : p.kind === 'seq-synth' ? 'Sequencer (synth)' :
    p.kind === 'seq-drum' ? 'Sequencer (drum)' : 'Synth'} / ${p.folder}`;
  const hasFx = () => !!state.fxPresets;                          // this OP-1 takes FX presets (HELLO byte 5 bit 32)
  const hasMore = () => !!state.morePresets;                      // and LFO and sequencer presets (bit 4 too)
  // the select-all box in a group's header: checked when every row is marked, mixed when some are
  const groupBox = (g, rows, isMarked, off = false, title = g) => {
    const st = groupState(rows, isMarked);
    return `<input type="checkbox" data-group="${esc(g)}" aria-label="Select all in ${esc(title)}"${st === 'all' ? ' checked' : ''}${st === 'some' ? ' data-mixed' : ''}${!rows.length || off ? ' disabled' : ''}>`;
  };
  const aifOk = p => p.info && (p.kind === 'fx' ? hasFx() && fxPresetPath(devicePath(p)) : isJsonKind(p.kind) ? hasMore() && morePresetPath(devicePath(p)) :
    presetPath(devicePath(p)));
  // the engines of the release pack, ticked ones only: [{folder, all, there}] and what a send would do
  const engines = () => {
    const by = new Map();
    for (const p of state.release || []) { if (!by.has(p.folder)) by.set(p.folder, []); by.get(p.folder).push(p); }
    return [...by].map(([folder, all]) => ({folder, all, there: planPack(all, state.device).existing.length, on: !state.off.has(folder)}));
  };
  const releasePlan = () => {
    const picked = engines().filter(e => e.on).flatMap(e => e.all);
    return {picked, ...planPack(picked, state.device, {replace: $('presets-pack-replace').checked})};
  };

  // every list here is drawn again on a change: the keyboard stays where it was
  function render() {
    const list = ['presets-list', 'presets-adds', 'presets-release-list'].map($).find(l => l.contains?.(globalThis.document?.activeElement));
    if (list) keepFocus(list, draw, $('presets-files')); else draw();
  }
  function draw() {
    const c = state.counts, busy = !!state.busy;
    $('presets-counts').textContent = !c ? '' : countsText(c, state.device);
    const groups = new Map();
    for (const p of state.device) {
      const g = groupOf(p);
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(p);
    }
    const banks = hasDx() ? dx.sent() : [];
    const bankGroup = !banks.length ? '' : `<li><details data-g="dx"${state.open.has('dx') ? ' open' : ''}><summary>DX banks <span>${banks.length}</span>${groupBox('dx', banks, n => dx.marked().has(n), busy, 'DX banks')}</summary>` +
      `<p class="presets-note">Sent from this browser. The OP–1 can’t list its banks.</p><ul>${banks.map(n =>
        `<li><label><input type="checkbox" data-dx="${esc(n)}"${dx.marked().has(n) ? ' checked' : ''}${busy ? ' disabled' : ''}> ${esc(n)}</label></li>`).join('')}</ul>` + '</details></li>';
    const scales = hasScl() ? scl.sent() : [];
    const sclGroup = !scales.length ? '' : `<li><details data-g="scl"${state.open.has('scl') ? ' open' : ''}><summary>Scales <span>${scales.length}</span>${groupBox('scl', scales, n => scl.marked().has(n), busy, 'Scales')}</summary>` +
      `<p class="presets-note">Sent from this browser. The OP–1 can’t list its scales.</p><ul>${scales.map(n =>
        `<li><label><input type="checkbox" data-scl="${esc(n)}"${scl.marked().has(n) ? ' checked' : ''}${busy ? ' disabled' : ''}> ${esc(n)}</label></li>`).join('')}</ul>` + '</details></li>';
    const cabs = hasCab() ? cab.sent() : [];
    const cabGroup = !cabs.length ? '' : `<li><details data-g="cab"${state.open.has('cab') ? ' open' : ''}><summary>${cab.title()} <span>${cabs.length}</span>${groupBox('cab', cabs, n => cab.marked().has(n), busy, cab.title())}</summary>` +
      `<p class="presets-note">Sent from this browser. The OP–1 can’t list them.</p><ul>${cabs.map(n =>
        `<li><label><input type="checkbox" data-cab="${esc(n)}"${cab.marked().has(n) ? ' checked' : ''}${busy ? ' disabled' : ''}> ${esc(cab.label(n))}</label></li>`).join('')}</ul>` + '</details></li>';
    const pluginGroup = !state.installed.length ? '' : `<li><details data-g="plugins"${state.open.has('plugins') ? ' open' : ''}><summary>Plugins <span>${state.installed.length}</span></summary>` +
      `<p class="presets-note">Add or remove plugins in <a href="#own">Your plugins</a>.</p><ul>${state.installed.map(r => `<li>${esc(r.name || r.path)}${r.kind ? ` <small>${esc(r.kind)}</small>` : ''}</li>`).join('')}</ul></details></li>`;
    $('presets-list').innerHTML = [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([g, ps]) =>
      `<li><details data-g="${esc(g)}"${state.open.has(g) ? ' open' : ''}><summary>${esc(g)} <span>${ps.length}</span>${groupBox(g, ps.filter(p => !p.cut), p => state.marked.has(key(p)))}</summary><ul>${ps.sort((a, b) => a.name.localeCompare(b.name)).map(p =>
        `<li><label><input type="checkbox" data-key="${esc(key(p))}"${state.marked.has(key(p)) ? ' checked' : ''}${p.cut ? ' disabled' : ''}> ${esc(p.name)}${p.cut ? '…' : ''}</label>${p.sampler ? '<small>sampler</small>' : ''}${p.cut ? '<small>name too long to show; delete it on the OP–1</small>' : ''}</li>`).join('')}</ul></details></li>`).join('') + bankGroup + sclGroup + cabGroup + pluginGroup;
    for (const box of $('presets-list').querySelectorAll?.('input[data-mixed]') ?? []) box.indeterminate = true;   // HTML has no attribute for it
    $('presets-list').hidden = state.sending;                          // no long list while a send runs; the bar shows instead
    $('presets-progress').hidden = !state.sending;
    $('presets-empty').hidden = state.sending || state.device.length > 0 || banks.length > 0 || scales.length > 0 || cabs.length > 0;
    $('presets-incomplete').hidden = !state.incomplete;
    $('presets-refresh').disabled = busy;

    // the release card: one row per engine in the plugin list
    const eng = engines(), plan = releasePlan();
    $('presets-release-open').setAttribute?.('aria-expanded', String(!!state.releaseOpen));
    $('presets-release').hidden = !state.releaseOpen;
    $('presets-release-list').innerHTML = eng.length ? eng.map(e =>
      `<li><label><input type="checkbox" data-engine="${esc(e.folder)}"${e.on ? ' checked' : ''}${busy ? ' disabled' : ''}> ${esc(e.folder)} <span>${e.all.length}</span></label>${e.there ? `<small>${e.there} already there</small>` : ''}</li>`).join('') :
      `<li class="presets-note">${esc(state.releaseNote || 'Choose a release and your plugins above to see their presets.')}</li>`;
    $('presets-pack-send').disabled = busy || (!!state.release && !plan.send.length);
    $('presets-pack-send').textContent = state.release && eng.length ? `Send ${plural(plan.send.length, 'preset')}` : 'Send presets';

    // the outbox: what this OP–1 takes, then the queue
    $('presets-files').accept = '.aif,.aiff' + (hasFx() ? ',.json' : '') + (hasDx() || hasVirus() ? ',.syx' : '') + (hasVirus() || takeSong ? ',.mid,.midi' : '') + (hasScl() ? ',.scl' : '') + (hasCab() ? ',.wav' : '') + (addPlugins ? ',.knl,.op1p,.opmod' : '');
    const kinds = [['Presets and kits', '.aif'], ...(hasFx() ? [[hasMore() ? 'FX, LFO and sequencer presets' : 'FX presets', '.json']] : []), ...(hasDx() ? [['DX banks', '.syx']] : []), ...(hasVirus() ? [['Virus patches', '.syx .mid']] : []), ...(hasScl() ? [['Scales', '.scl']] : []),
      ...(hasCab() ? [[cab.title(), '.wav']] : []), ...(addPlugins ? [['Plugins', '.knl .op1p .opmod']] : [])];
    $('presets-types').innerHTML = kinds.map(([n, ext]) => `<li class="chip">${n} <small>${ext}</small></li>`).join('');
    const dxAdds = state.adds.filter(p => p.kind === 'dx'), dxPlan = hasDx() ? dx.plan(dxAdds) : {problems: [], tooMany: false};
    const sclAdds = state.adds.filter(p => p.kind === 'scl'), sclPlan = hasScl() ? scl.plan(sclAdds) : {problems: [], tooMany: false};
    const cabAdds = state.adds.filter(p => p.kind === 'cab'), cabPlan = hasCab() ? cab.plan(cabAdds) : {problems: [], tooMany: false};
    const NOW = '<span class="when now">at once</span>', LATER = '<span class="when restart">at restart</span>';
    $('presets-adds').innerHTML = state.adds.map((p, i) => {
      let bad, tag, type, when = NOW;
      if (p.kind === 'dx') {
        bad = dxPlan.problems[dxAdds.indexOf(p)];
        tag = `${p.info.voices === 32 ? '32 voices' : '1 voice'}, ${dx.sent().includes(p.name) ? 'replaces' : 'new'}`;
        type = '<span class="chip">DX bank</span>'; when = LATER;
      } else if (p.kind === 'scl') {
        bad = sclPlan.problems[sclAdds.indexOf(p)];
        tag = `${plural(p.info.notes ?? 0, 'note')}, ${scl.sent().includes(p.name) ? 'replaces' : 'new'}`;
        type = '<span class="chip">Scale</span>'; when = LATER;
      } else if (p.kind === 'cab') {
        bad = cabPlan.problems[cabAdds.indexOf(p)];
        tag = p.pad ? `${p.info.error ? '' : `${p.info.cut ? 'cut to 2 s, ' : ''}${p.info.seconds.toFixed(1)} s, `}${cab.sent().some(k => isHitsKey(k) && +k[1] === p.pad) ? 'replaces' : 'new'}` :
          `${p.info.error ? '' : curveSvg(p.info.curve)} ${cab.sent().includes(p.name) ? 'replaces' : 'new'}`;
        type = padSelect(p.pad, {amp: cab.ampAvailable(), hits: cab.hitsAvailable()}); when = LATER;
      } else if (isJsonKind(p.kind)) {
        bad = !(p.kind === 'fx' ? fxPresetPath : morePresetPath)(devicePath(p)) ? 'name not allowed' : '';
        tag = `${onDevice(p) ? 'replaces' : 'new'} for ${esc(p.folder)}`;
        type = `<span class="chip">${jsonKindLabel(p.kind)} preset</span>`;
      } else {
        bad = !p.info ? 'not an OP–1 preset file' : !presetPath(devicePath(p)) ? 'name not allowed' : '';
        tag = `${onDevice(p) ? 'replaces' : 'new'} in ${esc(p.folder)}`;
        type = `<select class="chip" data-f="kind" aria-label="Type">${p.virus ? '<option value="synth" selected>Virus</option>' : `<option value="synth"${p.kind === 'synth' ? ' selected' : ''}>preset</option><option value="drum"${p.kind === 'drum' ? ' selected' : ''}>kit</option>`}</select>`;
      }
      return `<li data-i="${i}" title="${p.kind === 'dx' || p.kind === 'scl' || p.kind === 'cab' ? '' : esc(`${p.folder}/`)}"><input data-f="name" value="${esc(p.name)}" maxlength="${p.kind === 'dx' ? DX_NAME : p.kind === 'scl' ? SCL_NAME : p.kind === 'cab' ? CAB_NAME : PRESET_NAME}" aria-label="Name">${type}` +
        `<span class="where">${bad ? `<em>${esc(bad)}</em>` : tag}</span>${when}<button type="button" data-drop aria-label="Remove ${esc(p.name)} from the list">×</button></li>`;
    }).join('') + state.plugins.map((n, i) => `<li data-p="${i}" class="plugin-row"><span class="pname">${esc(n)}</span><span class="chip">plugin</span><span class="where">Your plugins</span>` +
      `<span class="when restart">with the next update</span><button type="button" data-review class="link-button">Review changes →</button><button type="button" data-hide aria-label="Hide ${esc(n)} here (it stays in Your plugins)">×</button></li>`).join('');
    $('presets-adds-head').hidden = !state.adds.length && !state.plugins.length;
    $('presets-adds-head').textContent = `Files to send (${state.adds.length + state.plugins.length})`;
    const sendable = state.adds.filter(p => p.kind === 'dx' ? !dxPlan.problems[dxAdds.indexOf(p)] : p.kind === 'scl' ? !sclPlan.problems[sclAdds.indexOf(p)] : p.kind === 'cab' ? !cabPlan.problems[cabAdds.indexOf(p)] : aifOk(p));
    const limits = [dxPlan.tooMany ? `That makes ${dxPlan.total} DX banks, and the DX engine reads ${DX_MAX_BANKS}. Remove some first.` : '',
      sclPlan.tooMany ? `That makes ${sclPlan.total} scales, and the OP–1 reads ${SCL_MAX_FILES}. Remove some first.` : '',
      cabPlan.tooMany ? `That makes ${cabPlan.total} Amp cabs, and Amp reads ${CAB_MAX_FILES}. Remove some first.` : ''].filter(Boolean);
    const room = state.counts?.synth?.cap == null ? null : Math.max(0, state.counts.synth.cap - state.counts.synth.have);
    const newVirus = state.adds.filter(p => p.virus && !onDevice(p)).length;
    if (room != null && newVirus > room) limits.push(`That makes ${newVirus} new Virus patches, and the OP–1 has room for ${room} more synth presets. Remove some first.`);
    $('presets-limit').hidden = !limits.length;
    $('presets-limit').textContent = limits.join(' ');
    // the bar: one button for what is queued and what is ticked
    const nDel = state.marked.size + dxMarked().length + sclMarked().length + cabMarked().length, nAdd = sendable.length;
    const restartLane = sendable.some(p => p.kind === 'dx' || p.kind === 'scl' || p.kind === 'cab') || dxMarked().length + sclMarked().length + cabMarked().length > 0;
    $('presets-bar').hidden = !nAdd && !nDel;
    $('presets-bar-text').textContent = !nAdd && !nDel ? '' :
      `${[nAdd && `${nAdd} to send`, nDel && `${nDel} to remove`].filter(Boolean).join(', ')}.${restartLane ? ' One restart at the end: press T1 when it asks.' : ''}${state.plugins.length ? ' Plugins go with the next update.' : ''}`;
    $('presets-send').disabled = busy || (!nAdd && !nDel) || dxPlan.tooMany || sclPlan.tooMany || cabPlan.tooMany || (room != null && newVirus > room);
    $('presets-send').textContent = nAdd && nDel ? 'Send and remove' : nDel ? `Remove ${nDel}` : nAdd ? `Send ${nAdd}` : 'Send';
    $('presets-results').hidden = state.sending;
    $('presets-results').innerHTML = state.results.map(r => {
      const p = r.entry.add || r.entry.del, ok = r.code >= 1 && r.code <= 4;
      return `<li class="${ok ? '' : 'bad'}">${esc(`${p.kind === 'drum' ? 'kit' : isJsonKind(p.kind) ? jsonKindLabel(p.kind) : 'synth'} ${p.folder}/${p.name}`)}<span>${esc(jsonResultText(p.kind, r))}</span></li>`;
    }).join('');
  }

  // the bar of a send or delete: same look as the firmware upload (push-* classes); item = the file being sent
  function bar(label, done, total, item) {
    const percent = Math.min(100, Math.floor(done * 100 / Math.max(1, total)));
    $('presets-prog-label').textContent = label;
    $('presets-prog-fill').style.width = `${percent}%`;
    $('presets-prog-amount').textContent = `${percent}% · ${Math.min(done, total)} of ${total}`;
    $('presets-prog-item').textContent = item || '';
  }

  async function load(port) {
    const s = session(port, {log});
    const h = await s.hello();
    if (!h.presetsLive) { $('presets-device').hidden = true; return false; }
    state.fxPresets = !!h.fxPresets;
    state.morePresets = !!h.morePresets;
    state.device = await s.presets();
    state.incomplete = !!state.device.incomplete;
    state.counts = await s.presetCounts();
    for (const k of [...state.marked]) if (!state.device.some(p => key(p) === k)) state.marked.delete(k);
    $('presets-device').hidden = false;
    render();
    return true;
  }

  // the release pack for the plugin list as it is now: read once, then kept until the selection changes
  async function loadRelease() {
    const token = ++state.loadingRelease;
    let list = null, note = '';
    try {
      const zip = await pack();
      if (zip) list = await packPresets(zip); else note = 'Choose a release and your plugins above to see their presets.';
      if (list && !list.length) note = 'Your build has no presets of its own.';
    } catch (e) { note = e.message || String(e); }
    if (token !== state.loadingRelease) return;
    state.release = list; state.releaseNote = note; render();
  }

  // one send or delete: the presets over the live path (no restart), then ONE push with every DX bank and scale add or
  // delete, ending in one restart. A cancel or error after the presets went in says what went in and what didn't.
  async function run(job) {
    await withDevice(async () => {
      let port, liveNote = '', lastResults = [], restartPending = null;
      state.results = []; state.busy = true; state.sending = true;
      $('presets-progress').hidden = false; $('presets-drop').scrollIntoView?.({block: 'nearest'});   // progress and result stand under the drop box
      try {
        port = await openDevice();
        const hello = await session(port, {log}).hello();
        const {live, restart, refused} = planRun(job, {dx, scl, cab, dxOk: hasDx() && !!hello.dxBanks, sclOk: hasScl() && !!hello.tunerScl, cabOk: hasCab() && !!(hello.ampCab || hello.hitsWav)});
        restartPending = restart;
        const {adds, dels} = live;
        const label = adds.length && dels.length ? 'UPDATING THE OP–1' : adds.length ? 'SENDING TO OP–1' : 'DELETING FROM OP–1';
        bar(label, 0, adds.length + dels.length, '');
        render();
        const batches = presetBatches(adds, dels);
        let before = 0;                                              // items finished in earlier updates
        const name = e => `${(e.add || e.del).folder}/${(e.add || e.del).name}`;
        for (const [i, b] of batches.entries()) {
          status(batches.length > 1 ? `Sending part ${i + 1} of ${batches.length}…` : 'Sending…');
          const sizes = b.map(e => e.add ? fileBytes(e.add).length : 0), sum = sizes.reduce((a, n) => a + n, 0);
          const progress = (done, total) => {                        // bytes of this update -> the file being sent
            const at = total ? done * sum / total : 0;
            let k = 0, acc = 0;
            while (k < b.length - 1 && acc + sizes[k] <= at) acc += sizes[k++];
            bar(label, before + (total ? Math.min(b.length, Math.floor(done * b.length / total)) : 0), adds.length + dels.length, name(b[k]));
          };
          state.results.push(...await applyPresets(port, b, {log, progress}));
          lastResults = state.results;
          before += b.length;
          bar(label, before, adds.length + dels.length, '');
        }
        const added = state.results.filter(r => r.entry.add && (r.code === 1 || r.code === 2)).map(r => r.entry.add);
        state.adds = state.adds.filter(p => !added.includes(p));
        const failed = state.results.filter(r => !(r.code >= 1 && r.code <= 4)).length;
        liveNote = batches.length ? liveText(state.results) : '';
        if (batches.length) await load(port);
        const liveDone = batches.length ? (failed ? `Done, but ${failed} didn’t go through. See why below.` : adds.length && dels.length ? 'Done. The new ones are on the OP–1 and the others are gone.' : adds.length ? 'Done. They’re on the OP–1 now.' : 'Done. They’re gone from the OP–1.') : '';
        if (batches.length) status(liveDone + (refused.length ? ' ' + refused.join(' ') : ''), failed > 0 || refused.length > 0);
        else if (refused.length) status(refused.join(' '), true);
        if (restart) {
          bar('SENDING TO OP–1', 0, restart.files.length || 1, '');
          if (batches.length) status(`Presets: ${liveNote}. Now the ${restart.what}…`);
          else status(`Sending the ${restart.what}…`);
          await push(port, restart.files, {deletes: restart.deletes, log,
            progress: (done, total) => bar('SENDING TO OP–1', total ? Math.floor(done * restart.files.length / total) : 0, restart.files.length || 1, ''),
            confirm: () => status('Press T1 on the OP–1 to restart and finish. T2 cancels.')});
          restartPending = null;
          if (restart.banks) { dx.commit(restart.banks); state.adds = state.adds.filter(p => !restart.banks.adds.includes(p)); }
          if (restart.scales) { scl.commit(restart.scales); state.adds = state.adds.filter(p => !restart.scales.adds.includes(p)); }
          if (restart.cabs) { cab.commit(restart.cabs); state.adds = state.adds.filter(p => !restart.cabs.adds.includes(p)); }
          status((liveNote ? `Presets: ${liveNote}. ` : '') + (restart.adds ? `Sent. The OP–1 is restarting, and the ${restart.what} are there when it’s back.` :
            `Done. The OP–1 is restarting without those ${restart.what}.`) + (refused.length ? ' ' + refused.join(' ') : ''), failed > 0 || refused.length > 0);
        }
      } catch (e) {
        // what went in before the failure, and what didn't
        const went = lastResults.length ? `Presets: ${liveText(lastResults)}.` : '';
        const left = restartPending ? `The ${restartPending.what} weren’t ${restartPending.adds ? 'sent' : 'removed'}.` : '';
        status([e.message || String(e), went, left].filter(Boolean).join(' '), true);
      }
      finally { port?.close(); state.busy = false; state.sending = false; render(); }
    }, true);
  }

  async function addFiles(files) {
    state.results = []; status('');                                 // what an earlier send or drop said
    const songs = [];
    const refused = [], refusedScl = [], refusedCab = [], refusedVirus = [], refusedFx = [], refusedMore = [], virusMsgs = [], badAif = [], plugs = [];
    for (const f of files) {
      if (/\.(knl|op1p|opmod)$/i.test(f.name)) { plugs.push(f); continue; }              // plugins are not part of this push: Your plugins takes them
      if (/\.scl$/i.test(f.name)) {
        if (!hasScl()) { refusedScl.push(f.name); continue; }
        state.adds.push(...await scl.fromFile(f));
        continue;
      }
      if (/\.json$/i.test(f.name)) {                                // an FX, LFO or sequencer preset: its type is the folder on the OP-1
        if (!hasFx()) { refusedFx.push(f.name); continue; }
        const info = presetJsonInfo(new Uint8Array(await f.arrayBuffer()));
        if (!info) { badAif.push(`${f.name}: not ${hasMore() ? 'an FX, LFO or sequencer' : 'an FX'} preset file.`); continue; }
        if (info.kind !== 'fx' && !hasMore()) { refusedMore.push(f.name); continue; }
        state.adds.push({info, kind: info.kind, folder: info.type, name: usbName(info.name || f.name.replace(/\.json$/i, ''))});
        continue;
      }
      if (/\.wav$/i.test(f.name)) {
        if (!hasCab()) { refusedCab.push(f.name); continue; }
        state.adds.push(...await cab.fromFile(f, state.adds));
        continue;
      }
      const isSyx = /\.syx$/i.test(f.name);
      if (isSyx || /\.midi?$/i.test(f.name)) {
        const raw = new Uint8Array(await f.arrayBuffer());
        if (isVirusFile(raw)) {                                          // a Virus patch file: INFEKT's, by what's in it (a .syx may be a DX bank)
          const taken = new Set(state.adds.filter(p => p.kind === 'synth').map(p => `${p.folder}/${p.name}`));
          const v = virusRows(raw, f.name, {usbName, usbFolder}, taken);
          if (!isSyx && takeSong && !v.rows.length && !v.refused.length) { songs.push(f); continue; }   // a normal song
          if (!hasVirus()) { refusedVirus.push(f.name); continue; }
          state.adds.push(...v.rows);
          if (v.refused.length) virusMsgs.push(refusedText(f.name, v.refused));
          else if (!v.rows.length) virusMsgs.push(`${f.name}: no Virus patches in it.`);
          continue;
        }
        if (isSyx) {
          if (!hasDx()) { refused.push(f.name); continue; }
          state.adds.push(...await dx.fromFile(f));
          continue;
        }
      }
      if (!/\.aiff?$/i.test(f.name)) { badAif.push(`${f.name}: not a file the OP–1 takes.`); continue; }
      const bytes = new Uint8Array(await f.arrayBuffer()), info = presetInfo(bytes), bad = aifProblem(bytes);
      if (bad) { badAif.push(`${f.name} not added: ${bad}. The OP–1 would stop on it.`); continue; }
      // the folder is the preset's own engine (its JSON type), as the release pack files them; never "user" (the slots)
      const own = usbFolder(info?.type || 'usb'), folder = own && own !== 'user' ? own : 'usb';
      state.adds.push({bytes, info, kind: info && DRUM_TYPES.has(info.type) ? 'drum' : 'synth', folder,
                       name: usbName(f.name.replace(/\.aiff?$/i, ''))});
    }
    const msgs = [];
    if (plugs.length) {
      const got = addPlugins ? await addPlugins(plugs) : null;
      if (!got) msgs.push(`${plugs.length === 1 ? plugs[0].name : `${plugs.length} plugin files`} not added. Plugins can’t be added right now.`);
      else {
        for (const n of got.added) if (!state.plugins.includes(n)) state.plugins.push(n);
        msgs.push(...got.errors);
      }
    }
    if (refused.length) msgs.push(`${refused.length === 1 ? refused[0] : `${refused.length} .syx files`} not added. DX voice banks need the DX engine on your OP–1.`);
    if (refusedVirus.length) msgs.push(`${refusedVirus.length === 1 ? refusedVirus[0] : `${refusedVirus.length} Virus files`} not added. Virus patches need the INFEKT synth on your OP–1.`);
    msgs.push(...virusMsgs, ...badAif);
    if (refusedMore.length) msgs.push(`${refusedMore.length === 1 ? refusedMore[0] : `${refusedMore.length} .json files`} not added. This OP–1 can’t take LFO or sequencer presets over USB yet.`);
    if (refusedFx.length) msgs.push(`${refusedFx.length === 1 ? refusedFx[0] : `${refusedFx.length} .json files`} not added. This OP–1 can’t take FX presets over USB yet.`);
    if (refusedScl.length) msgs.push(`${refusedScl.length === 1 ? refusedScl[0] : `${refusedScl.length} .scl files`} not added. This OP–1 can’t take scales over USB yet.`);
    if (refusedCab.length) msgs.push(`${refusedCab.length === 1 ? refusedCab[0] : `${refusedCab.length} .wav files`} not added. This OP–1 can’t take Amp cabs or HITS samples over USB yet.`);
    // the first song opens in the MIDI songs panel; the others, or one that would replace a song open there, are named here
    const left = [];
    for (const f of songs) if (!await takeSong(f)) left.push(f.name);
    if (left.length) msgs.push(left.length === 1 ? `${left[0]} is a song. Drop it under` : `${left.join(', ')} are songs. Drop them one at a time under`);
    if (msgs.length) status(msgs.join(' '), true);
    if (left.length) { const a = document.createElement('a'); a.href = '#midi-songs'; a.textContent = 'MIDI songs'; $('presets-status').append(' ', a, '.'); }
    render();
  }
  $('presets-files').addEventListener('change', async e => { await addFiles([...e.target.files]); e.target.value = ''; });
  for (const event of ['dragenter', 'dragover']) $('presets-drop').addEventListener(event, e => { e.preventDefault(); $('presets-drop').classList.toggle('dragover', true); });
  $('presets-drop').addEventListener('dragleave', () => $('presets-drop').classList.toggle('dragover', false));
  $('presets-drop').addEventListener('drop', e => { e.preventDefault(); $('presets-drop').classList.toggle('dragover', false); addFiles([...e.dataTransfer.files]); });
  // while the section shows, a file dropped anywhere on the page goes to the outbox (not on another file box)
  const wanted = e => !$('presets-device').hidden && [...(e.dataTransfer?.types || [])].includes('Files') && !e.target?.closest?.('input[type=file], #own-drop, #presets-drop, #midi-songs, .blink');
  document.addEventListener?.('dragover', e => { if (wanted(e)) { e.preventDefault(); $('presets-drop').classList.toggle('dragover', true); } });
  document.addEventListener?.('dragleave', e => { if (!e.relatedTarget) $('presets-drop').classList.toggle('dragover', false); });
  document.addEventListener?.('drop', e => { if (!wanted(e)) return; e.preventDefault(); $('presets-drop').classList.toggle('dragover', false); addFiles([...e.dataTransfer.files]); });
  $('presets-adds').addEventListener('change', e => {
    const li = e.target.closest('li[data-i]'), p = li && state.adds[+li.dataset.i], f = e.target.dataset.f;
    if (!p || !f) return;
    if (f === 'pad') { cab.setPad(p, +e.target.value); render(); return; }
    p[f] = f === 'kind' ? e.target.value : p.kind === 'cab' && p.pad ? hitsName(e.target.value) : p.kind === 'dx' ? bankName(e.target.value) : p.kind === 'scl' ? sclName(e.target.value) : p.kind === 'cab' ? cabName(e.target.value) : usbName(e.target.value);
    render();
  });
  $('presets-adds').addEventListener('click', e => {
    const li = e.target.closest('li[data-i]');
    if (li && e.target.matches('[data-drop]')) { state.adds.splice(+li.dataset.i, 1); render(); return; }
    const pl = e.target.closest('li[data-p]');
    if (pl && e.target.matches('[data-hide]')) { state.plugins.splice(+pl.dataset.p, 1); render(); }
    else if (pl && e.target.matches('[data-review]')) $('own-send').click();            // the same button as on Your plugins
  });
  // <details> keeps its open state across render(): remembered here (toggle doesn't bubble, so capture)
  $('presets-list').addEventListener('toggle', e => {
    const g = e.target.dataset?.g;
    if (g === undefined) return;
    if (e.target.open) state.open.add(g); else state.open.delete(g);
  }, true);
  $('presets-list').addEventListener('change', e => {
    const k = e.target.dataset.key, n = e.target.dataset.dx, sn = e.target.dataset.scl, cn = e.target.dataset.cab, g = e.target.dataset.group;
    if (g !== undefined) {                                             // select all / clear all in a group (rows that are cut stay out)
      const on = e.target.checked;
      if (g === 'dx' && dx) for (const b of dx.sent()) dx.marked()[on ? 'add' : 'delete'](b);
      else if (g === 'scl' && scl) for (const b of scl.sent()) scl.marked()[on ? 'add' : 'delete'](b);
      else if (g === 'cab' && cab) for (const b of cab.sent()) cab.marked()[on ? 'add' : 'delete'](b);
      else for (const p of state.device) if (groupOf(p) === g && !p.cut) state.marked[on ? 'add' : 'delete'](key(p));
      render(); return;
    }
    if (n !== undefined && dx) { dx.mark(n, e.target.checked); render(); return; }
    if (sn !== undefined && scl) { scl.mark(sn, e.target.checked); render(); return; }
    if (cn !== undefined && cab) { cab.mark(cn, e.target.checked); render(); return; }
    if (!k) return;
    if (e.target.checked) state.marked.add(k); else state.marked.delete(k);
    render();
  });
  $('presets-release-list').addEventListener('change', e => {
    const f = e.target.dataset.engine;
    if (f === undefined) return;
    if (e.target.checked) state.off.delete(f); else state.off.add(f);
    render();
  });
  $('presets-pack-replace').addEventListener('change', render);
  $('presets-release-open').addEventListener('click', () => { state.releaseOpen = !state.releaseOpen; render(); });
  // one press: what is queued goes and what is ticked is removed, in one run (one restart at the end when a DX bank, scale or cab is in it)
  $('presets-send').addEventListener('click', () => {
    const dxAdds = state.adds.filter(p => p.kind === 'dx'), dxPlan = hasDx() ? dx.plan(dxAdds) : {problems: [], tooMany: false};
    const sclAdds = state.adds.filter(p => p.kind === 'scl'), sclPlan = hasScl() ? scl.plan(sclAdds) : {problems: [], tooMany: false};
    const cabAdds = state.adds.filter(p => p.kind === 'cab'), cabPlan = hasCab() ? cab.plan(cabAdds) : {problems: [], tooMany: false};
    const files = state.adds.filter(p => p.kind !== 'dx' && p.kind !== 'scl' && p.kind !== 'cab' && aifOk(p)), banks = dxAdds.filter((p, i) => !dxPlan.problems[i]);
    const scales = sclAdds.filter((p, i) => !sclPlan.problems[i]), cabs = cabAdds.filter((p, i) => !cabPlan.problems[i]);
    const dels = state.device.filter(p => state.marked.has(key(p))), dBanks = dxMarked(), dScales = sclMarked(), dCabs = cabMarked();
    const nDel = dels.length + dBanks.length + dScales.length + dCabs.length;
    if (dxPlan.tooMany || sclPlan.tooMany || cabPlan.tooMany || !(files.length || banks.length || scales.length || cabs.length || nDel)) return;
    if (nDel) {
      const all = [...dels.map(p => p.name), ...dBanks.map(n => `${n} (DX bank)`), ...dScales.map(n => `${n} (scale)`), ...dCabs.map(n => isHitsKey(n) ? cab.label(n) : `${n} (Amp cab)`)];
      const names = all.slice(0, 8).join(', ') + (all.length > 8 ? ` and ${all.length - 8} more` : '');
      const kept = dels.filter(p => !isJsonKind(p.kind)).length;  // (an FX, LFO or sequencer preset is deleted for good: no .deleted copy)
      const keep = !kept ? '' : kept > 16 ? ' The OP–1 keeps a copy of only the 16 most recent deletions, so the rest are gone for good.' :
        ' The OP–1 keeps a copy of the 16 most recent deletions in its .deleted folder.';
      const lanes = [dBanks.length && 'DX banks', dScales.length && 'scales', dCabs.length && cab.laneName({adds: [], dels: dCabs})].filter(Boolean);
      const restart = lanes.length ? ` Removing ${lanes.length > 1 ? `${lanes.slice(0, -1).join(', ')} and ${lanes.at(-1)}` : lanes[0]} restarts the OP–1.` : '';
      const sending = files.length + banks.length + scales.length + cabs.length;
      if (!confirm(`${sending ? `Send ${sending} and remove` : 'Delete'} ${all.length === 1 ? 'this' : `these ${all.length}`} from the OP–1? ${names}.${keep}${restart}`)) return;
      state.marked.clear(); dx?.clearMarks(); scl?.clearMarks(); cab?.clearMarks();
    }
    const lane = (adds, d) => (adds.length || d.length ? {adds, dels: d} : null);
    run({files, dels, banks: lane(banks, dBanks), scales: lane(scales, dScales), cabs: lane(cabs, dCabs)});
  });
  // the release's presets for the engines ticked in the release card, over the same live path
  $('presets-pack-send').addEventListener('click', async () => {
    if (state.busy) return;
    if (!state.release) {
      state.busy = true; render();
      try { status('Getting the presets for your build…'); await loadRelease(); }
      finally { state.busy = false; }
      render();
      if (!state.release) { status(state.releaseNote || 'Choose a release and your plugins first.', true); return; }
      status('');
    }
    const replace = $('presets-pack-replace').checked, {picked, send, existing} = releasePlan();
    const names = existing.slice(0, 8).map(p => `${p.folder}/${p.name}`).join(', ') + (existing.length > 8 ? ` and ${existing.length - 8} more` : '');
    if (!send.length) { status(picked.length ? `All ${picked.length} presets you ticked are on the OP–1 already.` : 'Tick at least one engine first.'); return; }
    const there = !existing.length ? '' : replace ? ` ${existing.length} of them are on the OP–1 already and will be replaced: ${names}.` :
      ` ${existing.length} more are on the OP–1 already and will be skipped: ${names}.`;
    if (!confirm(`Send ${sendText(send)} for the plugins you ticked?${there}`)) { status(''); return; }
    run({files: send});
  });
  $('presets-refresh').addEventListener('click', () => withDevice(async () => {
    let port;
    try { port = await openDevice(); status('Reading the list…'); if (await load(port)) status(''); }
    catch (e) { status(e.message || String(e), true); }
    finally { port?.close(); }
  }, true));

  // after the page connected: show the section when this OP-1 takes presets live
  return {
    connected: async port => {
      try { const shown = await load(port); if (shown) await loadRelease(); return shown; }
      catch (e) { log(`presets: ${e.message}`); return false; }
    },
    // the OP–1's installed plugins (inventory records), for the read-only group in the list
    plugins: records => { state.installed = records || []; if (!$('presets-device').hidden) render(); },
    // delete these presets now, live (after an update that took their synth off). The caller holds the device lock.
    // -> {done, failed}; throws when the OP-1 can't be reached
    remove: async list => {
      const port = await openDevice(), results = [];
      try {
        for (const b of presetBatches([], list)) results.push(...await applyPresets(port, b, {log}));
        await load(port).catch(e => log(`presets: ${e.message}`));
      } finally { port?.close(); }
      const done = results.filter(r => r.code === 3 || r.code === 4).length;      // removed, or already gone
      return {done, failed: list.length - done};
    },
    // the plugin list changed: read the pack again (only while the section is showing)
    releaseChanged: () => { if (!$('presets-device').hidden && !state.busy) return loadRelease(); },
  };
}
