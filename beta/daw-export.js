// Your tape in a DAW (owner 2026-11-24): reads the OP-1's tape and writes it as an Ableton Live, FL Studio or
// DAWproject project (daw-formats.js has the formats). Two sources, told apart by what is in the chosen folder:
//   - a TAPE TO WAV export on a USB drive (kennel kn_tapewav.h): OP1-TAPE/YYYY-MM-DD_NN/ with TRACK_1.WAV ..
//     SIDE_B.WAV and export.txt (tempo, meter, markers), and with tape MIDI TRACK_n.MID (export.txt's "midi" lines;
//     "stale": the notes may no longer match the audio). The drive's root, OP1-TAPE or one export folder will do;
//     from the first two the newest finished export is taken. A .MID that can't be read is left out (midiErrors).
//   - the OP-1 in disk mode: TAPE/TRACK_1..4.AIF and ALBUM/SIDE_A/B.AIF, R246's AIFC (sowt, 16-bit, 44.1 kHz,
//     docs/firmware/tape.md). Each becomes a WAV in the browser (a 44-byte header in front of a slice of the file:
//     nothing is copied into memory), cut after its last non-zero sample and kept from sample 0, as TAPE TO WAV does.
//     Disk mode has no tempo, so the page asks (120 to start with).
// Output: a folder <name>/ in the folder the user picks, with Audio/*.wav and the project file(s). Everything below
// the UI takes File System Access handles and Blobs, so tools/firmware/qa/daw_export_js_test.mjs runs it on fakes.
import {SOURCES, AUDIO_DIR, parseExportTxt, parseSmf, buildModel, writeAls, writeFlp, writeDawproject} from './daw-formats.js?v=3.4-hub4-20261125';

const CHUNK = 1 << 20;
const bytesOf = async (blob, a, b) => new Uint8Array(await blob.slice(a, b).arrayBuffer());
const str4 = (b, o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
const ci = name => name.toLowerCase();

async function child(dir, name, kind) {                         // a child handle matched without case, or null
  for await (const [n, h] of dir.entries()) if (ci(n) === ci(name) && h.kind === kind) return h;
  return null;
}

// ---- WAV and AIFC ----
// a WAV's PCM: {channels, rate, bits, dataAt, frames}; only 16-bit PCM
export async function wavInfo(blob) {
  const h = await bytesOf(blob, 0, Math.min(blob.size, 4096)), v = new DataView(h.buffer);
  if (h.length < 12 || str4(h, 0) !== 'RIFF' || str4(h, 8) !== 'WAVE') throw Error('is not a WAV file');
  let p = 12, fmt = null;
  while (p + 8 <= h.length) {
    const id = str4(h, p), size = v.getUint32(p + 4, true);
    if (id === 'fmt ') fmt = {format: v.getUint16(p + 8, true), channels: v.getUint16(p + 10, true), rate: v.getUint32(p + 12, true), bits: v.getUint16(p + 22, true)};
    if (id === 'data') {
      if (!fmt || fmt.format !== 1 || fmt.bits !== 16) throw Error('is not 16-bit PCM');
      const dataAt = p + 8, n = Math.min(size, blob.size - dataAt);
      return {...fmt, dataAt, frames: Math.floor(n / (2 * fmt.channels))};
    }
    p += 8 + size + (size & 1);
  }
  throw Error('has no audio data');
}
// 80-bit IEEE extended (AIFF sample rate) -> number
function ext80(b, o) {
  const e = ((b[o] & 0x7F) << 8 | b[o + 1]) - 16383;
  let m = 0;
  for (let i = 0; i < 8; i++) m = m * 256 + b[o + 2 + i];
  return Math.round(m * 2 ** (e - 63));
}
// R246's tape AIFC: {channels, rate, bits, dataAt, frames}; little-endian 16-bit ('sowt') only
export async function aifcInfo(blob) {
  const h = await bytesOf(blob, 0, Math.min(blob.size, 4096)), v = new DataView(h.buffer);
  if (h.length < 12 || str4(h, 0) !== 'FORM' || !['AIFC', 'AIFF'].includes(str4(h, 8))) throw Error('is not an AIFF file');
  let p = 12, comm = null;
  while (p + 8 <= h.length) {
    const id = str4(h, p), size = v.getUint32(p + 4);
    if (id === 'COMM') comm = {channels: v.getUint16(p + 8), frames: v.getUint32(p + 10), bits: v.getUint16(p + 14), rate: ext80(h, p + 16), comp: size >= 22 ? str4(h, p + 26) : 'NONE'};
    if (id === 'SSND') {
      if (!comm || comm.bits !== 16 || comm.comp !== 'sowt') throw Error("isn't in the OP–1's tape format");
      const dataAt = p + 16 + v.getUint32(p + 8);
      return {channels: comm.channels, rate: comm.rate, bits: 16, dataAt, frames: Math.min(comm.frames, Math.floor((blob.size - dataAt) / (2 * comm.channels)))};
    }
    p += 8 + size + (size & 1);
  }
  throw Error('has no audio data');
}
// frames up to and including the last frame with a non-zero byte (0: silent); reads backwards CHUNK at a time
export async function soundFrames(blob, info, {signal} = {}) {
  const bpf = 2 * info.channels;
  let end = info.dataAt + info.frames * bpf;
  while (end > info.dataAt) {
    if (signal?.aborted) throw Object.assign(Error('Stopped.'), {cancelled: true});
    const start = Math.max(info.dataAt, end - CHUNK), b = await bytesOf(blob, start, end);
    for (let i = b.length - 1; i >= 0; i--) if (b[i]) return Math.floor((start + i - info.dataAt) / bpf) + 1;
    end = start;
  }
  return 0;
}
export function wavHeader(frames, channels, rate = 44100) {
  const data = frames * channels * 2, h = new Uint8Array(44), v = new DataView(h.buffer);
  h.set([82, 73, 70, 70], 0); v.setUint32(4, 36 + data, true); h.set([87, 65, 86, 69, 102, 109, 116, 32], 8);
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, channels, true); v.setUint32(24, rate, true);
  v.setUint32(28, rate * channels * 2, true); v.setUint16(32, channels * 2, true); v.setUint16(34, 16, true);
  h.set([100, 97, 116, 97], 36); v.setUint32(40, data, true);
  return h;
}

// ---- finding the tape ----
// -> {kind: 'export' | 'disk', label, name, bpm (null: ask), num, den, markers, audio: {TRACK_1: {blob, frames, channels}}}
export async function readTape(root, {signal, today = new Date(), onStep} = {}) {
  let dir = root;
  if (!await child(dir, 'export.txt', 'file')) {
    const top = ci(root.name || '') === 'op1-tape' ? root : await child(root, 'OP1-TAPE', 'directory');
    if (top) {
      const names = [];
      for await (const [n, h] of top.entries()) if (h.kind === 'directory' && /^\d{4}-\d\d-\d\d_\d\d$/.test(n)) names.push([n, h]);
      names.sort((a, b) => a[0] < b[0] ? 1 : -1);
      dir = null;
      for (const [, h] of names) {
        const f = await child(h, 'export.txt', 'file');
        if (f && parseExportTxt(await (await f.getFile()).text()).complete) { dir = h; break; }
      }
      if (!dir) throw Error('No finished TAPE TO WAV export in this folder.');
    } else {
      const tape = await child(root, 'TAPE', 'directory');
      if (tape) return readDisk(root, tape, {signal, today, onStep});
      throw Error('No tape here. Choose an OP1-TAPE folder on your USB drive, or the OP–1 disk.');
    }
  }
  const ex = parseExportTxt(await (await (await child(dir, 'export.txt', 'file')).getFile()).text());
  if (!ex.complete) throw Error('This export is unfinished. Export the tape again.');
  const audio = {};
  for (const s of SOURCES) {
    const f = ex.files[`${s.key}.WAV`];
    if (!f) continue;
    const h = await child(dir, `${s.key}.WAV`, 'file');
    if (!h) throw Error(`${s.key}.WAV is missing.`);
    const blob = await h.getFile(), info = await wavInfo(blob).catch(e => { throw Error(`${s.key}.WAV ${e.message}.`); });
    if (info.rate !== ex.rate) throw Error(`${s.key}.WAV isn't ${ex.rate} Hz.`);
    audio[s.key] = {blob, frames: info.frames, channels: info.channels};
  }
  const midi = {}, midiErrors = [];
  for (const s of SOURCES) {
    const line = ex.midi[`${s.key}.MID`];
    if (!line || s.album) continue;
    try {
      const h = await child(dir, `${s.key}.MID`, 'file');
      if (!h) throw Error('missing');
      midi[s.key] = {...parseSmf(new Uint8Array(await (await h.getFile()).arrayBuffer())), stale: line.stale};
    } catch { midiErrors.push(s.key); }
  }
  return {kind: 'export', label: dir.name, name: `op1-tape-${dir.name}`, bpm: ex.bpm, num: ex.num, den: ex.den, rate: ex.rate, markers: ex.markers, audio, midi, midiErrors};
}

async function readDisk(root, tape, {signal, today, onStep}) {
  const album = await child(root, 'ALBUM', 'directory'), audio = {};
  for (const s of SOURCES) {
    const h = await child(s.album ? album || tape : tape, `${s.key}.AIF`, 'file');
    if (!h) { if (s.album) continue; throw Error(`TAPE/${s.key}.AIF is missing. Is this the OP–1 disk?`); }
    onStep?.(`Reading ${s.name} from the OP–1…`);
    const file = await h.getFile(), info = await aifcInfo(file).catch(e => { throw Error(`${s.key}.AIF ${e.message}.`); });
    if (info.rate !== 44100) throw Error(`${s.key}.AIF isn't 44,100 Hz.`);
    const frames = await soundFrames(file, info, {signal});
    if (!frames) continue;                                       // silent: no file, as TAPE TO WAV
    const blob = new Blob([wavHeader(frames, info.channels), file.slice(info.dataAt, info.dataAt + frames * 2 * info.channels)], {type: 'audio/wav'});
    audio[s.key] = {blob, frames, channels: info.channels};
  }
  const p = n => String(n).padStart(2, '0'), d = `${today.getFullYear()}-${p(today.getMonth() + 1)}-${p(today.getDate())}`;
  return {kind: 'disk', label: 'OP–1 disk', name: `op1-tape-${d}`, bpm: null, num: 4, den: 4, rate: 44100, markers: [], audio, midi: {}, midiErrors: []};
}

// ---- writing ----
export const FORMATS = {als: 'Ableton Live', flp: 'FL Studio', dawproject: 'DAWproject'};
export function modelOf(tape, {bpm, album = false}) {
  const found = {};
  for (const [k, a] of Object.entries(tape.audio)) found[k] = {frames: a.frames, channels: a.channels};
  return buildModel({name: tape.name, bpm, num: tape.num, den: tape.den, rate: tape.rate, found, markers: tape.markers, album, midi: tape.midi || {}});
}
async function writeFile(dir, name, data) {
  const w = await (await dir.getFileHandle(name, {create: true})).createWritable();
  try { await w.write(data); await w.close(); } catch (e) { try { await w.abort(); } catch { /* closed */ } throw e; }
}
// writes <name>/ (Audio/ when a format needs it, then each project file) into out; returns the file names written
export async function exportProject(out, tape, {formats, bpm, album = false, signal, onStep} = {}) {
  const m = modelOf(tape, {bpm, album}), dir = await out.getDirectoryHandle(m.name, {create: true}), written = [];
  const audio = {}, sizes = {};
  for (const t of m.tracks) if (t.file) { audio[t.file] = tape.audio[t.key].blob; sizes[t.file] = audio[t.file].size; }
  const stop = () => { if (signal?.aborted) throw Object.assign(Error('Stopped.'), {cancelled: true}); };
  if (formats.some(f => f !== 'dawproject')) {
    const ad = await dir.getDirectoryHandle(AUDIO_DIR, {create: true});
    for (const t of m.tracks) if (t.file) {
      stop(); onStep?.(`Copying ${t.name}…`);
      await writeFile(ad, t.file.slice(AUDIO_DIR.length + 1), audio[t.file]); written.push(t.file);
    }
  }
  for (const f of formats) {
    stop(); onStep?.(`Writing the ${FORMATS[f]} project…`);
    const data = f === 'als' ? await writeAls(m, sizes) : f === 'flp' ? writeFlp(m) : await writeDawproject(m, audio, {signal});
    await writeFile(dir, `${m.name}.${f}`, data); written.push(`${m.name}.${f}`);
  }
  return {folder: m.name, written, model: m};
}
const clock = f => { const s = Math.round(f / 44100); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
export function trackRows(tape) {
  return SOURCES.map(s => {
    const n = tape.midi?.[s.key]?.notes.length, a = tape.audio[s.key] ? clock(tape.audio[s.key].frames) : 'silent';
    return {name: s.name, album: !!s.album, text: n ? `${a}, ${n} ${n === 1 ? 'note' : 'notes'}` : a};
  }).filter(r => !r.album || r.text !== 'silent');
}
const names = l => l.length > 1 ? `${l.slice(0, -1).join(', ')} and ${l.at(-1)}` : l[0];
// the "Your tape" notes on MIDI: stale tracks, unreadable files ('' when none)
export function midiNotes(tape) {
  const out = [], name = k => SOURCES.find(s => s.key === k).name;
  const stale = Object.entries(tape.midi || {}).filter(([, v]) => v.stale).map(([k]) => name(k));
  if (stale.length === 1) out.push(`The MIDI on ${stale[0]} may not match its audio. A bounce, a paste or disk mode changed that track after you played it.`);
  else if (stale.length) out.push(`The MIDI on ${names(stale)} may not match their audio. A bounce, a paste or disk mode changed those tracks after you played them.`);
  for (const k of tape.midiErrors || []) out.push(`Couldn't read ${k}.MID, so ${name(k)} goes without MIDI.`);
  return out.join(' ');
}

// ---- the card ----
export function initDawExport(doc = document, win = window) {
  const $ = id => doc.getElementById(id), card = $('tape-card');
  if (!card) return;
  if (typeof win.showDirectoryPicker !== 'function') { $('tape-pick').hidden = true; $('tape-unsupported').hidden = false; return; }
  const status = $('tape-status'), found = $('tape-found'), bpmIn = $('tape-bpm'), albumRow = $('tape-album-row');
  const buttons = [...card.querySelectorAll('[data-format]')];
  let tape = null, busy = false;
  const say = (t, error = false) => { status.textContent = t; status.classList.toggle('error', error); status.hidden = !t; };
  const lock = on => { busy = on; $('tape-pick').disabled = on; for (const b of buttons) b.disabled = on; };
  $('tape-pick').onclick = async () => {
    if (busy) return;
    lock(true);
    try {
      say('Choose the tape folder…');
      const root = await win.showDirectoryPicker({id: 'op1-tape', mode: 'read'});
      say('Reading the tape…');
      tape = await readTape(root, {onStep: t => say(t)});
      const rows = trackRows(tape);
      $('tape-tracks').replaceChildren(...rows.map(r => {
        const li = doc.createElement('li'); li.append(Object.assign(doc.createElement('span'), {textContent: r.name}), Object.assign(doc.createElement('span'), {textContent: r.text}));
        return li;
      }));
      if (!Object.keys(tape.audio).length) { found.hidden = true; say('This tape is silent. Nothing to export.', true); return; }
      bpmIn.value = tape.bpm ?? 120;
      $('tape-bpm-note').hidden = tape.bpm != null;
      albumRow.hidden = !('SIDE_A' in tape.audio || 'SIDE_B' in tape.audio);
      $('tape-source').textContent = tape.label;
      const mn = midiNotes(tape), note = $('tape-midi-note');
      if (note) { note.textContent = mn; note.hidden = !mn; }
      found.hidden = false; say('');
    } catch (e) {
      say(e?.name === 'AbortError' ? '' : (e?.message || String(e)), e?.name !== 'AbortError');
    } finally { lock(false); }
  };
  for (const b of buttons) b.onclick = async () => {
    if (busy || !tape) return;
    const bpm = Number(bpmIn.value);
    if (!(bpm >= 20 && bpm <= 999)) { say('Set a tempo between 20 and 999 BPM.', true); return; }
    lock(true);
    try {
      say('Choose where to save the project…');
      const out = await win.showDirectoryPicker({id: 'op1-daw', mode: 'readwrite'});
      const formats = b.dataset.format === 'all' ? Object.keys(FORMATS) : [b.dataset.format];
      const r = await exportProject(out, tape, {formats, bpm, album: $('tape-album').checked, onStep: t => say(t)});
      const names = formats.map(f => FORMATS[f]), list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
      say(`Saved to ${out.name}/${r.folder}: the ${list} ${names.length > 1 ? 'projects' : 'project'}.`);
    } catch (e) {
      say(e?.name === 'AbortError' ? 'Nothing was saved.' : (e?.message || String(e)), e?.name !== 'AbortError');
    } finally { lock(false); }
  };
}
