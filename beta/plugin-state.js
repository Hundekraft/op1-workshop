// Browser-local desired state. Restoring state never changes a device.
const PREFIX = 'beta:hundekraft-selection-v1:';
// bundles.js's stored keys, scoped the same way (a beta site prefixes PREFIX): own bundles per base, and the fold
export const BUNDLES_KEY = PREFIX.replace('selection-v1:', 'bundles-v1:'), BUNDLES_FOLD = PREFIX.replace('selection-v1:', 'bundles-fold');
const selections = new Map(), revisions = new Map();
export const newPluginState = () => ({schema: 1, revision: 0, files: [], removals: [], reviews: {}, toggles: {}, verification: null});
// Stage the removal of an own plugin file (app.js removeOwn). A removal is for a copy on the OP-1: with the device's
// inventory, a file it doesn't hold is only unsent (nothing staged); a staged one is never added twice. `needsDevice`
// (an oplug1 card's file): with no inventory there is no copy to know of, so nothing is staged either (the card's file
// was only ever fetched into this tab). Other own files keep staging without an inventory, as before.
// -> {removals (the list, a new one when staged), unsent}
export function stageRemoval(removals, {name, path, file}, inventory, {needsDevice = false, isOwnPath = () => true} = {}) {
  const entry = {name, path: path || file?.[0] || null};
  const matches = r => r.path === entry.path || !!r.name && r.name === name;
  const unsent = !!file && (inventory ? !inventory.records.some(r => isOwnPath(r.path) && matches(r)) : needsDevice);
  if (unsent || removals.some(r => (r.name || r.path) === (name || path))) return {removals, unsent};
  return {removals: [...removals, {...entry, file: file || null}], unsent};
}
const conflict = () => Object.assign(Error('Another workshop tab changed saved selections. Reload this tab before continuing.'), {name: 'StateConflictError'});
const record = v => !!v && typeof v === 'object' && !Array.isArray(v);
export function loadSelection(base) {
  const raw = localStorage.getItem(PREFIX + base);
  selections.set(base, raw);
  if (raw === null) return null;
  let v;
  try { v = JSON.parse(raw); } catch { v = undefined; }
  if (v === undefined || !record(v)) {          // not JSON, or not an object: nothing usable was saved; drop the entry
    localStorage.removeItem(PREFIX + base);
    selections.set(base, null);
    return null;
  }
  if (v.schema !== 1 || !record(v.inputs) || ![100, 300, 1024].includes(v.cap) || Object.values(v.inputs).some(x => typeof x !== 'boolean') ||
      v.bundles !== undefined && (!Array.isArray(v.bundles) || v.bundles.some(x => typeof x !== 'string')))
    throw Error('Unsupported saved selection; existing data was preserved');
  return v;
}
// bundles (3.4, optional): the bundles last applied with Use (bundles.js), by id; only written when there are some
export function saveSelection(base, inputs, cap, bundles = []) {
  const key = PREFIX + base, current = localStorage.getItem(key);
  if (!selections.has(base) || current !== selections.get(base)) throw conflict();
  const raw = JSON.stringify({schema: 1, inputs, cap, ...(bundles.length ? {bundles} : {})});
  if (raw !== current) localStorage.setItem(key, raw);
  selections.set(base, raw);
}
// Plugins retired from the workshop for a bundled replacement (3.3.1: the six ports; the catalog's reserved entries with
// replaced_by): {id, path: the file the workshop put on the OP-1 (content/<id>.knl), by: the replacement's id, name: its
// shown name}. planPlugins removes such a file whatever was ticked (op1push.js, retired). One retired with nothing
// replacing it (KASTLE since 3.4: reserved + "retired": true, no replaced_by) has by and name null; retiredFiles
// gives it the value true (the review shows "retired").
export function retiredPorts(catalog) {
  const all = catalog?.op1r_plugins || [];
  return all.filter(f => f.reserved && (f.replaced_by || f.retired)).map(f => ({id: f.id, path: `content/${f.id}.knl`, by: f.replaced_by || null,
    name: f.replaced_by ? (t => t?.oplug1 ? t.oplug1.split('/')[1] : t?.name)(all.find(g => g.id === f.replaced_by)) || f.replaced_by : null, oplug1: f.oplug1 || null}));
}
// (the bundled Opus files of the starter pack, fetched from oplug1 since 3.4, are reserved with "oplug1": owner/slug: no
// content/<id>.knl ever existed for them, so they are not in retiredFiles; their saved ticks move to the oplug1 card)
export const retiredFiles = catalog => Object.fromEntries(retiredPorts(catalog).filter(r => !r.oplug1).map(r => [r.path, r.name || true]));
// Saved catalog ticks (loadSelection inputs) that still name a retired plugin: the key goes, and its replacement takes
// the tick (a retired plugin left on ticks it; one left off unticks it unless the replacement has its own saved tick),
// as runtime.normalize maps a hidden one. A bundled Opus file fetched from oplug1 since 3.4 (reserved + "oplug1") hands its
// tick to that card ('oplug1:owner/slug'), the same way, with no notice. -> {inputs, moved: [[old id, replacement name]]
// of the ticked ones, oplug: [[old id, oplug1 key]] of the ones that moved to an oplug1 card}
export function migrateRetired(inputs, catalog) {
  const out = {...inputs}, moved = [], oplug = [];
  for (const r of retiredPorts(catalog)) {
    const key = 'plugin:' + r.id, to = r.oplug1 ? 'oplug1:' + r.oplug1 : 'plugin:' + r.by;
    if (!Object.hasOwn(out, key)) continue;
    if (!r.by && !r.oplug1) { delete out[key]; continue; }      // nothing replaces it (KASTLE since 3.4): the saved tick just goes
    if (r.oplug1) {
      const was = out[key] === true;
      delete out[key];
      if (was) out[to] = true;
      else if (!Object.hasOwn(inputs, to)) out[to] = false;
      oplug.push([r.id, r.oplug1]);
      continue;
    }
    const on = out[key] === true;
    delete out[key];
    if (on) { out[to] = true; moved.push([r.id, r.name]); }
    else if (!Object.hasOwn(inputs, to)) out[to] = false;
  }
  // a saved tick of a reserved entry that is not a port (castle, since 3.4) is dead too
  for (const f of catalog?.op1r_plugins || []) if (f.reserved && !f.replaced_by && !f.retired) delete out['plugin:' + f.id];
  return {inputs: out, moved, oplug};
}
// A plugin that needs another (catalog "needs": FLUX needs HITS since 3.4; runtime.normalize and the build refuse a
// choice without it) moves with it: ticking one ticks what it needs, unticking one unticks what needs it.
// ticked: Set of catalog ids that are on; changed: the id the person just clicked (null after a restore: only the needs
// are added). -> the settled Set.
export function settleNeeds(ticked, catalog, changed = null) {
  const all = catalog?.op1r_plugins || [], out = new Set(ticked), needs = id => all.find(f => f.id === id)?.needs || [];
  if (changed && !out.has(changed)) {
    for (let again = true; again;) { again = false; for (const f of all) if (out.has(f.id) && needs(f.id).some(n => !out.has(n))) { out.delete(f.id); again = true; } }
  } else {
    for (let again = true; again;) { again = false; for (const id of [...out]) for (const n of needs(id)) if (!out.has(n)) { out.add(n); again = true; } }
  }
  for (const f of all) if (f.part_of && out.has(f.part_of) && !partsOf(f.part_of, catalog).some(p => out.has(p.id))) for (const p of partsOf(f.part_of, catalog)) out.add(p.id);
  return out;
}
// PLATTER's instruments (catalog "part_of"): files of their own with a box in the popup, not a card. They go with PLATTER, and
// it always has one: with none ticked (choices from before the split, or a bundle that only names PLATTER) all of them are.
export const partsOf = (id, catalog) => (catalog?.op1r_plugins || []).filter(f => f.part_of === id);
export function withParts(hidden, catalog) {
  const all = catalog?.op1r_plugins || [], out = new Set(hidden);
  for (const f of all) if (f.part_of && hidden.includes(f.part_of)) out.add(f.id);
  for (const f of all) if (f.part_of && !out.has(f.part_of) && partsOf(f.part_of, catalog).every(p => out.has(p.id))) throw Error(`${f.part_of} needs at least one of ${partsOf(f.part_of, catalog).map(p => p.id).join(', ')}`);
  return all.filter(f => out.has(f.id)).map(f => f.id);
}
let database;
function open() {
  if (!database) {
    const pending = new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => fail(Error('Plugin storage did not respond. Close other workshop tabs and reload.')), 8000);
      const fail = e => { if (!settled) { settled = true; clearTimeout(timer); reject(e); } };
      const r = indexedDB.open('beta:hundekraft-own-plugins', 1);
      r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains('states')) r.result.createObjectStore('states'); };
      r.onsuccess = () => {
        if (settled) { r.result.close(); return; }
        settled = true; clearTimeout(timer);
        r.result.onversionchange = () => { r.result.close(); database = undefined; };
        r.result.onclose = () => { database = undefined; };
        resolve(r.result);
      };
      r.onerror = () => fail(r.error);
      r.onblocked = () => fail(Error('Close other workshop tabs to unlock plugin storage'));
    });
    database = pending;
    pending.catch(() => { if (database === pending) database = undefined; });
  }
  return database;
}
export async function loadPlugins(base) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('states', 'readonly'), r = tx.objectStore('states').get(base);
    tx.oncomplete = () => {
      const v = r.result || newPluginState(), revision = v.revision ?? 0;
      if (!Number.isSafeInteger(revision) || revision < 0) { reject(Error('Invalid saved plugin revision')); return; }
      revisions.set(base, revision); resolve(v);
    };
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || Error('Plugin storage read was interrupted'));
  });
}
let writes = Promise.resolve();
export function savePlugins(base, state) {
  const snapshot = structuredClone(state);
  const task = writes.catch(() => {}).then(async () => {
    if (!revisions.has(base)) throw Error('Saved plugins were not loaded; existing data was preserved');
    const expected = revisions.get(base), db = await open();
    await new Promise((resolve, reject) => {
      // Compare and write inside one transaction so two tabs cannot overwrite each other.
      const tx = db.transaction('states', 'readwrite'), store = tx.objectStore('states');
      let failure;
      const r = store.get(base);
      r.onsuccess = () => {
        if ((r.result?.revision ?? 0) !== expected) { failure = conflict(); tx.abort(); return; }
        snapshot.revision = expected + 1; store.put(snapshot, base);
      };
      tx.oncomplete = () => { revisions.set(base, expected + 1); resolve(); };
      tx.onerror = () => reject(failure || tx.error);
      tx.onabort = () => reject(failure || tx.error || Error('Plugin storage write was interrupted'));
    });
  });
  writes = task; return task;
}
export const providerSignature = e => JSON.stringify([e.name, e.path || null, e.crc ?? null, e.version || '', e.claimsKnown,
  (e.claims || []).map(c => typeof c === 'string' ? c : c.name).sort()]);
// The same OP-1 as when the review was drawn? Tape space is left out: every read counts it anew, so a save or a recording moves
// it, and Send went back to the review without a word (beta 28, forum t/32216 #430). So is what each screen takes: it comes
// when the page is first shown on the OP-1
export function sameInventory(a, b) {
  const rest = ({space, records, ...inv}) => JSON.stringify([inv, records?.map(({screen, ...r}) => r)]);
  return rest(a || {}) === rest(b || {});
}
export const reviewSignature = (inv, entries) => JSON.stringify([inv?.core || null,
  entries.map(providerSignature).sort()]);

// Workshop files this selection leaves out, as plugins/ paths: an install keeps plugins/ (docs/sysex-update.md), so an old
// copy of a plugin that is unticked now (PERFORM from an earlier beta) can still sit there and load. planPlugins stale
// removes it, shown in the review. c: validateChoices' result (hidden: unticked op1r_plugins ids; per group: ticked ids).
// Always-on and retired entries are never listed.
export function unticked(catalog, c) {
  const out = [];
  for (const group of ['synths', 'effects', 'utilities', 'op1r_plugins']) for (const f of catalog?.[group] || []) {
    if (f.reserved || f.always) continue;
    const on = group === 'op1r_plugins' ? !(c?.hidden || []).includes(f.id) : (c?.[group] || []).includes(f.id);
    if (!on) for (const name of [f.file, ...(f.files || [])].filter(Boolean)) out.push('plugins/' + name);
  }
  return out;
}
