// Bundles (3.4, docs/design/bundles/spec.md): themed sets of workshop ticks (catalog.json 'bundles' and 'everyday') and
// the person's own bundles, kept in this browser and saved to / loaded from a .json file. Pure functions plus one
// localStorage record, so Node can test them (tools/firmware/qa/bundles_js_test.mjs). A bundle changes ticks only:
// own plugin files, always-in plugins and built-ins are never part of one, and nothing here reaches a device.
// Pick ids are the page's (app.js inputKey): 'plugin:<id>', 'synths:<id>', 'effects:<id>', 'utilities:<id>'.
// Copyright (C) 2026 Hundekraft. GPL-3.0-or-later.
export const KIND = 'hundekraft-bundle';
export const NAME_MAX = 32;
export const FILE_MAX = 256 * 1024;
// the same error saveSelection throws (plugin-state.js): another tab wrote since this one read
const conflict = () => Object.assign(Error('Another workshop tab changed saved selections. Reload this tab before continuing.'), {name: 'StateConflictError'});
const record = v => !!v && typeof v === 'object' && !Array.isArray(v);
const ids = v => Array.isArray(v) && v.every(x => typeof x === 'string' && x.length <= 64) && new Set(v).size === v.length;
export const cleanName = s => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX).trim();

// One bundle, the same shape in the browser and in a file (spec section 7); 'id' is the browser's local id only.
// on: the ticked picks (anything else is off); known: every pick the workshop offered when it was saved.
export function checkBundle(b, base) {
  if (!record(b) || b.kind !== KIND || b.schema !== 1) throw Error('This isn’t a bundle file.');
  if (b.base !== base) throw Error('These choices do not match this firmware base or preset capacity.');
  if (typeof b.name !== 'string' || !cleanName(b.name) || b.name.length > NAME_MAX || typeof b.saved_in !== 'string' || b.saved_in.length > 16 ||
      !ids(b.on) || !ids(b.known)) throw Error('This bundle file is damaged.');
  return {kind: KIND, schema: 1, base, name: cleanName(b.name), saved_in: b.saved_in, on: [...b.on], known: [...b.known]};
}
export const toFile = b => JSON.stringify({kind: KIND, schema: 1, base: b.base, name: b.name, saved_in: b.saved_in, on: b.on, known: b.known}, null, 1) + '\n';
// hundekraft-bundle-<name>.json, the name made safe by the given rule (presets.js usbName)
export const fileName = (name, safe) => `hundekraft-bundle-${safe(name, NAME_MAX)}.json`;
export const newId = () => 'b' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
export function makeBundle({base, name, on, known, savedIn, id = newId()}) {
  return {id, ...checkBundle({kind: KIND, schema: 1, base, name: cleanName(name), saved_in: savedIn, on: [...new Set(on)], known: [...new Set(known)]}, base)};
}

// The browser's own bundles: localStorage <key><base> = {schema: 1, bundles: [...]}, key plugin-state.js BUNDLES_KEY
// (hundekraft-bundles-v1:). Like saveSelection, a write first checks that nobody (another tab) changed the record since
// this tab read it.
const seen = new Map();
export function loadOwn(base, key, storage = globalThis.localStorage) {
  const raw = storage.getItem(key + base);
  seen.set(base, raw);
  if (raw === null) return [];
  const v = JSON.parse(raw);
  if (!record(v) || v.schema !== 1 || !Array.isArray(v.bundles)) throw Error('Unsupported saved bundles; existing data was preserved');
  return v.bundles.map(b => {
    if (!record(b) || typeof b.id !== 'string') throw Error('Unsupported saved bundles; existing data was preserved');
    return {id: b.id, ...checkBundle(b, base)};
  });
}
export function saveOwn(base, list, prefix, storage = globalThis.localStorage) {
  const key = prefix + base, current = storage.getItem(key);
  if (!seen.has(base) || current !== seen.get(base)) throw conflict();
  const raw = JSON.stringify({schema: 1, bundles: list.map(b => ({id: b.id, kind: KIND, schema: 1, base: b.base, name: b.name, saved_in: b.saved_in, on: b.on, known: b.known}))});
  if (raw !== current) storage.setItem(key, raw);
  seen.set(base, raw);
}

// Retired picks move to their replacement (plugin-state.js migrateRetired), unknown ones drop, and a plugin that needs
// another brings it (settleNeeds). -> {on, unknown: [ids dropped], moved: [[old id, new name]], added: [ids added]}.
// known gets the replacements of the retired picks it lists, so they don't count as new since.
export function settle(on, known, {catalog, offered, migrateRetired, settleNeeds}) {
  const migrated = migrateRetired(Object.fromEntries(on.map(k => [k, true])), catalog);
  const offer = new Set(offered);
  const keys = Object.keys(migrated.inputs).filter(k => migrated.inputs[k]);   // (a pick that moved to an oplug1 card, the former bundled Opus files, is not a bundle pick yet: 3.5)
  const unknown = keys.filter(k => !offer.has(k) && !k.startsWith('oplug1:')), kept = keys.filter(k => offer.has(k));
  const plugins = new Set(kept.filter(k => k.startsWith('plugin:')).map(k => k.slice(7)));
  const settled = settleNeeds(plugins, catalog, null);
  const added = [...settled].filter(id => !plugins.has(id)).map(id => 'plugin:' + id);
  const by = new Map((catalog?.op1r_plugins || []).filter(f => f.reserved && f.replaced_by).map(f => ['plugin:' + f.id, 'plugin:' + f.replaced_by]));
  return {on: [...kept, ...added], known: [...new Set([...known, ...known.filter(k => by.has(k)).map(k => by.get(k))])], unknown, moved: migrated.moved, added};
}

// A loaded file: a bundle file, or an old Save choices file (app.js validateChoices checks it and maps retired ports).
// An old choices file lists only what is off among the op1r plugins (hidden), so plugins newer than it come in ticked
// (decision 13), and known is the whole current list (no new-since line). -> {bundle (no id), notes}
export function readFile(text, fileLabel, {base, version, catalog, offered, validateChoices, migrateRetired, settleNeeds}) {
  let v;
  try { v = JSON.parse(text); } catch { throw Error('This isn’t a bundle file or a Save choices file.'); }
  let on, known, name, savedIn;
  if (record(v) && v.kind === KIND) {
    const b = checkBundle(v, base);
    ({on, known, name} = b); savedIn = b.saved_in;
  } else if (record(v) && 'synths' in v && 'effects' in v) {
    const c = validateChoices(v);
    on = offered.filter(p => {
      const [g, id] = [p.slice(0, p.indexOf(':')), p.slice(p.indexOf(':') + 1)];
      return g === 'plugin' ? !c.hidden.includes(id) : (c[g] || []).includes(id);
    });
    known = [...offered]; savedIn = version;
    name = cleanName(String(fileLabel || '').replace(/\.json$/i, '')) || 'Loaded choices';
  } else throw Error('This isn’t a bundle file or a Save choices file.');
  const s = settle(on, known, {catalog, offered, migrateRetired, settleNeeds});
  return {bundle: {kind: KIND, schema: 1, base, name, saved_in: savedIn, on: s.on, known: s.known}, notes: {unknown: s.unknown, moved: s.moved, added: s.added}};
}

// The picks the workshop offers now that a bundle didn't know when it was saved, and that it leaves off (decision 11)
export const newSince = (b, offered) => offered.filter(p => !b.known.includes(p) && !b.on.includes(p));

// What Use ticks: the union of the chosen bundles (built-in: everyday + picks, or every offered pick for 'all'; own:
// on alone, so an everyday tool left off stays off), limited to what the workshop offers. needs are settled by the
// caller (settleNeeds). -> Set of pick ids
export function target(chosen, {builtins, own, everyday, offered}) {
  const offer = new Set(offered), builtin = chosen.some(id => builtins.some(x => x.id === id && !x.reserved));
  const out = new Set(builtin ? everyday.filter(p => offer.has(p)) : []);
  for (const id of chosen) {
    const b = builtins.find(x => x.id === id && !x.reserved), o = own.find(x => x.id === id);
    const picks = b ? (b.all ? offered : b.picks) : o ? o.on : [];
    for (const p of picks) if (offer.has(p)) out.add(p);
  }
  return out;
}
// ticks (Map or object pick -> bool) against a target set: what Use would tick and untick
export function diff(ticks, want) {
  const entries = ticks instanceof Map ? [...ticks] : Object.entries(ticks);
  return {on: entries.filter(([k, v]) => !v && want.has(k)).map(([k]) => k), off: entries.filter(([k, v]) => v && !want.has(k)).map(([k]) => k)};
}
// "A, B and 3 more" (the strip names up to four)
export function names(list, max = 4) {
  if (list.length <= max) return list.length > 1 ? list.slice(0, -1).join(', ') + ' and ' + list.at(-1) : list.join('');
  return list.slice(0, max).join(', ') + ' and ' + (list.length - max) + ' more';
}
