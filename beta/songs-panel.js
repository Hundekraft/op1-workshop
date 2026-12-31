// The "MIDI songs" panel (design A, docs/design/midi-import/): a .mid file is read here (midi-songs.js), its parts go to
// the MIDI sequencer's four tracks, it can be heard in the browser, and the finished song is sent to the OP-1 without a
// restart (op1push.js songPath, kennel docs/inventory.md "MIDI songs"). Also the songs on a connected OP-1.
// The panel stands outside the build form on purpose: its fields are no part of the build.
// Copyright (C) 2026 Hundekraft. GPL-3.0-or-later.
import {push, session, PRESET_RESULT} from './op1push.js?v=3.4-shortcuts-20261230';
import {parseMidi, mainTempo, bpmText, clock, bars, lastBarThatFits, place, songLength, suggest, encodeSong, songNames, plainText, noteName, timeText,
  MidiError, RATE, TAPE, NAME_MAX, PART_MAX} from './midi-songs.js?v=3.4-songs-20261228';

const esc = s => String(s).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[c]);
const wait = ms => new Promise(ok => setTimeout(ok, ms));
export const UPDATE_FIRST = 'Your OP–1 needs an update before it can take MIDI songs. Update it above first.';

// one part, or several on one track: "384 notes, F2 to C4", "728 notes, drum part"
export function partInfo(parts) {
  const notes = parts.flatMap(p => p.notes), n = notes.length, count = `${n.toLocaleString('en-US')} ${n === 1 ? 'note' : 'notes'}`;
  if (!n) return parts.length ? 'No notes' : 'Nothing on this track';
  if (parts.every(p => p.drums)) return `${count}, drum part`;
  let lo = 127, hi = 0;
  for (const x of notes) { lo = Math.min(lo, x.n); hi = Math.max(hi, x.n); }
  return lo === hi ? `${count}, ${noteName(lo)}` : `${count}, ${noteName(lo)} to ${noteName(hi)}`;
}
// the part name shown on the OP-1's lane: "Bass", two together "Bass+Pad", or "Long name+" where that is too long
export function laneName(names) {
  const all = names.map(n => plainText(n, 40)), one = all.join('+');
  return one.length <= PART_MAX || all.length < 2 ? one.slice(0, PART_MAX).trimEnd() : all[0].slice(0, PART_MAX - 1).trimEnd() + '+';
}
// a menu pick: a part already on another track changes places with what was here
export function pickPart(tracks, t, id) {
  const out = tracks.map(x => [...x]);
  if (id === null) { out[t] = []; return out; }
  const from = out.findIndex((x, i) => i !== t && x.includes(id));
  if (from >= 0) out[from] = out[t].includes(id) ? out[from].filter(x => x !== id) : out[t];
  out[t] = [id];
  return out;
}
export function addPart(tracks, t, id) { return tracks.map((x, i) => i === t ? [...x.filter(y => y !== id), id] : x.filter(y => y !== id)); }
// the line in the bar: what goes where
export function goesTo(tracks) {
  const used = tracks.flatMap((x, i) => x.length ? [i + 1] : []), n = tracks.reduce((k, x) => k + x.length, 0);
  if (!n) return 'Pick a part for at least one track.';
  const run = used.length > 2 && used.at(-1) - used[0] === used.length - 1;
  const where = used.length === 1 ? `track ${used[0]}` : `tracks ${run ? `${used[0]} to ${used.at(-1)}` : `${used.slice(0, -1).join(', ')} and ${used.at(-1)}`}`;
  return `${n} ${n === 1 ? 'part goes' : 'parts go'} to ${where}.`;
}

// one change on the OP-1, live: {file, bytes} is sent, {file} alone is deleted. The result code (op1push.js PRESET_RESULT)
export async function changeSong(port, {file, bytes = null}, {log = () => {}, progress = () => {}, timeoutMs = 120000} = {}) {
  const path = `user/songs/${file}.mseq`;
  const {apply} = await push(port, bytes ? [[path, bytes]] : [], {deletes: bytes ? [] : [path], apply: true, log, progress});
  const s = session(port, {log}), until = Date.now() + timeoutMs;
  for (;;) {
    let r;
    try { r = await s.presetResults(); }
    catch (e) { if (e.code !== 'no-reply' || Date.now() > until) throw e; continue; }
    if (r.apply === apply && !r.running) return r.results[0] ?? 0;
    if (Date.now() > until) throw Error('The OP–1 is still busy with the song. Connect again in a moment to see if it’s there.');
    await wait(300);
  }
}

// ---- playing in the browser: a small synth, one plain sound per track ----
const VOICE = [['sawtooth', 0.16, 900], ['triangle', 0.24, 4000], ['square', 0.09, 2400], ['sawtooth', 0.08, 2000]];
export class Player {
  constructor(onEnd, Context = globalThis.AudioContext || globalThis.webkitAudioContext) { this.onEnd = onEnd; this.Context = Context; this.tracks = [[], [], [], []]; this.drums = []; this.length = 0; this.quiet = [false, false, false, false]; }
  get playing() { return !!this.timer; }
  get position() { return this.playing ? Math.max(0, Math.min(this.length, (this.ctx.currentTime - this.t0) * RATE)) : 0; }
  set(tracks, drums, length) {                                      // while it plays: goes on from the same place
    const at = this.position, on = this.playing;
    if (on) this.halt();
    Object.assign(this, {tracks, drums, length});
    if (on) { if (at < length) this.start(at); else this.stop(); }
  }
  mute(quiet) { this.quiet = quiet; if (this.playing) quiet.forEach((q, i) => this.gains[i].gain.setTargetAtTime(q ? 0 : 1, this.ctx.currentTime, 0.01)); }
  start(at = 0) {
    this.ctx ??= new this.Context();
    this.ctx.resume?.();
    const c = this.ctx;
    this.out = c.createDynamicsCompressor(); this.out.connect(c.destination);
    this.gains = this.tracks.map((_, i) => { const g = c.createGain(); g.gain.value = this.quiet[i] ? 0 : 1; g.connect(this.out); return g; });
    this.t0 = c.currentTime + 0.08 - at / RATE;
    this.next = this.tracks.map(list => { let i = list.findIndex(x => x.pos >= at); return i < 0 ? list.length : i; });
    this.timer = setInterval(() => this.fill(), 60); this.fill();
  }
  fill() {                                                          // the notes of the next 0.3 s (more in a hidden tab, where timers slow down)
    const now = this.ctx.currentTime, until = now + (globalThis.document?.hidden ? 1.5 : 0.3);
    this.tracks.forEach((list, t) => {
      for (; this.next[t] < list.length; this.next[t]++) {
        const x = list[this.next[t]], at = this.t0 + x.pos / RATE;
        if (at > until) break;
        if (at > now - 0.05) this.note(t, x, Math.max(now, at));
      }
    });
    if (now - this.t0 > this.length / RATE + 0.3) this.stop();
  }
  note(t, x, at) {
    const c = this.ctx, g = c.createGain(), drum = this.drums[t], [type, level, cut] = VOICE[t], amp = (x.vel / 127) ** 1.5;
    const len = drum ? (x.note < 38 ? 0.18 : 0.09) : Math.max(0.05, x.len / RATE), end = at + len;
    g.connect(this.gains[t]);
    let src;
    if (drum && x.note !== 35 && x.note !== 36) {                   // a noise burst: low for snares, high for cymbals
      if (!this.noise) { this.noise = c.createBuffer(1, c.sampleRate / 4, c.sampleRate); const d = this.noise.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; }
      src = c.createBufferSource(); src.buffer = this.noise;
      const f = c.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = x.note < 42 ? 1800 : 7000; src.connect(f); f.connect(g);
    } else {
      src = c.createOscillator(); src.type = drum ? 'sine' : type;
      if (drum) { src.frequency.setValueAtTime(150, at); src.frequency.exponentialRampToValueAtTime(45, at + 0.09); }
      else src.frequency.value = 440 * 2 ** ((x.note - 69) / 12);
      const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = Math.min(12000, cut + src.frequency.value * 2); src.connect(f); f.connect(g);
    }
    const v = (drum ? 0.5 : level) * amp;
    g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(v, at + 0.004);
    if (drum) g.gain.exponentialRampToValueAtTime(0.001, end);
    else { g.gain.setTargetAtTime(v * 0.55, at + 0.004, 0.25); g.gain.setTargetAtTime(0, end, 0.04); }
    src.start(at); src.stop(end + (drum ? 0.02 : 0.25));
  }
  halt() { clearInterval(this.timer); this.timer = null; this.gains?.forEach(g => g.disconnect()); this.out?.disconnect(); }
  stop() { if (!this.playing) return; this.halt(); this.onEnd?.(); }
}

// ---- the piano roll ----
function drawRoll(canvas, notes, length, lines) {
  const w = canvas.clientWidth, h = canvas.clientHeight, d = Math.min(3, globalThis.devicePixelRatio || 1);
  if (!w || !h) return;
  canvas.width = Math.round(w * d); canvas.height = Math.round(h * d);
  const g = canvas.getContext('2d'); g.scale(d, d);
  g.fillStyle = '#2c2c33';
  for (const x of lines) g.fillRect(Math.round(x * w), 0, 1, h);
  if (!notes.length || !length) return;
  let lo = 127, hi = 0;
  for (const x of notes) { lo = Math.min(lo, x.note); hi = Math.max(hi, x.note); }
  const range = Math.max(12, hi - lo), base = h - 6 - (range - (hi - lo)) / 2 / range * (h - 12);
  g.fillStyle = '#f0f0ec';
  for (const x of notes) g.fillRect(x.pos / length * w, base - (x.note - lo) / range * (h - 12) - 1, Math.max(1.2, x.len / length * w), 2);
}

export function initSongs({withDevice, openDevice, log = () => {}, doc = document}) {
  const $ = id => doc.getElementById(id), root = $('midi-songs');
  const s = {midi: null, name: '', tracks: [[], [], [], []], steady: true, from: 1, to: 0, tooLong: false, solo: -1, mute: [false, false, false, false],
             placed: [[], [], [], []], length: 0, songs: null, open: '.', sw: '', capable: null, busy: false, sure: null, sent: '', sentFile: ''};
  const status = (text, error = false) => { $('songs-status').textContent = text; $('songs-status').classList.toggle('error', error); };
  const part = id => s.midi.parts.find(p => p.id === id);
  const label = id => part(id).name;
  const player = new Player(() => { showPlay(); });

  // ---- the song as it will be sent ----
  function placeAll() {
    const opt = {steady: s.steady, from: s.from, to: s.to};
    s.placed = s.tracks.map(ids => place(s.midi, ids, opt));
    s.length = songLength(s.placed);
    const b = bars(s.midi), at = clock(s.midi, s.steady), t0 = at(b[s.from - 1]);
    let step = 8;
    while ((s.to - s.from + 1) / step > 16) step *= 2;
    s.lines = [];
    for (let i = s.from - 1 + step; i < s.to; i += step) { const x = s.length ? (at(b[i]) - t0) / s.length : 2; if (x < 1) s.lines.push(x); }
    player.set(s.placed, s.tracks.map(ids => ids.length > 0 && ids.every(id => part(id).drums)), s.length);
    player.mute(quiet());
  }
  const fileLength = () => clock(s.midi, s.steady)(s.midi.end);
  function fit() {                                                  // whole song, or the bars the tape has room for
    const last = bars(s.midi).length - 1;
    s.tooLong = fileLength() > TAPE;
    if (!s.tooLong) { s.from = 1; s.to = last; return; }
    s.from = Math.max(1, Math.min(last, s.from || 1));
    s.to = Math.max(s.from, Math.min(s.to || last, lastBarThatFits(s.midi, s.steady, s.from)));
  }
  const quiet = () => s.mute.map((m, i) => s.solo >= 0 ? i !== s.solo : m);

  // ---- drawing ----
  function showPlay() {
    const b = $('songs-play'); if (!b) return;
    b.textContent = player.playing ? 'Stop' : 'Play here'; b.classList.toggle('on', player.playing);
    b.disabled = !s.length;
    const tick = () => {
      const x = player.playing && s.length ? player.position / s.length * 100 : -1;
      for (const h of root.querySelectorAll('.song-head-line')) { h.hidden = x < 0; h.style.left = `${x}%`; }
      if (player.playing) requestAnimationFrame(tick);
    };
    tick();
  }
  function rolls() { root.querySelectorAll('canvas[data-t]').forEach(c => drawRoll(c, s.placed[+c.dataset.t], s.length, s.lines)); }
  function menu(t) {
    const here = s.tracks[t], free = s.midi.parts.filter(p => !s.tracks.flat().includes(p.id));
    return `<select data-t="${t}" aria-label="Part on track ${t + 1}">` +
      (here.length > 1 ? `<option value="keep" selected>${esc(here.map(label).join(' + '))}</option>` : '') +
      s.midi.parts.map(p => `<option value="${p.id}"${here.length === 1 && here[0] === p.id ? ' selected' : ''}>${esc(p.name)}</option>`).join('') +
      `<option value="none"${here.length ? '' : ' selected'}>Empty</option>` +
      (here.length && free.length ? `<optgroup label="Add to this track">${free.map(p => `<option value="+${p.id}">+ ${esc(p.name)}</option>`).join('')}</optgroup>` : '') + '</select>';
  }
  function renderSong() {
    const box = $('songs-edit');
    $('songs-drop').hidden = !!s.midi || !!s.sent; $('songs-sub').hidden = !!s.sent;
    $('songs-done').hidden = !s.sent; box.hidden = !s.midi;
    if (!s.midi) { box.replaceChildren(); return; }
    const m = mainTempo(s.midi), last = bars(s.midi).length - 1, unused = s.midi.parts.filter(p => !s.tracks.flat().includes(p.id));
    const bpm = bpmText(m.bpm);
    box.innerHTML = `<div class="songhead"><input class="name" id="songs-name" maxlength="${NAME_MAX}" value="${esc(s.name)}" aria-label="Song name" autocomplete="off" spellcheck="false">` +
      `<div class="meta"><span>Tempo <b>${bpm}</b></span><span>Length <b>${timeText(s.length)}</b></span><span>Parts <b>${s.midi.parts.length}</b></span></div>` +
      '<button type="button" class="play" id="songs-play">Play here</button></div>' +
      (s.tooLong ? `<div class="warn"><b>This song is ${timeText(fileLength())}. The tape holds 6 minutes.</b><br>Send bars <input type="number" id="songs-from" min="1" max="${last}" value="${s.from}" aria-label="First bar"> to ` +
        `<input type="number" id="songs-to" min="1" max="${last}" value="${s.to}" aria-label="Last bar">, or change them to pick another stretch.</div>` : '') +
      (m.changes ? `<div class="warn"><b>The tempo changes ${m.changes === 1 ? 'once' : m.changes === 2 ? 'twice' : `${m.changes.toLocaleString('en-US')} times`} in this song.</b>` +
        `<label><input type="radio" name="songs-tempo" value="1"${s.steady ? ' checked' : ''}> One steady tempo, ${bpm}</label>` +
        `<label><input type="radio" name="songs-tempo" value="0"${s.steady ? '' : ' checked'}> Play it as in the file. The beats won’t line up with the grid.</label></div>` : '') +
      s.tracks.map((ids, t) => `<div class="row${quiet()[t] ? ' off' : ''}" data-row="${t}"><span class="num">${t + 1}</span><span class="pick">${menu(t)}<span class="info">${esc(partInfo(ids.map(part)))}</span></span>` +
        `<span class="roll"><canvas data-t="${t}" aria-hidden="true"></canvas><i class="song-head-line" hidden></i></span>` +
        `<span class="acts"><button type="button" data-solo="${t}" aria-pressed="${s.solo === t}">Solo</button><button type="button" data-mute="${t}" aria-pressed="${s.mute[t]}">Mute</button></span></div>`).join('') +
      '<div class="left">' + (unused.length ? `Not used: ${unused.map(p => `<span class="chip" draggable="true" data-part="${p.id}">${esc(p.name)}</span>`).join('')}` +
        '<span>Pick another part in a track’s menu, or drag one here onto a track to add its notes.</span>' : '') +
      '<button type="button" class="link-button" id="songs-other">Choose another file</button></div>' +
      `<div class="presets-bar"><p class="bar-text">${esc(barText(m))}</p><button type="button" class="primary" id="songs-send"${s.length && !s.busy ? '' : ' disabled'}>Send to OP–1</button></div>`;
    rolls(); showPlay();
  }
  function barText(m) {
    const out = [];
    if (s.tooLong && s.length) out.push(`Bars ${s.from} to ${s.to}, ${timeText(s.length)}`);
    if (m.changes && s.length) out.push(s.steady ? `Steady tempo, ${bpmText(m.bpm)}` : 'Tempo as in the file');
    out.push(goesTo(s.tracks) + (s.length ? ' Your current song is kept.' : ''));
    return out.join('. ');
  }
  function renderList() {
    $('songs-note').hidden = s.capable !== false; $('songs-note').textContent = UPDATE_FIRST;
    $('songs-device').hidden = !s.songs;
    if (!s.songs) return;
    $('songs-list').innerHTML = s.songs.map(x => `<li><b>${esc(x.name)}</b><span>${x.bpm ? `${bpmText(Math.round(x.bpm * 10) / 10)} BPM` : ''}</span><span>${x.length ? timeText(x.length) : ''}</span>` +
      (x.file === s.open ? '<em>Open</em>' : x.file === '.' ? '<em></em>' :
        `<button type="button" data-del="${esc(x.file)}"${s.busy ? ' disabled' : ''} aria-label="${s.sure === x.file ? 'Really delete' : 'Delete'} ${esc(x.name)}">${s.sure === x.file ? 'Really delete?' : 'Delete'}</button>`) + '</li>').join('');
    $('songs-empty').hidden = s.songs.length > 0;
    $('songs-open').hidden = !s.songs.some(x => x.file === s.open && x.file !== '.');
  }
  const render = () => { renderSong(); renderList(); };
  const again = () => { fit(); placeAll(); renderSong(); };

  // ---- a file ----
  async function take(file) {
    if (!file || s.busy) return;
    try {
      const midi = parseMidi(new Uint8Array(await file.arrayBuffer()));
      player.stop();
      const title = plainText(file.name.replace(/\.(midi?|kar)$/i, '').replace(/_/g, ' '), NAME_MAX) || 'Song';
      Object.assign(s, {midi, name: title, tracks: suggest(midi), steady: true, from: 1, to: 0, solo: -1, mute: [false, false, false, false], sent: ''});
      status(''); again();
    } catch (e) {
      if (!(e instanceof MidiError)) log(`midi songs: ${e.stack || e}`);
      status(e instanceof MidiError ? e.message : 'This MIDI file couldn’t be read. Try saving it again in the program it came from.', true);
    }
  }

  // ---- the OP-1 ----
  async function load(port) {
    const got = await session(port, {log}).songs();
    s.capable = !!got; s.songs = got?.songs ?? null; s.open = got?.open ?? '.'; s.sw = got?.sw ?? '';
    return !!got;
  }
  async function device(job) {
    if (s.busy) return;
    let ran = false;
    s.busy = true; render();
    await withDevice(async () => {
      let port; ran = true;
      try {
        status('Looking for your OP–1…');
        port = await openDevice();
        if (!await load(port)) { status(UPDATE_FIRST, true); return; }
        await job(port);
      } catch (e) { status([e.message || String(e), e.hint].filter(Boolean).join(' '), true); }
      finally { port?.close(); }
    }, true);
    if (!ran) status('The OP–1 is busy with something else on this page. Try again when it’s done.', true);
    s.busy = false; bar(null); render();
  }
  function bar(done, total = 1) {
    $('songs-progress').hidden = done === null;
    if (done !== null) { const p = Math.round(100 * done / (total || 1)); $('songs-fill').style.width = `${p}%`; $('songs-amount').textContent = `${p}%`; }
  }
  const send = () => device(async port => {
    const {name, file} = songNames(s.name, s.songs), m = mainTempo(s.midi);
    const bytes = encodeSong({name, parts: s.tracks.map(ids => laneName(ids.map(label))), bpm: m.bpm, tracks: s.placed});
    if (s.sw === 'none') { status('The MIDI sequencer isn’t running on your OP–1. Press “Review changes” above and update it, then send the song again.', true); return; }
    status('Sending…'); bar(0);
    const code = await changeSong(port, {file, bytes}, {log, progress: bar});
    if (code !== 1 && code !== 2) { status(`${name} didn’t go in: ${PRESET_RESULT[code] || 'no answer'}.`, true); return; }
    player.stop();
    await load(port);
    s.midi = null; s.sent = name; s.sentFile = file;
    $('songs-done-name').textContent = `${name} is on your OP–1.`;
    $('songs-switch').hidden = s.sw !== 'off';
    status('');
  });
  const remove = file => device(async port => {
    const x = s.songs.find(y => y.file === file), name = x?.name || file;
    if (file === s.open) { status(`${name} is open on the OP–1. Open another song there first.`, true); return; }
    status('Deleting…');
    const code = await changeSong(port, {file}, {log});
    await load(port);
    if ((code === 3 || code === 4) && file === s.sentFile) s.sent = s.sentFile = '';   // no longer “is on your OP–1”
    status(code === 3 || code === 4 ? `${name} is deleted.` : `${name} wasn’t deleted: ${PRESET_RESULT[code] || 'no answer'}.`, code !== 3 && code !== 4);
  });

  // ---- events ----
  root.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.del) { if (s.sure === b.dataset.del) { s.sure = null; remove(b.dataset.del); } else { s.sure = b.dataset.del; renderList(); root.querySelector(`[data-del="${s.sure}"]`)?.focus(); } return; }
    if (b.dataset.solo) { const t = +b.dataset.solo; s.solo = s.solo === t ? -1 : t; }
    else if (b.dataset.mute) { const t = +b.dataset.mute; s.mute[t] = !s.mute[t]; }
    else if (b.id === 'songs-play') { if (player.playing) player.stop(); else if (s.length) { player.start(); player.mute(quiet()); showPlay(); } return; }
    else if (b.id === 'songs-send') { send(); return; }
    else if (b.id === 'songs-other' || b.id === 'songs-more') { $('songs-file').click(); return; }
    else return;
    player.mute(quiet());                                           // solo and mute: only what you hear here, so no redraw
    root.querySelectorAll('[data-solo]').forEach(x => x.setAttribute('aria-pressed', s.solo === +x.dataset.solo));
    root.querySelectorAll('[data-mute]').forEach(x => x.setAttribute('aria-pressed', s.mute[+x.dataset.mute]));
    root.querySelectorAll('[data-row]').forEach(x => x.classList.toggle('off', quiet()[+x.dataset.row]));
  });
  root.addEventListener('focusout', e => { if (e.target.dataset?.del && s.sure && !s.busy) setTimeout(() => { if (s.sure && doc.activeElement?.dataset?.del !== s.sure) { s.sure = null; renderList(); } }, 150); });
  root.addEventListener('input', e => { if (e.target.id === 'songs-name') s.name = e.target.value; });
  root.addEventListener('change', e => {
    const x = e.target;
    if (x.id === 'songs-file') { take(x.files[0]); x.value = ''; return; }
    if (x.id === 'songs-name') { s.name = plainText(x.value, NAME_MAX) || 'Song'; x.value = s.name; return; }
    if (x.name === 'songs-tempo') { s.steady = x.value === '1'; s.to = 0; again(); return; }
    if (x.id === 'songs-from') { s.from = Math.floor(+x.value) || 1; s.to = 0; again(); $('songs-from')?.focus(); return; }
    if (x.id === 'songs-to') { s.to = Math.max(s.from, Math.floor(+x.value) || s.from); again(); $('songs-to')?.focus(); return; }
    if (x.matches('select[data-t]') && x.value !== 'keep') {
      const t = +x.dataset.t;
      s.tracks = x.value[0] === '+' ? addPart(s.tracks, t, +x.value.slice(1)) : pickPart(s.tracks, t, x.value === 'none' ? null : +x.value);
      placeAll(); renderSong(); root.querySelector(`select[data-t="${t}"]`)?.focus();
    }
  });
  // a .mid file anywhere on the panel, or an unused part on a track
  const TYPE = 'application/x-song-part';
  const over = (row, on) => { root.querySelectorAll('.row.dragover').forEach(r => r !== row && r.classList.remove('dragover')); row?.classList.toggle('dragover', on); };
  root.addEventListener('dragstart', e => { const c = e.target.closest?.('[data-part]'); if (c) { e.dataTransfer.setData(TYPE, c.dataset.part); e.dataTransfer.effectAllowed = 'copy'; } });
  root.addEventListener('dragover', e => {
    const t = [...e.dataTransfer.types], row = e.target.closest?.('[data-row]');
    if (t.includes('Files')) { e.preventDefault(); $('songs-drop').classList.add('dragover'); }
    else if (t.includes(TYPE)) { over(row, true); if (row) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } }
  });
  root.addEventListener('dragleave', e => { if (!root.contains(e.relatedTarget)) { over(null); $('songs-drop').classList.remove('dragover'); } });
  root.addEventListener('dragend', () => over(null));
  root.addEventListener('drop', e => {
    over(null); $('songs-drop').classList.remove('dragover');
    if (e.dataTransfer.files.length) { e.preventDefault(); take(e.dataTransfer.files[0]); return; }
    const row = e.target.closest?.('[data-row]'), id = e.dataTransfer.getData(TYPE);
    if (!row || id === '') return;
    e.preventDefault(); s.tracks = addPart(s.tracks, +row.dataset.row, +id); placeAll(); renderSong();
  });
  if (globalThis.ResizeObserver) new ResizeObserver(() => { if (s.midi) rolls(); }).observe(root);
  render();
  return {
    take, state: s,
    // a file from the Presets section's drop box: opened here and brought into view; false when a song is open already
    open: async file => {
      if (s.midi || s.busy) return false;
      await take(file);
      root.scrollIntoView({block: 'start'}); $('songs-title').focus({preventScroll: true});
      return true;
    },
    // on connect: the songs on the OP-1, or that it needs an update first
    connected: async port => { try { await load(port); } catch (e) { log(`midi songs: ${e.message}`); } renderList(); },
  };
}
