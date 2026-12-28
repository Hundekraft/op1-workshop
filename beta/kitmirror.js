// Kits without audio on the OP-1 disk (kennel with kits without audio on the disk, kit-mirror part B; kennel kennel/kn_kit_mirror.c). Disk mode now
// shows each user kit as a small .aif: R246's own export with 0 frames, the "op-1" APPL with the kit's JSON, and a
// second APPL chunk, "kenl" + "kit 1 <row id> <path>" (the path it was exported to). The sample stays on the OP-1 in
// /yaffs2/user/audio/preset_drum/<folder>/<name>.raw and is read over USB (op1push.js session().readKit, devupd READ).
// Here: recognise such a file and build the full kit .aif R246's exporter writes (the same chunks, the marker left
// out, COMM's frame count and the SSND data filled in). Pure functions on Uint8Arrays (tests: tools/firmware/qa).
const str4 = (d, i) => String.fromCharCode(d[i], d[i + 1], d[i + 2], d[i + 3]);
const be32 = (d, i) => (d[i] << 24 | d[i + 1] << 16 | d[i + 2] << 8 | d[i + 3]) >>> 0;
const put32 = (d, i, v) => { d[i] = v >>> 24 & 255; d[i + 1] = v >>> 16 & 255; d[i + 2] = v >>> 8 & 255; d[i + 3] = v & 255; };
export const MARK_SIG = 'kenl', MARKED_MAX = 16384;

// the chunks of an AIFF / AIFC file: [{id, at, len, body}] (at: the chunk header), or null
export function chunks(d) {
  if (!d || d.length < 12 || str4(d, 0) !== 'FORM' || !['AIFC', 'AIFF'].includes(str4(d, 8))) return null;
  const out = [];
  for (let at = 12; at + 8 <= d.length;) {
    const id = str4(d, at), len = be32(d, at + 4);
    if (len > d.length - at - 8) return null;
    out.push({id, at, len, body: at + 8});
    at += 8 + len + (len & 1);
  }
  return out;
}

// a kit file written without its audio: {id, origin, folder, name, frames} or null (a full kit, a 0-frame kit someone
// made, anything else). folder / name: the kit's, from the path it was exported to (/drum/<folder>/<name>.aif)
export function markedKit(d) {
  if (!d || d.length > MARKED_MAX) return null;
  const cs = chunks(d);
  if (!cs) return null;
  const m = cs.find(c => c.id === 'APPL' && c.len >= 4 && str4(d, c.body) === MARK_SIG);
  const comm = cs.find(c => c.id === 'COMM' && c.len >= 6);
  if (!m || !comm || be32(d, comm.body + 2) !== 0) return null;
  const t = new TextDecoder().decode(d.subarray(m.body + 4, m.body + m.len)).trimEnd();
  const r = /^kit 1 (\d{1,9}) (\/[^\0]+)$/.exec(t);
  if (!r) return null;
  const p = /^\/drum\/([^/]+)\/([^/]+)\.aiff?$/i.exec(r[2]);
  if (!p) return null;
  return {id: +r[1], origin: r[2], folder: p[1], name: p[2], frames: 0};
}

// the wire path for devupd READ ("kit/<folder>/<name>", du.h du_read_path): null when the OP-1 would refuse it
export function readPath(folder, name) {
  const ok = s => s.length >= 1 && s.length <= 48 && !s.startsWith('.') && /^[\x20-\x7E]+$/.test(s) && !/[\\/]/.test(s);
  const p = `kit/${folder}/${name}`;
  return ok(folder) && ok(name) && p.length <= 64 ? p : null;
}

// the full kit .aif from the marked file and the sample (16-bit mono, as the .raw holds it: little-endian), as R246's
// exporter writes it: the marked file's chunks in order without the marker, COMM's frame count set, SSND's data after
// its offset / block-size words (big-endian samples for 'NONE' / AIFF, as they are for 'sowt')
export function fullKit(marked, raw) {
  const cs = chunks(marked);
  if (!cs || raw.length & 1) throw Error('not a kit file');
  const comm = cs.find(c => c.id === 'COMM'), ssnd = cs.find(c => c.id === 'SSND');
  if (!comm || !ssnd || ssnd.len < 8) throw Error('not a kit file');
  const aifc = str4(marked, 8) === 'AIFC', little = aifc && comm.len >= 22 && str4(marked, comm.body + 18) === 'sowt';
  const keep = cs.filter(c => !(c.id === 'APPL' && c.len >= 4 && str4(marked, c.body) === MARK_SIG));
  let size = 12;
  for (const c of keep) size += 8 + (c.id === 'SSND' ? 8 + raw.length : c.len + (c.len & 1));
  const out = new Uint8Array(size);
  out.set(marked.subarray(0, 12)); put32(out, 4, size - 8);
  let o = 12;
  for (const c of keep) {
    if (c.id === 'SSND') {
      out.set(marked.subarray(c.at, c.at + 16), o); put32(out, o + 4, 8 + raw.length);
      if (little) out.set(raw, o + 16);
      else for (let i = 0; i < raw.length; i += 2) { out[o + 16 + i] = raw[i + 1]; out[o + 17 + i] = raw[i]; }
      o += 16 + raw.length;
      continue;
    }
    const n = 8 + c.len + (c.len & 1);
    out.set(marked.subarray(c.at, c.at + n), o);
    if (c.id === 'COMM') put32(out, o + 10, raw.length / 2 / Math.max(1, out[o + 8] << 8 | out[o + 9]));
    o += n;
  }
  return out;
}

// the "op-1" APPL text of a kit file (the patch JSON), or null
export function kitJson(d) {
  const cs = chunks(d), a = cs?.find(c => c.id === 'APPL' && c.len >= 4 && str4(d, c.body) === 'op-1');
  return a ? new TextDecoder().decode(d.subarray(a.body + 4, a.body + a.len)).replace(/[\s\0]+$/, '') : null;
}

// a file from the disk with its kit audio put back when it is a kit without audio and readKit (op1push.js
// session().readKit, bound to a connected OP-1) can fetch the sample: {bytes, marked, full, error}. A failed read keeps
// the small file (error says why); the backup goes on.
export async function withAudio(bytes, readKit) {
  const m = markedKit(bytes);
  if (!m) return {bytes, marked: false, full: false, error: null};
  const p = readPath(m.folder, m.name);
  if (!readKit || !p) return {bytes, marked: true, full: false, error: p ? null : 'name too long to read'};
  try {
    const raw = await readKit(p);
    if (!raw) return {bytes, marked: true, full: false, error: null};
    return {bytes: fullKit(bytes, raw), marked: true, full: true, error: null};
  } catch (e) { return {bytes, marked: true, full: false, error: e?.message || String(e)}; }
}
