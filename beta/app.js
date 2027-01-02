import {sameCore, matchesUpdate, updateDifferences, updateNotApplied} from './update-state.js?v=3.4-kitpatch-20261126';
import {saveSelection, loadSelection, loadPlugins, savePlugins, sameInventory, reviewSignature, newPluginState, stageRemoval, retiredFiles, unticked, migrateRetired, settleNeeds, partsOf, withParts, BUNDLES_KEY, BUNDLES_FOLD} from './plugin-state.js?v=3.4-send-20261229';
import {push, openWebMidi, readInventory, readCoreFile, planPlugins, planFullUpdate, assertResolvedPlan, pluginInfo, knlHeader, pluginPath, ldrRangeCrc, PLUGIN_MAX, sizeText, session, ABORT, OK, leftovers, opusPath, ownBuildFiles, ownContentPath, patchHeader} from './op1push.js?v=3.4-shortcuts-20261230';
import {tapeSpace, tapeMin, spaceMb} from './tape-space.js?v=3.4-space-20261228';
import {connectionProblem, connectedText, newCoreText, recentlySent, MIDI_ASK, START_CLEAN, leftoverText} from './connect-result.js?v=3.4-answer-20261228';   // one message per connection result
import {coreRoute, runningRelease} from './core-route.js?v=3.1-core-patch-20261102';      // which release the OP-1 runs; core patches
import {initStartClean} from './backup.js?v=3.4-ux-20261230';                         // Start clean: steps and the disk-mode backup
import {showPlan, claimText} from './plugin-plan.js?v=3.4-presetauto-20261228';                       // kennel OP-1, same core: single plugin files
import {resolveConflicts} from './conflicts.js';
import {showInventory} from './inventory-debug.js?v=3.4-b35-20270102';           // ?push only: what a kennel OP-1 has installed
import {CATEGORIES, TYPES, MAKER_PILLS} from './categories.js?v=3.4-b35-20270102';                  // the front page: what's in a build, by category
import {SUPPORT} from './creators.js?v=3.4-cups-20261223';                                // creators' own support links: a cup after their name
import {initPresets, packPresets, removedSynths, goingPresets} from './presets.js?v=3.4-ux-20261230';                 // presets on the OP-1 (list, add, replace, delete; no restart)
import {initWavFiles} from './hits-files.js?v=3.4-b35-20270102';                // a .wav as an Amp cabinet IR (.cab, user/amp/) or a HITS pad's sample (user/hits/), sent from the presets section (applied at the restart)
import {initSclFiles} from './scl-files.js?v=3.4-b35-20270102';           // TUNER's Scala scales (.scl) to user/tuner/ (applied at the restart)
import {initVirus} from './virus-banks.js?v=3.4-b35-20270102';             // Virus patches (.syx, .mid) as INFEKT presets, in the Presets section's files list
import {initDxBanks} from './dx-banks.js?v=3.4-b35-20270102';               // DX voice banks (.syx) to user/dx/ (applied at the restart)
import {checkOwnFile, opusRecords, opusArena, cpuPercent, OPUS_STATE, opmodPath} from './opus.js?v=3.4-b35-20270102';   // Opus plugin files (.opmod) in Your plugins, to opus/ (the plugin bridge)
import {obtainPlugin, keptPlugin, cardPlugins, plugKey, hostName} from './oplug1.js?v=3.4-tarot-20261204';   // oplug1.dev plugins: cards whose tick fetches the file into Your plugins' files
// DEFER_35: the one switch for what the owner held for 3.5 on this page (2026-11-29). true: no bundles (bundles.js isn't
// loaded, Save choices / Load choices are back). The task hub, cable backup and Tape to your DAW are held by not
// being loaded at all (hub.js, cable-backup.js, daw-export.js; 3.5 restores them by reverting the defer-35 commit).
const DEFER_35 = true;
const B = DEFER_35 ? null : await import('./bundles.js?v=3.4-kitpatch-20261126');   // bundles: themed sets of ticks, and your own (catalog 'bundles', this browser)
import {initSongs} from './songs-panel.js?v=3.4-ux-20261230';                  // MIDI songs: a .mid file into the MIDI sequencer (no restart)
import {initShortcuts} from './shortcuts-panel.js?v=3.4-shortcuts-20261230';       // Shortcuts: other keys for some actions (no restart)
import {usbName} from './presets.js?v=3.4-ux-20261230';                     // a bundle file's name: the same safe-name rule
import {keepFocus, lostFocus, returnFocus} from './focus.js?v=3.4-ux-20261230';             // the keyboard's place when a button is drawn again or switched off
import {arenaShort, arenaFull} from './op1push.js?v=3.4-shortcuts-20261230';                 // the OP-1's last boot used the small fixed plugin range
const $ = id => document.getElementById(id);
let release, file, worker, busy = false, urls = [], fileCheck = 0, pushFiles = [], pushLegacy = null, pushKits = [], pushBuild = '', pushResume = {}, installingUntil = 0, pushCap = 300;
let ownState = newPluginState(), selectionsReady = false, pluginStorageReady = false, selectionStorageReady = false, storageBlocked = false, storageError = '';
let coreState = null;                                            // {installed, route, disk} of the connected OP-1 (coreCheck)
let autoReview = false;                                          // Choose op1_246.op1 from the device card: review once it's verified
let observedOwn = [];                                            // your own plugins the connected OP-1 reports (inventory records)
let observedOpus = [];                                           // the Opus plugin files (opus/) the connected OP-1 reports (foreign records)
let ownFiles = [];                                              // your own plugin files: [[plugins/ or opus/ path, bytes, file name]]
let oplug = new Map();                                          // oplug1.json's card plugins by owner/slug (kennel bases only)
const oplugBusy = new Set();                                    // the cards whose file is being fetched (their tick isn't synced meanwhile)
// the name Your plugins knows an oplug1 file by (pluginInfo: a .knl's stem, an .opmod's opus/ path)
const oplugName = p => p.file.name.endsWith('.opmod') ? opmodPath(p.file.name) : p.file.name.replace(/\.(knl|op1p)$/, '');
// a card's memory number is the plugin arena the file needs (oplug1.json file.arena, worked out by tools/firmware/oplug1.py), as the catalog cards show; the file size only when the snapshot has none
const oplugMem = p => { const t = el('span', 'cat-kb'); t.dataset.files = JSON.stringify([[p.file.name, p.file.arena || p.file.size, p.file.cold === true]]); return t; };   // cardMemory() writes the number
// ticked oplug1 cards whose file isn't fetched yet count their snapshot arena in the memory bar at once; once the file is
// in Your plugins' files, ownArena() / opusArena() count the real one and this stops (never both)
function pendingOplug() {
  const out = [];
  for (const i of document.querySelectorAll('#cat-panels input[data-oplug1]:checked')) {
    const p = oplug.get(i.dataset.oplug1);
    if (!p?.file.arena || ownFiles.some(([path, d]) => pluginInfo(path, d).name === oplugName(p))) continue;
    out.push({arena: p.file.arena, opmod: p.file.name.endsWith('.opmod'), art: p.file.art_cache === true, cold: p.file.cold === true, name: p.file.name});
  }
  return out;
}
const ownPath = p => !!p && (p.startsWith('plugins/') || opusPath(p));   // a file Your plugins adds and removes
let stopConnectionWatch = null, deviceInventory = null, stopVerification = false, verificationController = null, retryAction = 'connect';
let reviewBlocked = false;                                    // no MIDI / no OP-1 / not hundekraft 3: Review changes hidden
let devicePending = false; window.betaDeviceLogHost = {load: () => import("./op1push.js?v=3.4-shortcuts-20261230"), idle: () => !busy && !devicePending, hold: v => { devicePending = v; }, isConnected: () => !!deviceInventory, info: () => ({label: release?.release.product?.label || '', core: deviceInventory?.core ? deviceInventory.core.crc.toString(16).padStart(8, '0') : ''})};                                    // includes the asynchronous Web Lock acquisition
const pendingUpdate = () => !!ownState.verification;
const editingLocked = () => busy || devicePending || storageBlocked || pendingUpdate();
const inputKey = i => i.dataset.oplug1 ? 'oplug1:' + i.dataset.oplug1 : i.dataset.core ? 'core:' + i.dataset.core : i.dataset.plugin ? 'plugin:' + i.dataset.plugin : i.dataset.group + ':' + i.value;
function rememberSelection() {
  if (!selectionsReady || !selectionStorageReady || storageBlocked || !release) return;
  try {
    saveSelection(release.catalog.base, Object.fromEntries([...document.querySelectorAll('#catalog input[type=checkbox]')].map(i => [inputKey(i), i.checked])), choices().preset_cap, bundle.applied);
  } catch (e) { if (e.name === 'StateConflictError') storageBlocked = true; storageError = 'Could not save selections: ' + e.message; ownStatus(storageError, true); }
}
async function rememberOwn(required = false) {
  rememberSelection();
  if (storageBlocked) throw Error('Saved selections changed in another tab. Reload this tab before continuing.');
  ownState.files = ownFiles;
  if (!pluginStorageReady) { ownStatus(storageError || 'Plugin storage is unavailable; changes are only held in this tab.', true); if (required) throw Error('Cannot save the pending update. Nothing has been sent. Restore browser storage or download firmware instead.'); return; }
  try { await savePlugins(release.catalog.base, ownState); }
  catch (e) {
    storageError = e.name === 'StateConflictError' ? e.message : 'Could not save your plugins. Keep this tab open; these changes may be lost: ' + e.message;
    ownStatus(storageError, true);
    if (e.name === 'StateConflictError') storageBlocked = true;
    if (required || e.name === 'StateConflictError') throw e;
  }
}
const removalMatches = (r, e) => r.path === e.path || !!e.name && r.name === e.name;
const removalId = r => r.name || r.path;
async function removeOwn(name, path, opts = {}) {
  if (pendingUpdate()) throw Error('Verify the previous update or cancel its pending files before changing plugins.');
  name = name || '';
  if (!name && !ownPath(path)) throw Error('This plugin has no removable identity');
  const file = ownFiles.find(([p, d]) => pluginInfo(p, d).name === name);
  const staged = stageRemoval(ownState.removals, {name, path, file}, deviceInventory, {needsDevice: !!opts.needsDevice, isOwnPath: ownPath}), unsent = staged.unsent;
  ownState.removals = staged.removals;
  ownFiles = ownFiles.filter(([p, d]) => pluginInfo(p, d).name !== name);
  delete ownState.toggles[name];
  ownState.reviews = {}; ownState.verification = null;
  await rememberOwn(); showOwn();
  ownStatus(storageError || (unsent || !deviceInventory ? 'Removed from your selection.' : 'Removal saved. Press Review changes to check it before anything is sent. Undo cancels it.'), !!storageError);
}
async function undoRemoval(name) {
  if (pendingUpdate()) throw Error('Verify the previous update or cancel its pending files before Undo.');
  const removal = ownState.removals.find(r => removalId(r) === name);
  if (removal?.file && !ownFiles.some(([p, d]) => pluginInfo(p, d).name === removal.name)) ownFiles.push(removal.file);
  ownState.removals = ownState.removals.filter(r => removalId(r) !== name);
  ownState.reviews = {}; ownState.verification = null;
  await rememberOwn(); showOwn();
  ownStatus(storageError || 'Removal undone. Your plugin selection is saved.', !!storageError);
}
// Selected workshop files come from the same hash-checked variant used by the firmware builder.
let workshopManifest;
const digestBytes = async b => [...new Uint8Array(await crypto.subtle.digest('SHA-256', b))].map(x => x.toString(16).padStart(2, '0')).join('');
async function checkedAsset(path, expected) {
  if (!expected) throw Error('Missing release checksum. Reload the workshop.');
  const response = await fetch(path, {cache: 'no-cache'});
  if (!response.ok) throw Error('Could not load update files. Check your connection and retry.');
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (await digestBytes(bytes) !== expected) throw Error('The update release changed. Reload the workshop.');
  return bytes;
}
async function workshopFiles() {
  const c = validateChoices(choices()), id = configId(variantChoices(c), false);
  const variant = release.variants[id];
  if (!variant) throw Error('This selection is unavailable. Reload the workshop.');
  if (workshopManifest?.id !== id) {
    const data = JSON.parse(new TextDecoder().decode(await checkedAsset(`variants/${id}/manifest.json`, variant.sha256)));
    if (data.release?.id !== release.release.id) throw Error('Mixed update release. Reload the workshop.');
    workshopManifest = {id, data};
  }
  const paths = new Set();
  for (const group of ['synths', 'effects', 'utilities', 'op1r_plugins']) for (const f of release.catalog[group] || []) {
    if (f.reserved || !(f.always || (group === 'op1r_plugins' ? !c.hidden?.includes(f.id) : c[group].includes(f.id)))) continue;
    for (const name of [f.file, ...(f.files || [])].filter(Boolean)) paths.add('content/' + name);
  }
  const result = [];
  for (const path of paths) {
    const entry = workshopManifest.data.added_files.find(e => e.path === path);
    if (!entry || !pluginPath(path) || !/^[a-zA-Z0-9_.-]+$/.test(entry.blob)) throw Error('Invalid or missing plugin asset: ' + path);
    result.push([path, await checkedAsset(`variants/${id}/${entry.blob}`, entry.sha256)]);
  }
  return result;
}
// Plugin patches (docs/sysex-update.md "Plugin patches"): the release's KNP1 scripts that turn an earlier release's
// content/ file into this one's (variants/<id>/patches.json, tools/firmware/content_patches.py). Offered to push() only for
// files whose inventory size and CRC are a script's base; push() checks the OP-1's copy with STAT before it sends one,
// and the OP-1 checks it again. A base patched in a send that went through isn't patched again in this tab (a failed
// apply then gets the whole file). Without the index, or on any error loading it, whole files go as before.
// Kit patches (pushKits, from the worker: runtime.kit_patches): the trimmed factory kits as KNP1 scripts of the stock kits
// in the user's R246, built on this page and kept in memory only. Offered for every kit; push() sends one to a core with
// HELLO bit 8 (a spaced name also needs byte 5 bit 16) whose STAT shows the stock kit (op1push.js kitPatchOk).
let patchIndex = null;
const patchTried = new Set();
async function contentPatches(inv) {
  if (!inv?.filePatch) return null;
  const id = variantKey(), sha = release.variants?.[id]?.patches_sha256;
  if (sha && patchIndex?.id !== id) {
    try { patchIndex = {id, files: JSON.parse(new TextDecoder().decode(await checkedAsset(`variants/${id}/patches.json`, sha))).files || {}}; }
    catch { patchIndex = null; }
  }
  const files = sha && patchIndex?.id === id ? patchIndex.files : {}, kits = new Map(pushKits);
  if (!Object.keys(files).length && !kits.size) return null;
  const have = new Map((inv.records || []).filter(r => r.path).map(r => [r.path, r])), chosen = [];
  const pick = path => {
    const kit = kits.get(path), h = kit && patchHeader(kit);
    if (h) return [{base_size: h.baseSize, base_crc: h.baseCrc, size: h.size, crc: h.crc, bytes: kit.length,
                    keepOnly: patchTried.has(`${path}:${h.baseCrc}`),   // (tried in this tab: only the "already there" check)
                    load: async () => { chosen.push(`${path}:${h.baseCrc}`); return kit; }}];
    const r = have.get(path);
    if (!r) return null;
    return (files[path] || []).filter(e => e.base_size === r.size && e.base_id === r.crc && !patchTried.has(`${path}:${e.base_crc}`) &&
                                           /^patches\/[a-zA-Z0-9_.-]+$/.test(e.blob))
      .map(e => ({...e, load: async () => { chosen.push(`${path}:${e.base_crc}`); return checkedAsset(`variants/${id}/${e.blob}`, e.sha256); }}));
  };
  pick.chosen = chosen;
  return pick;
}
// The review's sizes: an update the OP-1 can take as a patch (contentPatches) counts the patch's bytes (entry.send),
// not the whole file. Only the display; push() still picks the patch or the file itself.
async function sendSizes(plan, inv) {
  const pick = await contentPatches(inv).catch(() => null);
  if (!pick) return;
  for (const e of plan.entries) {
    const m = e.action === 'update' && e.path ? pick(e.path)?.[0] : null;
    if (m && m.size === e.size) e.send = m.bytes;
  }
}
// ?window=N (1..8, test switch for the owner's unit burst test): DATA messages in flight, spaced 2 ms (op1push.js)
const pushWindow = () => Math.min(8, Math.max(1, parseInt(new URLSearchParams(location.search).get('window'), 10) || 1));
function confirmInventory(inv) {
  const v = ownState.verification;
  if (!v) return false;
  if (!matchesUpdate(inv, v)) return false;
  installingUntil = 0;
  ownState.removals = ownState.removals.filter(r => !v.removals.includes(removalId(r)));
  ownState.verification = null; ownState.toggles = {}; ownStatus('');
  observedOwn = (inv.records || []).filter(r => r.path?.startsWith('plugins/'));
  observedOpus = opusRecords(inv).filter(r => opusPath(r.path));
  return true;
}
// Send to OP-1 (SysEx update, docs/sysex-update.md): only for releases whose builds have it, or ?push for testing.
const pushEnabled = () => !!release?.devupd || new URLSearchParams(location.search).has('push');
// Exact original R246 bytes; the worker and Python runtime independently check again.
const ORIGINAL_R246_SHA256 = 'c5315218f825f143b415ca554516541898abee843d3a236df0b54c04e1fb13a9';
const status = (text, error = false) => { $('status').textContent = text; $('status').classList.toggle('error', error); };
const hiddenPlugins = () => (release.catalog.op1r_plugins || []).filter(f => pluginLeftOut(f, document.querySelector(`input[data-plugin="${f.id}"]`))).map(f => f.id);
const targetMetadata = () => Object.fromEntries((release?.plugin_metadata?.plugins || []).map(p => [p.name, p]));
const targetBuiltins = () => release?.plugin_metadata?.builtins || [];
const targetCore = () => {
  const core = release?.variants[configId(variantChoices(choices()), false)]?.core;
  return core || release?.core;
};
const kennel = () => release.catalog.base.startsWith('kennel');
// Maiko's tools: single plugin files on kennel bases; on 2.x bases one #249 image, so all or none
const utilities = () => kennel() ? selected('utilities') : selected('utilities').length ? release.catalog.utilities.map(f => f.id) : [];
const choices = () => ({ schema: 1, base: release.catalog.base, synths: selected('synths'), effects: selected('effects'), utilities: utilities(), preset_cap: Math.max(...release.catalog.preset_caps), ...(hiddenPlugins().length ? {hidden: hiddenPlugins()} : {}) });
const selected = group => [...document.querySelectorAll(`#catalog input[type=checkbox][data-group="${group}"]:checked`)].map(input => input.value);
const baseLabel = () => release.catalog.base.replace(/^op1r(\d+).*$/, 'op1r $1');
// Same bits as runtime.config_id; op1r plugins hidden from the lists sit at a fixed position (op1r_plugins_bit).
function configId(c, withHidden = true) {
  const flags = [...release.catalog.synths.map(f => c.synths.includes(f.id)), ...release.catalog.effects.map(f => c.effects.includes(f.id)), c.preset_cap === 300 || c.preset_cap === 1024, ...release.catalog.utilities.map(f => c.utilities.includes(f.id))];
  let id = flags.reduce((sum, flag, i) => sum + (flag ? 1n << BigInt(i) : 0n), 0n);
  if (withHidden) { const plugins = release.catalog.op1r_plugins || []; plugins.forEach((f, i) => { if (c.hidden?.includes(f.id)) id += 1n << BigInt(release.catalog.op1r_plugins_bit + (f.id_bit ? plugins.findIndex(g => g.id === f.id_bit) : i)); }); }   // id_bit: the flag lives at that reserved entry's position
  // bit 64 is reserved (was the Lander core option, removed 2026-11-15)
  if (c.preset_cap === 1024) id |= 1n << 65n;   // 1,024 presets (3.3): its own bit; bit 6 alone keeps meaning 300
  return id.toString(16).padStart(2, '0');
}
// Match runtime.variant_config: only file-backed choices are forced into the source variant.
function variantChoices(c) {
  const v = {...c}; delete v.hidden;
  if (!kennel()) return {...v, utilities: c.utilities.length ? release.catalog.utilities.map(f => f.id) : []};
  for (const group of ['synths', 'effects', 'utilities'])
    v[group] = release.catalog[group].filter(f => f.file || f.files?.length || c[group].includes(f.id)).map(f => f.id);
  return v;
}
// An op1r_plugins entry is left out when its box is unticked. Opt-in entries (catalog "default": false) start
// unticked, and without a card (no box) they stay out; other entries without a box stay in.
// Always-in and reserved entries (held for a later release, like HUMANIZE for 3.5) are never left out: validateChoices
// refuses them in `hidden`, and a held entry that is off by default made every build fail (2026-12-02).
function pluginLeftOut(f, input) { if (f.always || f.reserved) return false; if (f.part_of && !pluginTicked(f.part_of)) return true; return input ? !input.checked : f.default === false; }
function validateChoices(c) {
  // No preset-limit choice on kennel bases: saved choices from before (100 or 300) load as the one limit.
  if (c && typeof c === 'object' && !Array.isArray(c) && kennel() && [100, 300].includes(c.preset_cap) && release.catalog.preset_caps.includes(1024)) c = {...c, preset_cap: 1024};
  const keys = ['base', 'effects', 'preset_cap', 'schema', 'synths'];
  if (!c || typeof c !== 'object' || Array.isArray(c) || Object.keys(c).filter(k => !['utilities', 'hidden', 'lander'].includes(k)).sort().join() !== keys.join() ||
      c.schema !== 1 || c.base !== release.catalog.base || !release.catalog.preset_caps.includes(c.preset_cap)) throw Error('These choices do not match this firmware base or preset capacity.');
  // Saved choices from before 2026-11-15 may carry `lander`: the option is gone, so it is dropped and bit 64 stays reserved.
  if (Object.hasOwn(c, 'lander')) { if (typeof c.lander !== 'boolean') throw Error('Unsupported choices.'); c = {...c}; delete c.lander; }
  const out = {...c, utilities: Object.hasOwn(c, 'utilities') ? c.utilities : [], hidden: Object.hasOwn(c, 'hidden') ? c.hidden : []};
  // A retired plugin left out in saved choices (3.3's ports) leaves out the bundled file that replaced it (runtime.normalize).
  const gone = new Map((release.catalog.op1r_plugins || []).filter(f => f.reserved && (f.replaced_by || f.retired)).map(f => [f.id, f.replaced_by || null]));
  // (one retired with nothing replacing it, KASTLE since 3.4, just drops out)
  const follow = id => { for (let n = 0; n < 4 && gone.get(id); n++) id = gone.get(id); return id; };   // (a port retired for a bundled file that moved to oplug1 since: the chain)
  if (Array.isArray(out.hidden) && out.hidden.some(id => gone.has(id))) out.hidden = [...new Set(out.hidden.filter(id => !(gone.has(follow(id)) && !gone.get(follow(id)))).map(follow))];
  for (const group of ['synths', 'effects', 'utilities', 'hidden']) {
    const entries = group === 'hidden' ? release.catalog.op1r_plugins || [] : release.catalog[group];
    if (!Array.isArray(out[group]) || out[group].some(id => typeof id !== 'string') || new Set(out[group]).size !== out[group].length ||
        out[group].some(id => !entries.some(f => f.id === id))) throw Error('Unknown or duplicate ' + group + '.');
  }
  out.hidden = withParts(out.hidden, release.catalog);
  if (out.hidden.some(id => (release.catalog.op1r_plugins || []).some(f => f.id === id && (f.always || f.reserved)))) throw Error('Always-in or removed plugins cannot be hidden.');
  if (!kennel() && out.utilities.length !== 0 && out.utilities.length !== release.catalog.utilities.length) throw Error('Maiko features are included as one bundle. Select the full bundle or none.');
  const entries = ['synths', 'effects', 'utilities', 'op1r_plugins'].flatMap(g => release.catalog[g] || []);
  const on = new Set(['synths', 'effects', 'utilities'].flatMap(g => out[g]).concat((release.catalog.op1r_plugins || []).filter(f => !f.reserved && !out.hidden.includes(f.id)).map(f => f.id)));
  for (const f of entries.filter(f => on.has(f.id))) if ((f.needs || []).some(id => !on.has(id))) throw Error(f.id + ' needs ' + f.needs.join(', '));
  return out;
}

function clearDownloads() { urls.forEach(URL.revokeObjectURL); urls = []; $('downloads').hidden = true; $('push').hidden = true; pushFiles = []; pushLegacy = null; pushKits = []; pushResume = {}; if ($('push-plan')) $('push-plan').hidden = true; }
// The Manual tab shows only what this selection contains (manual.html reads it; see tools/manual/page.html).
function shareWithManual() {
  if (!release || !selectionsReady || storageBlocked) return;
  const c = choices();
  const without = [...new Set([...['synths', 'effects', 'utilities'].flatMap(group => release.catalog[group].filter(f => !c[group].includes(f.id)).map(f => f.id)), ...(c.hidden || [])])].sort();
  const snapshot = {base: c.base, version: '3.0', without, plugins: (release.catalog.op1r_plugins || []).filter(f => !c.hidden?.includes(f.id) && !f.reserved).map(f => f.id), synths: c.synths, effects: c.effects, utilities: c.utilities, hidden: c.hidden || []};
  try { if (selectionStorageReady) localStorage.setItem('beta:hundekraft-build', JSON.stringify(snapshot)); } catch (e) { /* private mode: the link below still carries it */ }
  const query = kennel() ? '?version=3.0' + (without.length ? '&without=' + without.map(encodeURIComponent).join(',') : '') : '';
  document.querySelectorAll('a[href^="manual.html"]').forEach(a => { a.href = 'manual.html' + query + (a.hash || ''); });
}
// any change in the form (the Maiko bundle too) reaches the manual
document.addEventListener('change', e => { if (e.target.closest('#workshop')) shareWithManual(); });
// Selection review uses the same resource resolver as the final device inventory check.
// Applying a choice removes optional files from the actual configuration and matching preset pack.
function selectionReview() {
  if (!release || !kennel()) return {conflicts: []};
  let box = $('selection-plan');
  if (!box) { box = document.createElement('div'); box.id = 'selection-plan'; box.setAttribute('role', 'status'); $('cat-panels').after(box); }
  const meta = release.plugin_metadata;
  if (!meta?.complete) { box.textContent = 'Compatibility cannot be checked for this release: plugin control information is missing.'; return {conflicts: [], blocked: true}; }
  const c = choices();
  const selectedNames = new Set(['synths', 'effects', 'utilities'].flatMap(g => release.catalog[g].filter(f => f.always || c[g].includes(f.id)).map(f => f.id))
    .concat((release.catalog.op1r_plugins || []).filter(f => !f.reserved && (f.always || !c.hidden?.includes(f.id))).map(f => f.id)));
  const entries = [...meta.plugins.filter(p => selectedNames.has(p.name)), ...meta.builtins];
  const plan = resolveConflicts(entries);
  const own = ownFiles.map(([p, d]) => pluginInfo(p, d));
  const ownNames = new Set(own.map(p => p.name));
  const sending = resolveConflicts([...entries.filter(e => !ownNames.has(e.name)), ...own]);
  box.innerHTML = plan.conflicts.map((conflict, i) => `<fieldset><legend>${conflict.names.map(escapeText).join(' and ')} both use ${escapeText(claimText(conflict.claim))}. Choose which plugin to include.</legend>${conflict.names.map(n => {
    const others = conflict.names.filter(x => x !== n);
    const possible = others.every(x => catalogInput(x));
    return `<label><input type="radio" name="selection-claim${i}" value="${escapeText(n)}" ${possible && !editingLocked() ? '' : 'disabled'}> ${escapeText(n)}${possible ? '' : ' (would remove a plugin that is always included)'}</label>`;
  }).join('')}</fieldset>`).join('') + (plan.conflicts.length ? '<p>The other whole plugin is left out of your firmware and preset pack.</p><button type="button" data-apply disabled>Apply choices</button>' : '')
    + (sending.conflicts.length || sending.unknown.length ? `<p>${sending.conflicts.length ? ` Before sending, choose which whole plugin stays on: ${sending.conflicts.map(x => `${x.names.join(' / ')} (${claimText(x.claim)})`).map(escapeText).join('; ')}.` : ''}${sending.unknown.length ? ` Compatibility could not be checked for ${sending.unknown.map(escapeText).join(', ')}.` : ''}</p>` : '');
  // the updater takes 15,000,000 bytes at most (runtime.MAX_PACKAGE): estimated here, before the build refuses it
  const pkg = packageEstimate(c, ownFiles.reduce((n, [, d]) => n + d.length, 0));
  // the package limit belongs to the firmware file only (te-boot's upload disk): it never blocks or shows under the USB update
  showPackage(pkg);
  const apply = box.querySelector('[data-apply]');
  if (apply) {
    const chosen = () => Object.fromEntries(plan.conflicts.flatMap((x, i) => { const input = box.querySelector(`input[name=selection-claim${i}]:checked`); return input ? [[x.claim, input.value]] : []; }));
    box.onchange = () => { apply.disabled = editingLocked() || !resolveConflicts(entries, {winners: chosen()}).resolved; };
    apply.onclick = () => {
      if (editingLocked()) return;
      const winners = chosen();
      const resolved = resolveConflicts(entries, {winners});
      if (resolved.errors.length || resolved.unresolved.length) { status('These choices disagree. Choose a consistent set of plugins.', true); return; }
      for (const name of resolved.off) { const input = catalogInput(name); if (input) input.checked = false; }
      clearDownloads(); update(); status('Choices applied to your firmware, manual and preset pack.');
    };
  }
  const arena = pluginArena(c, ownArena());
  showArena(arena);
  return {...plan, ...(arena?.over ? {blocked: true} : {}), ...(pkg?.over ? {packageOver: true} : {})};
}
// The updater package for this selection (runtime.package_estimate; release.json 'package' and each file's plugin_metadata
// 'packed'): base + ratio x the chosen files' packed sizes. over: bytes past the 15,000,000-byte limit; biggest: the
// chosen files by packed size, [name, bytes]. Files as runtime.files ships them, plus your own files at their full size.
function packageEstimate(c, ownBytes = 0) {
  const t = release?.package;
  if (!t) return null;
  const meta = new Map((release.plugin_metadata?.plugins || []).map(p => [p.path, p]));
  const chosen = new Map();
  for (const g of ['synths', 'effects', 'utilities', 'op1r_plugins']) for (const f of release.catalog[g] || []) {
    if (!(f.always || (g === 'op1r_plugins' ? !c.hidden?.includes(f.id) : c[g].includes(f.id)))) continue;
    for (const n of [f.file, ...(f.files || [])]) if (n && !chosen.has(n)) chosen.set(n, [f.name || f.id, meta.get('content/' + n)?.packed || 0]);
  }
  // your own files ride in the download as well (runtime.add_own): counted at their full size, packed they take less
  const need = t.base + Math.round(t.ratio * ([...chosen.values()].reduce((n, [, b]) => n + b, 0) + ownBytes));
  const byName = new Map();
  for (const [name, bytes] of chosen.values()) byName.set(name, (byName.get(name) || 0) + bytes);
  return {need, limit: t.limit, percent: Math.round(1000 * need / t.limit) / 10, over: Math.max(0, need - t.limit + 1), biggest: [...byName].sort((x, y) => y[1] - x[1]).slice(0, 3)};
}
function packageText(p) {
  const kb = b => b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.round(b / 1000)} KB`;
  return `Too big for the firmware file. Untick something big to build the file: ${p.biggest.map(([n, b]) => `${n} ${kb(b)}`).join(', ')}. The USB update isn’t affected.`;
}
const PACKAGE_NEAR = 300000;                                    // orange within this many bytes of the limit, red over it
let lastPackage = null;
// shown only while the file path ("Use a firmware file instead") is open: the limit means nothing to a USB update
function showPackage(p) {
  const box = $('pkg');
  if (!box) return;
  lastPackage = p;
  box.hidden = !p || !$('download-option')?.open;
  if (box.hidden) return;
  const mb = b => (b / 1e6).toFixed(1);
  const level = p.over ? 'red' : p.need > p.limit - PACKAGE_NEAR ? 'orange' : 'green';
  box.dataset.level = level;
  $('pkg-pct').textContent = `${mb(p.need)} / ${mb(p.limit)} MB`;
  $('pkg-fill').style.width = `${Math.min(100, p.need * 100 / p.limit)}%`;
  $('pkg-note').textContent = level === 'red' ? packageText(p) : level === 'orange' ? 'Close to the limit, but the file still fits.' : '';
  $('pkg-note').hidden = level === 'green';
}
// kennel's plugin arena for this selection (runtime.arena_need; release.json plugin_arena and each file's
// plugin_metadata 'arena'): the core's terms, per_file for each file, each file's need, the static-art cache when a
// file uses it, rounded up to the arena's step. A file flagged cold (plugin_metadata 'cold') takes the cold tier first
// come first served and leaves heap 0 while it fits (kn_boot.c arena_need); the art cache, ss_layer and col_lut come
// after the files, each only if it still fits. Boot order: your own files first, then the shipped ones, each by name
// (the pending oplug1 files go with your own, after them: their real names aren't known until fetched, and cold files
// are few). cold_keep: what cold files leave free there for the core's own tables. Files as runtime.files ships them, plus
// own = [[need, artCache, cold, name]]; placed = where each file ends up, for the bar's kinds and the cards
function pluginArena(c, own = []) {
  const t = release?.plugin_arena;
  if (!t) return null;
  const meta = new Map((release.plugin_metadata?.plugins || []).map(p => [p.path, p]));
  const names = new Set();
  for (const g of ['synths', 'effects', 'utilities', 'op1r_plugins']) for (const f of release.catalog[g] || []) {
    if (!(f.always || (g === 'op1r_plugins' ? !c.hidden?.includes(f.id) : c[g].includes(f.id)))) continue;
    for (const n of [f.file, ...(f.files || [])]) if (n) names.add(n);
  }
  // the plugin bridge's .opmod files: their own term (kn_foreign_need, no per_file), bundled ones and the opus/ files in Your plugins
  const pending = pendingOplug();
  const foreign = [...names].filter(n => n.endsWith('.opmod')).reduce((s, n) => s + (meta.get('content/' + n)?.foreignArena || 0), 0) +
    opusArena(ownFiles, observedOpus, ownState.removals.map(r => r.path).filter(Boolean)) + pending.filter(x => x.opmod).reduce((s, x) => s + x.arena, 0);
  const shipped = [...names].filter(n => !n.endsWith('.opmod')).sort().map(n => [meta.get('content/' + n)?.arena || 0, !!meta.get('content/' + n)?.artCache, !!meta.get('content/' + n)?.cold, n]);
  const files = own.concat(pending.filter(x => !x.opmod).map(x => [x.arena, x.art, !!x.cold, x.name]), shipped);
  const room = t.cold_size || 0, keep = t.cold_keep || 0, placed = [];
  let cold = 0, heap = t.fixed + t.per_file * files.length + foreign;
  for (const [i, [a, , isCold, name]] of files.entries()) {
    const away = isCold && a <= room - keep - cold;
    if (away) cold += a; else heap += a;
    placed.push({name, need: a, away, own: i < own.length});
  }
  const coldFree = Math.max(0, room - keep - cold);
  // the bridge's files by name too; what is left of their sum is on the OP-1 only
  const bridged = [...names].filter(n => n.endsWith('.opmod')).map(n => [n, meta.get('content/' + n)?.foreignArena || 0])
    .concat(ownFiles.filter(([p]) => p.startsWith('opus/')).map(f => [f[0], opusArena([f]), true]), pending.filter(x => x.opmod).map(x => [x.name, x.arena]));
  for (const [name, need, mine = false] of bridged) placed.push({name, need, away: false, own: mine});
  const unnamed = foreign - bridged.reduce((s, [, n]) => s + n, 0);
  if (files.some(([, cache]) => cache)) { if (t.art_cold && t.art_cache <= room - cold) cold += t.art_cache; else heap += t.art_cache; }
  const need = Math.ceil(heap / t.align) * t.align;
  for (const k of ['ss_layer', 'col_lut']) if ((t[k] || 0) <= room - cold) cold += t[k] || 0;
  return {need, percent: Math.round(1000 * need / t.max) / 10, over: Math.max(0, need - t.max), coldNeed: cold, coldRoom: room, max: t.max, placed, unnamed, coldFree};
}
// a plugin the connected OP-1 reports takes memory after the update unless it is off, or this page removes it in the same update
const staysOn = r => !/off|removed/.test(r.state || '') && !ownState.removals.some(x => removalMatches(x, r));
// your own files' arena needs (kn_load.c kn_peek: load size + call stubs + alignment pad; an .op1p's image + bss + 3),
// and the ones the connected OP-1 reports that aren't listed here (only their size is known)
function ownArena() {
  const listed = new Map(ownFiles.filter(([p]) => !opusPath(p)).map(([p, d]) => [pluginInfo(p, d).name, [p, d]]));
  const out = [];
  for (const [p, d] of [...listed.values()].sort((a, b) => (a[0].split('/').pop() < b[0].split('/').pop() ? -1 : 1))) {   // boot order: by name
    try {
      const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
      if (p.endsWith('.op1p')) { const bin = dv.getUint32(d.length - 12, true); out.push([dv.getUint32(bin + 32, true) + dv.getUint32(bin + 36, true) + 3, false, false, p.split('/').pop()]); continue; }
      const {h} = knlHeader(d);
      const load = dv.getUint32(h + 76, true) + dv.getUint32(h + 80, true), align = dv.getUint32(h + 88, true), imports = dv.getUint32(h + 116, true);
      out.push([load + 3 + 12 * imports + align - 1, new TextDecoder().decode(d).includes('_op1_screen_draw_cached'), !!(dv.getUint32(h + 36, true) & 0x1000), p.split('/').pop()]);   // flags: KN_FLAG_COLD
    } catch { out.push([d.length, false, false, p.split('/').pop()]); }
  }
  for (const r of observedOwn) if (!listed.has(r.name) && staysOn(r)) out.push([r.size || 0, false, false, r.name]);
  return out;
}
const ARENA_ORANGE = 92;                                         // the bar's colours: green up to 92 %, orange above, red over 100 %
const ARENA_TEXT = {
  orange: 'Nearly full. It still fits, but there’s not much room left for your own plugin files.',
  red: 'Too much for the OP–1’s plugin memory. The last plugins wouldn’t load. Untick one or two to build.',
  away: 'Plugin files already on your OP–1 (your own plugins, Opus files) count too and can push this over.',
  size: 'Plugins that are only on your OP–1 are counted by file size, so the real figure can be a few percent off.',
  full: 'Your OP–1 says its plugin memory is already full. Every plugin file on it counts, including ones this page doesn\u2019t list.',
  short: 'Last time your OP–1 started, it couldn\u2019t get all its plugin memory, so some plugins were left out even though this bar is under 100 %. Installing this update fixes that.',
};
// the extra line under the bar: not connected, files on the OP-1 count that this page can't see; connected, the ones the
// OP-1 reports but this browser doesn't list are counted by size; and a memory the OP-1 itself reports as full
function arenaHint(a) {
  if (!deviceInventory) return ARENA_TEXT.away;
  const dev = deviceInventory.arena;
  if (arenaShort(dev, a?.need)) return ARENA_TEXT.short;   // the last boot used the small fixed range (older cores)
  if (arenaFull(deviceInventory)) return ARENA_TEXT.full;          // files refused for plugin memory last boot
  const listed = new Set(ownFiles.map(([p, d]) => pluginInfo(p, d).name));
  const unlisted = [...observedOwn, ...observedOpus].some(r => !listed.has(r.name) && !/off|removed/.test(r.state || ''));
  return unlisted ? ARENA_TEXT.size : '';
}
// The bar's parts: what each kind of plugin takes, by the card a file belongs to. The core's own tables, always-in features
// and the rounding ('Built in') aren't shown: the bar is the room there is for plugins (owner 2026-12-23), so its empty part is
// the free space; a file of yours that isn't on a card is 'Your plugins'
const ARENA_KINDS = [['Synths', '#7f77dd'], ['Effects', '#1d9e75'], ['Drums', '#d85a30'], ['Sequencers', '#d4537e'], ['Tools', '#378add'], ['Your plugins', '#c79a2b']];
const memText = b => b >= 1000 * 1024 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`;
const kindOf = (cat, type) => type === 'Drums' ? 'Drums' : type === 'Sequencers' ? 'Sequencers' : cat === 'synths' ? 'Synths' : cat === 'effects' ? 'Effects' : 'Tools';
let fileCards = null;                                            // plugin file name -> {label, kind}, from the cards
function cardOfFile(name, own) {                                 // own: a file you added, whatever bundled file shares its name. oplug1.dev's and GitHub's have cards, so they count as their card's kind
  if (!fileCards) {
    fileCards = new Map();
    for (const cat of CATEGORIES) for (const it of cat.items) if (it.pick) {
      const [g, id] = it.pick.split(':'), f = (release.catalog[g === 'plugin' ? 'op1r_plugins' : g] || []).find(x => x.id === id);
      for (const n of [f?.file, ...(f?.files || [])]) if (n && !fileCards.has(n)) fileCards.set(n, {label: it.name, kind: f.always ? 'Built in' : kindOf(cat.id, it.type)});
    }
    for (const f of release.catalog.op1r_plugins || []) if (f.part_of && f.file) fileCards.set(f.file, {label: f.name, kind: 'Synths'});
    const by = {synth: 'Synths', fx: 'Effects'};
    for (const g of ['synths', 'effects', 'utilities', 'op1r_plugins']) for (const f of release.catalog[g] || []) for (const n of [f.file, ...(f.files || [])]) {
      if (n && !fileCards.has(n)) fileCards.set(n, {label: f.name, kind: f.always ? 'Built in' : by[release.plugin_metadata?.plugins.find(p => p.path === 'content/' + n)?.kind] || 'Tools'});
    }
  }
  const [key, p] = [...oplug].find(([, x]) => x.file.name === name || oplugName(x) === name) || [];
  // a former bundled file (dx, sim, ...) has no category of its own in oplug1.json: its workshop card has it
  if (p) for (const cat of CATEGORIES) for (const it of cat.items) if (it.oplug === key) return {label: it.name, kind: kindOf(cat.id, it.type)};
  return (!own && fileCards.get(name)) || (p ? {label: p.name, kind: kindOf(p.category, p.type)} : {label: String(name || 'your file').replace(/^opus\/|\.(knl|op1p|opmod)$/g, ''), kind: 'Your plugins'});
}
// One sum for the bar, though the OP-1 has two areas (heap 0's arena, and the cold tier for files marked cold): every plugin
// counts with its size, whichever area it went to, and used + free = total. Free is what any plugin can use: the cold tier's
// own free room (coldFree) is not shown, so a cold file that goes there adds to used and total and leaves free as it was
function arenaUse(a) {
  const kinds = new Map([...ARENA_KINDS.map(([k]) => [k, 0]), ['Built in', 0]]), all = a.placed.map(f => ({...f, ...cardOfFile(f.name, f.own)}));
  let rest = a.need - a.unnamed;
  for (const f of all) { kinds.set(f.kind, kinds.get(f.kind) + f.need); if (!f.away) rest -= f.need; }
  kinds.set('Your plugins', kinds.get('Your plugins') + a.unnamed);   // bridge files this page doesn't list
  kinds.set('Built in', kinds.get('Built in') + rest);
  const free = a.max - a.need, used = ARENA_KINDS.reduce((n, [k]) => n + kinds.get(k), 0);
  const total = used + Math.max(0, free), over = Math.max(0, -free);
  const percent = over ? Math.ceil(100 + 100 * over / (total - over)) : Math.min(100, Math.round(100 * used / total));
  return {kinds, free, total, percent, biggest: all.filter(f => !f.away && f.kind !== 'Built in').sort((x, y) => y.need - x.need).slice(0, 3)};
}
// Each card's number: the memory its files take
function cardMemory() {
  for (const tag of document.querySelectorAll('#cat-panels .cat-kb[data-files]')) {
    const all = JSON.parse(tag.dataset.files).filter(([, , , part]) => !part || pluginTicked(part)).reduce((s, [, need]) => s + need, 0);
    tag.textContent = `${Math.max(1, Math.round(all / 1024))} KB`;
    tag.title = 'Memory it needs';
  }
}
function showArena(a) {
  const box = $('arena');
  if (!box) return;
  box.hidden = !a;
  if (!a) return;
  const level = a.percent > 100 ? 'red' : a.percent > ARENA_ORANGE ? 'orange' : 'green';
  box.dataset.level = level;
  const use = arenaUse(a), {free} = use;
  $('arena-pct').textContent = `${use.percent} % · ${free >= 0 ? `${memText(free)} free` : `${memText(-free)} over`}`;
  $('arena-pct').title = `Of ${memText(use.total)}`;
  const parts = [...ARENA_KINDS.map(([k, colour]) => [k, colour, use.kinds.get(k)]), ['Free', 'free', free]].filter(([, , n]) => n >= 1024);
  const paint = (e, colour) => { if (colour[0] === '#') e.style.background = colour; else e.className = colour; return e; };
  $('arena-fill').replaceChildren(...parts.map(([k, colour, n]) => { const s = paint(el('i'), colour); s.style.width = `${100 * n / use.total}%`; s.title = `${k}: ${memText(n)}`; return s; }));
  $('arena-kinds').replaceChildren(...parts.map(([k, colour, n]) => { const li = el('li'); li.append(paint(el('i'), colour), el('span', '', k), el('b', '', memText(n))); return li; }));
  cardMemory();
  const over = level === 'red' ? `Untick ${memText(-free)} or more to build. Biggest: ${use.biggest.map(f => `${f.label} ${memText(f.need)}`).join(', ')}.` : ARENA_TEXT[level];
  const note = [over, arenaHint(a)].filter(Boolean).join(' ');
  $('arena-note').textContent = note;
  $('arena-note').hidden = !note;
}
// Tape space under it (tape-space.js): recording time left on the connected OP-1, or what a new install has room for
function showTapeSpace() {
  const s = tapeSpace(!!deviceInventory, deviceInventory?.space), sum = s.parts.reduce((n, [, , b]) => n + b, 0);
  $('tape-space').hidden = false; $('tape-space').dataset.level = s.level;
  $('tape-title').textContent = s.title;
  $('tape-sub').textContent = s.sub; $('tape-sub').hidden = !s.sub;
  $('tape-track').hidden = !s.parts.length;
  $('tape-fill').replaceChildren(...s.parts.map(([label, colour, n]) => { const i = el('i', colour); i.style.width = `${100 * n / sum}%`; i.title = `${label}: ${spaceMb(n)}`; return i; }));
  $('tape-list').hidden = !s.list;
  $('tape-list').replaceChildren(...(s.list ? s.parts : []).map(([label, colour, n]) => { const li = el('li'); const m = tapeMin(colour, n, deviceInventory?.space?.full1); li.append(el('i', colour), el('span', '', label), el('b', '', (m && `${m} · `) + spaceMb(n))); return li; }));
  $('tape-note').textContent = s.note;
}
// Same sum as runtime.screen_memory: base + chosen files' screen_bytes + preset_cap x per_preset + own files + worst screen
function screenMemory(c, ownBytes = 0, ownLazy = []) {   // ownLazy: your own engine, FX and sequencer pages, [[kind, bytes]]
  const b = release.catalog.screen_budget;
  if (!b) return {need: 0, room: 0, over: 0};
  const chosen = ['synths', 'effects', 'utilities', 'op1r_plugins'].flatMap(g => (release.catalog[g] || []).filter(f => f.screen_bytes &&
    (f.always || (g === 'op1r_plugins' ? !c.hidden?.includes(f.id) : c[g].includes(f.id)))));
  // lazy_cap (svg-lazy cores): engine, FX and sequencer pages are parsed when in the screen table; resident at most
  // max(cap, S) + S, S the heaviest page of each kind together (runtime.screen_memory says why)
  const kindOf = f => (release.catalog.synths || []).includes(f) ? 'synth' : (release.catalog.effects || []).includes(f) ? 'fx' : f.kind;
  const kinds = ['synth', 'fx', 'seq'];
  const lazy = b.lazy_cap ? chosen.filter(f => kinds.includes(kindOf(f))) : [];
  const pages = [...lazy.map(f => [kindOf(f), f.screen_bytes]), ...(b.lazy_cap ? ownLazy : [])];
  const heaviest = k => Math.max(0, ...pages.filter(([kind]) => kind === k).map(([, n]) => n));
  const lazySum = pages.reduce((n, [, m]) => n + m, 0), lazyCatalog = lazy.reduce((n, f) => n + f.screen_bytes, 0);
  const table = kinds.reduce((n, k) => n + heaviest(k), 0);
  const screens = chosen.reduce((n, f) => n + f.screen_bytes, 0) - lazyCatalog + (b.lazy_cap ? 0 : ownLazy.reduce((n, [, m]) => n + m, 0)) + Math.min(lazySum, Math.max(b.lazy_cap || 0, table) + table);
  const need = b.base + screens + (c.preset_cap || 300) * b.per_preset + ownBytes + b.worst_screen;
  return {need, room: b.limit - b.margin, over: Math.max(0, need - (b.limit - b.margin))};
}
// The screens' memory, one line for the build log only: never shown as a warning and never stops a send (owner, 2026-12-29). For looking
// into a crash report. "~": estimated, the OP-1 hasn't measured that screen (screen.cost)
function screenNote(c) {
  if (!release?.catalog?.screen_budget) return '';
  const own = ownScreenList(), kb = n => `${Math.round(n / 1024)} KB`;
  const m = screenMemory(c, own.filter(o => !o.lazy).reduce((n, o) => n + o.bytes, 0), own.filter(o => o.lazy).map(o => [o.lazy, o.bytes]));
  return `screens: ${kb(m.need)} of ${kb(m.room)}${m.over ? ' (over)' : ''}${own.length ? `, own: ${own.map(o => `${o.name} ${o.sure ? '' : '~'}${kb(o.bytes)}`).join(', ')}` : ''}`;
}
// Your own plugins' screens, [{name, bytes, sure, lazy}]: files listed here and plugins the connected OP-1 reports that aren't
// listed. bytes: what the OP-1 measured for the same file (sure), else from the SVG a .knl starts with (as runtime.own_screen_bytes;
// oplug1.json has its size too), else own_size_factor x the file size, at most the heaviest screen in the catalog (QATSI is 328 KB
// of code and data with a 159-byte SVG, and counted as 739 KB). lazy: 'synth', 'fx' or 'seq' for a page parsed only while in use
function ownScreenList() {
  const b = release?.catalog?.screen_budget;
  if (!b) return [];
  const bySvg = svg => Math.max(b.own_min, Math.ceil(svg * b.own_svg_factor));
  const lazyKind = (kind, scr) => kind === 'synth' || kind === 'fx' ? kind : scr?.lazy ? 'seq' : null;
  const known = new Map([...oplug.values()].filter(p => p.file?.svg !== undefined).flatMap(p => [[p.file.op1_name, p.file.svg], [oplugName(p), p.file.svg]]));
  const most = Math.max(b.own_min, ...['synths', 'effects', 'utilities', 'op1r_plugins'].flatMap(g => (release.catalog[g] || []).map(f => f.screen_bytes || 0)));
  const listed = new Map(ownFiles.filter(([p]) => !opusPath(p)).map(([p, d]) => { const i = pluginInfo(p, d); return [i.name, {...i, d}]; }));   // .opmod: no screen record
  return [...[...listed.values()].map(({name, kind, crc, d}) => {
    const scr = observedOwn.find(r => r.name === name && r.crc === crc)?.screen;
    return {name, sure: !!scr?.cost, bytes: scr?.cost || bySvg(d[0] === 0x3C ? Math.max(d.indexOf(0), 0) : 0), lazy: lazyKind(kind, scr)};
  }), ...observedOwn.filter(r => !listed.has(r.name) && !/off|removed/.test(r.state || '') && !ownState.removals.some(x => removalMatches(x, r))).map(({name, kind, size, screen: scr}) => ({
    name, sure: !!scr?.cost, lazy: lazyKind(kind, scr),
    bytes: scr?.cost || (scr || known.has(name) ? bySvg(scr ? scr.svg : known.get(name)) : Math.max(b.own_min, Math.min(most, Math.ceil((size || 0) * b.own_size_factor))))}))];
}
// The main-page tick for a workshop plugin file (content/<file>), or null: the review's On / Off follows it
function catalogTick(path) {
  if (!path?.startsWith('content/') || !release) return null;
  const name = path.slice(8);
  let first = null;                                              // a file several plugins share is on while any of them is
  for (const group of ['synths', 'effects', 'utilities', 'op1r_plugins']) for (const f of release.catalog[group] || []) {
    if (f.always || ![f.file, ...(f.files || [])].includes(name)) continue;
    const input = document.querySelector(group === 'op1r_plugins' ? `input[data-plugin="${f.id}"]` : `#catalog input[data-group="${group}"][value="${f.id}"]`);
    if (input?.checked) return input;
    first ??= input;
  }
  return first;
}
function catalogInput(name) {
  return [...document.querySelectorAll('#catalog input[type=checkbox]')].find(i => i.value === name || i.dataset.plugin === name);
}
const escapeText = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function update() {
  rememberSelection();
  shareWithManual();
  countTabs(); showParts();
  const selection = selectionReview();
  $('build').disabled = busy || devicePending || storageBlocked || !release || !file || (selection.blocked || selection.packageOver || !!selection.conflicts.length);
  for (const id of ['export', 'import']) $(id).disabled = editingLocked() || !release;   // Save choices / Load choices (back while bundles are held for 3.5)
  if (release) {
    const c = choices();
    // the prebuilt variant: on kennel bases every file choice on (the build leaves files out); on 2.x Maiko's tools all or none
    const all = g => release.catalog[g].map(f => f.id);
    const v = variantChoices(c), id = configId(v, false);
    const presets = release.variants[id]?.presets;
    if (presets) {
      // presets of engines not in this build are left out of the pack (kennel: at build time; 2.x: by the variant)
      // left out, by saved name: presets store type names (the id with spaces, or an entry's 'saved')
      const saved = new Map(['synths', 'effects', 'op1r_plugins'].flatMap(g => release.catalog[g] || []).map(f => [f.id, f.saved || f.id]));
      const out = new Set([...all('synths').filter(x => !c.synths.includes(x)), ...all('effects').filter(x => !c.effects.includes(x)), ...(c.hidden || [])]
        .map(x => saved.get(x) || x));
      // items: [engine, fx] per preset (kennel releases): a preset goes when its engine or its FX is left out
      const kept = kennel() && presets.items ? presets.items.filter(([e, fx]) => !out.has(e) && !(fx && out.has(fx))) : null;
      const counts = {};
      if (kept) for (const [e] of kept) counts[e] = (counts[e] || 0) + 1;
      const by = kept ? Object.entries(counts) : Object.entries(presets.by_engine).filter(([engine]) => !kennel() || !out.has(engine));
      const count = by.reduce((n, [, k]) => n + k, 0), exact = !kennel() || (kept ? kept.length === presets.items.length : (!c.hidden?.length && ['synths', 'effects', 'utilities'].every(g => c[g].length === v[g].length && c[g].every(id => v[g].includes(id)))));
      $('preset-total').textContent = count;
      $('preset-intro-total').textContent = count;
      // Drum/tools choices do not change synth presets. Offer the static pack whenever every preset survives.
      $('preset-pack-download').hidden = !exact;
      $('preset-pack-later').hidden = true; $('preset-pack-make').hidden = exact;
      $('preset-pack-download').href = `variants/${id}/presets.zip`;
      $('preset-pack-download').dataset.sha256 = presets.sha256;
      $('preset-pack-download').download = `${release.release.product?.slug || "op1-hundekraft"}-${id}.presets.zip`;
      $('preset-warning').hidden = count <= c.preset_cap;
      $('preset-warning').textContent = `This pack has ${count} presets, and your OP–1 holds ${c.preset_cap.toLocaleString('en-US')}. Install a subset. Existing user presets also count toward the limit.`;
    } else {
      $('preset-pack-download').hidden = true; $('preset-pack-download').removeAttribute('href'); $('preset-pack-make').hidden = true;
      $('preset-pack-later').hidden = false; $('preset-pack-later').textContent = 'This selection is unavailable in this release. Reload the workshop or choose another selection.';
      $('preset-total').textContent = '—'; $('preset-intro-total').textContent = '—';
      $('preset-warning').hidden = true; $('build').disabled = true;
    }
    try { validateChoices(c); }
    catch (e) { $('build').disabled = true; status(e.message, true); }
  }
  renderBundles();
}
function setControls() {
  document.querySelectorAll('#catalog input[type=checkbox], #export, #import, #own-files').forEach(el => el.disabled = editingLocked());
  if (editingLocked()) document.querySelectorAll('#selection-plan input, #selection-plan button').forEach(el => el.disabled = true);
  $('firmware').disabled = busy || devicePending;
  document.querySelectorAll('#own-list button, #leftovers button, #own-check, #own-send, #push-send').forEach(el => el.disabled = busy || devicePending || storageBlocked);
  renderBundles();                                                // tiles, ⋯, + and Use follow editingLocked()
}
function lock(value) {
  busy = value;
  $('cancel').hidden = !value || !worker;
  update(); setControls();
}
async function chooseFile(candidate) {
  if (busy || devicePending || !candidate) return;
  const check = ++fileCheck;
  file = null;
  clearDownloads();
  update();
  $('file-name').textContent = 'Checking original R246…';
  status('Checking firmware contents…');
  try {
    if (!candidate.name.toLowerCase().endsWith('.op1') || candidate.size >= 15000000 || candidate.size < 8) {
      throw Error('Only the original, unmodified R246 firmware is accepted. Choose op1_246.op1.');
    }
    const bytes = await candidate.arrayBuffer();
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    if (check !== fileCheck) return;
    const hash = [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
    if (hash !== ORIGINAL_R246_SHA256) {
      throw Error('Rejected: this is not the original, unmodified R246 firmware. Other releases, op1r and already-patched files cannot be used.');
    }
    file = candidate;
    $('file-name').textContent = `${file.name} · ${(file.size / 1000000).toFixed(2)} MB · Original R246 verified`;
    status('Original R246 verified. Ready to build.');
  } catch (error) {
    if (check !== fileCheck) return;
    file = null; $('firmware').value = '';
    $('file-name').textContent = 'No valid firmware selected';
    status(error.message || 'Could not verify the firmware. Please choose the original R246 again.', true);
  }
  update();
  if (autoReview && !$('device-card').hidden)  // chosen from the device card: say it there too
    pushStatus(file ? 'Original R246 verified. Preparing the update…' : $('status').textContent, !file);
  if (autoReview && file && !$('device-card').hidden) { autoReview = false; $('device-card').scrollIntoView({block: 'start'}); $('own-send').focus({preventScroll: true}); $('own-send').click(); }
  else if (!file) autoReview = false;
}
function link(id, blob, filename) {
  const url = URL.createObjectURL(blob); urls.push(url);
  $(id).href = url; $(id).download = filename;
}
function fail(error) {
  worker?.terminate(); worker = null; clearDownloads(); lock(false);
  status(String(error?.message || error || 'The build failed. Please try again.'), true);
}
$('firmware').addEventListener('change', e => chooseFile(e.target.files[0]));
for (const event of ['dragenter', 'dragover']) $('drop-zone').addEventListener(event, e => { e.preventDefault(); if (!busy) $('drop-zone').classList.add('dragover'); });
$('drop-zone').addEventListener('dragleave', () => $('drop-zone').classList.remove('dragover'));
$('drop-zone').addEventListener('drop', e => { e.preventDefault(); $('drop-zone').classList.remove('dragover'); chooseFile(e.dataTransfer.files[0]); });
// Plugins that need another (catalog "needs": FLUX needs HITS) tick and untick with it; changed: the clicked box's id, null after a restore.
function settlePluginNeeds(changed) {
  const boxes = [...document.querySelectorAll('#catalog input[data-plugin]')];
  const on = settleNeeds(new Set(boxes.filter(i => i.checked).map(i => i.dataset.plugin)), release.catalog, changed);
  for (const i of boxes) i.checked = on.has(i.dataset.plugin);
}
$('workshop').addEventListener('change', e => { if (e.target.matches('#catalog input[type=checkbox][data-group], #catalog input[type=checkbox][data-plugin], #catalog input[type=checkbox][data-core]')) { if (e.target.dataset.plugin) settlePluginNeeds(e.target.dataset.plugin); clearDownloads(); updateStage(null); $('push-progress').hidden = true; hidePreview(); pushStatus('Selections changed. Press Review changes to see what will be sent.'); update(); status(file ? 'Choices updated. Ready to build.' : ''); } });
$('cancel').addEventListener('click', () => {
  if (!worker) return;
  worker.cancelBuild?.(); worker.terminate(); worker = null; clearDownloads();
  status('Build cancelled. You can change your choices and try again.');
});
// The workshop plugin files a selection ships (content/<name>) and the plugin names ticked: what an own file must not clash with
function selectedFiles(c) {
  const shipped = new Set(), ticked = new Set();
  for (const g of ['synths', 'effects', 'utilities', 'op1r_plugins']) for (const f of release.catalog[g] || []) {
    if (f.reserved || !(f.always || (g === 'op1r_plugins' ? !c.hidden?.includes(f.id) : c[g].includes(f.id)))) continue;
    ticked.add(f.id);
    for (const n of [f.file, ...(f.files || [])]) if (n) shipped.add(n);
  }
  return {shipped, ticked};
}
// Shared local build for the Build button and an automatic core upgrade during plugin Send.
async function buildFirmware(forSend = false) {
  const config = validateChoices(choices()), source = file, snapshot = release;
  if (!source) throw Error('A full firmware update is needed. Choose your original op1_246.op1 to prepare the firmware update. Nothing has been sent.');
  const selection = selectionReview();
  if (selection.blocked || selection.conflicts.length) throw Error('Resolve the plugin choices above before building. Nothing has been sent.');
  if (selection.packageOver && !forSend) throw Error('The firmware file would be too big. Untick something big to build the file. Nothing has been sent.');
  // Your own plugin files go into the download as content/<name>, like the release's files (runtime.add_own). A USB full update
  // carries them separately (plugins/ or opus/ by the review), so it builds without.
  const own = forSend ? [] : ownBuildFiles(ownFiles, {...selectedFiles(config), retired: retiredFiles(release.catalog)});
  clearDownloads();
  if (!forSend) $('log').textContent = '';
  status('Starting the local patcher…');
  const active = new Worker('worker.js?v=3.4-kitpatch-20261126', {type: 'module'});
  worker = active;
  $('cancel').hidden = false;
  try {
    const data = await new Promise((resolve, reject) => {
      active.onerror = e => reject(Error(e.message || 'The patcher could not start. Try again.'));
      active.onmessageerror = () => reject(Error('Could not read the build result. Please try again.'));
      active.onmessage = ({data}) => {
        if (worker !== active) return;
        if (data.type === 'log') {
          status(data.text); $('log').textContent += data.text + '\n';
          if (forSend) pushStatus('Preparing full firmware update: ' + data.text);
        }
        if (data.type === 'error') reject(Error(data.text));
        if (data.type === 'done') resolve(data);
      };
      // Cancel settles the pending build too; no abandoned promise or updater lock.
      active.cancelBuild = () => reject(Error('Cancelled before transfer. Nothing has been sent.'));
      source.arrayBuffer().then(bytes => {
        if (worker === active) active.postMessage({bytes, config, release: snapshot, push: forSend || pushEnabled(), own}, [bytes]);
      }).catch(reject);
    });
    const report = JSON.parse(data.report);
    if (data.id !== configId(config)) throw Error('The build result does not match your selection. Build again.');
    const stem = `${snapshot.release.product?.slug || 'op1_246-' + snapshot.catalog.base}`;
    // Keep the exact selection identity in the report, not in user-facing download names.
    report.config_id = data.id;
    report.filename = stem + '.op1';
    data.report = JSON.stringify(report, null, 2) + '\n';
    link('download-firmware', new Blob([data.out], {type:'application/octet-stream'}), stem + '.op1');
    link('download-presets', new Blob([data.presets], {type:'application/zip'}), stem + '.presets.zip');
    link('download-report', new Blob([data.report], {type:'application/json'}), stem + '.build.json');
    $('downloads').hidden = false; status('Verified. Your firmware is ready to download.');
    pushFiles = data.pushFiles || []; pushLegacy = data.legacy || null; pushKits = data.kitPatches || []; pushBuild = `${snapshot.release.id} / ${data.id}`; pushCap = config.preset_cap; pushResume = {};
    $('push').hidden = true;
    if ((forSend || pushEnabled()) && !pushFiles.some(([p]) => p === 'OP1_vdk.ldr')) throw Error('The build has no firmware core. Reload the page and build again.');
  } catch (e) { clearDownloads(); throw e; }
  finally { active.terminate(); if (worker === active) worker = null; }
}
$('workshop').addEventListener('submit', async e => {
  e.preventDefault();
  if (e.target !== $('workshop') || busy || storageBlocked || !release || !file) return;
  lock(true);
  try { await buildFirmware(); }
  catch (error) { status(String(error.message || error), true); }
  finally { lock(false); }
});
const pushStatus = (text, error = false) => { $('push-status').textContent = text; $('push-status').classList.toggle('error', error); };
// A fixed device card owns connection, review, progress and recovery for every update.
function deviceContext() {
  $('device-feedback').hidden = false;
  pushStatus('');
  $('push-hint').hidden = true; $('push-hint').textContent = '';
  $('push-recovery').hidden = true;
  $('push-progress').hidden = true;
  $('device-actions').hidden = true; $('device-cancel-pending').hidden = true; $('device-firmware').hidden = true; originalHint(false);
  blockReview(false);
  if ($('push-plan')) $('push-plan').hidden = true;
}
function updateStage(stage) {
  $('update-steps').hidden = !stage;
  const steps = ['prepare', 'send', 'confirm', 'restart', 'verified'];
  for (const li of $('update-steps').children) {
    li.classList.toggle('current', li.dataset.step === stage);
    li.classList.toggle('complete', steps.indexOf(li.dataset.step) < steps.indexOf(stage));
    if (li.dataset.step === stage) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
  }
}
function observeConnection(port) {
  stopConnectionWatch?.();
  stopConnectionWatch = port.watchConnection?.(connected => {
    if (!connected && !installingUntil) {
      deviceInventory = null; observedOwn = []; observedOpus = []; showOwn();
      window.betaDeviceLog?.connected(false); deviceState('OP–1 disconnected · reconnect USB to continue', 'warn');
      $('own-check').textContent = 'Connect my OP–1';
    }
  });
}
// The published cores (cores.json, tools/firmware/cores.py): what a connected OP-1 runs, and whether a new core can go
// as a patch of its own firmware file (core-route.js). Null for a release without it.
let coresData;
async function loadCores() {
  if (coresData === undefined) coresData = release?.cores_sha256 ? JSON.parse(new TextDecoder().decode(await checkedAsset('cores.json', release.cores_sha256))) : null;
  return coresData;
}
const variantKey = () => configId(variantChoices(validateChoices(choices())), false);
async function coreCheck(port, inv) {
  coreState = null;
  if (!inv?.plugins) return;
  let cores = null;
  try { cores = await loadCores(); } catch { /* without it: the version stays unnamed, a new core needs R246 */ }
  const installed = runningRelease(cores, inv.core)?.label || null;
  let matches = false;
  try { matches = sameCore(targetCore(), inv.core); } catch { /* not a match */ }
  if (matches) { coreState = {installed, route: null, disk: null}; return; }
  pushStatus('Checking the firmware on your OP–1…');
  const disk = inv.patch ? await readCoreFile(port, {log: text => { $('log').textContent += text + '\n'; }}) : null;
  let route = coreRoute(cores, inv, disk, null);
  try { route = coreRoute(cores, inv, disk, variantKey()); } catch { /* selection not valid yet: decided at review */ }
  coreState = {installed, route, disk};
}
// A core update without R246 (worker.js corePatch): the patch and changed base files, or null (reason in the log)
async function corePatchFiles(inv) {
  const active = new Worker('worker.js?v=3.4-kitpatch-20261126', {type: 'module'});
  try {
    const data = await new Promise((resolve, reject) => {
      active.onerror = e => reject(Error(e.message || 'The patcher could not start. Try again.'));
      active.onmessage = ({data}) => {
        if (data.type === 'log') { $('log').textContent += data.text + '\n'; pushStatus('Preparing the firmware update: ' + data.text); }
        if (data.type === 'error') reject(Error(data.text));
        if (data.type === 'core') resolve(data);
      };
      active.postMessage({release, coreJob: {variantId: variantKey(), disk: coreState.disk, running: inv.core}});
    });
    if (!data.files.length) {
      $('log').textContent += `core patch not possible (${data.reason}): needs op1_246.op1\n`;
      coreState = {...coreState, route: {route: 'original', reason: data.reason}};   // the page says why (askFirmware)
      return null;
    }
    return data.files;
  } finally { active.terminate(); }
}
// What the connected OP-1 runs (connect-result.js): the release's label only when its core is this release's.
function connected(inv) {
  let coreMatches = false;
  try { coreMatches = !!inv?.core && sameCore(targetCore(), inv.core); } catch { /* core information missing: not a match */ }
  return connectedText(inv, {label: release?.release.product?.label || 'hundekraft 3', coreMatches, haveFile: !!file,
                             installed: coreState?.installed || null, patch: coreState?.route?.route === 'patch',
                           reason: coreState?.route?.reason || null});
}
// The device line: text plus a tone for its look (ok / warn / wait / error; none = not connected yet)
function deviceState(text, tone) {
  $('device-state').textContent = text;
  if (tone) $('device-state').dataset.tone = tone; else delete $('device-state').dataset.tone;
}
function connectionState(inv) {
  deviceInventory = inv; window.betaDeviceLog?.connected(true);
  showTapeSpace();
  const c = connected(inv);
  deviceState(c.state, c.needOriginal || c.startClean ? 'warn' : 'ok');   // orange only when the person has to do something first
  startClean(!!c.startClean);
  $('own-check').textContent = 'Check again';
}
// The manual's Start clean under the device line: an OP-1 on another firmware or a hundekraft before 3.0
function startClean(on) { $('device-clean-text').textContent = START_CLEAN; $('device-clean').hidden = !on; }
// Buttons under a device message. retry: Try again's label; file: the label of the button that opens the firmware
// file panel; firmware: Choose op1_246.op1 (a new core needs the original R246).
// primary: retry/file are the main actions (dark), with Review changes hidden (blockReview)
function deviceButtons({retry = null, file = null, firmware = false, primary = false} = {}) {
  $('device-actions').hidden = false;
  for (const id of ['device-retry', 'device-download']) $(id).classList.toggle('primary', primary);
  $('device-retry').hidden = !retry; if (retry) $('device-retry').textContent = retry;
  $('device-download').hidden = !file; if (file) $('device-download').textContent = file;
  $('device-firmware').hidden = !firmware; $('device-firmware').classList.toggle('primary', firmware);
  originalHint(firmware);
}
// where to get op1_246.op1, under Choose op1_246.op1
function originalHint(on) { $('device-r246').hidden = !on; }
// Review changes, hidden while the card says to use a file instead (kept across showOwn)
function blockReview(on) {
  reviewBlocked = on;
  $('own-send').hidden = on;
}
function recoveryActions(action, label) {
  retryAction = action;
  deviceButtons({retry: label, file: 'Use a firmware file instead'});
}
function deviceError(error, suffix = '', failed = true) {
  // No MIDI, no OP-1, or an OP-1 that doesn't answer the update: one message each (connect-result.js)
  // restarting only within the install window after a send, not for as long as the update stays unverified
  const problem = failed && connectionProblem(error, {pending: recentlySent(installingUntil), windows: /Windows/.test(navigator.userAgent)});
  if (problem) {
    pushStatus(problem.text, true);
    deviceState(problem.state, problem.kind === 'restarting' ? 'wait' : 'error'); $('own-check').textContent = 'Connect my OP–1';
    startClean(problem.kind === 'not-hundekraft');
    $('push-hint').textContent = problem.hint; $('push-hint').hidden = !problem.hint;
    deviceButtons({retry: problem.retry ? 'Try again' : null, file: problem.file, primary: !problem.review});
    blockReview(!problem.review);
    return;
  }
  pushStatus(String(error.message || error) + suffix, failed);
  $('push-hint').textContent = error.hint || '';
  $('push-hint').hidden = !error.hint;
  if (failed) recoveryActions(retryAction, retryAction === 'verify' ? 'Retry verification' : retryAction === 'update' ? 'Resume update' : 'Try again');
}
function unresolvedUpdate(inv = null) {
  if (!pendingUpdate()) return;
  if (Date.now() >= installingUntil && updateNotApplied(inv, ownState.verification)) {
    recoveryActions('update', 'Send again');
    $('device-cancel-pending').hidden = false;
    if (ownState.verification?.phase === 'sending') { pushStatus('The last update stopped before all of it was sent, so nothing has changed on your OP–1. Press Send again to start over.'); return; }
    pushStatus('The OP–1 did not apply the update. Its plugin files are exactly as they were before you sent it: if one step fails, the OP–1 undoes the whole update. Press Send again to retry. If it happens again, watch the OP–1 screen after pressing T1 and tell us what it says.');
    return;
  }
  recoveryActions('verify', 'Retry verification');
  $('device-cancel-pending').hidden = Date.now() < installingUntil;
  pushStatus(Date.now() < installingUntil
    ? 'Installation is still awaiting verification. Wait for the tape screen, then press Check again. Plugin edits and Undo wait until the result is known.'
    : 'The previous update is not verified. Retry verification, resume the update, or cancel its pending files before using Remove / Undo.');
  if (inv) pushStatus($('push-status').textContent + ' ' + updateDifferences(inv, ownState.verification).slice(0, 3).join('; ') + '.');
}
async function openDevice() {
  const controller = new AbortController(), button = document.createElement('button');
  button.type = 'button'; button.className = 'connection-cancel'; button.textContent = 'Cancel connection';
  button.onclick = () => controller.abort(); $('device-feedback').append(button);
  let ask = true;                                              // say why the browser asks, unless MIDI is already allowed
  try { ask = (await navigator.permissions?.query({name: 'midi', sysex: true}))?.state !== 'granted'; } catch { /* unknown: say it */ }
  pushStatus(ask ? MIDI_ASK : 'Looking for your OP–1…');
  try { return await openWebMidi(navigator, new URLSearchParams(location.search).has('debug'), {signal: controller.signal}); }
  finally { button.remove(); }
}
// A new core that needs op1_246.op1: what the update adds, removes and changes, then the button for the file. Nothing is
// waiting meanwhile, so the ticks stay open; the file starts the review (chooseFile), which plans it all again.
async function askFirmware(inv, own) {
  try {
    const plan = await previewPlan(inv, own);
    await showPlan(planBox(), {...plan, conflicts: [], errors: [], unknown: []}, {ask: false, full: true});
    planBox().dataset.preview = '';
  } catch (e) { $('log').textContent += `list before the firmware file: ${e.message}\n`; }   // the review after the file checks everything
  pushStatus(newCoreText(coreState?.installed, release?.release.product?.label || 'hundekraft 3', coreState?.route?.reason));
  deviceButtons({firmware: true});
}
function hidePreview() { const box = $('push-plan'); if (box && 'preview' in box.dataset) { box.hidden = true; delete box.dataset.preview; } }
// the plugin part of a full update as settlePlan first draws it, with nothing asked, saved or sent
async function previewPlan(inv, own) {
  const has = !!inv?.plugins, at = inv || {records: [], off: []}, wanted = await workshopFiles();
  const opts = {metadata: targetMetadata(), builtins: targetBuiltins(), includeOwn: has, retired: retiredFiles(release.catalog), stale: unticked(release.catalog, validateChoices(choices())),
    own: has ? own.filter(([p]) => at.foreign || !opusPath(p)) : [],
    drop: has ? at.records.filter(r => ownPath(r.path) && ownState.removals.some(x => removalMatches(x, r))).map(r => r.path) : []};
  const forceOn = [], forceOff = [];
  for (const e of planFullUpdate(at, wanted, opts).entries) {
    const tick = catalogTick(e.path);
    if (tick) (tick.checked && (!tick.dataset.part || pluginTicked(tick.dataset.part)) ? forceOn : forceOff).push(e.name);
  }
  return planFullUpdate(at, wanted, {...opts, forceOn, forceOff});
}
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function verifyRestart(full) {
  stopVerification = false;
  const controller = new AbortController(); verificationController = controller;
  $('verification-stop').hidden = false; $('verification-stop').disabled = false;
  const deadline = Date.now() + (full ? 240000 : 90000);
  let lastInventory = null;
  const timer = setTimeout(() => controller.abort(), Math.max(0, deadline - Date.now()));
  try {
    while (Date.now() < deadline && !controller.signal.aborted) {
      await pause(2500);
      if (controller.signal.aborted) break;
      let port, inv;
      try {
        port = await openWebMidi(navigator, false, {signal: controller.signal});
        inv = await readInventory(port, {timeoutMs: 800, tries: 1, signal: controller.signal});
      } catch {
        // Only connection/read failures are transient. Storage/state errors must escape.
        continue;
      } finally { port?.close(); }
      if (controller.signal.aborted) break;
      if (inv) lastInventory = inv;
      if (inv && confirmInventory(inv)) {
        observeConnection(port); connectionState(inv); await rememberOwn(); showOwn(inv);
        updateStage('verified'); $('push-label').textContent = 'UPDATE VERIFIED'; $('push-eta').textContent = 'installed';
        pushStatus('Update installed and verified. Your OP–1 is ready.' + (ownFiles.some(([path, d]) => !inv.records.some(r => (r.path === path || r.path === ownContentPath(path)) && r.crc === pluginInfo(path, d).crc)) ? ' Your saved uploads still need installing: press Review changes again to check them.' : ''));
        try { port = await openWebMidi(navigator, false, {signal: controller.signal}); await shortcuts.connected(port); await songs.connected(port); }   // their panels may still say "update first"
        catch { /* the panels read them themselves when asked */ } finally { port?.close(); }
        $('device-actions').hidden = true;
        const box = $('push-plan');
        if (box && !box.hidden) {
          const receipt = document.createElement('details'), title = document.createElement('summary');
          title.textContent = 'View installed changes'; receipt.append(title, ...box.childNodes); box.replaceChildren(receipt);
        }
        return true;
      }
    }
  } finally {
    clearTimeout(timer); verificationController = null; $('verification-stop').hidden = true;
  }
  // Check later releases the session but keeps the persisted installation guard.
  if (lastInventory) showOwn(lastInventory);
  unresolvedUpdate(lastInventory);
  return false;
}
const mb = n => (n / 1e6).toFixed(2);
const duration = s => s < 60 ? `${Math.round(s)} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`;
const timeLeft = s => s > 90 ? `about ${Math.round(s / 60)} min left` : `about ${Math.max(5, Math.round(s / 5) * 5)} s left`;
function pushBar(label, sent, total, right, stopped = false) {
  $('push-progress').hidden = false;
  $('push-label').textContent = label;
  const percent = Math.min(100, Math.floor(sent * 100 / Math.max(1, total)));
  $('push-fill').style.width = `${percent}%`;
  $('push-fill').classList.toggle('stopped', stopped);
  $('push-amount').textContent = sent >= total ? `100% · ${mb(total)} MB sent` : `${percent}% · ${mb(sent)} of ${mb(total)} MB`;
  $('push-eta').textContent = right;
}
function planBox() {                                           // the plugin list, under the progress bar
  let box = $('push-plan');
  if (box) delete box.dataset.preview;
  if (!box) { box = document.createElement('div'); box.id = 'push-plan'; $('push-progress').after(box); }
  return box;
}
// Plan for a kennel OP-1: ask when two plugins want the same control, and once when there are your own files on it
// that could be removed. Draws the final list under the progress bar.
async function settlePlan(inv, wanted, opts, full = false) {
  const box = planBox(), planner = full ? planFullUpdate : planPlugins;
  opts = {...opts, retired: retiredFiles(release.catalog)};       // the retired ports: removed whatever is ticked
  opts.stale = unticked(release.catalog, validateChoices(choices()));   // an old plugins/ copy of an unticked workshop file
  let winners = {}, asked = false, unknownAccepted = false, acceptedSignature = null, presetDeletes = [], onDevice = null, moved = false;
  for (;;) {
    rememberSelection();
    if (storageBlocked) throw Error(storageError);
    const manageOwn = opts.includeOwn !== false;
    const drop = manageOwn ? inv.records.filter(r => ownPath(r.path) && ownState.removals.some(x => removalMatches(x, r))).map(r => r.path) : [];
    // Refresh desired files after every Remove/Undo, keeping workshop selections independent.
    // Opus plugin files only go to an OP-1 that takes them (HELLO bit 128, inv.foreign); push() refuses them otherwise
    const own = manageOwn ? ownFiles.filter(([p]) => inv.foreign || !opusPath(p)).map(([p, d]) => [p, d]) : [];
    const desired = wanted;
    const preliminary = planner(inv, desired, {...opts, own, drop});
    const forceOn = [], forceOff = [];
    for (const e of preliminary.entries) {                        // workshop plugins: the main page decides
      const tick = catalogTick(e.path);
      if (tick) (tick.checked && (!tick.dataset.part || pluginTicked(tick.dataset.part)) ? forceOn : forceOff).push(e.name);   // an instrument goes with PLATTER
    }
    let plan = planner(inv, desired, {...opts, own, drop, forceOn, forceOff});
    const signature = reviewSignature(inv, plan.entries);
    const saved = ownState.reviews[signature] || {};
    if (acceptedSignature !== signature) { winners = saved.winners || {}; unknownAccepted = !!saved.unknownAccepted; asked = false; }
    plan = planner(inv, desired, {...opts, own, drop, forceOn, forceOff, winners});
    await sendSizes(plan, inv);
    const needsReview = full || plan.changed || !plan.resolved || (plan.unknown.length && !unknownAccepted);
    if (needsReview && (!asked || !plan.resolved || (plan.unknown.length && !unknownAccepted))) {
      const gone = inv.presetsLive && opts.presetList ? removedSynths(plan, release.catalog) : [];
      if (gone.length && !onDevice) onDevice = await opts.presetList().catch(e => { $('log').textContent += `presets: ${e.message}\n`; return []; });
      presetDeletes = gone.length && onDevice.length ? goingPresets(gone, onDevice, await releasePack()) : [];
      pushStatus(moved ? 'Something on your OP–1 changed while this list was open. Look it over and press Send again. Nothing has been sent.' : full ? 'This update includes new OP–1 firmware. Review it and the plugin changes. Nothing has been sent.' : 'Review installs, replacements and removals. Nothing has been sent.');
      const choice = showPlan(box, plan, {ask: true, pending: manageOwn ? ownState.removals : [], saved, full, deferredOwn: opts.deferredOwn || []});
      if (lostFocus()) { const title = box.querySelector('h3'); title.tabIndex = -1; title.focus({preventScroll: true}); }   // the button pressed is off: the list is next
      const r = await choice;
      if (r.remove) { const e = plan.entries.find(e => e.path === r.remove); await removeOwn(e.name, e.path); acceptedSignature = null; continue; }
      if (r.undo) { await undoRemoval(r.undo); acceptedSignature = null; continue; }
      winners = r.winners; unknownAccepted = r.unknownAccepted; asked = true; acceptedSignature = signature;
      ownState.reviews[signature] = {winners, unknownAccepted};
      if (Object.keys(ownState.reviews).length > 30) delete ownState.reviews[Object.keys(ownState.reviews)[0]];
      await rememberOwn();
      continue;
    }
    const current = await opts.recheck() || {records: [], off: []};
    if ((current?.core || inv?.core) && !sameCore(current?.core, inv?.core)) throw Error('Your OP–1’s firmware changed during review. Press Send again.');
    if (!sameInventory(current, inv)) {
      inv = current; acceptedSignature = null; onDevice = null; moved = true; continue;
    }
    assertResolvedPlan(plan);
    await showPlan(box, plan, {ask: false, full, deferredOwn: opts.deferredOwn || []});
    return {...plan, presetDeletes, reviewedInventory: current, managesOwn: manageOwn};
  }
}
// The workshop's presets of the synths this update removed go last, live, and only once the OP-1 shows the update is in: a
// T2 or a failed install leaves them alone, and they don't count against the update's 128 files. Nothing on the page
// says so (owner 2026-12-28); the log does.
async function deletePresets(list) {
  try {
    const {done, failed} = await presets.remove(list);
    $('log').textContent += `presets of removed synths: ${done} deleted${failed ? `, ${failed} not` : ''}\n`;
  } catch (e) { $('log').textContent += `presets of removed synths: ${e.message}\n`; }
}
// Plugin management remains build-free with a matching core; otherwise prepare and review a full update.
async function sendToOp1() {
  let ownOnly = true;
  if (storageBlocked) { ownStatus(storageError || 'Reload this tab to restore the latest saved selections.', true); return; }
  if (busy || (ownOnly ? !release || !kennel() : !pushFiles.length)) return;
  if (Date.now() < installingUntil) {                        // after T1 the OP-1 restarts and writes its firmware: leave it alone
    unresolvedUpdate();
    return;
  }
  if (pluginArena(choices(), ownArena())?.over) { ownStatus('Too much for the OP–1’s plugin memory: the last plugins wouldn’t load. Untick one or two first. Nothing has been sent.', true); return; }
  const own = ownFiles.map(([p, d]) => [p, d]);
  let expectedPlan = null;
  let files = ownOnly ? own : pushFiles, total = files.reduce((n, [, d]) => n + d.length, 0), port, sent = 0, extra = {}, pluginsOnly = false;
  let t0 = performance.now(); let base = null, rate = 0;   // bytes per second, smoothed; time left from it
  retryAction = 'update'; updateStage('prepare');
  $('push-send').hidden = true;
  lock(true); $('cancel').hidden = true; $('push-send').disabled = true; $('own-send').disabled = true;
  try {
    pushStatus('Looking for your OP–1…');
    port = await openDevice();
    // What the OP-1 has (kennel; null on 2.x). With the same core as this build, only plugin files go over: the
    // changed ones, removals and the switched-off list, after claim conflicts are settled. Otherwise the whole update.
    pushStatus('Checking what’s on your OP–1…');
    const log = text => { $('log').textContent += text + '\n'; };
    const inv = await readInventory(port, {log});
    if (inv && confirmInventory(inv)) await rememberOwn();
    if (inv) showOwn(inv);
    observeConnection(port); connectionState(inv);
    const recheck = () => readInventory(port, {log}), presetList = () => session(port, {log}).presets();
    showInventory(inv);
    log(screenNote(choices()));
    if (ownOnly) {
      const target = targetCore();
      const coreMatches = sameCore(target, inv?.core);
      if (!coreMatches) {
        let patched = null;
        if (!file) {
          await coreCheck(port, inv);
          if (coreState?.route?.route === 'patch') {
            pushStatus('Preparing the firmware update locally before review…');
            patched = await corePatchFiles(inv);
          }
        }
        if (patched) {
          files = [...patched, ...await workshopFiles()];
          pushCap = validateChoices(choices()).preset_cap; pushResume = {};
        } else {
          pushStatus('A full firmware update is needed. Preparing it locally before review…');
          if (!file) { await askFirmware(inv, own); return; }     // the list first; choosing the file goes on to the real review
          await buildFirmware(true);
          files = pushFiles;
        }
        ownOnly = false;
      } else {
        pushStatus('Preparing your selected plugin updates…');
        files = await workshopFiles();
      }
    }
    const ldr = files.find(([p]) => p === 'OP1_vdk.ldr')?.[1];
    // R246 stops at startup when it holds more user synth presets than the firmware's limit
    if (!ownOnly && inv?.presets && inv.presets.count > pushCap)
      throw Error(`Your OP–1 holds ${inv.presets.count} user synth presets, more than this build's limit of ${pushCap}. It would stop at startup. Delete some presets first, or start clean.`);
    if (ownOnly) {
      if (!inv?.plugins) throw Error('Your own plugins need hundekraft 3.0 on the OP–1. Build and send 3.0 first, then add them.');
      if (!inv.foreign && ownFiles.some(([p]) => opusPath(p))) throw Error('This OP–1 can’t take Opus plugin files yet. Update it to the newest hundekraft first, or remove the .opmod files from Your plugins.');
      const plan = await settlePlan(inv, files, {own, metadata: targetMetadata(), recheck, presetList});
      if (!plan.changed) {
        const reviewed = plan.reviewedInventory;
        ownState.removals = ownState.removals.filter(r => reviewed.records.some(e => ownPath(e.path) && removalMatches(r, e)));
        if (ownState.verification) confirmInventory(reviewed);
        await rememberOwn(); showOwn(reviewed);
        if (!ownState.verification) updateStage('verified');
        pushStatus(ownState.verification ? 'Files match, but previous changes still await device confirmation. Press Check again after the restart to verify.' : 'Your OP–1 is up to date. No changes to send.'); return;
      }
      expectedPlan = plan;
      log(`selected plugin changes: ${plan.send.length} files to send, ${plan.deletes.length} to remove`);
      files = plan.send; pluginsOnly = true;
      extra = {deletes: plan.deletes, off: plan.offChanged ? plan.off : undefined};
    } else if (kennel()) {
      if (!release.plugin_metadata?.complete) throw Error('Cannot check this firmware’s built-in controls: release information is missing. Use a release with plugin metadata.');
      log('sending the whole firmware; checking its target controls and the plugins you keep');
      const plan = await settlePlan(inv || {records: [], off: []}, files.filter(([p]) => pluginPath(p)),
        {own, metadata: targetMetadata(), builtins: targetBuiltins(), recheck, presetList, includeOwn: !!inv?.plugins, deferredOwn: ownFiles.filter(([p]) => !inv?.plugins || (!inv.foreign && opusPath(p))).map(([p,d]) => pluginInfo(p,d).name)}, true);
      if (!inv?.plugins && (plan.deletes.length || plan.off.length)) throw Error('This device updater cannot apply plugin removals or on/off choices. Install the downloaded firmware through the boot menu first.');
      if (!inv?.plugins && ownFiles.length) log('Your saved own plugins wait until the new core is installed. Send plugin changes after restart.');
      expectedPlan = plan;
      files = [...files.filter(([p]) => !pluginPath(p)), ...plan.send];
      extra = {deletes: plan.deletes.length ? plan.deletes : undefined, off: plan.off.length || (inv?.off?.length) ? plan.off : undefined};
    } else {
      if (inv) log('the OP–1 runs a different core: sending the whole firmware');
      if (own.length) log('your own plugins wait: this OP–1 takes them once 3.0 is on it. Send again after the restart.');
    }
    total = Math.max(1, files.reduce((n, [, d]) => n + d.length, 0));
    t0 = performance.now(); updateStage('send');
    pushStatus(`Keep the OP–1 connected. If the cable comes out, plug it back in; pressing Send again picks up where it stopped.`);
    pushBar('SENDING TO OP–1', 0, total, 'estimating…');
    if (expectedPlan) {
      const previousVerification = ownState.verification;
      const reviewed = expectedPlan.reviewedInventory;
      const core = !pluginsOnly && targetCore() ? {...targetCore()} : reviewed?.core && {...reviewed.core};
      if (core && ldr) core.crc = ldrRangeCrc(ldr, core.start, core.len);
      const was = new Map((reviewed?.records || []).filter(r => r.path).map(r => [r.path, r.crc]));
      const sent = new Set(expectedPlan.send.map(([p]) => p));          // what the update changes, as it was before
      const before = [...expectedPlan.entries.filter(e => sent.has(e.path) && was.get(e.path) !== e.crc).map(e => e.path),
                      ...expectedPlan.deletes.filter(p => was.has(p))].map(p => ({path: p, crc: was.has(p) ? was.get(p) : null}));
      ownState.verification = {phase: 'sending', notBefore: 0, core: core?.crc != null ? core : null, before,
        files: expectedPlan.entries.filter(e => e.path).map(e => ({path: e.path, crc: e.crc, on: e.on})),
        builtins: expectedPlan.entries.filter(e => e.source === 'builtin' && !e.path).map(e => ({name: e.name, on: e.on})),
        deletes: expectedPlan.deletes, off: expectedPlan.off, removals: expectedPlan.managesOwn ? ownState.removals.map(removalId) : []};
      try { await rememberOwn(true); } catch (error) { ownState.verification = previousVerification; throw error; }
      showOwn();
    }
    const patches = await contentPatches(expectedPlan?.reviewedInventory || inv);
    await push(port, files, {
      resume: pushResume, ...extra, patches, window: pushWindow(), legacy: pushLegacy,
      progress: (done, all) => {
        sent = done; total = Math.max(1, all); const now = performance.now();   // (all: with patches, the bytes that go over)
        if (!base) base = {t: now, b: done};
        const dt = (now - base.t) / 1000;
        if (dt > 0.5) { const r = (done - base.b) / dt; rate = rate ? rate * 0.9 + r * 0.1 : r; base = {t: now, b: done}; }
        const left = rate > 0 ? (total - done) / rate : 0;
        pushBar('SENDING TO OP–1', done, total, (now - t0) > 3000 && rate > 0 ? timeLeft(left) : 'estimating…');
      },
      confirm: () => { updateStage('confirm'); $('push-recovery').hidden = pluginsOnly;
                       pushBar('CONFIRM ON THE OP–1', total, total, duration((performance.now() - t0) / 1000));
                       pushStatus('Press T1 on the OP–1 to restart and install. ' + (extra.off !== undefined ? 'T2 cancels the file install; your plugin on/off choices are already saved for the next restart.' : 'T2 cancels.')); },
      log
    });
    patches?.chosen.forEach(k => patchTried.add(k));
    updateStage('restart');
    pushBar('RESTARTING', total, total, 'waiting for OP–1');
    installingUntil = Date.now() + (pluginsOnly ? 90000 : 240000);
    if (ownState.verification) { ownState.verification.phase = 'installing'; ownState.verification.notBefore = installingUntil; await rememberOwn(); }
    pushStatus('Wait for the tape screen. The workshop will reconnect and verify the update automatically.');
    port?.close(); port = null;
    if (ownState.verification) {
      const verified = await verifyRestart(!pluginsOnly);
      if (verified && expectedPlan?.presetDeletes?.length) await deletePresets(expectedPlan.presetDeletes);
    }
    else { installingUntil = 0; pushStatus('Update sent. Wait for the tape screen, then reconnect to check the result.'); }
  } catch (error) {
    const msg = String(error.message || error), cancelled = /^Cancelled/.test(msg);
    if (cancelled) $('push-recovery').hidden = true;
    if (!$('push-progress').hidden) pushBar(cancelled ? 'CANCELLED' : `STOPPED AT ${Math.floor(sent * 100 / total)}%`, sent, total,
                                            /answer/.test(msg) ? 'no answer' : '', !cancelled);
    if (cancelled) {
      updateStage(null); $('device-actions').hidden = true;
      if (/Cancelled on the OP/.test(msg)) { ownState.verification = null; installingUntil = 0; await rememberOwn(); }
    }
    deviceError(error, !cancelled && extra.off !== undefined ? ' On/off choices may already be saved on the OP–1 even if file installation failed or was cancelled. Press Check again after the restart to verify.' : '', !cancelled);
  }
  finally { port?.close(); lock(false); showOwn(); $('push-send').disabled = false; $('own-send').disabled = false; }
}
// One updater session per origin: separate tabs otherwise mix SysEx replies/sequence numbers.
async function withDevice(action, own = false) {
  if (busy || devicePending) return;
  const from = document.activeElement;
  devicePending = true; setControls();
  deviceContext(own);
  try {
    if (!navigator.locks?.request) throw Error('This browser cannot coordinate device updates across tabs. Use a current browser with Web Locks support.');
    await navigator.locks.request('hundekraft-op1-midi', {ifAvailable: true}, async lock => {
      if (!lock) throw Error('Another workshop tab is using the OP–1. Finish or cancel there first.');
      await action();
    });
  } catch (e) { deviceError(e); }
  finally { devicePending = false; lock(false); returnFocus(from, ...(from?.closest?.('#device-card') ? [$('own-check')] : from?.closest?.('#presets-device') ? [$('presets-files')] : [])); }
}
$('push-send').addEventListener('click', () => withDevice(() => sendToOp1()));
$('own-send').addEventListener('click', () => withDevice(() => sendToOp1(), true));
$('own-check').addEventListener('click', () => withDevice(async () => {
  if (busy || storageBlocked) { if (storageBlocked) ownStatus(storageError, true); return; }
  let port; lock(true); retryAction = ownState.verification ? 'verify' : 'connect';
  try {
    pushStatus('Looking for your OP–1…');
    port = await openDevice();
    pushStatus('Checking what’s on your OP–1…');
    const inv = await readInventory(port, {log: text => { $('log').textContent += text + '\n'; }});
    await coreCheck(port, inv);
    observeConnection(port); connectionState(inv);
    const found = connected(inv);
    // An earlier core (or none with plugin files): Review changes sends the whole firmware, built from R246
    if (!inv?.plugins) { pushStatus(found.text); if (found.needOriginal) deviceButtons({firmware: true}); return; }
    const confirmed = confirmInventory(inv);
    await rememberOwn(); showOwn(inv);
    cabFiles.connected(inv);                                       // Amp's own cabinets (.cab), when the OP-1 reports the capability
    sclFiles.connected(inv);                                       // the scales (.scl) in the same section, when the OP-1 reports the capability
    virus.connected(inv);                                          // Virus patches, when the inventory has the infekt synth
    dxBanks.connected(inv);                                        // the DX banks inside the Presets section, when the OP-1 takes them and has DX
    presets.plugins(inv.records.filter(r => r.path?.startsWith('plugins/')));   // the OP-1's installed plugins, listed read-only in the Presets section
    if (inv.presetsLive) await presets.connected(port);           // the Presets section, when the OP-1 takes them live
    await shortcuts.connected(port);                               // Shortcuts: the ones the OP-1 has
    await songs.connected(port);                                   // MIDI songs: the list, or that this OP-1 needs an update first
    if (confirmed) updateStage('verified');
    if (pendingUpdate()) { unresolvedUpdate(inv); return; }
    pushStatus(confirmed ? 'Update installed and verified. Your OP–1 is ready.' : ownState.verification ? 'Changes are not yet confirmed. If you cancelled on the OP–1, review and send again.' : found.text);
    if (!confirmed && !ownState.verification && found.needOriginal) deviceButtons({firmware: true});
  } catch (e) { deviceError(e, '', !/^Cancelled/.test(e.message || '')); }
  finally { port?.close(); lock(false); showOwn(); }
}, true));
$('device-cancel-pending').onclick = () => withDevice(async () => {
  let port; lock(true);
  try {
    port = await openDevice();
    const inv = await readInventory(port);
    if (!inv?.plugins) throw Error('Reconnect an OP–1 running 3.0 to check the pending update.');
    connectionState(inv);
    if (confirmInventory(inv)) { await rememberOwn(); showOwn(inv); updateStage('verified'); pushStatus('Update installed and verified. Your OP–1 is ready.'); return; }
    if (Date.now() < installingUntil) { unresolvedUpdate(); return; }
    await rememberOwn();
    const reply = await session(port).ask(ABORT);
    if (reply[2] !== OK) throw Error('The OP–1 did not cancel its pending files. Press Check again before trying again.');
    ownState.verification = null; installingUntil = 0; pushResume = {};
    await rememberOwn(); showOwn(inv); updateStage(null); $('push-plan')?.setAttribute('hidden', '');
    $('device-actions').hidden = true;
    pushStatus('Pending files cancelled on the OP–1. Plugin on/off choices already saved there are unchanged. Remove / Undo is available again.');
  } catch (error) { deviceError(error); }
  finally { port?.close(); lock(false); showOwn(); }
}, true);
$('device-retry').onclick = () => retryAction === 'update' ? $('own-send').click() : $('own-check').click();
$('download-option').addEventListener('toggle', () => showPackage(lastPackage));
document.querySelectorAll('a[href="#drop-zone"]').forEach(a => a.addEventListener('click', () => { $('download-option').open = true; }));
// Path B: the firmware file panel (also Build firmware file / Use a firmware file instead under device messages)
function openFilePath() {
  $('download-option').open = true;
  $('drop-zone').scrollIntoView({block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'});
}
$('device-download').onclick = openFilePath;
$('path-build').onclick = openFilePath;
$('device-firmware').onclick = () => {
  autoReview = true;                                             // go on to the review once it's verified
  if (!$('firmware').disabled) $('firmware').click();            // the picker only: the file panel is the other path
};
// Path A: the same connect as the device card's own button, which it scrolls to
$('path-connect').onclick = () => {
  $('device-card').scrollIntoView({block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'});
  $('own-check').focus({preventScroll: true});
  $('own-check').click();
};
// Start clean's kit sounds: the OP-1 out of disk mode, over USB (op1push.js readKit), under the same lock as every device job
initStartClean(document, window, {withKits: async fn => {
  let result, error = Error('The OP–1 is busy with something else on this page.');
  await withDevice(async () => {
    lock(true); error = null;
    try {
      const s = session(await openDevice());
      if (!(await s.hello()).read) throw Error('This OP–1 can’t send its kits.');
      result = await fn(p => s.readKit(p)); pushStatus('');
    } catch (e) { error = e; throw e; }
  });
  if (error) throw error;
  return result;
}});
// Links from the 3.4 rc's task hub (#install, #update, #presets; hub.js, held for 3.5) land on the same part of this page.
// #backup and #tape (cable backup, Tape to your DAW) are held for 3.5 too and stay at the top.
const HUB_LINKS = {install: 'path-file', update: 'path-usb', presets: 'preset-pack', songs: 'midi-songs', shortcuts: 'shortcuts'};
// #changelog and links into it: a fold around the target opens
function openFolds() {
  let el = null;
  try { el = document.getElementById(decodeURIComponent(location.hash.slice(1))); } catch { return; }
  let opened = false;
  for (let d = el?.closest('details'); d; d = d.parentElement.closest('details')) if (!d.open) d.open = opened = true;
  if (opened) el.scrollIntoView({block: 'start'});
}
window.addEventListener('hashchange', openFolds); openFolds();
// One column: the update card stands before the plugin cards; beside them it is first in the panel. Moved, not
// reordered in CSS, so the keyboard follows what is on the screen.
const oneColumn = matchMedia('(max-width: 900px)');
function placeCard() { if (oneColumn.matches) document.querySelector('.options').before($('device-card')); else document.querySelector('.build-panel').prepend($('device-card')); }
oneColumn.addEventListener('change', placeCard); placeCard();
function hubLink() {
  const id = HUB_LINKS[location.hash.slice(1)];
  if (!id) return;
  if (id === 'path-file') $('download-option').open = true;
  requestAnimationFrame(() => $(id)?.scrollIntoView({block: 'start'}));
}
addEventListener('hashchange', hubLink); hubLink();
// The preset pack for the current selection (Presets section: send it over USB): the release's static pack when it
// matches the selection (sha256 checked), else the pack filtered in the browser (worker.js presetsOnly)
async function presetPackBytes() {
  if (!release) return null;
  const link = $('preset-pack-download');
  if (!link.hidden && link.hasAttribute('href')) {
    const response = await fetch(link.href, {cache: 'no-cache'});
    if (!response.ok) throw Error('Could not get the preset pack. Check your connection and try again.');
    const bytes = await response.arrayBuffer();
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(b => b.toString(16).padStart(2, '0')).join('');
    if (hash !== link.dataset.sha256) throw Error('The preset release changed. Reload the workshop and try again.');
    return new Uint8Array(bytes);
  }
  if ($('preset-pack-make').hidden) return null;
  const config = validateChoices(choices()), snapshot = release;
  const active = new Worker('worker.js?v=3.4-kitpatch-20261126', {type: 'module'});
  try {
    const data = await new Promise((resolve, reject) => {
      active.onerror = e => reject(Error(e.message || 'The patcher could not start. Try again.'));
      active.onmessage = ({data}) => { if (data.type === 'error') reject(Error(data.text)); if (data.type === 'presets') resolve(data); };
      active.postMessage({config, release: snapshot, presetsJob: true});
    });
    if (data.id !== configId(config)) throw Error('The preset pack does not match your selection. Try again.');
    return data.presets;
  } finally { active.terminate(); }
}
// Every preset of this release, whatever is ticked: the variant's pack before a selection filters it. [] when it can't
// be read; the update then deletes no presets.
let packRead = null;
async function releasePack() {
  const id = configId(variantChoices(validateChoices(choices())), false), presets = release?.variants[id]?.presets;
  if (!presets) return [];
  if (packRead?.sha256 === presets.sha256) return packRead.list;
  try {
    const response = await fetch(`variants/${id}/presets.zip`, {cache: 'no-cache'});
    if (!response.ok) throw Error(`HTTP ${response.status}`);
    const bytes = await response.arrayBuffer();
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(b => b.toString(16).padStart(2, '0')).join('');
    if (hash !== presets.sha256) throw Error('the pack does not match this release');
    packRead = {sha256: presets.sha256, list: await packPresets(new Uint8Array(bytes))};
    return packRead.list;
  } catch (e) { $('log').textContent += `preset pack: ${e.message}\n`; return []; }
}
const dxLog = text => { $('log').textContent += text + '\n'; };
const dxBanks = initDxBanks({log: dxLog, onChange: () => {}});
const sclFiles = initSclFiles({log: dxLog, onChange: () => {}});
const pluginTicked = id => !!document.querySelector(`input[data-plugin="${id}"]`)?.checked;
const cabFiles = initWavFiles({log: dxLog, onChange: () => {}, hitsTicked: () => pluginTicked('hits'), ampTicked: () => pluginTicked('amp')});
const virus = initVirus();
// These panels have a status line of their own: what connecting said in the update card doesn't stay there
const panelOpen = async () => { try { return await openDevice(); } finally { pushStatus(''); } };
const presets = initPresets({withDevice, openDevice: panelOpen, pack: presetPackBytes, dx: dxBanks, scl: sclFiles, cab: cabFiles, virus, log: dxLog,
  addPlugins: files => addOwn(files), takeSong: file => songs.open(file)});   // a .knl, .op1p or .opmod dropped in the outbox goes the same way as one on Your plugins
const songs = initSongs({withDevice, openDevice: panelOpen, log: dxLog});
const shortcuts = initShortcuts({withDevice, openDevice: panelOpen, log: dxLog});
let releaseTimer = 0;
$('workshop').addEventListener('change', () => { clearTimeout(releaseTimer); releaseTimer = setTimeout(() => presets.releaseChanged(), 600); });   // the plugin list changed: the release card follows
const stopButton = document.createElement('button'); stopButton.id = 'verification-stop'; stopButton.type = 'button'; stopButton.textContent = 'Check later'; stopButton.hidden = true;
stopButton.onclick = () => { stopVerification = true; verificationController?.abort(); stopButton.disabled = true; };
$('device-feedback').append(stopButton);
// Your own plugin files: checked as the OP-1's loader would, kept across rebuilds, one per name
const ownStatus = (text, error = false) => { $('own-status').textContent = text; $('own-status').classList.toggle('error', error); };
function showOwn(inv) {
  if (inv) { deviceInventory = inv; observedOwn = inv.records.filter(r => r.path?.startsWith('plugins/')); observedOpus = opusRecords(inv).filter(r => opusPath(r.path)); }
  showTapeSpace();
  // A removal is staged with or without the OP-1 (owner 2026-12-01). On connect, the ones for files it doesn't hold go
  // (nothing to remove there); with no OP-1 connected they stay staged but aren't shown: there's no copy known of.
  if (inv && !pendingUpdate()) {
    const held = ownState.removals.filter(r => inv.records.some(e => ownPath(e.path) && removalMatches(r, e)));
    if (held.length < ownState.removals.length) { ownState.removals = held; ownState.reviews = {}; rememberOwn().catch(() => {}); }
  }
  const rows = new Map(observedOwn.map(r => [r.name || r.path, {name: r.name, path: r.path, label: `Your plugin · Installed${r.state === 'loaded' ? '' : ' · ' + r.state}`}]));
  // Opus plugin files (opus/, named by path): what the bridge made of each at the last start, with its reason and CPU figure
  const opusLabel = r => [`Opus plugin · ${OPUS_STATE[r.state] || r.state}${r.state !== 'loaded' && r.reason ? ': ' + r.reason : ''}`, r.version && `v${r.version}`,
    r.cpu != null && `CPU about ${cpuPercent(r.cpu)} %`].filter(Boolean).join(' · ');
  for (const r of observedOpus) rows.set(r.name, {name: r.name, path: r.path, title: r.id, label: opusLabel(r)});
  for (const [p, d, fileName] of ownFiles) {
    const i = pluginInfo(p, d), cp = ownContentPath(p);   // content/<name>: the copy a firmware build carries
    const on = [...observedOwn, ...observedOpus, ...(deviceInventory?.records || []).filter(r => r.path === cp)].find(r => (r.path === p || r.path === cp) && r.crc === i.crc);
    const fromOplug = [...oplug.values()].find(o => o.file.name === fileName && oplugName(o) === i.name);
    rows.set(i.name, {name: i.name, path: p, title: opusPath(p) ? i.savedName : '', label: `${fromOplug ? 'From ' + hostName(fromOplug) : opusPath(p) ? 'Opus plugin' : 'Your plugin'} · ${on ? (opusPath(p) ? opusLabel(on).replace(/^Opus plugin · /, '') : 'Installed') : 'Ready to add / update'} · ${fileName} · ${Math.max(1, Math.round(d.length / 1024))} KB`});
  }
  // a plugin with a card (oplug1.dev, GitHub) is ticked and unticked there, so it isn't one of yours: listed only when the OP-1 has something to say about it
  for (const [p, d] of ownFiles) {
    const name = pluginInfo(p, d).name, row = rows.get(name), on = [...observedOwn, ...observedOpus].find(r => r.path === p);
    if (![...oplug.values()].some(o => oplugName(o) === name)) continue;
    if (on && on.state !== 'loaded') row.card = true; else rows.delete(name);
  }
  if (deviceInventory) for (const r of ownState.removals) rows.set(removalId(r), {...r, pending: true, label: 'Your plugin · Will be removed on update'});
  const found = showLeftovers();
  for (const o of found.old) { const row = rows.get(o.name); if (row) row.label = row.pending ? 'Old copy · Will be removed on update' : 'Old copy from op1r or an earlier build · Installed'; }
  keepFocus($('own-list'), () => $('own-list').replaceChildren(...[...rows.values()].map(r => {
    const li = document.createElement('li'), name = document.createElement('span'), btn = document.createElement('button');
    li.dataset.pendingRemoval = String(!!r.pending); if (r.card) li.dataset.card = '';
    name.textContent = `${r.title ? `${r.title} (${r.path})` : r.name || r.path} · ${r.label}`;
    btn.type = 'button'; btn.textContent = pendingUpdate() ? 'Verify first' : r.pending ? 'Undo' : 'Remove'; btn.disabled = busy || devicePending;
    btn.onclick = async () => {
      if (pendingUpdate()) { $('own-check').click(); return; }
      try { if (r.pending) await undoRemoval(removalId(r)); else await removeOwn(r.name, r.path); }
      catch (e) { ownStatus(e.message, true); }
    };
    li.append(name, btn); return li;
  })), $('own-files'));
  syncOplug();
  $('own-send').hidden = reviewBlocked;
  $('own-send').textContent = 'Review changes →';
  $('own-empty').hidden = rows.size > 0;
  if (release) { selectionReview(); countTabs(); }
  if (storageError) ownStatus(storageError, true);
  else if (ownState.verification) ownStatus('Update awaiting verification. Once the tape screen is back, press Connect my OP–1 or Check again.');
}
// Every workshop plugin by file id (catalog file names without .knl), for the leftover check
function workshopNames() {
  const names = new Map();
  for (const group of ['synths', 'effects', 'utilities', 'op1r_plugins']) for (const f of release?.catalog[group] || [])
    for (const file of [f.file, ...(f.files || [])].filter(Boolean)) names.set(file.replace(/\.(knl|op1p)$/, ''), f.name || f.id);
  return names;
}
// Leftovers an install without a format can leave (op1push.js leftovers): old copies of workshop plugins in plugins/,
// plugins refused for want of a number, a boot that skipped every file. Removal is the own list's: staged, with Undo.
function showLeftovers() {
  const found = leftovers(deviceInventory, {workshop: workshopNames(), own: ownFiles.map(([p, d]) => pluginInfo(p, d).name)});
  let current = false;
  try { current = !!deviceInventory?.core && sameCore(targetCore(), deviceInventory.core); } catch { /* no core information */ }
  const t = leftoverText(found, {current});
  $('leftovers').hidden = !t;
  if (!t) return found;
  $('leftovers-text').textContent = t.text;
  $('leftovers-hint').textContent = t.hint; $('leftovers-hint').hidden = !t.hint;
  if (t.clean) startClean(true);
  const pending = o => ownState.removals.some(r => removalMatches(r, o));
  keepFocus($('leftovers-list'), () => $('leftovers-list').replaceChildren(...found.old.map(o => {
    const li = document.createElement('li'), label = document.createElement('span'), btn = document.createElement('button');
    label.textContent = `${o.label} · ${o.path}${o.version ? ' · ' + o.version : ''}${pending(o) ? ' · will be removed on update' : ''}`;
    btn.type = 'button'; btn.textContent = pendingUpdate() ? 'Verify first' : pending(o) ? 'Undo' : 'Remove'; btn.disabled = busy || devicePending;
    btn.onclick = async () => {
      if (pendingUpdate()) { $('own-check').click(); return; }
      try { if (pending(o)) await undoRemoval(o.name); else await removeOwn(o.name, o.path); }
      catch (e) { ownStatus(e.message, true); }
    };
    li.append(label, btn); return li;
  })));
  const left = found.old.filter(o => !pending(o));
  $('leftovers-remove').hidden = left.length < 2 || pendingUpdate();
  $('leftovers-remove').textContent = `Remove all ${left.length} old copies`;
  $('leftovers-remove').disabled = busy || devicePending;
  $('leftovers-remove').onclick = async () => {
    try { for (const o of left) await removeOwn(o.name, o.path); }
    catch (e) { ownStatus(e.message, true); }
  };
  return found;
}
const pluginMax = () => release?.plugin_max || PLUGIN_MAX;        // this release's core (release.py), else 512 KB
async function addOwn(list) {      // returns {added: [file names], errors} (the outbox in presets.js shows them), or null when it can't take files now
  if (editingLocked() || !release) return null;
  lock(true);
  const added = [], errors = [];
  try {
  for (const f of list) {
    try {
      if (f.size > pluginMax()) throw Error(`${f.name}: too big to load (${sizeText(pluginMax())} at most)`);
      const d = new Uint8Array(await f.arrayBuffer()), {path, info} = checkOwnFile(f.name, d, pluginMax());   // .knl, .op1p or .opmod
      const same = ownFiles.findIndex(([p, bytes]) => pluginInfo(p, bytes).name === info.name);
      if (same >= 0) ownFiles.splice(same, 1);              // the same plugin again: the newer file wins
      ownFiles.push([path, d, f.name]);
      ownState.removals = ownState.removals.filter(r => r.name !== info.name);
      ownState.reviews = {}; ownState.verification = null; added.push(f.name);
      $('log').textContent += `your plugin ${info.name} (${opusPath(path) ? 'opmod ' + info.savedName : info.kind}${info.version ? ' ' + info.version : ''}): checked\n`;
    } catch (e) { errors.push(e.message); }
  }
  await rememberOwn(); showOwn();
  ownStatus(storageError || (errors.length ? errors.join('\n') : ownFiles.length ? 'Saved. Press Review changes to check and install them.' : ''), !!storageError || errors.length > 0);
  } catch (e) { ownStatus(e.message, true); errors.push(e.message); }
  finally { lock(false); showOwn(); }
  return {added, errors};
}
$('workshop').addEventListener('change', e => { if (e.target.matches('#cat-panels input[data-oplug1]')) oplugTick(e.target); });
$('own-files').addEventListener('change', e => { if (!editingLocked()) addOwn([...e.target.files]); e.target.value = ''; });
for (const event of ['dragenter', 'dragover']) $('own-drop').addEventListener(event, e => { e.preventDefault(); if (!editingLocked()) $('own-drop').classList.add('dragover'); });
$('own-drop').addEventListener('dragleave', () => $('own-drop').classList.remove('dragover'));
$('own-drop').addEventListener('drop', e => { e.preventDefault(); $('own-drop').classList.remove('dragover'); if (!editingLocked()) addOwn([...e.dataTransfer.files]); });
// Any selection: the pack filtered in the browser (worker.js presetsOnly), no firmware file needed
$('preset-pack-make').addEventListener('click', async () => {
  if (busy || !release) return;
  const config = validateChoices(choices()), snapshot = release;
  const active = new Worker('worker.js?v=3.4-kitpatch-20261126', {type: 'module'});
  lock(true); status('Starting the local patcher…');
  try {
    const data = await new Promise((resolve, reject) => {
      active.onerror = e => reject(Error(e.message || 'The patcher could not start. Try again.'));
      active.onmessage = ({data}) => {
        if (data.type === 'log') status(data.text);
        if (data.type === 'error') reject(Error(data.text));
        if (data.type === 'presets') resolve(data);
      };
      active.postMessage({config, release: snapshot, presetsJob: true});
    });
    if (data.id !== configId(config)) throw Error('The preset pack does not match your selection. Try again.');
    const url = URL.createObjectURL(new Blob([data.presets], {type: 'application/zip'})), a = document.createElement('a');
    a.href = url; a.download = `${snapshot.release.product?.slug || 'op1-hundekraft'}-${data.id}.presets.zip`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    status('Preset pack ready. Install it separately through disk mode.');
  } catch (error) { status(error.message, true); }
  finally { active.terminate(); lock(false); }
});
$('preset-pack-download').addEventListener('click', async e => {
  e.preventDefault();
  const target = e.currentTarget;
  if (busy || !release || target.hidden || !target.hasAttribute('href')) return;
  const href = target.href, expected = target.dataset.sha256, filename = target.download;
  lock(true); status('Checking the preset pack…');
  try {
    const response = await fetch(href, {cache: 'no-cache'});
    if (!response.ok) throw Error('Could not download the preset pack. Check your connection and try again.');
    const bytes = await response.arrayBuffer();
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(b => b.toString(16).padStart(2, '0')).join('');
    if (hash !== expected) throw Error('The preset release changed. Reload the workshop before downloading.');
    const url = URL.createObjectURL(new Blob([bytes], {type: 'application/zip'})), a = document.createElement('a');
    a.href = url; a.download = filename; a.click(); setTimeout(() => URL.revokeObjectURL(url), 60000);
    status('Preset pack verified. Install it separately through disk mode.');
  } catch (error) { status(error.message, true); }
  finally { lock(false); }
});
// Save choices / Load choices: the ticks as a JSON file and back (bundles replace them in 3.5; DEFER_35)
$('export').addEventListener('click', () => {
  const a = document.createElement('a'), url = URL.createObjectURL(new Blob([JSON.stringify(choices(), null, 2) + '\n'], {type:'application/json'}));
  a.href = url; a.download = `${release.release.product?.slug || 'op1-workshop'}-choices.json`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
});
$('import').addEventListener('change', async e => {
  if (busy || !release || !e.target.files[0]) return;
  if (storageBlocked) { status(storageError || 'Reload before loading choices.', true); e.target.value = ''; return; }
  lock(true);
  try {
    if (e.target.files[0].size > 256 * 1024) throw Error('Choices file is too large (256 KB at most).');
    const c = validateChoices(JSON.parse(await e.target.files[0].text()));
    document.querySelectorAll('#catalog input[type=checkbox][data-group]').forEach(el => el.checked = c[el.dataset.group].includes(el.value));
    document.querySelectorAll('input[data-plugin]').forEach(el => el.checked = !c.hidden.includes(el.dataset.plugin));
    document.querySelectorAll('#catalog input[type=checkbox][data-core]').forEach(el => el.checked = c[el.dataset.core] === true);
    settlePluginNeeds(null); clearDownloads(); update(); status('Choices loaded.');
  } catch (error) { status('Could not load choices: ' + error.message, true); }
  finally { e.target.value = ''; lock(false); }
});
// Bundles (3.4, docs/design/bundles/spec.md section 8): tiles between the intro and the tabs, Your bundles under them,
// one strip for the preview, Undo and notices, and a dashed marker on the panel's Plugin memory bar while a preview is
// open. A click previews; Use ticks everyday + the union of the clicked tiles (everything else off) and settles needs.
// A bundle changes ticks only, and nothing goes to an OP-1 without the review. Kennel bases with catalog 'bundles' only.
// bundle.applied (the last Use, by id) is saved with the selection, so new release items stay off after a reload.
const bundle = {applied: [], preview: [], own: [], ownReady: false, undo: null, notes: null, flash: '', flashTimer: 0, open: false, menu: null, folded: undefined};
const bundlesOn = () => !DEFER_35 && !!release && kennel() && Array.isArray(release.catalog.bundles);
const builtins = () => (release.catalog.bundles || []).filter(b => !b.reserved);
const releaseVersion = () => release.release.product?.version || release.release.product?.label || '';
const tickBoxes = () => [...document.querySelectorAll('#cat-panels .cat-card input[type=checkbox]')].filter(i => !i.dataset.core && (i.dataset.plugin || i.dataset.group));   // the cards' boxes only
const tickMap = () => new Map(tickBoxes().map(i => [inputKey(i), i.checked]));
const offeredPicks = () => tickBoxes().map(inputKey);
let pickNames;
// a card's name for a pick ("plate (Opus)" shows as plate: page copy names no Opus)
function pickName(key) {
  pickNames ??= new Map(CATEGORIES.flatMap(c => c.items.filter(it => it.pick).map(it => [it.pick, it.name])));
  return (pickNames.get(key) || key.slice(key.indexOf(':') + 1)).replace(/\s*\(Opus\)$/, '');
}
const bundleName = id => builtins().find(b => b.id === id)?.name || bundle.own.find(b => b.id === id)?.name || id;
// choices() for a set of picks instead of the boxes on the page (pluginArena's input)
function choicesFor(on) {
  const group = g => release.catalog[g].filter(f => on.has(`${g}:${f.id}`)).map(f => f.id);
  const hidden = (release.catalog.op1r_plugins || []).filter(f => !f.reserved && !f.always && (f.part_of && !on.has('plugin:' + f.part_of) ||
    (document.querySelector(`input[data-plugin="${CSS.escape(f.id)}"]`) ? !on.has('plugin:' + f.id) : f.default === false))).map(f => f.id);
  return {schema: 1, base: release.catalog.base, synths: group('synths'), effects: group('effects'), utilities: group('utilities'),
    preset_cap: Math.max(...release.catalog.preset_caps), ...(hidden.length ? {hidden} : {})};
}
const arenaFor = on => pluginArena(choicesFor(on), ownArena());
const onSet = map => new Set([...map].filter(([, v]) => v).map(([k]) => k));
function wantFor(ids) {
  const t = B.target(ids, {builtins: builtins(), own: bundle.own, everyday: release.catalog.everyday || [], offered: offeredPicks()});
  for (const id of settleNeeds(new Set([...t].filter(k => k.startsWith('plugin:')).map(k => k.slice(7))), release.catalog, null)) t.add('plugin:' + id);
  return t;
}
const pct = a => a ? `${arenaUse(a).percent} %` : '—';                  // the same number as the bar's
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const label = ids => B.names(ids.map(bundleName), 3);
// the release's New! cards that a set leaves off
const newLeftOff = want => CATEGORIES.flatMap(c => c.items).filter(it => it.isNew && it.pick && offeredPicks().includes(it.pick) && !want.has(it.pick)).map(it => it.pick);
// files a connected OP-1 would lose: unticked picks whose file it reports
function leavingDevice(off) {
  if (!deviceInventory) return null;
  const paths = new Set((deviceInventory.records || []).map(r => r.path));
  return off.filter(key => {
    const [g, id] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
    const f = (g === 'plugin' ? release.catalog.op1r_plugins || [] : release.catalog[g] || []).find(x => x.id === id);
    return f && [f.file, ...(f.files || [])].some(n => n && paths.has('content/' + n));
  }).length;
}
// "See what's new": the tab with the first of these cards, scrolled to it
function showCards(keys) {
  const cards = [...document.querySelectorAll('#cat-panels .cat-card')];
  const card = keys.map(k => cards.find(c => { const i = c.querySelector('input[type=checkbox]'); return i && inputKey(i) === k; })).find(Boolean);
  if (!card) return;
  $(card.closest('[role=tabpanel]').getAttribute('aria-labelledby'))?.click();
  card.scrollIntoView({behavior: 'smooth', block: 'center'});
}
function thumb(name) { const img = document.createElement('img'); img.src = `cards/${name}.png?v=3.3`; img.alt = ''; img.loading = 'lazy'; img.width = 120; img.height = 60; return img; }
function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
function tileState(id) { return bundle.preview.includes(id) ? 'mixed' : bundle.applied.includes(id) ? 'true' : 'false'; }
function renderBundles() {
  const box = $('bundles');
  if (!box) return;
  box.hidden = !bundlesOn() || !selectionsReady;
  if (box.hidden) return;
  $('catalog-intro').textContent = 'Start from a bundle, or tick what you want. Things without a box are always in.';
  const locked = editingLocked(), cur = tickMap(), now = arenaFor(onSet(cur));
  if (bundle.folded === undefined) try { bundle.folded = localStorage.getItem(BUNDLES_FOLD) === '1'; } catch { bundle.folded = false; }   // open on a first visit
  const folded = bundle.folded;
  $('bundles-body').hidden = folded; $('bundles-fold').setAttribute('aria-expanded', String(!folded));
  box.classList.toggle('folded', folded); box.classList.toggle('all-open', bundle.open);
  $('bundles-folded').hidden = !folded || !bundle.applied.length;
  $('bundles-folded').textContent = bundle.applied.length ? `${label(bundle.applied)} ${bundle.applied.length > 1 ? 'are' : 'is'} in` : '';
  // built-in tiles
  const tiles = builtins().map(b => {
    const t = el('button', 'sp' + (b.thumbs?.length ? '' : ' quiet')); t.type = 'button'; t.dataset.bundle = b.id;
    t.setAttribute('aria-pressed', tileState(b.id)); t.disabled = locked;
    const want = wantFor([b.id]), n = b.all ? offeredPicks().length : b.picks.length;
    t.append(el('strong', '', b.name), el('span', 'sp-line', b.line));
    if (b.thumbs?.length) { const th = el('span', 'thumbs'); th.append(...b.thumbs.map(thumb)); t.append(th); }
    const meta = el('small'); if (n) meta.append(el('span', 'sp-count', `${n} picks · `)); meta.append(`memory ${pct(arenaFor(want))}`); t.append(meta);
    return t;
  });
  $('bundle-tiles').replaceChildren(...tiles);
  $('bundles-all').textContent = bundle.open ? 'Fewer bundles' : `All ${tiles.length} bundles and yours`;
  $('bundles-all').setAttribute('aria-expanded', String(bundle.open));
  // your bundles
  $('own-bundles-note').hidden = bundle.ownReady;
  $('bundle-file').disabled = locked;
  const own = bundle.own.map(b => {
    const wrap = el('div', 'sp-own'), t = el('button', 'sp own'); t.type = 'button'; t.dataset.own = b.id; t.disabled = locked;
    t.setAttribute('aria-pressed', tileState(b.id));
    const meta = el('small'); meta.append(`${b.on.length} picks · memory ${pct(arenaFor(wantFor([b.id])))}`, el('br'), `saved in ${b.saved_in}`);
    t.append(el('strong', '', b.name), meta);
    const more = el('button', 'more', '⋯'); more.type = 'button'; more.dataset.more = b.id; more.disabled = locked || !bundle.ownReady;
    more.setAttribute('aria-label', `More for ${b.name}`); more.setAttribute('aria-haspopup', 'menu'); more.setAttribute('aria-expanded', String(bundle.menu === b.id));
    wrap.append(t, more);
    if (bundle.menu === b.id) {
      const m = el('div', 'bmenu'); m.setAttribute('role', 'menu');
      for (const [act, text] of [['rename', 'Rename'], ['update', 'Update with current ticks'], ['file', 'Save as file'], ['delete', 'Delete…']]) {
        const i = el('button', '', text); i.type = 'button'; i.setAttribute('role', 'menuitem'); i.dataset.act = act; i.dataset.id = b.id; m.append(i);
      }
      wrap.append(m);
    }
    return wrap;
  });
  if (bundle.ownReady) {
    const add = el('button', 'sp add'); add.type = 'button'; add.id = 'bundle-save'; add.disabled = locked;
    add.append(el('strong', '', '+ Save as bundle'), el('span', 'sp-line', 'your current ticks, under a name'));
    own.push(add);
  }
  $('own-tiles').replaceChildren(...own);
  renderStrip(cur, now, locked);
}
function renderStrip(cur, now, locked) {
  const strip = $('bundle-strip'), parts = [];
  const line = (cls, ...nodes) => { const p = el('p', cls); p.append(...nodes); parts.push(p); return p; };
  const link = (text, keys) => { const a = el('button', 'blink', text); a.type = 'button'; a.onclick = () => showCards(keys); return a; };
  const button = (text, fn, primary) => { const b = el('button', 'bbtn' + (primary ? ' primary' : ''), text); b.type = 'button'; b.disabled = locked; b.onclick = fn; return b; };
  let ghost = null;
  if (bundle.preview.length) {
    const want = wantFor(bundle.preview), d = B.diff(cur, want), after = arenaFor(want), who = el('strong', '', label(bundle.preview));
    const list = keys => B.names(keys.map(pickName));
    const changes = [d.on.length && `tick ${d.on.length} (${list(d.on)})`, d.off.length && `untick ${d.off.length} (${list(d.off)})`].filter(Boolean);
    const mem = el('span', after?.over ? 'bover' : '', pct(after));
    if (changes.length) line('', who, ` would ${changes.join(' and ')}. Plugin memory goes from ${pct(now)} to `, mem, '.');
    else line('', who, ` ${bundle.preview.length > 1 ? 'are' : 'is'} what you have ticked already.`);
    if (after?.over) line('bwarn', ARENA_TEXT.red);
    const gone = leavingDevice(d.off);
    if (gone) line('bwarn', `On your OP–1, ${plural(gone, 'plugin')} ${gone === 1 ? 'leaves' : 'leave'} with the next update. You’ll see the list before anything is sent.`);
    for (const id of bundle.preview) {
      const b = bundle.own.find(x => x.id === id);
      const fresh = b ? B.newSince(b, offeredPicks()) : [];
      if (fresh.length) line('', `New since you saved it in ${b.saved_in}: ${B.names(fresh.map(pickName), 3)}. They stay off. `, link('See what’s new', fresh));
      const n = bundle.notes?.id === id ? bundle.notes.notes : null;
      if (n?.unknown.length) line('bmuted', `Left out, not in this release: ${B.names(n.unknown.map(k => k.slice(k.indexOf(':') + 1)))}.`);
      if (n?.moved.length) line('bmuted', `Swapped for their replacements: ${n.moved.map(([a, by]) => a === by ? by : `${by} (was ${a})`).join(', ')}.`);
      if (n?.added.length) line('bmuted', `Ticked too, because other plugins need them: ${B.names(n.added.map(pickName))}.`);
    }
    const row = el('div', 'brow'); row.append(button('Use', useBundles, true), button('Cancel', () => { bundle.preview = []; bundle.notes = null; renderBundles(); }));
    parts.push(row);
    ghost = after;
  } else if (bundle.applied.length) {
    const want = wantFor(bundle.applied), d = B.diff(cur, want), n = d.on.length + d.off.length, many = bundle.applied.length > 1;
    const p = line('', el('strong', '', label(bundle.applied)), ` ${many ? 'are' : 'is'} in${n ? `, plus ${plural(n, 'change')} of your own` : ''}. `);
    if (bundle.undo) { const u = el('button', 'blink', 'Undo'); u.type = 'button'; u.disabled = locked; u.onclick = undoBundles; p.append(u); if (n) p.append(` (it drops your ${plural(n, 'change')} too)`); }
    const ids = bundle.applied.filter(id => builtins().some(b => b.id === id));
    const news = ids.length ? newLeftOff(wantFor(ids)) : [];
    if (news.length) line('bmuted', `This release has ${plural(news.length, 'new plugin')} ${label(ids)} ${ids.length > 1 ? 'don’t' : 'doesn’t'} include. `, link('See what’s new', news));
    for (const b of bundle.own.filter(x => bundle.applied.includes(x.id))) {     // decision 11: the same notice for your own
      const fresh = B.newSince(b, offeredPicks());
      if (fresh.length) line('bmuted', `New since you saved ${b.name} in ${b.saved_in}: ${B.names(fresh.map(pickName), 3)}. They stay off. `, link('See what’s new', fresh));
    }
  }
  if (bundle.flash) line('bmuted', bundle.flash);
  strip.replaceChildren(...parts);
  strip.hidden = locked || !parts.length;
  strip.classList.toggle('applied', !bundle.preview.length);
  // the panel's dashed marker: where memory would land after Use
  const track = document.querySelector('#arena .arena-track');
  let mark = $('arena-ghost'), note = $('arena-ghost-note');
  if (track && !mark) { mark = el('i', 'arena-ghost'); mark.id = 'arena-ghost'; track.append(mark); note = el('p', 'arena-ghost-note'); note.id = 'arena-ghost-note'; $('arena').append(note); }
  if (mark) {
    mark.hidden = note.hidden = !ghost || locked;
    if (ghost) { const g = arenaUse(ghost); mark.style.left = `${Math.min(100, g.percent)}%`; note.textContent = `Dashed line: ${g.free < 0 ? memText(-g.free) + ' over' : memText(g.free) + ' free'} after Use`; }
  }
}
// the ticks changed in code: what a click on a box does (the line-493 handler), and the presets card follows
function ticksChanged(text) {
  settlePluginNeeds(null); clearDownloads(); updateStage(null); $('push-progress').hidden = true;
  pushStatus('Selections changed. Press Review changes to see what will be sent.');
  update(); setControls();
  $('workshop').dispatchEvent(new Event('change', {bubbles: true}));
  status(text);
}
function setTicks(want) { for (const i of tickBoxes()) i.checked = want.has(inputKey(i)); }
function useBundles() {
  if (editingLocked() || !bundle.preview.length) return;
  bundle.undo = {ticks: tickMap(), applied: [...bundle.applied]};
  const ids = bundle.preview;
  setTicks(wantFor(ids));
  bundle.applied = [...ids]; bundle.preview = []; bundle.notes = null;
  ticksChanged(file ? 'Choices updated. Ready to build.' : '');
}
function undoBundles() {
  if (editingLocked() || !bundle.undo) return;
  const {ticks, applied} = bundle.undo;
  for (const i of tickBoxes()) if (ticks.has(inputKey(i))) i.checked = ticks.get(inputKey(i));
  bundle.applied = applied; bundle.undo = null;
  ticksChanged('Your earlier ticks are back.');
}
function flash(text) { bundle.flash = text; clearTimeout(bundle.flashTimer); bundle.flashTimer = setTimeout(() => { bundle.flash = ''; renderBundles(); }, 4000); renderBundles(); }
// own bundles in this browser; a failed write (another tab) blocks storage like a failed selection write
function storeOwn() {
  if (!bundle.ownReady) return true;
  try { B.saveOwn(release.catalog.base, bundle.own, BUNDLES_KEY); return true; }
  catch (e) { if (e.name === 'StateConflictError') storageBlocked = true; storageError = 'Could not save your bundles: ' + e.message; status(storageError, true); setControls(); return false; }
}
function currentBundle(name, id) {
  const cur = tickMap();
  return B.makeBundle({base: release.catalog.base, name, on: [...onSet(cur)], known: [...cur.keys()], savedIn: releaseVersion(), ...(id ? {id} : {})});
}
function download(name, text) {
  const a = document.createElement('a'), url = URL.createObjectURL(new Blob([text], {type: 'application/json'}));
  a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const saveFile = b => download(B.fileName(b.name, usbName), B.toFile(b));
// one dialog for save / rename / replace / delete (index.html #bundle-dialog, outside the workshop form)
function dialog(title, body, buttons) {
  const d = $('bundle-dialog'), f = $('bundle-dialog-form'), h = el('h4', '', title); h.id = 'bundle-dialog-title';
  const row = el('div', 'brow bdialog-row');
  for (const [text, fn, primary] of buttons) { const b = el('button', 'bbtn' + (primary ? ' primary' : ''), text); b.type = 'button'; b.onclick = () => fn(b); row.append(b); }
  f.replaceChildren(h, ...body, row);
  if (!d.open) d.showModal();
  return d;
}
const closeDialog = () => $('bundle-dialog').close();
function nameDialog(b) {                                          // b: rename that one; none: save the current ticks
  const n = tickBoxes().filter(i => i.checked).length;
  const input = el('input'); input.name = 'name'; input.maxLength = B.NAME_MAX; input.autocomplete = 'off'; input.required = true; input.value = b ? b.name : '';
  const lab = el('label', '', 'Name'); lab.append(input);
  const err = el('p', 'bwarn'); err.hidden = true;
  const go = () => {
    const name = B.cleanName(input.value);
    if (!name) { err.textContent = 'Give it a name first.'; err.hidden = false; input.focus(); return; }
    const clash = bundle.own.find(x => x.name.toLowerCase() === name.toLowerCase() && x.id !== b?.id);
    if (clash) dialog(`Replace ${clash.name}?`, [el('p', '', `You already have a bundle called ${clash.name}. ${b ? 'Renaming' : 'Saving'} replaces it${b ? '' : ' with your current ticks'}.`)],
      [['Cancel', closeDialog], ['Replace', () => finish(name, clash), true]]);
    else finish(name, null);
  };
  const finish = (name, clash) => {
    const before = bundle.own;
    if (b) bundle.own = bundle.own.filter(x => x !== clash).map(x => x.id === b.id ? {...x, name} : x);
    else {
      const made = currentBundle(name, clash?.id);
      bundle.own = clash ? bundle.own.map(x => x.id === clash.id ? made : x) : [...bundle.own, made];
      bundle.applied = [made.id]; bundle.undo = null; bundle.preview = bundle.preview.filter(id => id !== made.id);
    }
    if (clash) { bundle.applied = bundle.applied.filter(id => id !== clash.id || !b); bundle.preview = bundle.preview.filter(id => id !== clash.id || !b); }
    if (!storeOwn()) bundle.own = before;
    closeDialog(); rememberSelection(); renderBundles();
  };
  input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
  const body = [lab, err];
  if (!b) body.push(el('p', 'bmuted', `Saves your ${plural(n, 'current tick')} in this browser. Your own plugin files aren’t part of it.`));
  dialog(b ? `Rename ${b.name}` : 'Save as bundle', body, [['Cancel', closeDialog], ['Save', go, true]]);
  input.focus(); input.select();
}
function ownAction(act, id) {
  const b = bundle.own.find(x => x.id === id);
  bundle.menu = null;
  if (!b || editingLocked()) { renderBundles(); return; }
  if (act === 'rename') nameDialog(b);
  else if (act === 'file') saveFile(b);
  else if (act === 'update') {
    const before = bundle.own, made = currentBundle(b.name, b.id);
    bundle.own = bundle.own.map(x => x.id === id ? made : x);
    if (!storeOwn()) bundle.own = before;
    else { bundle.applied = [id]; bundle.undo = null; rememberSelection(); flash(`${b.name} updated.`); }
  } else if (act === 'delete') dialog(`Delete ${b.name}?`, [el('p', '', 'This can’t be undone. Save it as a file first if you might want it back.')],
    [['Save as file', () => saveFile(b)], ['Cancel', closeDialog], ['Delete', () => {
      const before = bundle.own;
      bundle.own = bundle.own.filter(x => x.id !== id);
      if (!storeOwn()) bundle.own = before;
      else { bundle.applied = bundle.applied.filter(x => x !== id); bundle.preview = bundle.preview.filter(x => x !== id); rememberSelection(); }
      closeDialog(); renderBundles();
    }, true]]);
  renderBundles();
}
$('bundles').addEventListener('click', e => {
  const t = e.target.closest('button');
  if (!t || t.disabled) return;
  if (t.id === 'bundles-fold') {
    bundle.folded = !bundle.folded;
    try { localStorage.setItem(BUNDLES_FOLD, bundle.folded ? '1' : '0'); } catch { /* remembered for this visit only */ }
    renderBundles(); return;
  }
  if (t.id === 'bundles-all') { bundle.open = !bundle.open; renderBundles(); return; }
  if (editingLocked()) return;
  if (t.id === 'bundle-save') { bundle.menu = null; nameDialog(null); return; }
  if (t.dataset.more) { bundle.menu = bundle.menu === t.dataset.more ? null : t.dataset.more; renderBundles(); return; }
  if (t.dataset.act) { ownAction(t.dataset.act, t.dataset.id); return; }
  const id = t.dataset.bundle || t.dataset.own;
  if (!id) return;
  bundle.menu = null;
  bundle.preview = bundle.preview.includes(id) ? bundle.preview.filter(x => x !== id) : [...bundle.preview, id];
  if (bundle.notes && !bundle.preview.includes(bundle.notes.id)) bundle.notes = null;
  renderBundles();
});
document.addEventListener('click', e => { if (bundle.menu && !e.target.closest('.sp-own')) { bundle.menu = null; renderBundles(); } });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && bundle.menu) { const id = bundle.menu; bundle.menu = null; renderBundles(); document.querySelector(`[data-more="${CSS.escape(id)}"]`)?.focus(); } });
$('bundle-file').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f || !bundlesOn() || editingLocked()) return;
  try {
    if (f.size > B.FILE_MAX) throw Error('The file is too big for a bundle (256 KB at most).');
    const {bundle: b, notes} = B.readFile(await f.text(), f.name, {base: release.catalog.base, version: releaseVersion(), catalog: release.catalog,
      offered: offeredPicks(), validateChoices, migrateRetired, settleNeeds});
    let name = b.name;
    for (let k = 2; bundle.own.some(x => x.name.toLowerCase() === name.toLowerCase()); k++) name = B.cleanName(b.name.slice(0, B.NAME_MAX - 3)) + ' ' + k;
    const made = {id: B.newId(), ...b, name}, before = bundle.own;
    bundle.own = [...bundle.own, made];
    if (!storeOwn()) { bundle.own = before; return; }
    bundle.preview = [made.id]; bundle.notes = {id: made.id, notes}; bundle.menu = null;
    renderBundles();
  } catch (error) { status('Could not load the bundle file: ' + error.message, true); }
});
// One tab per category; every card the same size: screen, name, a line, who made it. A tick where it can be left out.
// A card's credit line: byLink [name, url] links that name to the maker's site (Gin: SquareWave Studio), and every name
// with a support link in creators.js gets a cup, floated right on the first line of the card's description (design C, owner 2026-11-18). Longest names first, no overlaps.
const CUP = '<svg viewBox="0 0 16 16" width="17" height="17" aria-hidden="true"><path d="M2.5 6h8.5v3.5a3.5 3.5 0 0 1-3.5 3.5h-1.5a3.5 3.5 0 0 1-3.5-3.5z M11 7h1a1.75 1.75 0 0 1 0 3.5h-1 M5 2.5v1.5 M7.5 2v2" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>';
function creditNodes(it) {
  const text = it.by || '', marks = [];
  const free = (s, e) => !marks.some(m => s < m.end && e > m.start);
  if (it.byLink) { const s = text.indexOf(it.byLink[0]); if (s >= 0) marks.push({start: s, end: s + it.byLink[0].length, name: it.byLink[0], href: it.byLink[1]}); }
  for (const name of Object.keys(SUPPORT).sort((a, b) => b.length - a.length)) {
    const s = text.indexOf(name), links = SUPPORT[name]?.links || [];
    if (s < 0 || !links.length) continue;
    const m = marks.find(x => x.start === s && x.end === s + name.length);
    if (m) m.support = links[0]; else if (free(s, s + name.length)) marks.push({start: s, end: s + name.length, name, support: links[0]});
  }
  marks.sort((a, b) => a.start - b.start);
  const cupped = new Set();                                         // one cup per person ("pcppcp / op1r": op1r is pcppcp's)
  for (const m of marks) if (m.support) { const who = SUPPORT[m.name]?.alias || m.name; if (cupped.has(who)) m.support = null; else cupped.add(who); }
  const names = document.createElement('span'), cups = document.createElement('span'); let at = 0;
  names.className = 'cat-by-names'; cups.className = 'cat-cups';
  for (const m of marks) {
    names.append(text.slice(at, m.start));
    if (m.href) { const a = document.createElement('a'); a.href = m.href; a.target = '_blank'; a.rel = 'noopener'; a.textContent = m.name; names.append(a); }
    else names.append(m.name);
    if (m.support) {                                                // the cup sits apart, at the right end of the line (owner: design C)
      const c = document.createElement('a'); c.className = 'cat-cup'; c.href = m.support.url; c.target = '_blank'; c.rel = 'noopener';
      c.title = `Support ${m.name} (${m.support.label})`; c.setAttribute('aria-label', c.title); c.innerHTML = CUP; cups.append(c);
    }
    at = m.end;
  }
  names.append(text.slice(at));
  return cups.childNodes.length ? [names, cups] : [names];
}
// An oplug1.dev plugin's card (oplug1.json): its cover, name, line and credit, the "on oplug1" badge linking to its page
// (the full description is there; no manual section). The tick fetches the file (oplugTick); a failure shows in .cat-fail.
// the name the OP-1 itself shows (oplug1.json file.op1_name: .knl type_name, .opmod engine name); the page's title only when they
// match apart from case (UZ1 on the page, uz1 on the unit), and the page title stays as the tooltip when they differ
const oplugTitle = p => { const n = p.file?.op1_name; return n && n.toLowerCase() !== p.name.toLowerCase() ? n : p.name; };
// Card layout (owner 2026-12-01, variant A): the header is one line (box + name, ellipsis, the full name as the tooltip) so every image
// in a row starts at the same height. "New in 3.4" is a tag on the image's top-left; the "on oplug1" link stays in the header, right; the KB
// (or "Always in") leads the credit line. Call it once the card holds head, image and credit.
function arrangeCard(card) {
  const head = card.querySelector('.cat-head'), pic = card.querySelector(':scope > img'), by = card.querySelector('.cat-by'), name = head.querySelector('.cat-name');
  if (!name.title) name.title = name.textContent;
  const wrap = el('span', 'cat-pic'); pic.replaceWith(wrap); wrap.append(pic);
  const n = head.querySelector('.cat-new'); if (n) wrap.append(n);
  by.prepend(...['cat-kb', 'cat-in'].map(c => head.querySelector('.' + c)).filter(Boolean));
}
// The card's maker line has to fit one line with the KB (three columns, 1280 px). Who made it stays; the "kennel port by hundekraft" note is
// left off, and a few long lines are cut to the people (the manual has the full credits). Display only: categories.js and oplug1.json keep the full text.
const CREDIT_SHORT = {
  'hundekraft · workflow inspired by OP-1 Field': 'hundekraft',
  'hundekraft, after OberVave by zvenson': 'hundekraft, after zvenson',
  'SquareWave Studio · libpo32 by Eric Lewis · kits after CNTR RNDM': 'SquareWave Studio · Eric Lewis',
  'hundekraft · turntable art by Rackes · samples by Jeff Learman (jRhodes3d), Greg Sullivan (Wurlitzer EP200, Pianet T) and the Stevie Clavinet set': 'hundekraft · art by Rackes',
  'Volker Junginger (ESC_CODE), after +bubbler~ by Tom Erbe / SoundHack': 'ESC_CODE, after Tom Erbe',
  'Volker Junginger (ESC_CODE), after +delay~ by Tom Erbe / SoundHack': 'ESC_CODE, after Tom Erbe',
  'Volker Junginger (ESC_CODE), after +pitchdelay~ by Tom Erbe / SoundHack': 'ESC_CODE, after Tom Erbe',
  'Lewis-Clayton · after the Deluge reverb by Katherine Whitlock': 'Lewis-Clayton · after Whitlock',
  'hundekraft, after Mutable Instruments Beads by Émilie Gillet': 'hundekraft, after É. Gillet',
  'hundekraft DSP · Father concept/visual reference by xylograph': 'hundekraft · xylograph',
  'op1r, after Mutable Instruments Clouds by Émilie Gillet': 'op1r, after É. Gillet',
  'op1r, after Mutable Instruments Elements by Émilie Gillet · artwork by DAN76': 'op1r, after É. Gillet · DAN76',
  'lessavyfav (iambeardo on op-forums)': 'lessavyfav',
  'hundekraft · after Andromax_sussybaka': 'hundekraft · Andromax_sussybaka',
  'hundekraft, after Pulse Sync by ESC_CODE': 'hundekraft, after ESC_CODE',
  'op1r · after Mutable Instruments Grids by Émilie Gillet': 'op1r, after É. Gillet',
  'op1r, cards by Brian Eno and Peter Schmidt': 'op1r · Eno, Schmidt'
};
const shortCredit = by => { const t = by.replace(/ · (?:native )?kennel port by hundekraft$/, ''); return CREDIT_SHORT[t] ?? t; };
function oplugCard(p, isNew = false) {
  const card = document.createElement('label'); card.className = 'cat-card cat-oplug1';
  card.dataset.type = p.type; card.dataset.maker = p.by.toLowerCase(); card.dataset.makerName = p.by; card.dataset.source = p.source === 'github' ? 'github' : 'oplug1';
  card.dataset.search = `${p.name} ${p.line} ${p.by} ${hostName(p)}`.toLowerCase();
  const head = el('span', 'cat-head'), input = document.createElement('input');
  input.type = 'checkbox'; input.checked = p.default === true; input.dataset.oplug1 = plugKey(p); input.setAttribute('aria-label', `Include ${p.name} (fetched from ${hostName(p)})`);
  const gh = p.source === 'github', badge = el('a', 'cat-src', `on ${hostName(p)}`); badge.href = p.page; badge.target = '_blank'; badge.rel = 'noopener'; badge.title = `${p.name} on ${gh ? 'GitHub' : 'oplug1.dev'}`;
  const title = oplugTitle(p), nameEl = el('strong', 'cat-name', title);
  if (title !== p.name) nameEl.title = `${p.name} on ${gh ? 'GitHub' : 'oplug1.dev'}`;
  head.append(input, nameEl);
  if (isNew) head.append(el('span', 'cat-new cat-new-now', `New in ${p.since}`));
  head.append(badge, oplugMem(p));
  const pic = document.createElement('img'); pic.alt = `${title} on the OP–1 screen (from its ${gh ? 'GitHub' : 'oplug1'} page)`; pic.width = 400; pic.height = 200; pic.loading = 'lazy';
  if (p.cover) pic.src = p.cover; else pic.classList.add('cat-nopic');
  const line = el('span', 'cat-line', p.line), by = el('span', 'cat-by');
  const [names, cups] = creditNodes({by: shortCredit(p.by)}); by.replaceChildren(names);
  if (cups) line.prepend(cups);
  const fail = el('span', 'cat-fail'); fail.hidden = true; fail.setAttribute('role', 'status');
  card.append(head, pic, line, by, fail);
  arrangeCard(card);
  return card;
}
function oplugFail(key, text) {
  const box = document.querySelector(`#cat-panels input[data-oplug1="${CSS.escape(key)}"]`)?.closest('.cat-card')?.querySelector('.cat-fail');
  if (!box) return;
  box.hidden = !text; box.replaceChildren();
  if (!text) return;
  const a = el('a', '', `Open it on ${oplug.get(key).source === 'github' ? 'GitHub' : 'oplug1'} →`); a.href = oplug.get(key).page; a.target = '_blank'; a.rel = 'noopener';
  box.append(text + ' ', a);
}
// A ticked card: fetch, verify (sha256, checkOwnFile) and keep the file with Your plugins' files; it then goes into
// the build and the USB update like one added there. Unticked: removed as Your plugins' Remove does (a staged removal,
// shown and kept only once a connected OP-1 holds the file: showOwn).
const oplugKept = new Map();                                       // fetched files kept while a card is unticked (not counted anywhere)
async function oplugTick(input) {
  const key = input.dataset.oplug1, p = oplug.get(key), name = oplugName(p);
  if (!p) return true;
  if (editingLocked()) { input.checked = !input.checked; return true; }
  oplugFail(key, '');
  if (!input.checked) {
    const own = ownFiles.find(([path, d]) => pluginInfo(path, d).name === name);
    try { if (own) await removeOwn(name, own[0]); }
    catch (e) { input.checked = true; oplugFail(key, e.message); }
    update(); return true;
  }
  oplugBusy.add(key);
  const haveKept = !!(await keptPlugin(p, oplugKept, digestBytes));
  const fetching = haveKept ? null : document.querySelector(`#cat-panels input[data-oplug1="${CSS.escape(key)}"]`)?.closest('.cat-card')?.querySelector('.cat-fail');
  if (fetching) { fetching.hidden = false; fetching.textContent = `Fetching from ${hostName(p)}…`; }
  try {
    const r = await obtainPlugin(p, oplugKept, {fetch: url => fetch(url, {cache: 'no-cache', credentials: 'omit'}), digest: digestBytes, check: (n, d) => checkOwnFile(n, d, pluginMax())});
    oplugFail(key, '');
    if (!input.checked) return true;                               // unticked while it was fetching
    if (pendingUpdate()) throw Error('Verify the previous update or cancel its pending files before changing plugins.');
    const same = ownFiles.findIndex(([path, d]) => pluginInfo(path, d).name === r.info.name);
    if (same >= 0) ownFiles.splice(same, 1);
    ownFiles.push([r.path, r.bytes, p.file.name]);
    ownState.removals = ownState.removals.filter(x => x.name !== r.info.name);
    ownState.reviews = {}; ownState.verification = null;
    $('log').textContent += `${hostName(p)} ${key} (${p.file.name}): ${r.fromKept ? 'kept from the earlier fetch' : 'fetched from ' + new URL(r.url).host}, checked\n`;
    await rememberOwn();
    return true;
  } catch (e) { input.checked = false; oplugFail(key, e.message); return false; }
  finally { oplugBusy.delete(key); showOwn(); update(); }
}
// The cards' ticks follow Your plugins' files (a Remove or Undo there, a file added by hand after a failed fetch)
function syncOplug() {
  for (const input of document.querySelectorAll('#cat-panels input[data-oplug1]')) {
    const key = input.dataset.oplug1, p = oplug.get(key);
    if (!p || oplugBusy.has(key)) continue;
    input.checked = ownFiles.some(([path, d]) => pluginInfo(path, d).name === oplugName(p));
  }
}
// A plugin made of parts (PLATTER's instruments): their boxes are in the card but hidden, a button on it opens the popup
// with the choice, and ticking the card opens it too. At least one is always on: Use is off until one is ticked.
function addParts(card, name, parts, metaOf) {
  const box = el('span', 'cat-parts'), store = el('span'), open = el('button', 'cat-parts-open'); store.hidden = true; open.type = 'button';
  for (const p of parts) {
    const i = el('input'); i.type = 'checkbox'; i.checked = true; i.dataset.plugin = p.id; i.dataset.part = p.part_of; i.setAttribute('aria-label', p.name); store.append(i);
  }
  open.onclick = e => { e.preventDefault(); if (!editingLocked()) partsDialog(name, parts, metaOf, false); };
  box.append(store, open); card.querySelector('.cat-by').before(box);
}
function showParts() {
  for (const box of document.querySelectorAll('.cat-parts')) {
    const all = [...box.querySelectorAll('input')], on = all.filter(i => i.checked), part = i => release.catalog.op1r_plugins.find(f => f.id === i.dataset.plugin).part;
    const b = box.querySelector('button'); b.textContent = on.length === all.length ? `All ${all.length} instruments` : on.map(part).join(', ') || 'Choose instruments';
    b.setAttribute('aria-label', `Choose instruments${on.length ? ': ' + on.map(part).join(', ') : ''}`); b.disabled = editingLocked();
  }
}
function partsDialog(name, parts, metaOf, adding) {              // adding: the card was just ticked, so Cancel takes it out again
  const whole = parts[0].part_of, card = document.querySelector(`input[data-plugin="${whole}"]`), kb = id => metaOf.get('content/' + id + '.knl')?.arena || 0;
  const none = !parts.some(p => pluginTicked(p.id));             // no choice yet: start with all of them
  const rows = parts.map(p => {
    const lab = el('label', 'part-row'), i = el('input'); i.type = 'checkbox'; i.checked = none || pluginTicked(p.id); i.value = p.id;
    lab.append(i, el('span', '', p.part), el('span', 'part-kb', memText(kb(p.id)))); return lab;
  });
  const ticked = () => rows.map(l => l.firstChild).filter(i => i.checked).map(i => i.value), total = el('p', 'part-total'), before = card.checked;
  let done = false;                                                // once: a button, or Esc through the dialog's close event
  const cancel = () => { if (done) return; done = true; if (adding) { card.checked = false; ticksChanged(`${name} left out.`); } };
  const d = dialog(`Instruments in ${name}`, [el('p', 'bmuted', 'Leave out the ones you don\'t play to save plugin memory. You can change this later.'), ...rows, total], [
    ['Cancel', () => { closeDialog(); cancel(); }], [adding || !before ? `Add ${name}` : 'Use these', () => {
      const on = ticked(); if (done || !on.length) return;
      done = true; closeDialog();
      for (const p of parts) document.querySelector(`input[data-plugin="${p.id}"]`).checked = on.includes(p.id);
      card.checked = true; ticksChanged(`${name} updated.`);
    }, true]]);
  const show = () => {
    const on = ticked(); d.querySelector('.bbtn.primary').disabled = !on.length;
    total.textContent = on.length ? `${name} takes ${memText(kb(whole) + on.reduce((n, id) => n + kb(id), 0))} in all` : 'Pick at least one instrument.'; total.classList.toggle('bwarn', !on.length);
  };
  for (const l of rows) l.firstChild.onchange = show;
  d.addEventListener('close', cancel, {once: true});
  show();
}
$('workshop').addEventListener('change', e => {
  const id = e.target.dataset?.plugin, parts = id && !e.target.dataset.part && e.target.checked ? partsOf(id, release.catalog) : [];
  if (parts.length) partsDialog(release.catalog.op1r_plugins.find(f => f.id === id).name, parts, new Map((release.plugin_metadata?.plugins || []).map(p => [p.path, p])), true);
});
function renderCatalog() {
  const tabs = $('cat-tabs'), panels = $('cat-panels');
  // a choice the release offers; 'always' entries are built into this base's core, so they have no box
  const has = pick => { const [g, id] = pick.split(':'); return (g === 'plugin' ? release.catalog.op1r_plugins || [] : release.catalog[g] || []).some(f => f.id === id && !f.always); };
  // plugin memory per card: the arena of the files a pick ships (release plugin_metadata), in KB
  const metaOf = new Map((release.plugin_metadata?.plugins || []).map(p => [p.path, p]));
  const kbOf = pick => {
    const [g, id] = pick.split(':'), f = (g === 'plugin' ? release.catalog.op1r_plugins || [] : release.catalog[g] || []).find(x => x.id === id);
    return [f?.file, ...(f?.files || [])].filter(Boolean).map(n => [n, metaOf.get('content/' + n)]).filter(([, p]) => p?.arena || p?.foreignArena).map(([n, p]) => [n, p.arena || p.foreignArena, !!p.cold])
      .concat(partsOf(id, release.catalog).map(q => [q.file, metaOf.get('content/' + q.file)?.arena || 0, false, q.id]));
  };
  // a beta or rc counts as its release here: "3.4 beta 2" shows what is new in 3.4
  const version = String(release.release.product?.version || '').replace(/\s+(?:beta|rc)\b.*$/i, ''), badge = it => it.since && it.since === version ? `New in ${version}` : 'New!';
  CATEGORIES.forEach((cat, k) => {
    // a pick the release doesn't offer as a choice is built in on this base: always in, no box, named in one line
    const all = cat.items.filter(it => !it.held && (!it.kennel || kennel()) && (!it.requiresChoice || (it.pick && has(it.pick))) && (!it.oplug || oplug.has(it.oplug))).map(it => !kennel() && it.pick2x ? {...it, pick: it.pick2x} : it)
      .map(it => it.pick && !has(it.pick) ? {...it, pick: undefined} : it);
    if (!all.length) return;
    // the catalog's order (newest first, categories.js); always-in features get a card too, with no box (owner 2026-11-26)
    const items = all;
    const tab = document.createElement('button'); tab.type = 'button'; tab.role = 'tab'; tab.id = `tab-${cat.id}`;
    tab.tabIndex = tabs.children.length ? -1 : 0;
    tab.setAttribute('aria-controls', `panel-${cat.id}`); tab.setAttribute('aria-selected', String(!tabs.children.length));
    tab.innerHTML = `${cat.label} <small data-count></small>`;
    const panel = document.createElement('div'); panel.className = 'cat-grid'; panel.id = `panel-${cat.id}`; panel.role = 'tabpanel';
    panel.setAttribute('aria-labelledby', tab.id); panel.hidden = tabs.children.length > 0;
    // oplug1 cards new in this release: after the workshop's own new cards, any maker (owner 2026-12-01); the rest go last
    const isNewHere = p => p.since === version && !p.replaces;
    const appendNew = () => { for (const p of oplug.values()) if (p.category === cat.id && isNewHere(p)) panel.append(oplugCard(p, true)); };
    const lastHk = items.map((it, i) => it.isNew && it.since === version ? i : -1).reduce((m, i) => Math.max(m, i), -1);
    if (lastHk < 0) appendNew();
    for (const [k2, it] of items.entries()) {
      const card = document.createElement(it.pick || it.oplug ? 'label' : 'div'); card.className = 'cat-card' + (it.oplug ? ' cat-oplug1' : '');
      if (it.oplug) card.dataset.source = 'oplug1';
      card.dataset.type = it.type || ''; card.dataset.maker = String(it.maker).toLowerCase(); card.dataset.makerName = it.maker; card.dataset.search = `${it.name} ${it.line} ${it.maker}`.toLowerCase();
      const head = document.createElement('span'); head.className = 'cat-head';
      if (it.oplug) {                                                // a former bundled file, fetched from oplug1 when ticked (oplugTick)
        const p = oplug.get(it.oplug), input = document.createElement('input');
        input.type = 'checkbox'; input.checked = p.default === true; input.dataset.oplug1 = it.oplug; input.setAttribute('aria-label', `Include ${it.name} (fetched from oplug1)`);
        head.append(input);
      } else if (it.pick) {
        const [group, id] = it.pick.split(':'), input = document.createElement('input');
        input.type = 'checkbox'; input.checked = it.defaultOn !== false && !(group === 'plugin' && (release.catalog.op1r_plugins || []).some(f => f.id === id && f.default === false)); input.setAttribute('aria-label', `Include ${it.name}`);
        if (group === 'core') input.dataset.core = id; else if (group === 'plugin') input.dataset.plugin = id; else { input.dataset.group = group; input.value = id; }
        head.append(input);
      }
      const name = document.createElement('strong'); name.className = 'cat-name'; name.textContent = it.name; head.append(name);
      if (!it.pick && !it.oplug) { const tag = document.createElement('span'); tag.className = 'cat-in'; tag.textContent = 'Always in'; head.append(tag); }
      if (it.isNew) { const tag = document.createElement('span'); tag.className = 'cat-new' + (it.since === version ? ' cat-new-now' : ''); tag.textContent = badge(it); head.append(tag); }
      if (it.oplug) {
        const p = oplug.get(it.oplug), src = el('a', 'cat-src', 'on oplug1'); src.href = p.page; src.target = '_blank'; src.rel = 'noopener'; src.title = `${it.name} on oplug1.dev`;
        head.append(src, oplugMem(p));
      }
      const files = it.pick ? kbOf(it.pick) : []; if (files.length) { const tag = el('span', 'cat-kb'); tag.dataset.files = JSON.stringify(files); head.append(tag); }   // cardMemory() writes the number
      const pic = document.createElement('img'), nativePic = kennel() && it.kennelImg; pic.src = nativePic || it.img; pic.alt = (nativePic ? it.kennelImageAlt : it.imageAlt) || `${it.name} on the OP–1 screen`; pic.width = 400; pic.height = 200; pic.loading = 'lazy';
      const line = document.createElement('span'); line.className = 'cat-line'; line.textContent = it.line + ' ';
      const more = document.createElement('a'); more.href = `manual.html#${it.manual}`; more.textContent = 'manual →'; line.append(more);
      const by = document.createElement('span'); by.className = 'cat-by';
      const [names, cups] = creditNodes({...it, by: shortCredit(it.by || '')}); by.replaceChildren(names);
      if (cups) line.prepend(cups);                                  // the cups float right on the description's first line (owner)
      card.append(head, pic, line, by);
      arrangeCard(card);
      const parts = it.pick ? partsOf(it.pick.split(':')[1], release.catalog) : [];
      if (parts.length) addParts(card, it.name, parts, metaOf);
      if (it.oplug) { const fail = el('span', 'cat-fail'); fail.hidden = true; fail.setAttribute('role', 'status'); card.append(fail); }
      panel.append(card);
      if (k2 === lastHk) appendNew();
    }
    for (const p of oplug.values()) if (p.category === cat.id && !p.replaces && !isNewHere(p)) panel.append(oplugCard(p));   // (a former bundled file has its catalog card)
    tab.addEventListener('click', () => {
      filters.home = '';
      tabs.querySelectorAll('[role=tab]').forEach(t => { t.setAttribute('aria-selected', String(t === tab)); t.tabIndex = t === tab ? 0 : -1; });
      panels.querySelectorAll('[role=tabpanel]').forEach(p => { p.hidden = p !== panel; });
      showFilters(cat.id);
    });
    const empty = document.createElement('p'); empty.className = 'cat-empty'; empty.hidden = true; empty.textContent = 'Nothing here matches.'; panel.append(empty);
    tabs.append(tab); panels.append(panel);
  });
  buildFilters();
  if (kennel() && pushEnabled()) {
    const tab = document.createElement('button'); tab.type = 'button'; tab.role = 'tab'; tab.id = 'tab-your-plugins';
    tab.tabIndex = -1; tab.setAttribute('aria-controls', 'panel-your-plugins'); tab.setAttribute('aria-selected', 'false');
    tab.innerHTML = 'Your plugins <small data-count>0</small>';
    const panel = document.createElement('div'); panel.id = 'panel-your-plugins'; panel.role = 'tabpanel'; panel.hidden = true;
    panel.setAttribute('aria-labelledby', tab.id); panel.append($('own'));
    tab.onclick = () => {
      for (const t of tabs.querySelectorAll('[role=tab]')) { t.setAttribute('aria-selected', String(t === tab)); t.tabIndex = t === tab ? 0 : -1; }
      for (const p of panels.querySelectorAll('[role=tabpanel]')) p.hidden = p !== panel;
      showFilters(null);
    };
    tabs.append(tab); panels.append(panel);
  }
  tabs.addEventListener('keydown', e => {
    const list = [...tabs.querySelectorAll('[role=tab]')], i = list.indexOf(e.target);
    if (i < 0 || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? list.length - 1 : (i + (e.key === 'ArrowRight' ? 1 : -1) + list.length) % list.length;
    list[next].click(); list[next].focus();
  });
  // 2.x bases: Maiko's tools are one image, so their ticks move together
  if (!kennel()) panels.addEventListener('change', e => {
    if (e.target.dataset.group === 'utilities') panels.querySelectorAll('input[data-group=utilities]').forEach(i => { i.checked = e.target.checked; });
  });
  $('catalog-base').textContent = kennel() ? '' : `BUILT ON ${baseLabel().toUpperCase()}`;
}
// Filters: UI state for this visit only (never saved). Search and maker cover every tab; the type is kept per tab.
const filters = {q: '', maker: '', source: '', types: {}, home: ''};   // home: the tab the person was on when a search opened another
const activeCategory = () => document.querySelector('#cat-tabs [role=tab][aria-selected=true]')?.id.replace(/^tab-/, '') || '';
function buildFilters() {
  const bar = $('cat-filter');
  bar.innerHTML = `<div class="cf-row"><label class="cf-search"><span class="cf-icon" aria-hidden="true"></span><input type="search" id="cf-q" placeholder="Search name, sound or maker" aria-label="Search name, sound or maker" autocomplete="off" spellcheck="false"></label>
<div class="cf-group" id="cf-type-group" role="group" aria-label="Type"><span class="cf-label">Type</span><span class="cf-pills" id="cf-types"></span></div>
<div class="cf-group" role="group" aria-label="Maker"><span class="cf-label">Maker</span><span class="cf-pills" id="cf-makers"></span></div></div>
<div class="cf-row cf-foot"><span id="cf-count" role="status" aria-live="polite"></span><button type="button" id="cf-clear" class="cf-clear">Clear filters</button></div>`;
  const pill = (label, value, attr) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'cf-pill'; b.textContent = label; b.dataset[attr] = value; return b; };
  $('cf-makers').append(pill('All makers', '', 'maker'), ...MAKER_PILLS.map(([v, l]) => pill(l, v, 'maker')));
  const named = new Set(MAKER_PILLS.map(([v]) => v)), more = new Map();
  for (const card of document.querySelectorAll('#cat-panels .cat-card')) if (!named.has(card.dataset.maker)) { const m = more.get(card.dataset.maker) || {name: card.dataset.makerName, n: 0}; m.n++; more.set(card.dataset.maker, m); }
  const wrap = document.createElement('span'); wrap.className = 'cf-more'; wrap.id = 'cf-more';
  const toggle = document.createElement('button'); toggle.type = 'button'; toggle.className = 'cf-pill'; toggle.id = 'cf-more-btn'; toggle.setAttribute('aria-haspopup', 'true'); toggle.setAttribute('aria-expanded', 'false');
  const list = document.createElement('div'); list.className = 'cf-menu'; list.id = 'cf-menu'; list.hidden = true;
  for (const [key, m] of [...more].sort((x, y) => y[1].n - x[1].n || x[1].name.localeCompare(y[1].name))) {
    const b = document.createElement('button'); b.type = 'button'; b.dataset.maker = key; b.dataset.name = m.name; b.innerHTML = '<span></span><small></small>'; b.firstChild.textContent = m.name; b.lastChild.textContent = m.n; list.append(b);
  }
  wrap.append(toggle, list); $('cf-makers').append(wrap);
  if (document.querySelector('#cat-panels .cat-card[data-source=oplug1]')) {   // the source: plugins fetched from oplug1.dev
    const src = pill('oplug1', 'oplug1', 'source'); src.title = 'Plugins listed on oplug1.dev, fetched from there when you tick them'; $('cf-makers').append(src);
  }
  if (document.querySelector('#cat-panels .cat-card[data-source=github]')) { const src = pill('GitHub', 'github', 'source'); src.title = 'Plugins hosted on GitHub, fetched from there when you tick them'; $('cf-makers').append(src); }
  const closeMenu = () => { list.hidden = true; toggle.setAttribute('aria-expanded', 'false'); };
  toggle.addEventListener('click', e => { e.stopPropagation(); list.hidden = !list.hidden; toggle.setAttribute('aria-expanded', String(!list.hidden)); });
  document.addEventListener('click', e => { if (!wrap.contains(e.target)) closeMenu(); });
  wrap.addEventListener('keydown', e => { if (e.key === 'Escape') { closeMenu(); toggle.focus(); } });
  list.addEventListener('click', closeMenu);
  $('cf-q').addEventListener('input', e => { search(e.target.value.trim().toLowerCase()); });
  $('cf-q').addEventListener('keydown', e => { if (e.key === 'Enter') e.preventDefault(); if (e.key === 'Escape' && e.target.value) { e.target.value = ''; search(''); } });
  bar.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.id === 'cf-clear') { filters.maker = ''; filters.source = ''; filters.types = {}; $('cf-q').value = ''; search(''); returnFocus($('cf-q')); return; }
    else if (b.dataset.source !== undefined) filters.source = filters.source === b.dataset.source ? '' : b.dataset.source;
    else if (b.dataset.maker !== undefined) filters.maker = b.dataset.maker;
    else if (b.dataset.type !== undefined) { filters.types[activeCategory()] = b.dataset.type; applyFilters(); return; }
    search(filters.q);
  });
  showFilters(activeCategory());
}
function showFilters(id) {                                        // the band belongs to the category tabs, not to Your plugins
  $('cat-filter').hidden = !id;
  const types = TYPES[id] || [], group = $('cf-type-group');
  group.hidden = !types.length;
  const pill = (label, value) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'cf-pill'; b.textContent = label; b.dataset.type = value; return b; };
  $('cf-types').replaceChildren(...(types.length ? [pill('All', ''), ...types.map(t => pill(t, t))] : []));
  applyFilters();
}
// The open tab shows its matches; without any, the first tab that has some opens. An empty search goes back to where it began.
function search(q) {
  const from = filters.home || activeCategory(), hits = id => +($(`panel-${id}`)?.dataset.shown || 0);
  filters.q = q; applyFilters();
  const to = !q || hits(from) ? from : CATEGORIES.map(c => c.id).find(hits) || from;
  if (to !== activeCategory()) $(`tab-${to}`)?.click();              // (its click forgets home; set again below)
  filters.home = to === from ? '' : from;
}
function applyFilters() {
  const id = activeCategory(), {q, maker, source} = filters;
  for (const panel of document.querySelectorAll('#cat-panels .cat-grid')) {
    const type = filters.types[panel.id.replace(/^panel-/, '')] || '';
    let shown = 0;
    for (const card of panel.querySelectorAll('.cat-card')) {
      const ok = (!q || card.dataset.search.includes(q)) && (!maker || card.dataset.maker === maker) && (!source || card.dataset.source === source) && (!type || card.dataset.type === type);
      card.hidden = !ok; if (ok) shown++;
    }
    const empty = panel.querySelector('.cat-empty'); empty.hidden = shown > 0; empty.textContent = q ? 'No matches in this tab.' : 'Nothing here matches.';
    panel.dataset.shown = shown;
  }
  const panel = $(`panel-${id}`), type = filters.types[id] || '';
  for (const b of document.querySelectorAll('#cf-types .cf-pill')) b.setAttribute('aria-pressed', String(b.dataset.type === type));
  for (const b of document.querySelectorAll('#cf-makers > .cf-pill')) b.setAttribute('aria-pressed', String(b.dataset.source !== undefined ? b.dataset.source === source : b.dataset.maker === maker));
  const picked = document.querySelector(`#cf-menu button[data-maker="${CSS.escape(maker)}"]`), mb = $('cf-more-btn');
  mb.textContent = picked ? `${picked.dataset.name} ▾` : 'More ▾'; mb.setAttribute('aria-pressed', String(!!picked));
  for (const b of document.querySelectorAll('#cf-menu button')) b.setAttribute('aria-pressed', String(b === picked));
  const total = panel?.querySelectorAll('.cat-card').length;
  if (panel) $('cf-count').textContent = +panel.dataset.shown < total ? `${panel.dataset.shown} of ${total} shown` : '';
  $('cf-clear').closest('.cf-foot').hidden = !(q || maker || source || Object.values(filters.types).some(Boolean));
  countTabs();
}
function categoryCounts(panel) {
  const boxes = [...panel.querySelectorAll('.cat-card input[type=checkbox]:not([data-part])')];   // always-in cards have no box: not counted
  return {total: boxes.length, selected: boxes.filter(box => box.checked).length};
}
function countTabs() {                                            // ticked / all on each tab
  for (const tab of document.querySelectorAll('#cat-tabs [role=tab]')) {
    if (tab.id === 'tab-your-plugins') { tab.querySelector('[data-count]').textContent = $('own-list').querySelectorAll('li:not([data-card])').length; continue; }
    const panel = $(tab.getAttribute('aria-controls')), count = categoryCounts(panel);
    tab.querySelector('[data-count]').textContent = filters.q ? `${panel.dataset.shown ?? count.total} found` : `${count.selected}/${count.total}`;
  }
}
try {
  const response = await fetch('release.json', {cache:'no-cache'});
  if (!response.ok) throw Error('The patch release is unavailable. Run the release builder, then serve its output directory.');
  release = await response.json();
  document.querySelectorAll('[data-release-label]').forEach(el => el.textContent = release.release.product?.label || 'Firmware workshop');
  document.title = `BETA · ${release.release.product?.label || 'OP–1'} / Firmware workshop`;
  if (kennel()) try {                                              // oplug1.dev plugins: the page works without them
    const r = await fetch('oplug1.json', {cache: 'no-cache'});
    if (r.ok) oplug = new Map(cardPlugins(await r.json(), CATEGORIES.map(c => c.id)).map(p => [plugKey(p), p]));
  } catch { oplug = new Map(); }
  busy = true; renderCatalog();
  document.querySelectorAll('#catalog input[type=checkbox], #own-files, #own-send, #own-check').forEach(el => el.disabled = true);
  $('device-card').hidden = !pushEnabled() || !release.catalog.base.startsWith('kennel');
  $('own').hidden = $('device-card').hidden;   // the plugin loader is kennel's
  // Path A and the USB hints only where this release can update over USB; path B is always there
  for (const id of ['path-usb', 'paths-unsure', 'usb-next']) $(id).hidden = $('device-card').hidden;
  let restored = false, retiredNotice = '', retiredMigrated = false;
  if (bundlesOn()) {                                              // your bundles first: a saved Use may name one
    try { bundle.own = B.loadOwn(release.catalog.base, BUNDLES_KEY); bundle.ownReady = true; }
    catch (e) { bundle.own = []; if (!/storage|denied|security/i.test(e.message + e.name)) status('Could not restore your bundles; existing data was preserved: ' + e.message, true); }
  }
  try {
    let saved = loadSelection(release.catalog.base);
    if (!saved) {
      // Migrate the former manual-only snapshot once, before the initial update overwrites it.
      const legacy = JSON.parse(localStorage.getItem('beta:hundekraft-build') || 'null');
      if (legacy?.base === release.catalog.base && ['synths', 'effects', 'utilities', 'plugins', 'hidden'].every(g => Array.isArray(legacy[g]))) {
        saved = {cap: 1024, inputs: {}};
        for (const i of document.querySelectorAll('#catalog input[type=checkbox]')) {
          if (i.dataset.core) { saved.inputs[inputKey(i)] = false; } else if (i.dataset.plugin) {
            if (legacy.plugins.includes(i.dataset.plugin)) saved.inputs[inputKey(i)] = true;
            else if (legacy.hidden.includes(i.dataset.plugin)) saved.inputs[inputKey(i)] = false;
          } else saved.inputs[inputKey(i)] = legacy[i.dataset.group].includes(i.value);
        }
      }
    }
    if (saved) {
      const migrated = migrateRetired(saved.inputs, release.catalog);   // ticks of a retired port move to its replacement
      if (migrated.moved.length) retiredNotice = 'Your saved picks had retired plugins, so their replacements are ticked: ' + migrated.moved.map(([a, b]) => a === b ? b : `${b} (was ${a})`).join(', ') + '. ';
      if (Object.keys(migrated.inputs).length !== Object.keys(saved.inputs).length || migrated.moved.length || migrated.oplug.length) retiredMigrated = true;
      saved = {...saved, inputs: migrated.inputs};
      for (const i of document.querySelectorAll('#catalog input[type=checkbox]')) {
        const key = inputKey(i);
        if (Object.hasOwn(saved.inputs, key)) i.checked = saved.inputs[key] === true;

      }
      // a saved Use (bundles): picks the saved ticks don't know (new in this release) follow the bundle, off unless it
      // lists them (decisions 5 and 11); without a bundle they keep their defaults (ticked)
      if (bundlesOn() && saved.bundles) {
        bundle.applied = saved.bundles.filter(id => builtins().some(b => b.id === id) || bundle.own.some(b => b.id === id));
        const want = bundle.applied.length ? wantFor(bundle.applied) : null;
        if (want) for (const i of tickBoxes()) if (!Object.hasOwn(saved.inputs, inputKey(i))) i.checked = want.has(inputKey(i));
      }
      settlePluginNeeds(null);                                       // a saved FLUX without HITS gets HITS back
      restored = true;
    }
    selectionStorageReady = true;
  } catch (e) { storageError = 'Could not restore selections; existing data was preserved: ' + e.message; }
  try {
    ownState = await loadPlugins(release.catalog.base);
    if (ownState.schema !== 1 || !Array.isArray(ownState.files) || !Array.isArray(ownState.removals) || !ownState.reviews || Array.isArray(ownState.reviews) || typeof ownState.reviews !== 'object' || !ownState.toggles || Array.isArray(ownState.toggles) || typeof ownState.toggles !== 'object') throw Error('Unsupported own-plugin storage format');
    const v = ownState.verification;
    const filePath = p => pluginPath(p) || opusPath(p);            // a plugin file, or an Opus plugin file (opus/)
    if (v && (!Array.isArray(v.files) || !v.files.every(f => filePath(f.path) && Number.isInteger(f.crc) && typeof f.on === 'boolean') ||
      !Array.isArray(v.deletes) || !v.deletes.every(filePath) || !Array.isArray(v.removals) || !v.removals.every(n => typeof n === 'string') ||
      !Array.isArray(v.off) || !v.off.every(n => typeof n === 'string') ||
      v.before && (!Array.isArray(v.before) || !v.before.every(b => filePath(b.path) && (b.crc === null || Number.isInteger(b.crc)))) ||
      v.builtins && (!Array.isArray(v.builtins) || !v.builtins.every(e => typeof e.name === 'string' && typeof e.on === 'boolean')))) throw Error('Invalid saved device confirmation; existing data was preserved');
    if (v && (v.phase != null && !['sending', 'installing'].includes(v.phase) || v.notBefore != null && (!Number.isFinite(v.notBefore) || v.notBefore < 0))) throw Error('Invalid pending update phase');
    installingUntil = v?.notBefore || 0;
    const restoreFile = ([p, raw, name]) => {
      const bytes = new Uint8Array(raw), checked = checkOwnFile(name, bytes, pluginMax());
      if (checked.path !== p) throw Error('Saved plugin identity changed: ' + name);
      return [p, bytes, name];
    };
    ownFiles = ownState.files.map(restoreFile);
    for (const r of ownState.removals) {
      if (!/^[a-z0-9_-]{1,15}$/.test(r.name) && !(r.name === '' && /^plugins\/[a-z0-9_-]{1,15}\.(knl|op1p)$/.test(r.path || '')) &&
          !(opusPath(r.name) && r.path === r.name)) throw Error('Invalid saved removal identity');
      if (r.file) r.file = restoreFile(r.file);
    }
    pluginStorageReady = true;
  } catch (e) { ownState = newPluginState(); ownFiles = []; storageError = 'Could not restore own plugins: ' + e.message; }
  // saved oplug1 ticks whose file isn't in Your plugins' files (storage cleared or unavailable): fetched again
  const refetch = [...document.querySelectorAll('#cat-panels input[data-oplug1]:checked')].filter(i => !ownFiles.some(([p, d]) => pluginInfo(p, d).name === oplugName(oplug.get(i.dataset.oplug1))));
  for (const i of refetch) oplugBusy.add(i.dataset.oplug1);
  selectionsReady = true; busy = false; showOwn();
  if (retiredMigrated) rememberSelection();                       // saved without the retired keys: the notice shows once
  const fetched = refetch.map(i => { oplugBusy.delete(i.dataset.oplug1); return oplugTick(i).then(ok => [i, ok]); });
  update(); setControls();
  if (storageError) ownStatus(storageError, true);
  $('path-connect').disabled = $('device-card').hidden;
  status(retiredNotice.trim());
  // ticked oplug1 files are fetched at start (a saved tick, or a default one such as dimension): when that fails the tick
  // goes off, the build leaves the file out, and this says so
  Promise.all(fetched).then(done => {
    const bad = done.filter(([, ok]) => !ok).map(([i]) => oplug.get(i.dataset.oplug1)), failed = bad.map(p => p.name), hosts = [...new Set(bad.map(hostName))].join(' and ');
    if (failed.length) status(`Couldn’t fetch ${failed.length > 1 ? failed.slice(0, -1).join(', ') + ' and ' + failed.at(-1) : failed[0]} from ${hosts}, so a build now leaves ${failed.length > 1 ? 'them' : 'it'} out. Tick ${failed.length > 1 ? 'them' : 'it'} again when you are online.`, true);
  });
} catch (error) { release = null; $('download-option').open = true; status(error.message, true); }
