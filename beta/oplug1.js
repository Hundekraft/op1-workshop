// oplug1.dev plugins on the workshop's cards (oplug1.json, written by tools/firmware/oplug1.py). The workshop doesn't host
// their files: ticking a card fetches the file from oplug1 (the catalogue's download_url as given, a plain GET: oplug1
// counts the download, sends CORS and may redirect to GitHub), checks it against the snapshot's size and sha256 and
// the page's own file check, and app.js then keeps it with Your plugins' files (ownFiles: the build, the USB update
// and the plugin-memory meter).
// No imports: app.js passes fetch, the digest and checkOwnFile in, so the tests run it in node.
// Copyright (C) 2026 Hundekraft. GPL-3.0-or-later.

export const FAIL_TEXT = {
  fetch: 'Couldn’t fetch this file. Check your connection, or get it from its oplug1 page and add it under Your plugins.',
  changed: 'This file has changed on oplug1 since this release. Get the new one there and add it under Your plugins.',
  refused: 'The file from oplug1 didn’t pass the check',
};
// Where a card's file comes from: oplug1.dev, or GitHub for an entry with source "github" (tools/firmware/oplug1.py GITHUB)
export const hostName = p => p?.source === 'github' ? 'GitHub' : 'oplug1';
export const failText = (kind, host = 'oplug1') => host === 'oplug1' ? FAIL_TEXT[kind]
  : FAIL_TEXT[kind].replace('its oplug1 page', `${host}`).replace(/oplug1/g, host);
export class OplugError extends Error {
  constructor(kind, detail = '', host = 'oplug1') { super(kind === 'refused' ? `${failText('refused', host)}: ${detail}` : failText(kind, host)); this.kind = kind; }
}

export const plugKey = p => `${p.owner}/${p.slug}`;
// The snapshot's entries that go on cards: schema 1 and a file with a sha256, from two lists. "plugins": the plugins of the
// card list (a known category, not "replaces", not active false) get an extra card after their category's catalog cards.
// "replaces": the former bundled files (catalog entry reserved, "oplug1" owner/slug): only those with active true, and
// they have no card of their own: the catalog card in categories.js (`oplug: 'owner/slug'`) is their box. An entry may
// carry default: true (ticked until someone unticks it, as the bundled file was).
export function cardPlugins(doc, categories) {
  if (doc?.schema !== 1 || !Array.isArray(doc.plugins)) return [];
  const ok = p => /^[0-9a-f]{64}$/.test(p.file?.sha256 || '') && p.file?.d_url;
  return [...doc.plugins.filter(p => p.active !== false && !p.replaces && categories.includes(p.category) && ok(p)),
    ...(Array.isArray(doc.replaces) ? doc.replaces : []).filter(p => p.active === true && p.replaces && ok(p))];
}

// -> {path, bytes, info, url}: the file at d_url when its bytes match the snapshot. A file that can't be read (offline,
// an HTTP error) gives "fetch", one whose size or sha256 differs "changed" (the author replaced it since this
// release). A matching file that checkOwnFile refuses stops with "refused".
// opts: fetch (url -> Response), digest (Uint8Array -> hex sha256), check (fileName, bytes -> {path, info}; throws)
export async function fetchPlugin(p, {fetch, digest, check}) {
  const url = p.file.d_url, host = hostName(p);
  let bytes;
  try {
    const r = await fetch(url);
    if (!r.ok) throw new OplugError('fetch', '', host);
    bytes = new Uint8Array(await r.arrayBuffer());
  } catch { throw new OplugError('fetch', '', host); }
  if (bytes.length !== p.file.size || await digest(bytes) !== p.file.sha256) throw new OplugError('changed', '', host);
  let checked;
  try { checked = check(p.file.name, bytes); }
  catch (e) { throw new OplugError('refused', String(e.message || e).replace(/^[^:]*:\s*/, ''), host); }
  return {path: checked.path, info: checked.info, bytes, url};
}

// Fetched files stay in this tab's memory (kept: key -> the fetchPlugin result) after a card is unticked, so ticking it
// again needs no download. They are not in ownFiles, so neither the memory bar nor Your plugins count them. A kept copy
// is used only while its size and sha256 still equal the snapshot's.
export async function keptPlugin(p, kept, digest) {
  const k = kept.get(plugKey(p));
  if (!k) return null;
  if (k.bytes.length === p.file.size && await digest(k.bytes) === p.file.sha256) return k;
  kept.delete(plugKey(p)); return null;
}
// -> {...fetchPlugin result, fromKept}: the kept copy when it still matches, else a fetch (which is then kept)
export async function obtainPlugin(p, kept, deps) {
  const k = await keptPlugin(p, kept, deps.digest);
  if (k) return {...k, fromKept: true};
  const r = await fetchPlugin(p, deps);
  kept.set(plugKey(p), r);
  return {...r, fromKept: false};
}
