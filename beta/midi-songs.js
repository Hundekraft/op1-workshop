/* MIDI songs: a Standard MIDI File read into parts, parts laid on the OP-1's tape as samples, and the MIDI sequencer's
   song file (.mseq) made from four of them. No page code here (midi-panel.js has it), so node runs the tests.
   The song file is described in kennel's docs/midi-songs.md; the numbers below are midiseq/ms_core.h's and ms_song.h's. */

export const RATE = 44100, TAPE = 15876000;                /* six minutes, as the OP-1's tape ends */
export const TRACKS = 4, PAGES = 244, SLOTS = 2048, SLOT_EVENTS = 62, HEAD = 4096, SLOT = 512;
export const INFO_AT = 2560, INFO_SIZE = 1124, COLUMNS = 128, ROWS = 16;
export const NAME_MAX = 24, PART_MAX = 11, FILE_MAX = 13, MIN_BPM = 40, MAX_BPM = 220;
const MAX_FILE = 8 * 1024 * 1024;

export class MidiError extends Error {}

const CRC = new Uint32Array(256).map((_, i) => { for (let k = 0; k < 8; k++) i = i & 1 ? 0xEDB88320 ^ (i >>> 1) : i >>> 1; return i >>> 0; });
export function crc32(b) { let c = 0xFFFFFFFF; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return ~c >>> 0; }

const GM = ('Piano,Bright piano,E. grand,Honky-tonk,E. piano 1,E. piano 2,Harpsichord,Clavinet,Celesta,Glockenspiel,Music box,Vibraphone,Marimba,Xylophone,Tub. bells,Dulcimer,' +
    'Organ,Perc. organ,Rock organ,Church organ,Reed organ,Accordion,Harmonica,Bandoneon,Nylon guitar,Steel guitar,Jazz guitar,Clean guitar,Muted guitar,Overdrive,Distortion,Harmonics,' +
    'Bass,Finger bass,Pick bass,Fretless,Slap bass 1,Slap bass 2,Synth bass 1,Synth bass 2,Violin,Viola,Cello,Contrabass,Tremolo str.,Pizzicato,Harp,Timpani,' +
    'Strings,Slow strings,Syn strings,Syn str. 2,Choir,Voice,Synth voice,Orch. hit,Trumpet,Trombone,Tuba,Muted trpt.,French horn,Brass,Syn brass 1,Syn brass 2,' +
    'Soprano sax,Alto sax,Tenor sax,Bari sax,Oboe,English horn,Bassoon,Clarinet,Piccolo,Flute,Recorder,Pan flute,Bottle,Shakuhachi,Whistle,Ocarina,' +
    'Square lead,Saw lead,Calliope,Chiff lead,Charang,Voice lead,Fifths lead,Bass lead,New age pad,Warm pad,Polysynth,Choir pad,Bowed pad,Metal pad,Halo pad,Sweep pad,' +
    'Rain,Soundtrack,Crystal,Atmosphere,Brightness,Goblins,Echoes,Sci-fi,Sitar,Banjo,Shamisen,Koto,Kalimba,Bagpipe,Fiddle,Shanai,' +
    'Tinkle bell,Agogo,Steel drums,Woodblock,Taiko,Melodic tom,Synth drum,Rev. cymbal,Fret noise,Breath,Seashore,Bird,Telephone,Helicopter,Applause,Gunshot').split(',');

/* plain ASCII, as the OP-1 can show: accents dropped, other signs become spaces */
export function plainText(s, max) {
    return String(s ?? '').replace(/[øØ]/g, 'o').replace(/[æÆ]/g, 'ae').replace(/ß/g, 'ss').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
        .replace(/[\u2018\u2019]/g, "'").replace(/[\u2013\u2014]/g, '-').replace(/[^ -~]/g, ' ').replace(/ +/g, ' ').trim().slice(0, max).trim();
}

function trackText(b, p, n) {
    const s = b.subarray(p, p + n);
    try { return new TextDecoder('utf-8', { fatal: true }).decode(s); } catch { return new TextDecoder('latin1').decode(s); }
}

/* bytes -> { format, ppq, parts, tempos, sigs, end }: parts [{ id, name, drums, channel, notes: [{ t, d, n, v }] }] in file order,
   tempos [{ t, us }] and sigs [{ t, num, den }] by time (both start at 0); times are ticks. Reads each byte once at most. */
export function parseMidi(bytes) {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const tag = p => String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3]);
    const u32 = p => ((b[p] << 24) | (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]) >>> 0;
    if (b.length > MAX_FILE) throw new MidiError('This MIDI file is too big. The limit is 8 MB.');
    let at = 0;
    if (b.length > 24 && tag(0) === 'RIFF' && tag(8) === 'RMID') at = 20;      /* a MIDI file in a RIFF wrapper */
    if (b.length < at + 14 || tag(at) !== 'MThd' || u32(at + 4) < 6) throw new MidiError('This isn’t a MIDI file. Pick a file that ends in .mid.');
    const format = b[at + 8] << 8 | b[at + 9], division = b[at + 12] << 8 | b[at + 13];
    if (format > 1) throw new MidiError('This MIDI file holds separate patterns, not one song (format 2). Save it as format 0 or 1 and try again.');
    if (division & 0x8000) throw new MidiError('This MIDI file is timed in video frames, not beats. Export it again with beats (PPQ) as the timing.');
    if (!division) throw new MidiError('This MIDI file has no timing. Export it again and try once more.');
    const tempos = [], sigs = [], found = new Map();
    let end = 0, order = 0, p = at + 8 + u32(at + 4), tracks = 0;
    while (p + 8 <= b.length && tracks < 1024) {
        const kind = tag(p), stop = Math.min(b.length, p + 8 + u32(p + 4));
        p += 8;
        if (kind === 'MTrk') readTrack(p, stop, tracks++);
        p = stop;                                                        /* (always past the 8 bytes of the header) */
    }
    function readTrack(q, stop, track) {
        let t = 0, status = 0, name = '';
        const open = new Map(), mine = [];
        const varlen = () => { let v = 0; for (let i = 0; i < 4 && q < stop; i++) { const c = b[q++]; v = v * 128 + (c & 127); if (!(c & 128)) break; } return v; };
        const part = ch => {
            const key = track * 16 + ch;
            let x = found.get(key);
            if (!x) { x = { id: order++, track, channel: ch, program: -1, drums: ch === 9, notes: [], trackName: '' }; found.set(key, x); mine.push(x); }
            return x;
        };
        while (q < stop) {
            t += varlen();
            if (q >= stop) break;
            if (b[q] & 128) status = b[q++];
            if (status === 0xFF) {
                const type = b[q++], n = varlen();
                if (q + n > stop) break;
                if (type === 0x03 && !name) name = trackText(b, q, n);
                else if (type === 0x51 && n >= 3) { const us = b[q] << 16 | b[q + 1] << 8 | b[q + 2]; if (us) tempos.push({ t, us }); }
                else if (type === 0x58 && n >= 2 && b[q] && b[q + 1] <= 6) sigs.push({ t, num: b[q], den: 1 << b[q + 1] });
                q += n; status = 0;
                if (type === 0x2F) break;
            } else if (status === 0xF0 || status === 0xF7) { const n = varlen(); q += n; status = 0; }
            else if (status >= 0x80 && status < 0xF0) {
                const kind = status >> 4, ch = status & 15;
                const d1 = b[q++] & 127, d2 = kind === 12 || kind === 13 ? 0 : b[q++] & 127;
                if (q > stop) break;
                if (kind === 12) { const x = found.get(track * 16 + ch); if (!x) part(ch).program = d1; else if (x.program < 0) x.program = d1; }
                else if (kind === 9 && d2) {
                    const x = part(ch), note = { t, d: -1, n: d1, v: d2 }, key = ch * 128 + d1;
                    x.notes.push(note);
                    if (open.has(key)) open.get(key).push(note); else open.set(key, [note]);
                } else if (kind === 8 || kind === 9) {
                    const held = open.get(ch * 128 + d1), note = held?.shift();
                    if (note) note.d = t - note.t;
                }
            } else break;                                            /* a data byte with nothing before it: the track is damaged from here */
        }
        for (const x of mine) { x.trackName = name; for (const note of x.notes) { if (note.d < 0) note.d = t - note.t; if (note.t + note.d > end) end = note.t + note.d; } }
    }
    const parts = [...found.values()].filter(x => x.notes.length);
    if (!parts.length) throw new MidiError('There are no notes in this MIDI file.');
    const inTrack = new Map(), used = new Map();
    for (const x of parts) inTrack.set(x.track, (inTrack.get(x.track) || 0) + 1);
    for (const x of parts) {
        const own = format === 1 && inTrack.get(x.track) === 1 ? plainText(x.trackName, PART_MAX) : '';
        const base = own || (x.drums ? 'Drums' : x.program >= 0 ? GM[x.program] : `Channel ${x.channel + 1}`);
        const n = (used.get(base.toLowerCase()) || 0) + 1;
        used.set(base.toLowerCase(), n);
        x.name = n > 1 ? `${base.slice(0, PART_MAX - 1 - String(n).length)} ${n}` : base;
        x.notes.sort((a, c) => a.t - c.t || a.n - c.n);
        delete x.trackName; delete x.track;
    }
    const byTime = a => a.map((x, i) => ({ ...x, i })).sort((x, y) => x.t - y.t || x.i - y.i).map(({ i, ...x }) => x);
    const tm = byTime(tempos), sg = byTime(sigs);
    if (!tm.length || tm[0].t > 0) tm.unshift({ t: 0, us: 500000 });
    if (!sg.length || sg[0].t > 0) sg.unshift({ t: 0, num: 4, den: 4 });
    return { format, ppq: division, parts, tempos: tm, sigs: sg, end };
}

/* ---- time ---- */
/* the tempo most of the song runs at, to 0.1; times: grid beats in one of the song's beats' time (a song at 240 plays right on a
   grid of 120), changes: how often the tempo changes */
export function mainTempo(midi) {
    const span = new Map();
    let changes = 0;
    midi.tempos.forEach((x, i) => {
        const next = i + 1 < midi.tempos.length ? midi.tempos[i + 1].t : Math.max(midi.end, x.t + 1);
        const from = Math.min(x.t, midi.end), n = Math.min(next, Math.max(midi.end, 1)) - from;
        if (n > 0) span.set(x.us, (span.get(x.us) || 0) + n);
    });
    const live = midi.tempos.filter((x, i) => x.t < midi.end && !(i + 1 < midi.tempos.length && midi.tempos[i + 1].t === x.t));
    live.forEach((x, i) => { if (i && x.us !== live[i - 1].us) changes++; });
    const us = [...span].sort((a, b) => b[1] - a[1])[0]?.[0] ?? midi.tempos[0].us;
    let bpm = 60e6 / us, times = 1;
    while (bpm > MAX_BPM + 0.05) { bpm /= 2; times *= 2; }
    while (bpm < MIN_BPM - 0.05) { bpm *= 2; times /= 2; }
    bpm = Math.min(MAX_BPM, Math.max(MIN_BPM, Math.round(bpm * 10) / 10));
    return { bpm, times, changes };
}
export const bpmText = bpm => Number.isInteger(bpm) ? String(bpm) : bpm.toFixed(1);

/* tick -> samples from the song's start. steady: one tempo all through; else the file's own changes */
export function clock(midi, steady) {
    const m = mainTempo(midi);
    if (steady || !m.changes) {
        const k = RATE * 60 / (m.bpm * m.times * midi.ppq);
        return t => t * k;
    }
    const at = [];
    let s = 0;
    midi.tempos.forEach((x, i) => {
        if (i) s += (x.t - midi.tempos[i - 1].t) * at[i - 1].k;
        at.push({ t: x.t, s, k: x.us * RATE / 1e6 / midi.ppq });
    });
    return t => {
        let lo = 0, hi = at.length - 1;
        while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (at[mid].t <= t) lo = mid; else hi = mid - 1; }
        return at[lo].s + (t - at[lo].t) * at[lo].k;
    };
}

/* the first tick of every bar up to the song's end, and the end of the last one (at most 100,000 bars) */
export function bars(midi) {
    const out = [0];
    let t = 0, i = 0;
    while (t < midi.end && out.length <= 100000) {
        while (i + 1 < midi.sigs.length && midi.sigs[i + 1].t <= t) i++;
        t += Math.max(1, midi.ppq * 4 * midi.sigs[i].num / midi.sigs[i].den);
        out.push(t);
    }
    return out;
}
/* the last bar that still fits on the tape when the song starts at bar `from` (1 = the first) */
export function lastBarThatFits(midi, steady, from = 1) {
    const b = bars(midi), at = clock(midi, steady), start = at(b[from - 1]);
    let last = from;
    while (last + 1 < b.length && at(b[last + 1]) - start <= TAPE + 1) last++;
    return last;
}
/* notes of some parts as tape samples: [{ pos, len, note, vel }], from bar `from` to the end of bar `to` */
export function place(midi, partIds, { steady = true, from = 1, to = 0 } = {}) {
    const b = bars(midi), at = clock(midi, steady);
    const last = Math.min(b.length - 1, to || b.length - 1), t0 = b[Math.min(from, b.length - 1) - 1], t1 = b[last], start = at(t0);
    const stop = Math.min(TAPE, Math.round(at(t1) - start)), out = [], seen = new Set();
    for (const id of partIds) {
        const part = midi.parts.find(x => x.id === id);
        if (!part) continue;
        for (const x of part.notes) {
            if (x.t < t0 || x.t >= t1) continue;
            const pos = Math.round(at(x.t) - start), off = Math.min(stop, Math.round(at(x.t + x.d) - start));
            if (pos >= stop || pos < 0) continue;
            const key = pos * 128 + x.n;
            if (seen.has(key)) continue;                                 /* two merged parts play the same note */
            seen.add(key);
            out.push({ pos, len: Math.max(64, off - pos), note: x.n, vel: x.v });
        }
    }
    out.sort((a, c) => a.pos - c.pos || a.note - c.note);
    const held = new Map();                                             /* a key struck again ends its first note */
    for (const x of out) { const y = held.get(x.note); if (y && y.pos + y.len > x.pos) y.len = Math.max(64, x.pos - y.pos); held.set(x.note, x); }
    return out;
}
export const songLength = tracks => tracks.reduce((m, t) => t.reduce((k, x) => Math.max(k, x.pos + x.len), m), 0);

/* four parts for the four tracks: the lowest on track 1, then the three with the most notes and the widest range, in the file's
   order. Drums stay out unless there is nothing else. */
export function suggest(midi) {
    let pool = midi.parts.filter(x => !x.drums);
    if (!pool.length) pool = midi.parts;
    const info = pool.map(x => {
        let lo = 127, hi = 0, sum = 0;
        for (const n of x.notes) { lo = Math.min(lo, n.n); hi = Math.max(hi, n.n); sum += n.n; }
        return { id: x.id, low: sum / x.notes.length, score: x.notes.length * (1 + (hi - lo) / 24) };
    });
    const bass = info.reduce((a, x) => x.low < a.low ? x : a);
    const rest = info.filter(x => x !== bass).sort((a, c) => c.score - a.score).slice(0, TRACKS - 1).sort((a, c) => a.id - c.id);
    const out = [bass, ...rest].map(x => [x.id]);
    while (out.length < TRACKS) out.push([]);
    return out;
}

/* ---- the song file ---- */
/* 128 columns x 16 rows, 16 bytes a row, row 0 the lowest note, bit 0 of a byte its first column (ms_song.h) */
export function preview(notes, length) {
    const out = new Uint8Array(ROWS * COLUMNS / 8);
    if (!notes.length || length <= 0) return out;
    let lo = 127, hi = 0;
    for (const x of notes) { lo = Math.min(lo, x.note); hi = Math.max(hi, x.note); }
    const range = Math.max(12, hi - lo);
    for (const x of notes) {
        const row = Math.floor(((x.note - lo) * (ROWS - 1) + (range >> 1)) / range);
        const a = Math.min(COLUMNS - 1, Math.floor(x.pos * COLUMNS / length)), b = Math.min(COLUMNS - 1, Math.floor((x.pos + x.len - 1) * COLUMNS / length));
        for (let c = a; c <= b; c++) out[row * 16 + (c >> 3)] |= 1 << (c & 7);
    }
    return out;
}
const lenUnits = len => Math.min(0xFFFF, Math.max(1, Math.floor(len / 64)));   /* a u16 of 64 samples: 95 s at most */

/* { name, parts: [4 names], bpm, tracks: [4 x place()] } -> the .mseq file */
export function encodeSong({ name, parts = [], bpm, tracks }) {
    const lists = Array.from({ length: TRACKS }, (_, t) => (tracks[t] || []).map(x => ({ ...x, len: lenUnits(x.len) * 64 })));
    const first = [], slots = [];
    lists.forEach((list, t) => {
        first.push(new Uint16Array(PAGES).fill(0xFFFF));
        const pages = new Map();
        for (const x of [...list].sort((a, c) => a.pos - c.pos || a.note - c.note)) {
            if (x.pos < 0 || x.pos >= TAPE) throw new RangeError('note outside the tape');
            const p = x.pos >> 16;
            if (!pages.has(p)) pages.set(p, []);
            pages.get(p).push(x);
        }
        for (const [p, ev] of pages) {
            first[t][p] = slots.length;
            for (let i = 0; i < ev.length; i += SLOT_EVENTS) slots.push({ t, p, ev: ev.slice(i, i + SLOT_EVENTS), more: i + SLOT_EVENTS < ev.length });
        }
    });
    if (slots.length > SLOTS) throw new MidiError('This song has too many notes for the MIDI sequencer. Take out a part, or send fewer bars.');
    const out = new Uint8Array(HEAD + slots.length * SLOT), v = new DataView(out.buffer);
    v.setUint32(0, 0x5145534D, true); v.setUint32(4, 1, true);           /* ms_head: 'MSEQ', 1, dest, ch, mute, in */
    for (let t = 0; t < TRACKS; t++) { out[12 + t] = t; for (let p = 0; p < PAGES; p++) v.setUint16(24 + (t * PAGES + p) * 2, first[t][p], true); }
    slots.forEach((_, i) => { out[1976 + (i >> 3)] |= 1 << (i & 7); });
    v.setUint32(2232, crc32(out.subarray(0, 2236)), true);
    slots.forEach((s, i) => {
        const o = HEAD + i * SLOT;
        v.setUint16(o, 0x534D, true); v.setUint16(o + 2, i, true); out[o + 4] = s.t; out[o + 5] = s.ev.length; out[o + 6] = 1;
        v.setUint16(o + 8, s.p, true); v.setUint16(o + 10, s.more ? i + 1 : 0xFFFF, true);
        s.ev.forEach((x, k) => {
            const e = o + 16 + k * 8;
            v.setUint16(e, x.pos & 0xFFFF, true); out[e + 3] = x.note; out[e + 4] = Math.min(127, Math.max(1, x.vel));
            v.setUint16(e + 6, x.len / 64, true);
        });
        v.setUint32(o + 12, crc32(out.subarray(o, o + 16 + s.ev.length * 8)), true);
    });
    const text = (at, s, max) => [...plainText(s, max)].forEach((c, i) => { out[at + i] = c.charCodeAt(0); });
    const length = songLength(lists);
    v.setUint32(INFO_AT, 0x464E534D, true); v.setUint16(INFO_AT + 4, 1, true); v.setUint16(INFO_AT + 6, INFO_SIZE, true);   /* ms_info: 'MSNF' */
    text(INFO_AT + 8, name, NAME_MAX);
    for (let t = 0; t < TRACKS; t++) text(INFO_AT + 36 + t * 12, lists[t].length ? parts[t] : '', PART_MAX);
    v.setInt32(INFO_AT + 84, Math.round(bpm * 256), true); v.setInt32(INFO_AT + 88, length, true);
    lists.forEach((list, t) => out.set(preview(list, length), INFO_AT + 96 + t * 256));
    v.setUint32(INFO_AT + 1120, crc32(out.subarray(INFO_AT, INFO_AT + 1120)), true);
    return out;
}

/* a free name and file name on the OP-1: taken = [{ name, file }] */
export function songNames(name, taken = []) {
    const label = plainText(name, NAME_MAX) || 'Song';
    const slug = plainText(name, 200).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'song';
    const names = new Set(taken.map(x => String(x.name).toLowerCase())), files = new Set(taken.map(x => x.file));
    for (let i = 1; ; i++) {
        const end = i > 1 ? `-${i}` : '';
        const n = label.slice(0, NAME_MAX - end.length).trimEnd() + end, f = slug.slice(0, FILE_MAX - end.length).replace(/-+$/, '') + end;
        if (!names.has(n.toLowerCase()) && !files.has(f)) return { name: n, file: f };
    }
}
const NOTE = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const noteName = n => `${NOTE[n % 12]}${Math.floor(n / 12) - 1}`;
export function timeText(samples) { const s = Math.round(samples / RATE); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; }
