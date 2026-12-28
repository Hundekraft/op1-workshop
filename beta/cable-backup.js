// Back up and restore over the USB cable (docs/ports/opus-beta5-core-features-2026-11-23.md item 5). The OP-1 in disk
// mode shows its tape, album, drum and synth folders; this reads them into one .zip (stored, not compressed) with a
// manifest, and writes them back from such a zip. The browser can't read plugin files over the update protocol, so the
// archive holds what disk mode shows plus, when the page has seen the OP-1's plugin list, that list as information.
// Never in the archive: firmware files, keys, hidden files. Restore never deletes anything, skips files changed on
// the OP-1 since the backup unless asked, checks each file after writing and says exactly what it did.
// Everything below the UI takes File System Access handles and Blobs, so tools/firmware/qa/cable_backup_js_test.mjs
// runs it on fakes in Node.
import {crc32} from './op1push.js';
import {FOLDERS, findFolders} from './backup.js';
import {withAudio, markedKit, kitJson, MARKED_MAX} from './kitmirror.js';

export const FORMAT = 'op1-workshop-backup', VERSION = 1, MANIFEST = 'manifest.json', PREFIX = 'disk/';
export const CHUNK = 1 << 20, FAT_SLACK_MS = 2000, ZIP_MAX = 0xFFFFFFFF;

export class Cancelled extends Error { constructor() { super('Stopped.'); this.cancelled = true; } }
const stopCheck = signal => { if (signal?.aborted) throw new Cancelled(); };
const hex = n => (n >>> 0).toString(16).padStart(8, '0');
const mb = n => n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e8 ? 0 : 1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`;
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
export const sizeText = mb;

// TE's own firmware never goes into an archive, and never comes out of one
export const isFirmwareName = n => /\.(op1|ldr)$/i.test(n) || /te[-_]?boot/i.test(n);
// a path inside the archive's disk/ tree: four folders, no tricks, no hidden names
export function pathOk(p) {
  if (typeof p !== 'string' || p.length > 240 || /[\u0000-\u001f\\]/.test(p)) return false;
  const seg = p.split('/');
  return seg.length >= 2 && seg.every(s => s && s !== '.' && s !== '..' && !s.startsWith('.') && s.length <= 100) &&
    FOLDERS.includes(seg[0].toLowerCase()) && !isFirmwareName(seg[seg.length - 1]);
}

async function bytesOf(blob, a, b) { return new Uint8Array(await blob.slice(a, b).arrayBuffer()); }
async function crcOfBlob(blob, signal) {
  let crc = 0;
  for (let at = 0; at < blob.size; at += CHUNK) { stopCheck(signal); crc = crc32(await bytesOf(blob, at, at + CHUNK), crc); }
  return crc;
}

// ---- reading the OP-1's disk ----
// [{path, size, mtime, handle}] under the four folders (matched without case), hidden and firmware names left out
export async function scanDisk(root, {signal, onFile} = {}) {
  const {found, missing} = await findFolders(root), out = [];
  async function walk(dir, base) {
    for await (const [name, handle] of dir.entries()) {
      stopCheck(signal);
      if (name.startsWith('.') || isFirmwareName(name)) continue;
      const path = `${base}/${name}`;
      if (handle.kind === 'directory') { await walk(handle, path); continue; }
      const f = await handle.getFile();
      out.push({path, size: f.size, mtime: f.lastModified || 0, handle});
      onFile?.(path, out.length);
    }
  }
  for (const [name, handle] of found) await walk(handle, name);
  out.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return {files: out, missing};
}

// ---- the zip: stored entries, data descriptors, a central directory at the end ----
const dosTime = d => (d.getHours() << 11 | d.getMinutes() << 5 | d.getSeconds() >> 1) & 0xFFFF;
const dosDate = d => Math.max(0, (d.getFullYear() - 1980)) << 9 | (d.getMonth() + 1) << 5 | d.getDate();
const u16 = n => [n & 255, n >> 8 & 255], u32 = n => [n & 255, n >>> 8 & 255, n >>> 16 & 255, n >>> 24 & 255];

export class ZipWriter {
  constructor(sink) { this.sink = sink; this.offset = 0; this.entries = []; }
  async put(bytes) { await this.sink.write(bytes); this.offset += bytes.length; if (this.offset > ZIP_MAX) throw Error('The backup is bigger than a zip file can hold (4 GB).'); }
  // blob: a File or Blob; returns {size, crc}. A file that changes size while it is read is an error.
  async addFile(name, blob, mtime = Date.now(), {signal, onBytes} = {}) {
    const nm = new TextEncoder().encode(name), d = new Date(mtime || Date.now()), at = this.offset, time = dosTime(d), date = dosDate(d);
    await this.put(Uint8Array.from([...u32(0x04034b50), ...u16(20), ...u16(0x0808), ...u16(0), ...u16(time), ...u16(date), ...u32(0), ...u32(0), ...u32(0), ...u16(nm.length), ...u16(0), ...nm]));
    let crc = 0, size = 0;
    for (let a = 0; a < blob.size; a += CHUNK) {
      stopCheck(signal);
      const b = await bytesOf(blob, a, a + CHUNK);
      crc = crc32(b, crc); size += b.length;
      await this.put(b); onBytes?.(b.length);
    }
    if (size !== blob.size) throw Error(`${name} changed while it was being read.`);
    await this.put(Uint8Array.from([...u32(0x08074b50), ...u32(crc), ...u32(size), ...u32(size)]));
    this.entries.push({name, nm, crc, size, at, time, date});
    return {size, crc};
  }
  async addText(name, text) { return this.addFile(name, new Blob([text])); }
  async finish() {
    const start = this.offset;
    for (const e of this.entries)
      await this.put(Uint8Array.from([...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0x0808), ...u16(0), ...u16(e.time), ...u16(e.date), ...u32(e.crc), ...u32(e.size), ...u32(e.size),
        ...u16(e.nm.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(e.at), ...e.nm]));
    const n = this.entries.length;
    await this.put(Uint8Array.from([...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(n), ...u16(n), ...u32(this.offset - start), ...u32(start), ...u16(0)]));
  }
}

// {entries: Map name -> {name, size, crc, at}, data(entry) -> Blob}; only archives made here (stored entries)
export async function readZip(blob) {
  const bad = () => Error("This isn't a backup made by the workshop.");
  if (blob.size < 22) throw bad();
  const tail = await bytesOf(blob, Math.max(0, blob.size - 70000), blob.size), tv = new DataView(tail.buffer);
  let e = -1;
  for (let i = tail.length - 22; i >= 0; i--) if (tv.getUint32(i, true) === 0x06054b50) { e = i; break; }
  if (e < 0) throw bad();
  const n = tv.getUint16(e + 10, true), cdSize = tv.getUint32(e + 12, true), cdAt = tv.getUint32(e + 16, true);
  if (cdSize === 0xFFFFFFFF || cdAt === 0xFFFFFFFF || cdAt + cdSize > blob.size) throw bad();
  const cd = await bytesOf(blob, cdAt, cdAt + cdSize), v = new DataView(cd.buffer), entries = new Map();
  let p = 0;
  for (let i = 0; i < n; i++) {
    if (p + 46 > cd.length || v.getUint32(p, true) !== 0x02014b50) throw bad();
    const method = v.getUint16(p + 10, true), crc = v.getUint32(p + 16, true), size = v.getUint32(p + 20, true), usize = v.getUint32(p + 24, true),
      nameLen = v.getUint16(p + 28, true), extra = v.getUint16(p + 30, true), comment = v.getUint16(p + 32, true), at = v.getUint32(p + 42, true);
    if (method !== 0 || size !== usize) throw Error('This backup is compressed in a way the workshop does not read.');
    const name = new TextDecoder().decode(cd.subarray(p + 46, p + 46 + nameLen));
    entries.set(name, {name, size, crc, at});
    p += 46 + nameLen + extra + comment;
  }
  return {
    entries,
    async data(en) {
      const h = new DataView((await bytesOf(blob, en.at, en.at + 30)).buffer);
      if (h.getUint32(0, true) !== 0x04034b50) throw bad();
      const start = en.at + 30 + h.getUint16(26, true) + h.getUint16(28, true);
      if (start + en.size > blob.size) throw Error('This backup file is cut short.');
      return blob.slice(start, start + en.size);
    }
  };
}

// ---- the manifest ----
// device: what the page last read from the OP-1 over the update protocol (information only), or null
export function buildManifest(files, {created = new Date(), firmware = null, device = null, workshop = null} = {}) {
  const list = files.map(f => ({path: f.path, size: f.size, crc32: hex(f.crc), mtime: f.mtime || 0}));
  return {format: FORMAT, version: VERSION, created: created.toISOString(), workshop, firmware, hash: 'crc32', source: 'disk mode',
    folders: [...new Set(list.map(f => f.path.split('/')[0].toLowerCase()))].sort(),
    files: list, fileCount: list.length, totalBytes: list.reduce((s, f) => s + f.size, 0), device};
}
// the manifest of a read archive, checked against its entries; throws a plain message
export async function readManifest(zip) {
  const en = zip.entries.get(MANIFEST);
  if (!en) throw Error("This isn't a backup made by the workshop.");
  let m;
  try { m = JSON.parse(await (await zip.data(en)).text()); } catch { throw Error('The backup list inside this file is damaged.'); }
  if (m?.format !== FORMAT || !Array.isArray(m.files)) throw Error("This isn't a backup made by the workshop.");
  if (m.version > VERSION) throw Error('This backup comes from a newer workshop. Open the newest workshop to restore it.');
  const seen = new Set();
  for (const f of m.files) {
    if (!pathOk(f.path)) throw Error(`The backup lists a path the workshop won't write: ${String(f.path).slice(0, 60)}.`);
    const key = f.path.toLowerCase();
    if (seen.has(key)) throw Error(`The backup lists ${f.path} twice.`);
    seen.add(key);
    const en2 = zip.entries.get(PREFIX + f.path);
    if (!en2) throw Error(`The backup lists ${f.path} but the file isn't in it.`);
    if (en2.size !== f.size || hex(en2.crc) !== f.crc32) throw Error(`${f.path} doesn't match the backup list.`);
  }
  return m;
}

// ---- backup ----
// readKit: op1push.js session(port).readKit bound to a connected OP-1 (kennel with kits without audio on the disk), or null. Disk mode shows user kits
// without their audio (kitmirror.js); with readKit each such kit goes into the archive as the full .aif R246 exports,
// its sample read over USB. The result lists kitsFull (sound fetched) and kitsWithoutAudio (copied as the disk shows).
export async function backupToZip(root, sink, {device = null, firmware = null, workshop = null, now = new Date(), signal, onProgress, readKit = null} = {}) {
  const {files, missing} = await scanDisk(root, {signal, onFile: (p, n) => onProgress?.({stage: 'scan', path: p, files: n})});
  if (!files.length) throw Error("This doesn't look like the OP–1 disk: it has no tape, album, drum or synth files.");
  const total = files.reduce((s, f) => s + f.size, 0), zip = new ZipWriter(sink), done = [];
  let bytes = 0, n = 0;
  const kitsFull = [], kitsWithoutAudio = [];
  for (const f of files) {
    let blob = await f.handle.getFile();
    if (/^drum\//i.test(f.path) && blob.size <= MARKED_MAX) {
      onProgress?.({stage: 'kit', path: f.path, files: n, total: files.length, bytes, totalBytes: total});
      const k = await withAudio(new Uint8Array(await blob.arrayBuffer()), readKit);
      if (k.full) { kitsFull.push(f.path); blob = new Blob([k.bytes]); } else if (k.marked) kitsWithoutAudio.push(f.path);
    }
    const r = await zip.addFile(PREFIX + f.path, blob, f.mtime, {signal, onBytes: k => { bytes += k; onProgress?.({stage: 'copy', path: f.path, files: n, total: files.length, bytes, totalBytes: total}); }});
    done.push({path: f.path, size: r.size, crc: r.crc, mtime: f.mtime}); n++;
  }
  const manifest = buildManifest(done, {created: now, device, firmware, workshop});
  await zip.addText(MANIFEST, JSON.stringify(manifest, null, 1));
  await zip.finish();
  return {manifest, missing, kitsFull, kitsWithoutAudio};
}

// every entry (or only the paths in `only`) read and its CRC compared: the paths that don't match
export async function checkArchive(zip, manifest, {only = null, signal, onProgress} = {}) {
  const bad = [], list = manifest.files.filter(f => !only || only.has(f.path));
  let n = 0;
  for (const f of list) {
    stopCheck(signal);
    const crc = await crcOfBlob(await zip.data(zip.entries.get(PREFIX + f.path)), signal);
    if (hex(crc) !== f.crc32) bad.push(f.path);
    onProgress?.({stage: 'check', path: f.path, files: ++n, total: list.length});
  }
  return bad;
}

// a full kit from a backup and the OP-1's copy of it without audio (kennel with kits without audio on the disk): the same kit settings (the "op-1"
// JSON). The sound itself can't be compared from the disk; the OP-1 keeps its own.
export async function kitMatches(backupBlob, deviceBlob) {
  if (deviceBlob.size > MARKED_MAX) return false;
  const dev = new Uint8Array(await deviceBlob.arrayBuffer());
  if (!markedKit(dev)) return false;
  const a = kitJson(new Uint8Array(await backupBlob.arrayBuffer())), b = kitJson(dev);
  return a !== null && a === b;
}

// ---- restore ----
// manifest + what is on the OP-1 now -> one row per backup file. status: new (not on the OP-1), same (same bytes),
// newer (differs and the OP-1's copy was changed after the backup), older (differs, not changed since).
// crcOf(path) reads the OP-1's copy; asked only when the sizes match. kitSame(manifestFile, deviceFile): the device's
// file is the same kit shown without its audio (kitMatches), so it counts as same and the kit isn't written back.
export async function planRestore(manifest, device, crcOf, {signal, kitSame = null} = {}) {
  const have = new Map(device.map(d => [d.path.toLowerCase(), d])), items = [];
  for (const f of manifest.files) {
    const d = have.get(f.path.toLowerCase());
    let status;
    if (!d) status = 'new';
    else if (d.size === f.size && hex(await crcOf(d.path, signal)) === f.crc32) status = 'same';
    else if (kitSame && d.size <= MARKED_MAX && await kitSame(f, d)) status = 'same';
    else status = d.mtime > f.mtime + FAT_SLACK_MS ? 'newer' : 'older';
    items.push({path: f.path, size: f.size, crc: parseInt(f.crc32, 16) >>> 0, status, deviceSize: d?.size ?? null, deviceMtime: d?.mtime ?? null, handle: d?.handle ?? null});
  }
  const backupPaths = new Set(manifest.files.map(f => f.path.toLowerCase()));
  return {items, onlyOnDevice: device.filter(d => !backupPaths.has(d.path.toLowerCase())).length};
}
// the rows a restore writes: new and older always, newer only when asked, same never
export const rowsToWrite = (plan, {overwriteNewer = false} = {}) => plan.items.filter(i => i.status === 'new' || i.status === 'older' || (overwriteNewer && i.status === 'newer'));
export function planSummary(plan, opts = {}) {
  const c = {new: 0, same: 0, newer: 0, older: 0}, w = rowsToWrite(plan, opts);
  for (const i of plan.items) c[i.status]++;
  const lines = [`${plural(w.length, 'file')} (${mb(w.reduce((s, i) => s + i.size, 0))}) will be written.`];
  if (c.new) lines.push(`${plural(c.new, 'file')} not on the OP–1 now.`);
  if (c.older) lines.push(`${plural(c.older, 'file')} differ from the backup and haven't changed on the OP–1 since.`);
  if (c.newer) lines.push(opts.overwriteNewer ? `${plural(c.newer, 'file')} changed on the OP–1 after the backup will be replaced.` : `${plural(c.newer, 'file')} changed on the OP–1 after the backup will be left alone.`);
  if (c.same) lines.push(`${plural(c.same, 'file')} already match and are skipped.`);
  if (plan.onlyOnDevice) lines.push(`${plural(plan.onlyOnDevice, 'file')} on the OP–1 aren't in the backup. They stay as they are. Nothing is deleted.`);
  return lines;
}

async function dirFor(root, path, top) {
  const seg = path.split('/'); let dir = top.get(seg[0].toLowerCase());
  if (!dir) dir = await root.getDirectoryHandle(seg[0], {create: true});
  for (const s of seg.slice(1, -1)) dir = await dir.getDirectoryHandle(s, {create: true});
  return [dir, seg[seg.length - 1]];
}

// Writes the rows from the archive, one file at a time, each read back and compared; stops at the first failure or
// at a stop. A file is written through a writable that replaces the old one only on close, so a file that was being
// written when it stopped is unchanged. The report says exactly what happened (restoreText words it).
export async function applyRestore(root, zip, rows, {signal, onProgress} = {}) {
  const top = new Map((await findFolders(root)).found.map(([n, h]) => [n.toLowerCase(), h]));
  const rep = {written: [], unverified: [], failed: null, inProgress: null, inProgressSafe: true, notReached: [], cancelled: false, total: rows.length, bytes: 0};
  let i = 0, bytes = 0;
  const totalBytes = rows.reduce((s, r) => s + r.size, 0);
  for (; i < rows.length; i++) {
    const r = rows[i], en = zip.entries.get(PREFIX + r.path);
    let w = null, stage = 'write';
    try {
      stopCheck(signal);
      const src = await zip.data(en), [dir, name] = await dirFor(root, r.path, top);
      const fh = await dir.getFileHandle(name, {create: true});
      w = await fh.createWritable();
      let crc = 0;
      for (let a = 0; a < src.size; a += CHUNK) {
        stopCheck(signal);
        const b = await bytesOf(src, a, a + CHUNK);
        crc = crc32(b, crc);
        await w.write(b); bytes += b.length;
        onProgress?.({stage: 'write', path: r.path, files: i, total: rows.length, bytes, totalBytes});
      }
      if (crc !== r.crc) { stage = 'archive'; throw Error('the backup copy of this file is damaged'); }
      await w.close(); w = null;
      stage = 'verify';                                        // not stoppable: a written file is always checked
      const back = await fh.getFile();
      if (back.size !== r.size || await crcOfBlob(back) !== r.crc) {
        rep.unverified.push(r.path); rep.failed = {path: r.path, stage, message: "it was written but doesn't match the backup"}; i++; break;
      }
      rep.written.push(r.path); rep.bytes += r.size;
    } catch (e) {
      if (w) { try { await w.abort(); } catch { rep.inProgressSafe = false; } }
      rep.inProgress = stage === 'verify' ? null : r.path;
      if (e?.cancelled) rep.cancelled = true;
      else rep.failed = {path: r.path, stage, message: e?.message || String(e)};
      i++; break;
    }
  }
  rep.notReached = rows.slice(i).map(r => r.path);
  return rep;
}

export function restoreText(rep, skipped = {}) {
  const list = (a, n = 3) => a.slice(0, n).join(', ') + (a.length > n ? ` and ${a.length - n} more` : '');
  if (!rep.failed && !rep.cancelled) {
    const s = [skipped.same && `${plural(skipped.same, 'file')} already matched`, skipped.newer && `${plural(skipped.newer, 'file')} changed since the backup were left alone`].filter(Boolean);
    return `Restored ${plural(rep.written.length, 'file')} (${mb(rep.bytes)}) and checked each against the backup.${s.length ? ' ' + s.join(', ') + '.' : ''} Nothing was deleted.`;
  }
  const out = [rep.cancelled ? 'Stopped.' : `Stopped at ${rep.failed.path}: ${rep.failed.message}.`];
  out.push(rep.written.length ? `${plural(rep.written.length, 'file')} written and checked (${list(rep.written)}).` : rep.unverified.length ? '' : 'No file on the OP–1 was changed.');
  if (rep.unverified.length) out.push(`${list(rep.unverified)} was written but doesn't match the backup, so it may be damaged. Restore again to replace it.`);
  if (rep.inProgress) out.push(rep.inProgressSafe ? `${rep.inProgress} was being written and is as it was before.` : `${rep.inProgress} was being written and may be incomplete.`);
  if (rep.notReached.length) out.push(`${plural(rep.notReached.length, 'file')} not written (${list(rep.notReached)}).`);
  out.push('Nothing was deleted.');
  return out.filter(Boolean).join(' ');
}

// what the page last read from the OP-1's plugin list, kept in the manifest as information only
export function deviceInfo(inv) {
  if (!inv?.records) return null;
  return {note: 'Plugin list the workshop last read from the OP–1. The backup holds no plugin files; Check installed plugins puts them back.',
    core: inv.core ? {crc: hex(inv.core.crc)} : null,
    plugins: inv.records.map(r => ({kind: r.kind, name: r.name, path: r.path, size: r.size, crc: hex(r.crc)})), off: inv.off || [], offBoot: inv.offBoot || []};
}

export const backupFileName = (d = new Date()) => {
  const p = n => String(n).padStart(2, '0');
  return `op1-backup-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.zip`;
};

// ---- the Back up or restore panel (the task hub's #backup, hub.js) ----
// getKitReader: () => readKit (op1push.js session(port).readKit of a connected OP-1) or null
export function initCableBackup(doc = document, win = window, {getInventory = () => null, getFirmware = () => null, workshop = null, getKitReader = () => null} = {}) {
  const $ = id => doc.getElementById(id), panel = $('cable-backup');
  if (!panel) return;
  if (typeof win.showDirectoryPicker !== 'function' || typeof win.showSaveFilePicker !== 'function') {
    $('cb-actions').hidden = true; $('cb-unsupported').hidden = false; return;
  }
  const status = $('cb-status'), summary = $('cb-summary'), stop = $('cb-stop');
  let abort = null, restoreState = null;
  const say = (t, error = false) => { status.textContent = t; status.classList.toggle('error', error); status.hidden = false; };
  const busy = on => { for (const id of ['cb-backup', 'cb-pick', 'cb-restore']) $(id).disabled = on; stop.hidden = !on; };
  const progress = p => {
    if (p.stage === 'scan') say(`Looking at the OP–1… ${p.files} files`);
    else if (p.stage === 'kit') say(`Getting the sound of ${p.path} over USB…`);
    else if (p.stage === 'check') say(`Checking… ${p.files} of ${p.total}. ${p.path}`);
    else say(`${p.stage === 'write' ? 'Writing' : 'Copying'}… ${mb(p.bytes)} of ${mb(p.totalBytes)}. ${p.path}`);
  };
  stop.onclick = () => abort?.abort();
  const run = async fn => {
    abort = new AbortController(); busy(true);
    try { await fn(abort.signal); } catch (e) {
      if (e?.name === 'AbortError') say('Nothing was chosen, so nothing changed.');
      else if (e?.cancelled) say('Stopped.', true);
      else say((e?.message || String(e)), true);
    } finally { busy(false); abort = null; $('cb-restore').disabled = !restoreState; }
  };

  $('cb-backup').onclick = () => run(async signal => {
    say('Choose the OP–1 disk.');
    const root = await win.showDirectoryPicker({id: 'op1-disk', mode: 'read'});
    say('Choose where to save the backup.');
    const handle = await win.showSaveFilePicker({id: 'op1-backup', suggestedName: backupFileName(), types: [{description: 'OP–1 backup', accept: {'application/zip': ['.zip']}}]});
    const sink = await handle.createWritable();
    let result;
    try { result = await backupToZip(root, sink, {device: deviceInfo(getInventory()), firmware: getFirmware(), workshop, signal, onProgress: progress, readKit: getKitReader()}); await sink.close(); }
    catch (e) { try { await sink.abort(); } catch { /* already closed */ } throw e; }
    say('Checking the saved file…');
    const file = await handle.getFile(), zip = await readZip(file), manifest = await readManifest(zip);
    const bad = await checkArchive(zip, manifest, {signal, onProgress: progress});
    if (bad.length) { say(`${plural(bad.length, 'file')} didn't save right, for example ${bad[0]}. Try again.`, true); return; }
    const m = result.manifest;
    const nk = result.kitsWithoutAudio.length;
    say(`Done: ${plural(m.fileCount, 'file')}, ${mb(m.totalBytes)}, saved as ${handle.name} and checked.${result.missing.length ? ` No ${result.missing.join(' or ')} folder on the OP–1.` : ''}${nk ? ` ${plural(nk, 'drum kit')} saved without sound: the OP–1 keeps kit samples off the disk. Connect the OP–1 over USB and back up again to include them.` : ''} Eject the OP–1 disk before you switch it off.`, !!nk);
  });

  $('cb-pick').onclick = () => run(async signal => {
    restoreState = null; summary.hidden = true;
    const [fh] = await win.showOpenFilePicker({id: 'op1-backup', types: [{description: 'OP–1 backup', accept: {'application/zip': ['.zip']}}]});
    const file = await fh.getFile(), zip = await readZip(file), manifest = await readManifest(zip);
    say('Choose the OP–1 disk.');
    const root = await win.showDirectoryPicker({id: 'op1-disk', mode: 'readwrite'});
    say('Comparing with the OP–1…');
    const disk = await scanDisk(root, {signal, onFile: (p, n) => progress({stage: 'scan', files: n})});
    const plan = await planRestore(manifest, disk.files, async p => crcOfBlob(await disk.files.find(d => d.path === p).handle.getFile(), signal),
      {signal, kitSame: async (f, d) => kitMatches(await zip.data(zip.entries.get(PREFIX + f.path)), await d.handle.getFile())});
    restoreState = {root, zip, manifest, plan, file};
    render();
    say(`Backup from ${new Date(manifest.created).toLocaleString()}: ${plural(manifest.fileCount, 'file')}, ${mb(manifest.totalBytes)}.`);
  });
  const render = () => {
    const opts = {overwriteNewer: $('cb-newer').checked}, lines = planSummary(restoreState.plan, opts);
    summary.replaceChildren(...lines.map(t => Object.assign(doc.createElement('li'), {textContent: t})));
    summary.hidden = false; $('cb-newer-row').hidden = !restoreState.plan.items.some(i => i.status === 'newer');
    $('cb-restore').disabled = !rowsToWrite(restoreState.plan, opts).length;
  };
  $('cb-newer').onchange = () => restoreState && render();
  $('cb-restore').onclick = () => run(async signal => {
    const {root, zip, manifest, plan} = restoreState, opts = {overwriteNewer: $('cb-newer').checked}, rows = rowsToWrite(plan, opts);
    say('Checking the backup file before writing anything…');
    const bad = await checkArchive(zip, manifest, {only: new Set(rows.map(r => r.path)), signal, onProgress: progress});
    if (bad.length) { say(`The backup file is damaged (${bad[0]}). Nothing was written to the OP–1.`, true); return; }
    const rep = await applyRestore(root, zip, rows, {signal, onProgress: progress});
    const c = {same: 0, newer: 0};
    for (const i of plan.items) if (i.status in c && !(i.status === 'newer' && opts.overwriteNewer)) c[i.status]++;
    say(restoreText(rep, c) + (rep.failed || rep.cancelled ? '' : ' Eject the OP–1 disk before you switch it off.'), !!rep.failed);
    restoreState = null; summary.hidden = true;
  });
}
