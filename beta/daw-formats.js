// DAW project files for an OP-1 tape (owner 2026-11-24): Ableton Live (.als), FL Studio (.flp) and DAWproject
// (.dawproject) from one model. Pure: no DOM, no File System Access, so tools/firmware/qa/daw_export_js_test.mjs runs
// every writer in Node. daw-export.js reads the tape and builds the model; ARCHITECTURE.md "DAW export" has the formats.
//
// The model:
//   {name, bpm, num: 4, den: 4, rate: 44100,
//    tracks: [{name: 'TRACK 1', file: 'Audio/TRACK_1.wav' | null, frames, channels, muted: false}],
//    markers: [{frame, name}]}
// file is the WAV's path relative to the project file (forward slashes); a track without a file (silent on the tape)
// is still a track, with no clip. Every clip starts at bar 1 (frame 0) and runs unwarped at its own length.

import {crc32} from './op1push.js';
import * as ALS from './daw-als-template.js?v=3.4-hub4-20261125';

export const AUDIO_DIR = 'Audio';
const enc = new TextEncoder();
const secs = (t, m) => t.frames / m.rate;
const beats = (frames, m) => frames / m.rate * m.bpm / 60;

// ---------------------------------------------------------------------------------------------------------------
// FL Studio (.flp). Undocumented binary; layout from PyFLP (github.com/Meowrium/PyFLP, which reads FL 20..2026) and
// FL's own saves. "FLhd" (6: format 0, channels, PPQ), then "FLdt" with events: id < 64 one byte, < 128 two, < 192
// four, else a varint length and data. Text is UTF-16LE with a NUL. We write an FL 20.7 file (32-byte playlist
// items); FL 2026 opens and upgrades it. One audio-clip channel (type 4) per WAV, its sample path relative to the
// project, one playlist item per clip on its track from tick 0, the length in ticks at the tempo, offsets -1 (the
// whole file: FL plays it unstretched), album tracks switched off, markers as playlist time markers.
export const FLP_PPQ = 96, FLP_VERSION = '20.7.2.1852', FLP_BUILD = 1852;
class Events {
  constructor() { this.parts = []; this.size = 0; }
  raw(b) { this.parts.push(b); this.size += b.length; }
  byte(id, v) { this.raw(Uint8Array.of(id, v & 255)); }
  word(id, v) { this.raw(Uint8Array.of(id, v & 255, v >> 8 & 255)); }
  dword(id, v) { const b = new Uint8Array(5); b[0] = id; new DataView(b.buffer).setUint32(1, v >>> 0, true); this.raw(b); }
  data(id, bytes) {
    const len = [];
    let n = bytes.length;
    do { let c = n & 0x7F; n >>>= 7; if (n) c |= 0x80; len.push(c); } while (n);
    this.raw(Uint8Array.of(id, ...len)); this.raw(bytes);
  }
  text(id, s) {
    const b = new Uint8Array((s.length + 1) * 2), v = new DataView(b.buffer);
    for (let i = 0; i < s.length; i++) v.setUint16(i * 2, s.charCodeAt(i), true);
    this.data(id, b);
  }
  ascii(id, s) { this.data(id, enc.encode(s + '\0')); }
}
const hexBytes = h => Uint8Array.from(h.match(/../g).map(x => parseInt(x, 16)));

export function flpTicks(frames, m) { return Math.round(beats(frames, m) * FLP_PPQ); }

// Tape MIDI: a sampler channel (type 0, no sample: pick an instrument in FL) and a pattern per MIDI track, its notes at
// PPQ 96 on that channel (drums with note colour / MIDI channel 9, FL's "MIDI channel 10"), and a pattern item on the
// MIDI track's own playlist track from 0, as long as its clip.
export function flpNotes(t, chan, m) {
  const b = new Uint8Array(t.notes.length * 24), v = new DataView(b.buffer);
  t.notes.forEach((n, k) => {
    const o = k * 24, at = Math.round(n.beat * FLP_PPQ);
    v.setUint32(o, at, true); v.setUint16(o + 4, 0x4000, true); v.setUint16(o + 6, chan, true);
    v.setUint32(o + 8, Math.max(1, Math.round((n.beat + n.beats) * FLP_PPQ) - at), true);
    v.setUint16(o + 12, n.key, true); v.setUint16(o + 14, 0, true);
    b.set([120, 0, 64, n.ch === 9 ? 9 : 0, 64, n.vel, 128, 128], o + 16);   // fine pitch, -, release, colour, pan, velocity, mod x/y
  });
  return b;
}

export function writeFlp(m) {
  const e = new Events(), withFile = m.tracks.filter(t => t.file), midi = m.tracks.filter(t => t.kind === 'midi');
  e.ascii(199, FLP_VERSION);                                     // FLVersion: first, sets the text type (UTF-16 from 11.5)
  e.dword(159, FLP_BUILD);                                       // FLBuild
  e.byte(37, 1);
  e.dword(156, Math.round(m.bpm * 1000));                        // Tempo, BPM x 1000
  e.word(67, 1);                                                 // current pattern
  e.byte(9, 1);                                                  // loop active
  e.byte(17, m.num); e.byte(18, m.den);                          // time signature
  e.byte(23, 0);                                                 // pan law
  e.byte(10, 0);                                                 // show info
  e.text(194, m.name);                                           // title
  e.text(195, 'OP-1 tape, exported by the hundekraft workshop.');
  withFile.forEach((t, ch) => {                                  // channels 0.. : one audio clip each
    e.word(64, ch);                                              // ChannelID.New
    e.byte(21, 4);                                               // type 4: audio clip
    e.text(203, t.name);                                         // its name in the channel rack
    e.byte(0, 1);                                                // enabled
    e.dword(145, 0);                                             // display group (PyFLP needs it)
    e.dword(143, 2);                                             // sampler flags as FL's audio clips
    e.byte(20, 0);
    e.text(196, t.file.replaceAll('/', '\\'));                   // sample path, relative to the project
  });
  midi.forEach((t, k) => {                                       // channels after the audio clips: one sampler each
    e.word(64, withFile.length + k);
    e.byte(21, 0);
    e.text(203, t.name);
    e.byte(0, 1);
    e.dword(145, 0);
  });
  midi.forEach((t, k) => {                                       // patterns 1..: name, then the notes
    e.word(65, k + 1);                                           // PatternID.New
    e.text(193, t.clip);                                         // PatternID.Name
    e.data(224, flpNotes(t, withFile.length + k, m));            // PatternID.Notes
  });
  e.word(99, 0);                                                 // ArrangementID.New
  e.text(241, 'Arrangement');
  const items = new Uint8Array((withFile.length + midi.length) * 32), iv = new DataView(items.buffer);
  withFile.forEach((t, ch) => {
    const o = ch * 32, track = m.tracks.indexOf(t);
    iv.setUint32(o, 0, true);                                    // position, ticks
    iv.setUint16(o + 4, 20480, true);                            // pattern base
    iv.setUint16(o + 6, ch, true);                               // item index <= base: a channel (audio clip)
    iv.setUint32(o + 8, flpTicks(t.frames, m), true);            // length, ticks
    iv.setUint16(o + 12, 499 - track, true);                     // track, stored reversed
    iv.setUint16(o + 14, 0, true);                               // group
    items.set([120, 0, 64, 0, 64, 100, 128, 128], o + 16);       // as FL writes them
    iv.setFloat32(o + 24, -1, true); iv.setFloat32(o + 28, -1, true);   // offsets: the whole sample
  });
  midi.forEach((t, k) => {
    const o = (withFile.length + k) * 32, track = m.tracks.indexOf(t);
    iv.setUint32(o, 0, true);
    iv.setUint16(o + 4, 20480, true);
    iv.setUint16(o + 6, 20480 + k + 1, true);                    // item index > base: pattern k + 1
    iv.setUint32(o + 8, Math.round(t.length * FLP_PPQ), true);
    iv.setUint16(o + 12, 499 - track, true);
    iv.setUint16(o + 14, 0, true);
    items.set([120, 0, 64, 0, 64, 100, 128, 128], o + 16);
    iv.setFloat32(o + 24, -1, true); iv.setFloat32(o + 28, -1, true);   // -1: FL sizes the clip from the pattern (0..length ran on forever in FL 2026)
  });
  e.data(233, items);                                            // ArrangementID.Playlist
  m.tracks.forEach((t, i) => {                                   // TrackID.Data (FL 20 layout, 66 bytes) and name
    const b = new Uint8Array(66), v = new DataView(b.buffer);
    v.setUint32(0, i + 1, true); v.setUint32(4, 0x565148, true); v.setUint32(8, 0, true);
    b[12] = t.muted ? 0 : 1;                                     // enabled: album sides off
    v.setFloat32(13, 1, true); b[17] = 255;
    v.setUint32(18, 0xFFFFFF, true); v.setUint32(22, 0, true); v.setUint32(26, 0, true); v.setUint32(30, 5, true);
    v.setUint32(34, 0, true); v.setUint32(38, 1, true); b[42] = 0; b[43] = 0;
    b.set(hexBytes('000000000000000000ffffffffffffffff0100000000'), 44);
    e.data(238, b);
    e.text(239, t.name);
  });
  for (const mk of m.markers) {                                  // playlist markers: position in ticks, type 0
    e.dword(148, flpTicks(mk.frame, m));
    e.text(205, mk.name);
  }
  e.word(100, 0);                                                // current arrangement
  const out = new Uint8Array(22 + e.size), v = new DataView(out.buffer);
  out.set(enc.encode('FLhd'), 0); v.setUint32(4, 6, true);
  v.setUint16(8, 0, true); v.setUint16(10, withFile.length + midi.length, true); v.setUint16(12, FLP_PPQ, true);
  out.set(enc.encode('FLdt'), 14); v.setUint32(18, e.size, true);
  let at = 22;
  for (const p of e.parts) { out.set(p, at); at += p.length; }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// The tape: kennel's TAPE TO WAV export.txt (kn_tapewav.h) -> {bpm, num, den, rate, files: {NAME: {frames, channels}},
// markers: [frame], midi: {TRACK_1.MID: {notes, stale}}, complete}. Unknown lines are skipped; a file without its "end" line is an unfinished export.
export function parseExportTxt(text) {
  const out = {version: 0, rate: 44100, bpm: null, num: 4, den: 4, files: {}, markers: [], midi: {}, complete: false};
  for (const line of String(text).split(/\r?\n/)) {
    const w = line.trim().split(/\s+/);
    if (w[0] === 'OP1-TAPE-WAV') out.version = +w[1] || 0;
    else if (w[0] === 'rate' && +w[1] > 0) out.rate = +w[1];
    else if (w[0] === 'tempo' && +w[1] > 0) out.bpm = +w[1];
    else if (w[0] === 'meter' && /^\d+\/\d+$/.test(w[1] || '')) [out.num, out.den] = w[1].split('/').map(Number);
    else if (w[0] === 'f' && w.length >= 4) out.files[w[1].toUpperCase()] = {frames: +w[2], channels: +w[3]};
    else if (w[0] === 'marker' && /^\d+$/.test(w[1] || '')) out.markers.push(+w[1]);
    else if (w[0] === 'midi' && w[1] && /^\d+$/.test(w[2] || '')) out.midi[w[1].toUpperCase()] = {notes: +w[2], stale: w[3] === 'stale'};
    else if (w[0] === 'end') out.complete = true;
  }
  if (!out.version) throw Error("This folder's export.txt isn't from TAPE TO WAV.");
  out.markers.sort((a, b) => a - b);
  return out;
}

// The six sources and their project tracks. Tracks 1..4 always; the album sides only when asked and present.
export const SOURCES = [
  {key: 'TRACK_1', name: 'TRACK 1'}, {key: 'TRACK_2', name: 'TRACK 2'}, {key: 'TRACK_3', name: 'TRACK 3'},
  {key: 'TRACK_4', name: 'TRACK 4'}, {key: 'SIDE_A', name: 'SIDE A', album: true}, {key: 'SIDE_B', name: 'SIDE B', album: true}];

// found: {TRACK_1: {frames, channels}, ...} (no entry: silent) -> the model. midi: {TRACK_1: parseSmf(...)} (tape
// MIDI's TRACK_n.MID, kennel docs/tape-midi.md): each becomes a MIDI track right after its audio track, one per kind
// (synth notes; drum notes, MIDI channel 10, on a DRUMS track of their own), one clip from 0 to the end of the audio
// or the last note, whichever is later. Notes go by seconds from the tape's start (the .MID's own tempo), so they stay
// on their audio whatever tempo the project gets; at the file's own tempo they keep its beats exactly (beat, beats).
export function buildModel({name, bpm, num = 4, den = 4, rate = 44100, found, markers = [], album = false, midi = {}}) {
  if (!(bpm >= 20 && bpm <= 999)) throw Error('The tempo must be between 20 and 999 BPM.');
  const tracks = [];
  SOURCES.forEach((s, color) => {
    if (s.album && !(album && found[s.key])) return;
    const f = found[s.key];
    const audio = {kind: 'audio', key: s.key, name: s.name, color, file: f ? `${AUDIO_DIR}/${s.key}.wav` : null, frames: f?.frames || 0, channels: f?.channels || (s.album ? 2 : 1), muted: !!s.album};
    tracks.push(audio);
    const mf = midi[s.key];
    if (!mf || s.album) return;
    const exact = mf.tempos === 1 && Math.round(60e6 / bpm) === mf.tempo;   // the file's own tempo: beats as written
    for (const drums of [false, true]) {
      const notes = mf.notes.filter(n => (n.ch === 9) === drums).map(n => ({...n,
        beat: exact ? n.qn : toBeats(n.time, {bpm}), beats: exact ? n.qnEnd - n.qn : toBeats(n.dur, {bpm})}));
      if (!notes.length) continue;
      const inst = mf.instruments.find(i => /^DRUM/i.test(i.name) === drums);
      const end = Math.max(audio.frames / rate, ...notes.map(n => n.time + n.dur));
      const length = Math.max(toBeats(end, {bpm}), ...notes.map(n => n.beat + n.beats));   // the clip, beats
      tracks.push({kind: 'midi', key: s.key, name: `${s.name} ${drums ? 'DRUMS' : 'MIDI'}`, color, drums, stale: !!mf.stale,
        clip: inst ? inst.name : `${s.name} ${drums ? 'DRUMS' : 'MIDI'}`, notes, seconds: end, length, file: null, frames: 0, channels: 2, muted: false});
    }
  });
  return {name, bpm, num, den, rate, tracks, markers: markers.map((frame, i) => ({frame, name: `M${i + 1}`}))};
}
const toBeats = (sec, m) => sec * m.bpm / 60;

// A Standard MIDI File (type 0 or 1) -> {division, tempo (the first, microseconds a quarter), notes: [{time, dur
// (seconds), qn, qnEnd (quarter notes), key, vel (1..127), ch (0..15)}], instruments: [{time, name}], tempos (count)}.
// Ticks become seconds through the file's tempo map. Running status, sysex and every meta event are read; a note-off with no note-on is skipped.
export function parseSmf(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const tag = o => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
  if (b.length < 14 || tag(0) !== 'MThd') throw Error("isn't a MIDI file");
  const ntrk = v.getUint16(10), division = v.getUint16(12);
  if (division & 0x8000) throw Error('uses SMPTE time');
  const tempos = [], raw = [], insts = [];
  let p = 8 + v.getUint32(4);
  for (let t = 0; t < ntrk && p + 8 <= b.length; t++) {
    if (tag(p) !== 'MTrk') throw Error('is damaged');
    const end = Math.min(b.length, p + 8 + v.getUint32(p + 4));
    let i = p + 8, tick = 0, status = 0;
    const open = new Map();
    const vlq = () => { let x = 0, c; do { c = b[i++]; x = x * 128 + (c & 0x7F); } while (c & 0x80 && i < end); return x; };
    while (i < end) {
      tick += vlq();
      if (b[i] & 0x80) status = b[i++];
      if (status === 0xFF) {
        const type = b[i++], n = vlq(), d = b.subarray(i, i + n); i += n;
        if (type === 0x51 && n === 3) tempos.push([tick, d[0] << 16 | d[1] << 8 | d[2]]);
        else if (type === 0x04) insts.push([tick, new TextDecoder().decode(d)]);
        else if (type === 0x2F) break;
      } else if (status === 0xF0 || status === 0xF7) { i += vlq(); }
      else {
        const kind = status & 0xF0, ch = status & 15, a = b[i], c = kind === 0xC0 || kind === 0xD0 ? 0 : b[i + 1];
        i += kind === 0xC0 || kind === 0xD0 ? 1 : 2;
        const k = ch << 7 | a;
        if (kind === 0x90 && c) { if (!open.has(k)) open.set(k, []); open.get(k).push([tick, c]); }
        else if (kind === 0x80 || kind === 0x90) {
          const on = open.get(k)?.shift();
          if (on) raw.push({on: on[0], off: tick, key: a, vel: on[1], ch});
        }
      }
    }
    p = end;
  }
  tempos.sort((x, y) => x[0] - y[0]);
  if (!tempos.length || tempos[0][0] > 0) tempos.unshift([0, 500000]);
  const sec = tick => {                                          // through the tempo map
    let s = 0, at = 0, us = tempos[0][1];
    for (const [tk, t] of tempos) { if (tk >= tick) break; s += (tk - at) * us; at = tk; us = t; }
    return (s + (tick - at) * us) / 1e6 / division;
  };
  const notes = raw.map(n => ({time: sec(n.on), dur: Math.max(0, sec(n.off) - sec(n.on)), qn: n.on / division, qnEnd: n.off / division, key: n.key, vel: n.vel, ch: n.ch}))
    .sort((x, y) => x.time - y.time || x.key - y.key);
  return {division, tempo: tempos[0][1], tempos: tempos.length, notes, instruments: insts.map(([tk, name]) => ({time: sec(tk), name}))};
}

// ---------------------------------------------------------------------------------------------------------------
// Zip for .dawproject: stored entries with the CRC and sizes in each local header (no data descriptors: Java's
// ZipInputStream refuses those on stored entries), built as a Blob from the parts, so the audio Files are never
// copied into memory. Each entry's CRC is read first (CHUNK at a time). 4 GB at most, as the format has no Zip64 here.
const CHUNK = 1 << 20;
const u16 = n => [n & 255, n >> 8 & 255], u32 = n => [n & 255, n >>> 8 & 255, n >>> 16 & 255, n >>> 24 & 255];
async function crcOf(blob, signal) {
  let crc = 0;
  for (let at = 0; at < blob.size; at += CHUNK) {
    if (signal?.aborted) throw Object.assign(Error('Stopped.'), {cancelled: true});
    crc = crc32(new Uint8Array(await blob.slice(at, at + CHUNK).arrayBuffer()), crc);
  }
  return crc;
}
// entries: [{name, data: Blob | Uint8Array | string}]
export async function storedZip(entries, {signal, onEntry} = {}) {
  const parts = [], central = [];
  let at = 0;
  for (const e of entries) {
    const blob = e.data instanceof Blob ? e.data : new Blob([e.data]), nm = enc.encode(e.name), crc = await crcOf(blob, signal);
    const head = Uint8Array.from([...u32(0x04034b50), ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21), ...u32(crc), ...u32(blob.size), ...u32(blob.size), ...u16(nm.length), ...u16(0), ...nm]);
    central.push(Uint8Array.from([...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21), ...u32(crc), ...u32(blob.size), ...u32(blob.size), ...u16(nm.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(at), ...nm]));
    parts.push(head, blob); at += head.length + blob.size;
    if (at > 0xFFFFFFFF) throw Error('The project is bigger than a zip file can hold (4 GB).');
    onEntry?.(e.name);
  }
  const cdSize = central.reduce((s, c) => s + c.length, 0);
  parts.push(...central, Uint8Array.from([...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(entries.length), ...u16(entries.length), ...u32(cdSize), ...u32(at), ...u16(0)]));
  return new Blob(parts, {type: 'application/zip'});
}

// ---------------------------------------------------------------------------------------------------------------
// DAWproject 1.0 (github.com/bitwig/dawproject, Project.xsd): project.xml + metadata.xml + the audio in a zip. The
// arrangement is in beats; each clip holds its Audio directly in seconds (no Warps), as the reference library's
// "raw beats" example: playStart 0, playStop its length, so a DAW plays it at its own speed. Markers in beats.
const esc = s => String(s).replace(/[<>&"']/g, c => ({'<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;'})[c]);
const num = x => Number.isInteger(x) ? `${x}.0` : String(+x.toFixed(9));
export const TRACK_COLORS = ['#3f88f0', '#f0c93f', '#9b9b9b', '#e5533d', '#6b6b6b', '#6b6b6b'];   // OP-1 encoders: blue, yellow, grey, orange

export function dawprojectXml(m, {app = 'hundekraft workshop', version = '3.4'} = {}) {
  let id = 0;
  const nid = () => `id${id++}`, master = 'idMaster', L = [];
  L.push('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', '<Project version="1.0">',
    `  <Application name="${esc(app)}" version="${esc(version)}"/>`, '  <Transport>',
    `    <Tempo max="999.0" min="20.0" unit="bpm" value="${num(m.bpm)}" id="${nid()}" name="Tempo"/>`,
    `    <TimeSignature denominator="${m.den}" numerator="${m.num}" id="${nid()}"/>`, '  </Transport>', '  <Structure>');
  const trackIds = m.tracks.map(t => {
    const tid = nid();
    L.push(`    <Track contentType="${t.kind === 'midi' ? 'notes' : 'audio'}" loaded="true" id="${tid}" name="${esc(t.name)}" color="${TRACK_COLORS[t.color % TRACK_COLORS.length]}">`,
      `      <Channel audioChannels="${t.channels}" destination="${master}" role="regular" solo="false" id="${nid()}">`,
      `        <Mute value="${t.muted}" id="${nid()}" name="Mute"/>`,
      `        <Pan max="1.0" min="0.0" unit="normalized" value="0.5" id="${nid()}" name="Pan"/>`,
      `        <Volume max="2.0" min="0.0" unit="linear" value="1.0" id="${nid()}" name="Volume"/>`,
      '      </Channel>', '    </Track>');
    return tid;
  });
  L.push(`    <Track contentType="audio notes" loaded="true" id="${nid()}" name="Master">`,
    `      <Channel audioChannels="2" role="master" solo="false" id="${master}">`,
    `        <Mute value="false" id="${nid()}" name="Mute"/>`,
    `        <Pan max="1.0" min="0.0" unit="normalized" value="0.5" id="${nid()}" name="Pan"/>`,
    `        <Volume max="2.0" min="0.0" unit="linear" value="1.0" id="${nid()}" name="Volume"/>`,
    '      </Channel>', '    </Track>', '  </Structure>',
    `  <Arrangement id="${nid()}">`, `    <Lanes timeUnit="beats" id="${nid()}">`);
  m.tracks.forEach((t, i) => {
    if (t.kind === 'midi') {                                     // one clip of notes in beats; channel 9 = MIDI channel 10
      const b = t.length;
      L.push(`      <Lanes track="${trackIds[i]}" id="${nid()}">`, `        <Clips id="${nid()}">`,
        `          <Clip time="0.0" duration="${num(b)}" contentTimeUnit="beats" playStart="0.0" playStop="${num(b)}" name="${esc(t.clip)}">`,
        `            <Notes id="${nid()}">`);
      for (const n of t.notes) L.push(`              <Note time="${num(n.beat)}" duration="${num(n.beats)}" channel="${n.ch}" key="${n.key}" vel="${num(n.vel / 127)}" rel="${num(64 / 127)}"/>`);
      L.push('            </Notes>', '          </Clip>', '        </Clips>', '      </Lanes>');
      return;
    }
    if (!t.file) { L.push(`      <Lanes track="${trackIds[i]}" id="${nid()}"/>`); return; }
    const s = secs(t, m);
    L.push(`      <Lanes track="${trackIds[i]}" id="${nid()}">`, `        <Clips id="${nid()}">`,
      `          <Clip time="0.0" duration="${num(beats(t.frames, m))}" contentTimeUnit="seconds" playStart="0.0" playStop="${num(s)}" name="${esc(t.name)}">`,
      `            <Audio channels="${t.channels}" duration="${num(s)}" sampleRate="${m.rate}" id="${nid()}">`,
      `              <File path="${esc(t.file)}"/>`, '            </Audio>', '          </Clip>', '        </Clips>', '      </Lanes>');
  });
  L.push('    </Lanes>');
  if (m.markers.length) {
    L.push(`    <Markers timeUnit="beats" id="${nid()}">`);
    for (const mk of m.markers) L.push(`      <Marker time="${num(beats(mk.frame, m))}" name="${esc(mk.name)}"/>`);
    L.push('    </Markers>');
  }
  L.push('  </Arrangement>', '  <Scenes/>', '</Project>', '');
  return L.join('\n');
}
export function dawprojectMetadata(m) {
  return ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', '<MetaData>', `  <Title>${esc(m.name)}</Title>`,
    '  <Comment>OP-1 tape, exported by the hundekraft workshop.</Comment>', '</MetaData>', ''].join('\n');
}
// audio: {'Audio/TRACK_1.wav': Blob, ...} -> the .dawproject Blob
export async function writeDawproject(m, audio, opts = {}) {
  const entries = [{name: 'project.xml', data: dawprojectXml(m, opts)}, {name: 'metadata.xml', data: dawprojectMetadata(m)}];
  for (const t of m.tracks) if (t.file) {
    if (!audio[t.file]) throw Error(`${t.file} is missing.`);
    entries.push({name: t.file, data: audio[t.file]});
  }
  return storedZip(entries, opts);
}

// ---------------------------------------------------------------------------------------------------------------
// Ableton Live (.als): gzipped XML in the Live 11.0 schema (daw-als-template.js, from a Live 11.0 save), which Live 11
// opens as is and Live 12 opens and upgrades (Live 12's own sets call the master MainTrack; Live renames it on load).
// One audio track per tape track (the master and pre-hear tracks and eight empty scenes as Live writes them), each
// with one arrangement clip at beat 0, unwarped (IsWarped false: plays at its own speed whatever the tempo). Times in
// the arrangement are beats; an unwarped clip's loop and warp markers are in seconds of the sample, as Live writes
// them. The sample is found by RelativePathType 1 (relative to the .als) with RelativePath "Audio/TRACK_1.wav".
// Every AutomationTarget / ModulationTarget / Pointee Id is unique and NextPointeeId is above them all.
export const ALS_COLORS = [16, 3, 69, 1, 68, 68];                // blue, yellow, grey, orange; the album sides dark grey
const fmt = x => String(+(+x).toFixed(12));
// Live's time signature value for n/d: (n - 1) + 99 * log2(d) (4/4 = 201)
export const alsTimeSig = (n, d) => (n - 1) + 99 * Math.log2(d);

export function alsClip(t, m, fileSize = 0) {
  const s = secs(t, m), b = beats(t.frames, m), sb = 1 / 32 / (m.bpm / 60);   // a 32nd note's seconds: the second warp marker
  return `<AudioClip Id="0" Time="0"><LomId Value="0" /><LomIdView Value="0" /><CurrentStart Value="0" /><CurrentEnd Value="${fmt(b)}" />` +
    `<Loop><LoopStart Value="0" /><LoopEnd Value="${fmt(s)}" /><StartRelative Value="0" /><LoopOn Value="false" /><OutMarker Value="${fmt(b)}" /><HiddenLoopStart Value="0" /><HiddenLoopEnd Value="${fmt(b)}" /></Loop>` +
    `<Name Value="${esc(t.name)}" /><Annotation Value="" /><Color Value="${ALS_COLORS[t.color % ALS_COLORS.length]}" /><LaunchMode Value="0" /><LaunchQuantisation Value="0" />` +
    `<TimeSignature><TimeSignatures><RemoteableTimeSignature Id="0"><Numerator Value="${m.num}" /><Denominator Value="${m.den}" /><Time Value="0" /></RemoteableTimeSignature></TimeSignatures></TimeSignature>` +
    `<Envelopes><Envelopes /></Envelopes><ScrollerTimePreserver><LeftTime Value="0" /><RightTime Value="${fmt(b)}" /></ScrollerTimePreserver><TimeSelection><AnchorTime Value="0" /><OtherTime Value="0" /></TimeSelection>` +
    `<Legato Value="false" /><Ram Value="false" /><GrooveSettings><GrooveId Value="-1" /></GrooveSettings><Disabled Value="false" /><VelocityAmount Value="0" />` +
    `<FollowAction><FollowTime Value="4" /><IsLinked Value="true" /><LoopIterations Value="1" /><FollowActionA Value="4" /><FollowActionB Value="0" /><FollowChanceA Value="100" /><FollowChanceB Value="0" /><JumpIndexA Value="1" /><JumpIndexB Value="1" /><FollowActionEnabled Value="false" /></FollowAction>` +
    `<Grid><FixedNumerator Value="1" /><FixedDenominator Value="16" /><GridIntervalPixel Value="20" /><Ntoles Value="2" /><SnapToGrid Value="true" /><Fixed Value="false" /></Grid>` +
    `<FreezeStart Value="0" /><FreezeEnd Value="0" /><IsWarped Value="false" /><TakeId Value="-1" />` +
    `<SampleRef><FileRef><RelativePathType Value="1" /><RelativePath Value="${esc(t.file)}" /><Path Value="" /><Type Value="2" /><LivePackName Value="" /><LivePackId Value="" /><OriginalFileSize Value="${fileSize}" /><OriginalCrc Value="0" /></FileRef>` +
    `<LastModDate Value="0" /><SourceContext /><SampleUsageHint Value="0" /><DefaultDuration Value="${t.frames}" /><DefaultSampleRate Value="${m.rate}" /></SampleRef>` +
    `<Onsets><UserOnsets /><HasUserOnsets Value="false" /></Onsets><WarpMode Value="0" /><GranularityTones Value="30" /><GranularityTexture Value="65" /><FluctuationTexture Value="25" /><TransientResolution Value="6" /><TransientLoopMode Value="2" /><TransientEnvelope Value="100" /><ComplexProFormants Value="100" /><ComplexProEnvelope Value="128" />` +
    `<Sync Value="true" /><HiQ Value="true" /><Fade Value="false" /><Fades><FadeInLength Value="0" /><FadeOutLength Value="0" /><ClipFadesAreInitialized Value="true" /><CrossfadeInState Value="0" /><FadeInCurveSkew Value="0" /><FadeInCurveSlope Value="0" /><FadeOutCurveSkew Value="0" /><FadeOutCurveSlope Value="0" /><IsDefaultFadeIn Value="false" /><IsDefaultFadeOut Value="false" /></Fades>` +
    `<PitchCoarse Value="0" /><PitchFine Value="0" /><SampleVolume Value="1" /><MarkerDensity Value="2" /><AutoWarpTolerance Value="4" />` +
    `<WarpMarkers><WarpMarker Id="0" SecTime="0" BeatTime="0" /><WarpMarker Id="1" SecTime="${fmt(sb)}" BeatTime="0.03125" /></WarpMarkers>` +
    `<SavedWarpMarkersForStretched /><MarkersGenerated Value="false" /><IsSongTempoMaster Value="false" /></AudioClip>`;
}

// a tape MIDI track's clip: a MidiClip at beat 0, warped (notes are in beats), its notes on KeyTracks by key. Drum notes
// keep their key; Live has no MIDI channel per note, so the DRUMS track is the drum part.
export function alsMidiClip(t, m) {
  const b = t.length, keys = new Map();
  let id = 1;
  for (const n of t.notes) {
    if (!keys.has(n.key)) keys.set(n.key, []);
    keys.get(n.key).push(`<MidiNoteEvent Time="${fmt(n.beat)}" Duration="${fmt(Math.max(n.beats, 1e-4))}" Velocity="${n.vel}" VelocityDeviation="0" OffVelocity="64" Probability="1" IsEnabled="true" NoteId="${id++}" />`);
  }
  const tracks = [...keys.keys()].sort((x, y) => x - y).map((k, i) => `<KeyTrack Id="${i}"><Notes>${keys.get(k).join('')}</Notes><MidiKey Value="${k}" /></KeyTrack>`).join('');
  return `<MidiClip Id="0" Time="0"><LomId Value="0" /><LomIdView Value="0" /><CurrentStart Value="0" /><CurrentEnd Value="${fmt(b)}" />` +
    `<Loop><LoopStart Value="0" /><LoopEnd Value="${fmt(b)}" /><StartRelative Value="0" /><LoopOn Value="false" /><OutMarker Value="${fmt(b)}" /><HiddenLoopStart Value="0" /><HiddenLoopEnd Value="${fmt(b)}" /></Loop>` +
    `<Name Value="${esc(t.clip)}" /><Annotation Value="" /><Color Value="${ALS_COLORS[t.color % ALS_COLORS.length]}" /><LaunchMode Value="0" /><LaunchQuantisation Value="0" />` +
    `<TimeSignature><TimeSignatures><RemoteableTimeSignature Id="0"><Numerator Value="${m.num}" /><Denominator Value="${m.den}" /><Time Value="0" /></RemoteableTimeSignature></TimeSignatures></TimeSignature>` +
    `<Envelopes><Envelopes /></Envelopes><ScrollerTimePreserver><LeftTime Value="0" /><RightTime Value="${fmt(b)}" /></ScrollerTimePreserver><TimeSelection><AnchorTime Value="0" /><OtherTime Value="0" /></TimeSelection>` +
    `<Legato Value="false" /><Ram Value="false" /><GrooveSettings><GrooveId Value="-1" /></GrooveSettings><Disabled Value="false" /><VelocityAmount Value="0" />` +
    `<FollowAction><FollowTime Value="4" /><IsLinked Value="true" /><LoopIterations Value="1" /><FollowActionA Value="4" /><FollowActionB Value="0" /><FollowChanceA Value="100" /><FollowChanceB Value="0" /><JumpIndexA Value="1" /><JumpIndexB Value="1" /><FollowActionEnabled Value="false" /></FollowAction>` +
    `<Grid><FixedNumerator Value="1" /><FixedDenominator Value="16" /><GridIntervalPixel Value="20" /><Ntoles Value="2" /><SnapToGrid Value="true" /><Fixed Value="false" /></Grid>` +
    `<FreezeStart Value="0" /><FreezeEnd Value="0" /><IsWarped Value="true" /><TakeId Value="-1" />` +
    `<Notes><KeyTracks>${tracks}</KeyTracks><PerNoteEventStore><EventLists /></PerNoteEventStore><NoteProbabilityGroups /><ProbabilityGroupIdGenerator><NextId Value="1" /></ProbabilityGroupIdGenerator><NoteIdGenerator><NextId Value="${id}" /></NoteIdGenerator></Notes>` +
    `<BankSelectCoarse Value="-1" /><BankSelectFine Value="-1" /><ProgramChange Value="-1" /><NoteEditorFoldInZoom Value="-1" /><NoteEditorFoldInScroll Value="0" /><NoteEditorFoldOutZoom Value="-1" /><NoteEditorFoldOutScroll Value="0" />` +
    `<NoteEditorFoldScaleZoom Value="-1" /><NoteEditorFoldScaleScroll Value="0" /><ScaleInformation><RootNote Value="0" /><Name Value="Major" /></ScaleInformation><IsInKey Value="false" />` +
    `<NoteSpellingPreference Value="0" /><PreferFlatRootNote Value="false" /><ExpressionGrid><FixedNumerator Value="1" /><FixedDenominator Value="16" /><GridIntervalPixel Value="20" /><Ntoles Value="2" /><SnapToGrid Value="false" /><Fixed Value="false" /></ExpressionGrid></MidiClip>`;
}

// the XML text; sizes: {'Audio/TRACK_1.wav': bytes} for OriginalFileSize
export function alsXml(m, sizes = {}) {
  let pid = ALS.TRACK_ID_BASE;
  const tracks = m.tracks.map((t, i) => (t.kind === 'midi' ? ALS.MIDI_TRACK : ALS.TRACK).replace(/\{\{PID\}\}/g, () => String(pid++))
    .replace('{{TRACK_ID}}', String(100 + i)).replaceAll('{{NAME}}', esc(t.name)).replace('{{COLOR}}', String(ALS_COLORS[t.color % ALS_COLORS.length]))
    .replace('{{SPEAKER}}', t.muted ? 'false' : 'true')
    .replace('{{EVENTS}}', () => t.kind === 'midi' ? alsMidiClip(t, m) : t.file ? alsClip(t, m, sizes[t.file] || 0) : ''));
  const locators = m.markers.map((mk, i) => `<Locator Id="${i}"><LomId Value="0" /><Time Value="${fmt(beats(mk.frame, m))}" /><Name Value="${esc(mk.name)}" /><Annotation Value="" /><IsSongStart Value="false" /></Locator>`).join('');
  const sig = String(alsTimeSig(m.num, m.den));
  return '<?xml version="1.0" encoding="UTF-8"?>\n' + ALS.ROOT + ALS.HEAD.replace('{{NEXT_POINTEE}}', String(pid + 1)) + tracks.join('') +
    ALS.TAIL.replaceAll('{{TEMPO}}', fmt(m.bpm)).replaceAll('{{TIMESIG}}', sig).replace('{{LOCATORS}}', locators) + '\n';
}
// gzip through CompressionStream (Chrome, Edge, Firefox, Safari 16.4+, Node 18+): one gzip member
export async function gzip(text) {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
export async function writeAls(m, sizes = {}) { return gzip(alsXml(m, sizes)); }
