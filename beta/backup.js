// Start clean (docs/clean-install-helper-2026-11-04.md E): the steps for back up, format, reinstall, and an optional
// copy of the OP-1's disk-mode folders to the computer through the File System Access API (Chrome / Edge; the button
// stays hidden elsewhere). Reads only TAPE, ALBUM, DRUM and SYNTH on the OP-1 disk and writes only into a new folder
// inside the one the user picks. The format itself happens on the OP-1, never from the page.
// copyFolders / verifyCopy take directory handles and have no other browser dependencies
// (tools/firmware/qa/backup_js_test.mjs runs them on fake handles in Node).
import {withAudio, MARKED_MAX} from './kitmirror.js';
export const FOLDERS = ['tape', 'album', 'drum', 'synth'];

// The four folders on the OP-1 disk, matched without case: {found: [[name, handle]], missing: [name]}
export async function findFolders(root) {
  const found = new Map();
  for await (const [name, handle] of root.entries())
    if (handle.kind === 'directory' && FOLDERS.includes(name.toLowerCase())) found.set(name.toLowerCase(), [name, handle]);
  return {found: FOLDERS.filter(f => found.has(f)).map(f => found.get(f)), missing: FOLDERS.filter(f => !found.has(f))};
}

// Copies a folder tree (hidden names such as .DS_Store left out); onFile(path, bytes) after each file. Under drum, a kit
// the OP-1 (kennel with kits without audio on the disk) shows without its audio gets the audio back when kits.read (op1push.js readKit) can fetch it;
// kits.full / kits.without list them.
async function copyTree(src, dst, path, onFile, signal, kits) {
  let files = 0, bytes = 0;
  for await (const [name, handle] of src.entries()) {
    if (signal?.aborted) throw Error('Copy stopped.');
    if (name.startsWith('.')) continue;
    if (handle.kind === 'directory') {
      const r = await copyTree(handle, await dst.getDirectoryHandle(name, {create: true}), `${path}/${name}`, onFile, signal, kits);
      files += r.files; bytes += r.bytes;
      continue;
    }
    let file = await handle.getFile();
    if (kits && /^drum\//i.test(path + '/') && file.size <= MARKED_MAX) {
      const k = await withAudio(new Uint8Array(await file.arrayBuffer()), kits.read);
      if (k.full) { kits.full.push(`${path}/${name}`); file = new Blob([k.bytes]); } else if (k.marked) kits.without.push(`${path}/${name}`);
    }
    const out = await (await dst.getFileHandle(name, {create: true})).createWritable();
    try { await out.write(file); } finally { await out.close(); }
    files++; bytes += file.size;
    onFile?.(`${path}/${name}`, file.size);
  }
  return {files, bytes};
}

export const backupName = (d = new Date()) => {
  const p = n => String(n).padStart(2, '0');
  return `op1-backup-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
};

// The OP-1's folders into dest/<backupName>: {name, files, bytes, folders, missing, kitsFull, kitsWithoutAudio} (the
// last two: paths of kits copied with their audio fetched over USB, and of kits copied without it)
// readKit: op1push.js session(port).readKit bound to a connected OP-1, or null (kits then copied as the disk shows them)
export async function copyFolders(root, dest, {onFile, signal, name = backupName(), readKit = null} = {}) {
  const {found, missing} = await findFolders(root);
  if (!found.length) throw Error("This doesn't look like the OP–1 disk: it has no tape, album, drum or synth folder.");
  const target = await dest.getDirectoryHandle(name, {create: true});
  let files = 0, bytes = 0;
  const kits = {read: readKit, full: [], without: []};
  for (const [folder, handle] of found) {
    const r = await copyTree(handle, await target.getDirectoryHandle(folder, {create: true}), folder, onFile, signal, kits);
    files += r.files; bytes += r.bytes;
  }
  return {name, files, bytes, folders: found.map(([f]) => f), missing, kitsFull: kits.full, kitsWithoutAudio: kits.without};
}

// Disk mode has no MIDI, so the kits' sounds come afterwards: every kit of paths (copyFolders' kitsWithoutAudio) in
// target (dest/<backupName>) written again with its audio from readKit. {full: [path], left: [path]}; a kit that can't be read keeps
// its small file and stays in left.
export async function fillKits(target, paths, readKit, {onKit} = {}) {
  const full = [], left = [];
  for (const path of paths) {
    onKit?.(path, full.length + left.length + 1, paths.length);
    const parts = path.split('/'), name = parts.pop(); let dir = target;
    for (const d of parts) dir = await dir.getDirectoryHandle(d);
    const handle = await dir.getFileHandle(name), k = await withAudio(new Uint8Array(await (await handle.getFile()).arrayBuffer()), readKit);
    if (!k.full) { left.push(path); continue; }
    const out = await handle.createWritable();
    try { await out.write(new Blob([k.bytes])); } finally { await out.close(); }
    full.push(path);
  }
  return {full, left};
}

// Every file of src again in dst with the same size: the paths that are missing or differ
export async function verifyCopy(src, dst, path = '') {
  const bad = [];
  for await (const [name, handle] of src.entries()) {
    if (name.startsWith('.')) continue;
    const here = path ? `${path}/${name}` : name;
    try {
      if (handle.kind === 'directory') bad.push(...await verifyCopy(handle, await dst.getDirectoryHandle(name), here));
      else if ((await handle.getFile()).size !== (await (await dst.getFileHandle(name)).getFile()).size) bad.push(here);
    } catch { bad.push(here); }
  }
  return bad;
}

const mb = n => n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e8 ? 0 : 1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`;

// The dialog: opened by every link to #start-clean, and as a backup alone by #back-up; Build firmware file hands over to the page's own button
// withKits(fn): connects to the OP-1 over USB and runs fn(readKit) (app.js); without it the kits stay without sound
export function initStartClean(doc = document, win = window, {withKits = null} = {}) {
  const $ = id => doc.getElementById(id), dialog = $('start-clean');
  if (!dialog) return;
  const open = e => { e?.preventDefault(); if (!dialog.open) dialog.showModal(); };
  // #back-up: the same dialog with only the backup in it (disk mode, copy); #start-clean: all the steps
  const show = backup => e => {
    if (!dialog.open) {
      for (const el of dialog.querySelectorAll('[data-clean]')) el.hidden = backup;
      $('start-clean-title').textContent = backup ? 'Back up your tapes and sounds' : 'Back up, format, install';
    }
    open(e);
  };
  for (const [hash, backup] of [['#start-clean', false], ['#back-up', true]]) {
    doc.querySelectorAll(`a[href="${hash}"]`).forEach(a => a.addEventListener('click', show(backup)));
    if (win.location?.hash === hash) show(backup)();
  }
  $('start-clean-close').onclick = () => dialog.close();
  $('start-clean-build').onclick = () => { dialog.close(); $('path-build')?.click(); };
  const copy = $('start-clean-copy'), kitsButton = $('start-clean-kits'), status = $('start-clean-status');
  if (typeof win.showDirectoryPicker !== 'function') { $('start-clean-assist').hidden = true; $('start-clean-hand').hidden = false; return; }
  const say = (text, error = false) => { status.textContent = text; status.classList.toggle('error', error); status.hidden = false; };
  const plural = n => `${n} drum kit${n === 1 ? '' : 's'}`;
  let pending = null;                                              // {target, paths}: copied kits still without their sound
  const waitKits = (target, paths) => { pending = paths.length ? {target, paths} : null; if (kitsButton) kitsButton.hidden = !pending || !withKits; };
  if (kitsButton) kitsButton.onclick = async () => {
    if (!pending) return;
    kitsButton.disabled = copy.disabled = true;
    try {
      say('Looking for your OP–1…');
      const {target, paths} = pending;
      const r = await withKits(readKit => fillKits(target, paths, readKit, {onKit: (path, n, of) => say(`Getting the kit sounds… ${n} of ${of}. ${path}`)}));
      waitKits(target, r.left);
      if (r.left.length) say(`${plural(r.left.length)} still without sound, for example ${r.left[0]}. Press the button to try again. Don't format yet.`, true);
      else say(`Done: ${plural(r.full.length)} saved with sound. Your backup is complete.`);
    } catch (e) { say(`${e?.message || String(e)} Your kits aren't backed up yet, so don't format. Leave disk mode, plug in USB and try again.`, true); }
    finally { kitsButton.disabled = copy.disabled = false; }
  };
  copy.onclick = async () => {
    copy.disabled = true; waitKits(null, []);
    try {
      say('Choose the OP–1 disk.');
      const root = await win.showDirectoryPicker({id: 'op1-disk', mode: 'read'});
      say('Now choose a folder on your computer to copy into.');
      const dest = await win.showDirectoryPicker({id: 'op1-backup', mode: 'readwrite'});
      let files = 0, bytes = 0;
      const r = await copyFolders(root, dest, {onFile: (path, n) => { files++; bytes += n; say(`Copying… ${files} files, ${mb(bytes)}. ${path}`); }});
      say(`Checking the copy… ${r.files} files, ${mb(r.bytes)}.`);
      const target = await dest.getDirectoryHandle(r.name), bad = [];
      for (const [folder, handle] of (await findFolders(root)).found)
        bad.push(...(await verifyCopy(handle, await target.getDirectoryHandle(folder))).map(p => `${folder}/${p}`).filter(p => !r.kitsFull.includes(p)));   /* (a kit with its audio put back is bigger) */
      if (bad.length) say(`${bad.length} file${bad.length === 1 ? '' : 's'} didn't copy right, for example ${bad[0]}. Try again, or copy the folders yourself.`, true);
      else {
        const done = `${r.files} files, ${mb(r.bytes)} in “${r.name}”.${r.missing.length ? ` No ${r.missing.join(' or ')} folder on the OP–1.` : ''}`, n = r.kitsWithoutAudio.length;
        waitKits(target, r.kitsWithoutAudio);
        if (n) say(`Copied ${done} One more step: the disk doesn't hold the sound of your ${plural(n)}. Eject it, wait for the tape screen, then press Get the kit sounds. Don't format before that.`);
        else say(`Done: ${done} Eject the OP–1 disk before you switch it off.`);
      }
    } catch (e) {
      if (e?.name === 'AbortError') say('Nothing copied. Choose the OP–1 disk and a folder to start again.');
      else say((e?.message || String(e)) + ' Copy the folders yourself if this keeps happening.', true);
    } finally { copy.disabled = false; }
  };
}
