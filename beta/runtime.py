"""Firmware patch application shared by CPython CLI and browser Pyodide worker.

No compiler, device key, or subprocess is needed here. Release manifests contain
checked byte edits and our added code/screens, never a firmware. Hiding op1r's own
plugins (config "hidden") edits the factory database at patch time and is the only
step that needs sqlite3 (in the standard library, also in Pyodide v314).
"""
import binascii
import copy
import hashlib
import io
import json
import lzma
import struct
import tarfile

LZMA_FILTERS = [{'id': lzma.FILTER_LZMA1, 'preset': 9, 'lc': 3, 'lp': 1,
                 'pb': 2, 'dict_size': 2 ** 23}]
MAX_PACKAGE = 15_000_000
PRODUCT = {"name": "hundekraft", "version": "2.8", "label": "hundekraft 2.8", "slug": "hundekraft-2.8"}


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def normalize(config, catalog):
    fields = {'schema', 'base', 'synths', 'effects', 'preset_cap'}
    if not isinstance(config, dict) or not fields <= set(config) <= fields | {'utilities', 'hidden', 'lander'}:
        raise ValueError('Configuration must contain exactly: ' + ', '.join(sorted(fields)))
    if type(config['schema']) is not int or config['schema'] != 1 or config['base'] != catalog['base']:
        raise ValueError('Unsupported configuration schema or base bundle')
    out = {'schema': 1, 'base': catalog['base']}
    if 'lander' in config and type(config['lander']) is not bool:
        raise ValueError('Unsupported Lander option')
    # 'lander' (bit 64) was a core option until 2026-11-15; a saved choice that has it is accepted and ignored, so it
    # builds the same firmware and gets the same ID as without it.

    for group in ('synths', 'effects', 'utilities'):
        values = config.get(group, [])
        valid = [f['id'] for f in catalog[group]]
        if (not isinstance(values, list) or any(not isinstance(v, str) for v in values)
                or len(set(values)) != len(values) or any(v not in valid for v in values)):
            raise ValueError(f'Unknown or duplicate {group}: ' + ', '.join(_bad(values, valid)))
        if group != 'utilities' or values:
            out[group] = [v for v in valid if v in values]
    cap = config['preset_cap']
    if type(cap) is not int or cap not in catalog['preset_caps']:
        raise ValueError('Preset capacity must be ' + ' or '.join(map(str, catalog['preset_caps'])))
    out['preset_cap'] = cap
    # op1r's own synths/FX to leave out of the picker lists; kept only when non-empty, so IDs and variants of
    # configurations without it stay as they were.
    hidden = config.get('hidden', [])
    valid = [f['id'] for f in catalog.get('op1r_plugins', [])]
    # A retired plugin left out in a saved choice (3.3: the ports KASTLE, DX, HIM, DIMENSION, MATRIX, KHORUS) leaves out
    # the bundled file that replaced it (its reserved entry's replaced_by), so the user's choice carries over.
    # One retired with nothing replacing it (KASTLE since 3.4: "retired": true, no replaced_by) just drops out.
    gone = {f['id']: f.get('replaced_by') for f in catalog.get('op1r_plugins', []) if f.get('reserved') and (f.get('replaced_by') or f.get('retired'))}
    def follow(v):                    # a port retired for a bundled file that itself moved to oplug1 (3.4): follow the chain
        for _ in range(4):
            if not (isinstance(v, str) and gone.get(v)):
                break
            v = gone[v]
        return v
    if isinstance(hidden, list) and any(v in gone for v in hidden if isinstance(v, str)):
        hidden = list(dict.fromkeys(follow(v) for v in hidden if not (isinstance(v, str) and gone.get(follow(v), 0) is None)))
    if (not isinstance(hidden, list) or any(not isinstance(v, str) for v in hidden)
            or len(set(hidden)) != len(hidden) or any(v not in valid for v in hidden)):
        raise ValueError('Unknown or duplicate hidden plugins: ' + ', '.join(_bad(hidden, valid)))
    # PLATTER's instruments are files of their own (catalog "part_of"): left out with it, and at least one stays with it
    if isinstance(hidden, list):
        hidden = with_parts(hidden, catalog)
    if hidden:
        out['hidden'] = [v for v in valid if v in hidden]
    entries = {f['id']: f for g in ('synths', 'effects', 'utilities', 'op1r_plugins') for f in catalog.get(g, [])}
    if any(entries[v].get('always') for v in hidden):
        raise ValueError('Core plugins cannot be left out')
    if any(entries[v].get('reserved') for v in hidden):
        raise ValueError('Removed plugins: ' + ', '.join(v for v in hidden if entries[v].get('reserved')))
    on = {i for g in ('synths', 'effects', 'utilities') for i in out.get(g, [])} | \
        {v for v in valid if v not in hidden and not entries[v].get('reserved')}
    for i in on:
        if not set(entries.get(i, {}).get('needs', [])) <= on:
            raise ValueError(i + ' needs ' + ', '.join(entries[i]['needs']))
    return out


def with_parts(hidden, catalog):
    """A hidden list with the parts (catalog "part_of") of every hidden plugin in it. A plugin that is in needs one part."""
    out, parts = list(hidden), {}
    for f in catalog.get('op1r_plugins', []):
        if f.get('part_of'):
            parts.setdefault(f['part_of'], []).append(f['id'])
    for whole, ids in parts.items():
        if whole in out:
            out += [i for i in ids if i not in out]
        elif all(i in out for i in ids):
            raise ValueError(f'{whole} needs at least one of ' + ', '.join(ids))
    return out


def path_ok(p):
    """A path the SysEx update may send, delete or match: web/firmware/op1push.js pathOk and devupd's du_path_ok."""
    import re
    if re.fullmatch(r'content/audio/factory_drum/[A-Za-z0-9_-]{1,39}(?: [A-Za-z0-9_-]{1,39})*\.raw', p or '') and len(p) <= 70 \
            and not re.search(r'te-boot|te_boot|teboot', p, re.I):
        return True            # TE's factory kits, two with a space in the name (kennel du_kit_path, HELLO byte 5 bit 16)
    if not p or len(p) >= 96 or not re.fullmatch(r'[A-Za-z0-9_./-]+', p) or p.startswith('/') or p.endswith('/'):
        return False
    if re.search(r'te-boot|te_boot|teboot', p, re.I) or '..' in p or '//' in p:
        return False
    return (p == 'OP1_vdk.ldr' or p.startswith('content/') or re.fullmatch(r'plugins/[^/.][^/]*\.(knl|op1p)', p) is not None
            or re.fullmatch(r'opus/[a-z0-9_-]{1,33}\.opmod', p) is not None)   # the plugin bridge (kn_foreign_path_ok)


def _bad(values, valid):
    """the entries of a configuration list that normalize refuses (unknown ids, repeats), for the message"""
    if not isinstance(values, list):
        return [repr(values)]
    seen, out = set(), []
    for v in values:
        if not isinstance(v, str) or v not in valid or v in seen:
            out.append(repr(v))
        if isinstance(v, str):
            seen.add(v)
    return out


def without_hidden(config):
    """The prebuilt variant a configuration is patched from (hiding is applied on top of it)."""
    return {k: v for k, v in config.items() if k != 'hidden'}


def file_choices(catalog):
    """{id: (group, file)} for the choices that are plugin files in content/ on this base (kennel bases; the catalog
    entries carry 'file'), {} on 2.x bases. synths / effects / utilities are in when listed, op1r_plugins (which on
    kennel bases holds every other file choice) are in unless listed in 'hidden'."""
    out = {}
    for group in ('synths', 'effects', 'utilities', 'op1r_plugins'):
        for f in (catalog or {}).get(group, []):
            names = entry_files(f)
            if names:
                out[f['id']] = (group, names[0])
    return out


def saved_name(f):
    """The type name saved sounds and the factory DB use for a catalog entry: 'saved' on kennel bases, whose ids
    follow kennel's naming rule (in_a_room -> "in a room"); on 2.x the id is the saved name."""
    return f.get('saved', f['id'])


def entry_files(f):
    """The plugin files of one catalog choice: 'file', plus 'files' when one choice ships several (a group)."""
    return ([f['file']] if f.get('file') else []) + [n for n in f.get('files', []) if n != f.get('file')]


def files(config, catalog):
    """The plugin file names (content/<name>) a normalized configuration ships. 'always' choices always ship."""
    hidden = config.get('hidden', [])
    out = set()
    for group in ('synths', 'effects', 'utilities', 'op1r_plugins'):
        for f in (catalog or {}).get(group, []):
            on = f.get('always') or (f['id'] not in hidden if group == 'op1r_plugins' else f['id'] in config.get(group, []))
            if on:
                out.update(entry_files(f))
    return out


def screen_memory(config, catalog, own_bytes=0):
    """R246's drawing heap (TE heap) for a normalized configuration, from the catalog's measured screen_bytes and
    screen_budget (kennel bases; {} without them): the boot use (base, the chosen files' screens, preset_cap user
    presets) plus the worst steady screen must stay under R246's drawing-cache reset point less a margin, or every
    frame rebuilds every cache. own_bytes: the user's own plugin files' estimated screens (own_screen_bytes).
    With lazy_cap (kennel svg-lazy cores) engine, FX and sequencer type pages are parsed only when in the screen table
    and freed least recently drawn first over that cap, never while in the table or the frame after. The table holds
    the current engine, FX and sequencer page at once (S: the heaviest of each kind together), and a switch can bring
    a new set before the old one may go, so they count min(their sum, max(lazy_cap, S) + S). The rest (feature
    pages, drum pages, own files) stay parsed from boot and count in full."""
    b = (catalog or {}).get('screen_budget')
    if not b:
        return {}
    chosen, lazy = [], {'synth': [], 'fx': [], 'seq': []}
    for group in ('synths', 'effects', 'utilities', 'op1r_plugins'):
        for f in catalog.get(group, []):
            on = f.get('always') or (f['id'] not in config.get('hidden', []) if group == 'op1r_plugins' else f['id'] in config.get(group, []))
            if on and f.get('screen_bytes'):
                chosen.append((f['screen_bytes'], f['id']))
                kind = {'synths': 'synth', 'effects': 'fx'}.get(group, f.get('kind'))
                if b.get('lazy_cap') and kind in lazy:
                    lazy[kind].append(f['screen_bytes'])
    pages = [n for k in lazy for n in lazy[k]]
    table = sum(max(lazy[k], default=0) for k in lazy)
    bound = max(b.get('lazy_cap', 0), table) + table
    screens = sum(n for n, _ in chosen) - sum(pages) + min(sum(pages), bound)
    need = b['base'] + screens + config.get('preset_cap', 300) * b['per_preset'] + own_bytes + b['worst_screen']
    room = b['limit'] - b['margin']
    return {'need': need, 'room': room, 'over': max(0, need - room), 'heaviest': [i for _, i in sorted(chosen, reverse=True)[:5]]}


def arena_need(files, terms, foreign=0):
    """kennel's plugin arena for a set of plugin files (synth_sdk/kennel/kn_boot.c arena_need): the core's fixed terms
    (boot tables, run-time op1_alloc, margin), per_file for each listed file (a cold file's record stays in heap 0), each
    file's need (load size + call stubs + alignment pad, kn_load.c kn_peek; release plugin_metadata 'arena') and the
    static-art cache when any of them uses it, rounded up to the arena's step. files: [(need, uses_art_cache[, cold])]
    in boot order (user files first, then the shipped ones, each by name); terms: release.json plugin_arena.
    The cold tier (terms cold_size, kn_mem.h KN_COLD_LO..KN_COLD_HI): a file flagged KN_FLAG_COLD takes its need from it
    first come first served and leaves heap 0 only while it fits (terms cold_keep: room left for the core's tables); one that doesn't fit goes to heap 0. After the files:
    the art cache (when used and terms art_cold; else heap 0), then ss_layer and col_lut, each only if it still fits
    (they never touch heap 0). Terms without cold_size (older cores) have no cold tier.
    -> need (heap 0), percent of the ceiling, how far over the ceiling (a set over it can't load: the files past it are
    refused), and cold_need / cold_room. The boot stops adding at the ceiling; this sum keeps going so 'over' says by
    how much. foreign: the plugin bridge's .opmod files, counted as kn_foreign_need does (opmods.arena; no per_file)."""
    room, keep = terms.get('cold_size', 0), terms.get('cold_keep', 0)
    cold, heap, art = 0, terms['fixed'] + terms['per_file'] * len(files) + foreign, False
    for f in files:
        need, cache = f[0], f[1]
        art = art or bool(cache)
        if len(f) > 2 and f[2] and need <= room - keep - cold:
            cold += need
        else:
            heap += need
    if art:
        if terms.get('art_cold') and terms['art_cache'] <= room - cold:
            cold += terms['art_cache']
        else:                                   # (no cold tier for it, or no room left: heap 0)
            heap += terms['art_cache']
    for k in ('ss_layer', 'col_lut'):
        if terms.get(k, 0) <= room - cold:
            cold += terms.get(k, 0)
    need = -(-heap // terms['align']) * terms['align']
    return {'need': need, 'percent': int(1000 * need / terms['max'] + 0.5) / 10, 'over': max(0, need - terms['max']),   # half up, as app.js
            'cold_need': cold, 'cold_room': room}


def own_screen_bytes(data, catalog):
    """A user's own .knl: its screen's estimated drawing-heap use from the SVG it carries (a .knl starts with the SVG
    and a NUL), at the worst measured ratio of our plugins (screen_budget own_svg_factor), at least own_min."""
    b = (catalog or {}).get('screen_budget') or {}
    svg = data.index(b'\0') if data[:1] == b'<' and b'\0' in data else 0
    return max(b.get('own_min', 0), int(svg * b.get('own_svg_factor', 0) + 0.999))


def variant_config(config, catalog):
    """The prebuilt variant a normalized configuration is patched from: without hidden op1r plugins, and with every
    choice that is a plugin file on (patch() leaves out the files not chosen). config_id of the configuration itself
    keeps the real bits. On 2.x bases this is without_hidden()."""
    c = without_hidden(config)
    choices = file_choices(catalog)
    for group in ('synths', 'effects', 'utilities'):
        ids = [f['id'] for f in catalog.get(group, [])] if choices else []
        if any(i in choices for i in ids):
            on = [i for i in ids if i in choices or i in c.get(group, [])]
            if on or group != 'utilities':            # normalize leaves out an empty utilities list
                c[group] = on
    return normalize(c, catalog) if choices else c   # key order as normalize gives it (config.json in the pack)


def config_id(config, catalog):
    c = normalize(config, catalog)
    flags = [f['id'] in c[g] for g in ('synths', 'effects') for f in catalog[g]]
    flags.append(c['preset_cap'] in (300, 1024))       # bit 6: the larger table (300, as 3.x IDs mean)
    flags.extend(f['id'] in c.get('utilities', []) for f in catalog.get('utilities', []))
    mask = sum(int(v) << i for i, v in enumerate(flags))
    # Fixed position, so a shorter utilities list (public catalog) cannot move these bits.
    bit = catalog.get('op1r_plugins_bit', 0)
    plugins = catalog.get('op1r_plugins', [])
    pos = {f['id']: i for i, f in enumerate(plugins)}
    for i, f in enumerate(plugins):
        if f['id'] in c.get('hidden', []):
            mask |= 1 << (bit + pos[f.get('id_bit', f['id'])])   # id_bit: the flag lives at that reserved entry's position
    # bit 64 is reserved: it was the Lander core option (removed 2026-11-15); nothing sets it any more
    if c['preset_cap'] == 1024:
        mask |= 1 << 65  # 1,024 presets (3.3): its own bit, so a 3.x ID with bit 6 keeps meaning 300
    return f'{mask:02x}'


def unpack(op1):
    if len(op1) < 8 or len(op1) >= MAX_PACKAGE:
        raise ValueError('Invalid firmware size')
    if struct.unpack('<I', op1[:4])[0] != binascii.crc32(op1[4:]):
        raise ValueError('Firmware CRC-32 mismatch')
    raw = lzma.decompress(op1[4:], format=lzma.FORMAT_ALONE)
    with tarfile.open(fileobj=io.BytesIO(raw)) as archive:
        members = [(m, archive.extractfile(m).read() if m.isfile() else None)
                   for m in archive.getmembers()]
    if len({m.name for m, _ in members}) != len(members):
        raise ValueError('Duplicate archive paths')
    return members


NEAR_MIN, NEAR_HEAD = 1 << 16, 1 << 13     # files from 64 KiB on whose first 8 KiB agree are near-twins (tar_order)


def tar_order(members):
    """The package's member order: directory entries first (parents before children, else as given), then the files
    as given, except that a file over 1 KB whose bytes equal an earlier file's goes right after that file. LZMA's
    8 MiB window then sees each duplicate next to its twin (the slot audio copies of factory sounds, ~2 MB packed),
    and te-boot, which creates each file as it reads it, always has the parent directory already."""
    # Keep the given directory order (a depth sort packed rc17 30 KB worse), pulling a parent forward if needed.
    by_dir = {m[0].name.rstrip('/'): m for m in members if m[0].isdir()}
    dirs, placed = [], set()
    def place(name):
        parent = name.rpartition('/')[0]
        if parent in by_dir and parent not in placed:
            place(parent)
        if name not in placed:
            placed.add(name)
            dirs.append(by_dir[name])
    for name in by_dir:
        place(name)
    first, follow, near = {}, {}, {}
    for i, (info, data) in enumerate(members):
        if info.isdir():
            continue
        key = (len(data), hashlib.sha256(data).digest()) if data is not None and len(data) > 1024 else i
        twin = first.setdefault(key, i)
        if twin == i and data is not None and len(data) >= NEAR_MIN:
            # a near-twin (a cut factory kit and its stock copy in a default slot start with the same audio) goes next
            # to the first file with the same opening, so LZMA still finds the shared run in its window
            twin = near.setdefault(hashlib.sha256(data[:NEAR_HEAD]).digest(), i)
        follow.setdefault(twin, []).append(members[i])
    return dirs + [m for i in sorted(follow) for m in follow[i]]


def pack_tar(members, order=True):
    """GNU tar of members, in tar_order (the package). order=False keeps the list order: manifests' tar_sha256 is
    taken over that archive, so the published manifests (made before tar_order) still check."""
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode='w', format=tarfile.GNU_FORMAT) as archive:
        for info, data in (tar_order(members) if order else members):
            info = copy.copy(info)
            if data is not None:
                info.size = len(data)
            archive.addfile(info, io.BytesIO(data) if data is not None else None)
    return buf.getvalue()


def packed_size(raw):
    """What pack_op1 makes of raw, in bytes, without the limit check (release.py's package estimate)."""
    return 4 + len(lzma.compress(raw, format=lzma.FORMAT_ALONE, filters=LZMA_FILTERS))


def package_estimate(terms, packed):
    """The updater package's size before building (app.js packageEstimate is the same sum). terms: release.json
    'package' = {limit, base: the all-on build's package without its .knl files, ratio: what the all-on build's files
    add to it over the sum of their packed sizes (they pack a little better together)}; packed: the chosen files'
    packed sizes. -> (bytes, bytes over the limit)."""
    need = terms['base'] + round(terms['ratio'] * sum(packed))
    return need, max(0, need - terms['limit'] + 1)


def pack_op1(raw):
    comp = lzma.compress(raw, format=lzma.FORMAT_ALONE, filters=LZMA_FILTERS)
    out = struct.pack('<I', binascii.crc32(comp)) + comp
    if len(out) >= MAX_PACKAGE:
        raise ValueError('Firmware exceeds the updater package limit')
    return out


def checked(data, expected, label):
    if sha256(data) != expected:
        raise ValueError(label + ': SHA-256 mismatch')
    return data


def apply_manifest(members, manifest, read_blob):
    members = list(members)
    by_name = {m.name: i for i, (m, _) in enumerate(members)}
    for entry in manifest['patched_files']:
        name = entry['path']
        if name not in by_name:
            raise ValueError('Missing firmware member: ' + name)
        i = by_name[name]
        info, data = members[i]
        buf = bytearray(checked(data, entry['orig_sha256'], name))
        for op in entry['ops']:
            off = op['offset']
            if type(off) is not int or not 0 <= off <= len(buf):
                raise ValueError('Patch offset out of bounds')
            if op['op'] == 'replace':
                old, new = bytes.fromhex(op['old']), bytes.fromhex(op['new'])
                if len(old) != len(new) or buf[off:off + len(old)] != old:
                    raise ValueError(name + ': unexpected bytes at patch site')
                buf[off:off + len(old)] = new
            elif op['op'] == 'insert':
                blob = checked(read_blob(op['blob']), op['sha256'], op['blob'])
                if len(blob) != op['size']:
                    raise ValueError('Patch blob size mismatch')
                buf[off:off] = blob
            elif op['op'] == 'truncate':
                del buf[off:]
            else:
                raise ValueError('Unknown patch operation')
        members[i] = (info, checked(bytes(buf), entry['result_sha256'], name))
    for entry in manifest['added_files']:
        name = entry['path']
        if name in by_name:
            raise ValueError('Duplicate added member: ' + name)
        data = (members[by_name[entry['copy_of']]][1] if 'copy_of' in entry
                else read_blob(entry['blob']))
        checked(data, entry['sha256'], name)
        info = copy.copy(members[by_name[entry['template']]][0])
        info.name = name
        by_name[name] = len(members)
        members.append((info, data))
    # te-boot recreates listed directories recursively. Only transient updater
    # state may be cleared by a full package; never user data or user plugins.
    for entry in manifest.get('added_directories', []):
        name = entry['path']
        if name not in ('op1r_stage', 'kennel_recovery') or name in by_name:
            raise ValueError('Invalid install cleanup directory: ' + name)
        source, data = members[by_name[entry['template']]]
        if not source.isdir() or data is not None:
            raise ValueError('Install cleanup template is not a directory')
        info = copy.copy(source); info.name = name
        by_name[name] = len(members); members.append((info, None))
    checked(pack_tar(members, order=False), manifest['result']['tar_sha256'], 'Result archive')
    return drumtrim(members, manifest, read_blob) if manifest.get('drumtrim') else members


DRUMTRIM_PAD = 64


def drumtrim_apply(raw, segs):
    """TE's factory kit audio without its silent tails: the kept frame runs [f0, f1, cut] of the stock audio, a cut run
    fading out over its last 64 frames. kennel synth_sdk/drumtrim.py apply(), same arithmetic (test_drumtrim holds
    them equal); the plan is data, no TE audio is shipped."""
    out = bytearray()
    for f0, f1, cut in segs:
        if not (type(f0) is type(f1) is int and 0 <= f0 <= f1 and 2 * f1 + 2 <= len(raw) and cut in (0, 1)):
            raise ValueError('Invalid drum kit trim')
        seg = bytearray(raw[2 * f0:2 * f1 + 2])
        if cut and len(seg) > 2 * DRUMTRIM_PAD:
            n = len(seg) // 2 - DRUMTRIM_PAD
            for i in range(DRUMTRIM_PAD):
                v = int.from_bytes(seg[2 * (n + i):2 * (n + i) + 2], 'little', signed=True) * (DRUMTRIM_PAD - 1 - i)
                v = (abs(v) + (DRUMTRIM_PAD - 1) // 2) // (DRUMTRIM_PAD - 1) * (1 if v >= 0 else -1)
                seg[2 * (n + i):2 * (n + i) + 2] = v.to_bytes(2, 'little', signed=True)
        out += seg
    return bytes(out)


def drumtrim_legacy_db(db, rows):
    """The factory DB with the kit rows given back as R246 has them (rows: [{old, new}], the kit rows' JSON text, same
    width): what an OP-1 whose core refuses a space in a path gets, because its two kits with a space stay untrimmed."""
    import os, sqlite3, tempfile
    fd, path = tempfile.mkstemp(suffix='.db')
    try:
        os.write(fd, db)
        os.close(fd)
        con = sqlite3.connect(path)
        for row in rows:
            if len(row['old']) != len(row['new']) or \
                    con.execute("UPDATE drum_presets SET patch=? WHERE patch=? AND folder='drum'", (row['old'], row['new'])).rowcount != 1:
                raise ValueError('Drum kit row not found')
        con.commit()
        con.close()
        with open(path, 'rb') as f:
            return f.read()
    finally:
        os.remove(path)


def drumtrim(members, manifest, read_blob):
    """A base manifest's 'drumtrim' = {blob, sha256, files: {path: {orig_sha256, result_sha256}}}: the blob maps each
    factory kit file to its segments. The kit rows of op1_factory.db (start / end, same width) are in the manifest's
    ordinary ops; only the audio, which is TE's, is cut here from the user's own file (after the base's archive check,
    which is taken over the uncut audio)."""
    dt = manifest['drumtrim']
    plan = json.loads(checked(read_blob(dt['blob']), dt['sha256'], dt['blob']))
    if sorted(plan) != sorted(dt['files']):
        raise ValueError('Drum kit trim lists other files than its plan')
    members = list(members)
    by_name = {m.name: i for i, (m, _) in enumerate(members)}
    for path, entry in sorted(dt['files'].items()):
        if path not in by_name:
            raise ValueError('Missing firmware member: ' + path)
        info, data = members[by_name[path]]
        checked(data, entry['orig_sha256'], path)
        data = checked(drumtrim_apply(data, plan[path]), entry['result_sha256'], path)
        info = copy.copy(info)
        info.size = len(data)
        members[by_name[path]] = (info, data)
    return members


# ---- KNP1 content patches (docs/sysex-update.md "Plugin patches"; kennel du.h): the one format code, used by
# content_patches.py at release time and by kit_patches here on the page ----

KNP1 = b'KNP1'


def knp1(base, target, recs):
    """A KNP1 script from records ('C', base offset, length) / ('L', bytes) that build `target` from `base`."""
    out = bytearray(KNP1 + struct.pack('<5I', len(base), binascii.crc32(base), len(target), binascii.crc32(target), len(recs)))
    for r in recs:
        out += b'C' + struct.pack('<II', r[1], r[2]) if r[0] == 'C' else b'L' + struct.pack('<I', len(r[1])) + r[1]
    return bytes(out)


def knp1_apply(base, script):
    """The OP-1's checks (du.c du_patch_apply + du_fw.c patched): the reference for the tests."""
    if script[:4] != KNP1 or len(script) < 24:
        raise ValueError('bad header')
    bsize, bcrc, osize, ocrc, n = struct.unpack_from('<5I', script, 4)
    if len(base) != bsize or binascii.crc32(base) != bcrc:
        raise ValueError('another base file')
    out, at = bytearray(), 24
    for _ in range(n):
        kind = script[at:at + 1]
        if at + (9 if kind == b'C' else 5) > len(script):
            raise ValueError('truncated')
        if kind == b'C':
            src, k = struct.unpack_from('<II', script, at + 1)
            at += 9
            if src + k > bsize:
                raise ValueError('copy out of range')
            out += base[src:src + k]
        elif kind == b'L':
            k = struct.unpack_from('<I', script, at + 1)[0]
            at += 5
            out += script[at:at + k]
            at += k
        else:
            raise ValueError('bad record')
    if at != len(script) or len(out) != osize or binascii.crc32(out) != ocrc:
        raise ValueError('result mismatch')
    return bytes(out)


def kit_patch(stock, trimmed, segs):
    """The KNP1 script that turns TE's stock kit (the OP-1's own file) into the trimmed one: per kept run one copy of the
    stock audio, a cut run's faded last 64 frames as a literal taken from the trimmed bytes (drumtrim_apply), adjacent
    copies merged. Built on the page from the user's R246, so the release ships no kit bytes. None if it doesn't
    rebuild `trimmed` exactly."""
    recs, at = [], 0
    for f0, f1, cut in segs:
        a, n = 2 * f0, 2 * (f1 - f0 + 1)
        keep = n - 2 * DRUMTRIM_PAD if cut and n > 2 * DRUMTRIM_PAD else n
        if keep:
            if recs and recs[-1][0] == 'C' and recs[-1][1] + recs[-1][2] == a:
                recs[-1] = ('C', recs[-1][1], recs[-1][2] + keep)
            else:
                recs.append(('C', a, keep))
        if keep < n:
            recs.append(('L', bytes(trimmed[at + keep:at + n])))
        at += n
    script = knp1(stock, trimmed, recs)
    try:
        return script if knp1_apply(stock, script) == trimmed and len(script) < len(trimmed) else None
    except ValueError:
        return None


def kit_patches(base, read_base, original, result):
    """[(path, script)] for the trimmed factory kits of a drumtrim base: the stock kit from `original` ({path: bytes},
    the user's R246) as the base, the kit in `result` ({path: bytes}, the firmware just built) as the target. For the
    cable update only (op1push.js push(): sent instead of the kit when the OP-1's copy is the stock one)."""
    dt = base.get('drumtrim')
    if not dt:
        return []
    plan = json.loads(checked(read_base(dt['blob']), dt['sha256'], dt['blob']))
    out = []
    for path in sorted(dt['files']):
        stock, trimmed = original.get(path), result.get(path)
        if stock is None or trimmed is None or stock == trimmed or path not in plan:
            continue
        script = kit_patch(stock, trimmed, plan[path])
        if script is not None:
            out.append((path, script))
    return out


def validate_ldr(data):
    off, finals = 0, 0
    while off < len(data):
        h = data[off:off + 16]
        if len(h) != 16 or h[3] != 0xAD:
            raise ValueError('Invalid LDR header')
        checksum = 0
        for b in h:
            checksum ^= b
        if checksum:
            raise ValueError('Invalid LDR header checksum')
        flags, addr, count, arg = struct.unpack('<IIII', h)
        if off == 0 and (not flags & 0x4000 or arg != len(data) - 16):
            raise ValueError('Invalid FIRST block length')
        off += 16 + (0 if flags & 0x100 else count)
        if flags & 0x8000:
            finals += 1
            # R246 carries one more data block after FINAL; preserve its order.
    if off != len(data) or finals != 1:
        raise ValueError('Invalid LDR block chain')


# a plugin's picker-row table by its kind; 'lfo' is a feature that registers an LFO type (catalog "lfo_type": true)
ROW_TABLE = {'drum': 'drum_types', 'seq': 'seq_types', 'fx': 'fx_types', 'lfo': 'lfo_types'}


def row_kinds(catalog):
    """{id: kind} for picker rows: op1r_plugins' kinds ('lfo' for a feature with "lfo_type"), synths, effects"""
    kinds = {f['id']: 'lfo' if f.get('lfo_type') else f['kind'] for f in catalog.get('op1r_plugins', [])}
    kinds.update({f['id']: 'synth' for f in catalog.get('synths', [])})
    kinds.update({f['id']: 'fx' for f in catalog.get('effects', [])})
    return kinds


def hide_plugins(db, catalog, hidden, optional=()):
    """factory DB bytes -> without the picker rows of these synths/FX. hidden: each row must exist exactly once
    (op1r plugins whose code stays). optional: rows removed when the base has them (plugin files left out)."""
    import os, sqlite3, tempfile
    kinds = row_kinds(catalog)
    saved = {f['id']: saved_name(f) for g in ('synths', 'effects', 'op1r_plugins') for f in catalog.get(g, [])}
    fd, path = tempfile.mkstemp(suffix='.db')
    try:
        os.write(fd, db)
        os.close(fd)
        con = sqlite3.connect(path)
        for name in hidden:
            table = ROW_TABLE.get(kinds[name], 'synth_types')
            if con.execute(f'DELETE FROM {table} WHERE type=?', (saved[name],)).rowcount != 1:
                raise ValueError('Base does not list ' + name)
        for name in optional:
            table = ROW_TABLE.get(kinds[name], 'synth_types')
            con.execute(f'DELETE FROM {table} WHERE type=?', (saved[name],))
        for name in list(hidden) + list(optional):
            if kinds.get(name) == 'drum': con.execute('DELETE FROM drum_presets WHERE folder=?', (saved[name],))
        con.commit()
        if con.execute('PRAGMA integrity_check').fetchone() != ('ok',):
            raise ValueError('Database integrity check failed')
        con.close()
        with open(path, 'rb') as f:
            return f.read()
    finally:
        os.remove(path)


TYPE_TABLES = ('synth_types', 'fx_types', 'seq_types', 'drum_types')
ROW_KEYS = {t: 'type' for t in TYPE_TABLES + ('lfo_types',)} | {'drum_presets': 'folder'}


def boot_owned_types(catalog):
    """{(table, type)} of the picker rows any kennel core writes itself at boot: every plugin that ships as a file
    (kn_boot.c row_ensure, kn_seq_row_ensure), so a core patch needs no factory DB for them."""
    names = {saved_name(f) for g in ('synths', 'effects', 'op1r_plugins') for f in (catalog or {}).get(g, [])
             if entry_files(f)}
    return {(t, n) for t in TYPE_TABLES for n in names}


def core_rows(data):
    """kennel synth_sdk/core_rows.json -> ({(table, key)}, {table}): the rows a core with kn_core_rows.h keeps right at
    boot (added when missing, removed when their plugin isn't there), plus its "dropped" rows (a retired port's rows an
    older build put in the factory DB, removed at boot while their type isn't registered: HIM's drum type and kits and
    the matrix LFO row, 3.3 -> 3.3.1), and kennel's own tables."""
    rows = data['rows'] + data.get('dropped', [])
    return {(r['table'], r.get('type', r.get('folder'))) for r in rows}, set(data.get('tables', []))


def factory_kit_row(row, at):
    """A drum_presets row as it is without the drum kit trim: a factory kit's start / end (frames x 4058, which the trim
    moves with its cuts) left out, so an untrimmed release and a trimmed one have the same factory digest and the
    R246-free core route stays open; what the trim changes is the kit audio, which a core update doesn't send either."""
    try:
        kit = json.loads(row[at])
    except (TypeError, ValueError):
        return row
    if not isinstance(kit, dict) or kit.get('type') != 'drum' or 'start' not in kit:
        return row
    kit = {k: v for k, v in kit.items() if k not in ('start', 'end')}
    return row[:at] + (json.dumps(kit, sort_keys=True),) + row[at + 1:]


def factory_digest(db, owned, tables=('kennel_seq_owned',)):
    """SHA-256 of a factory DB's rows without the rows the target core maintains (owned: {(table, key)}, the key
    column per ROW_KEYS) and without kennel's own tables: two releases with the same digest need no factory DB in a
    core patch. Rows, not bytes, so SQLite's page layout and the ids of boot-written rows don't count
    (docs/factory-db-route-2026-11-04.md)."""
    import os, sqlite3, tempfile
    fd, path = tempfile.mkstemp(suffix='.db')
    try:
        os.write(fd, db)
        os.close(fd)
        con = sqlite3.connect(path)
        out = []
        for (table, sql) in sorted(con.execute("SELECT name, sql FROM sqlite_master WHERE type='table'")):
            if table in tables:
                continue
            cols = [r[1] for r in con.execute(f'PRAGMA table_info("{table}")')]
            rows = con.execute(f'SELECT * FROM "{table}"').fetchall()
            if table == 'drum_presets' and 'patch' in cols:      # the drum kit trim moves TE's kits' start / end (drumtrim.py)
                rows = [factory_kit_row(r, cols.index('patch')) for r in rows]
            if ROW_KEYS.get(table) in cols:
                i = cols.index(ROW_KEYS[table])
                rows = [r for r in rows if (table, r[i]) not in owned]
            out.append([table, sql, sorted(json.dumps(r) for r in rows)])
        con.close()
        return sha256(json.dumps(out).encode())
    finally:
        os.remove(path)


def left_out_rows(config, catalog):
    """synth / FX / sequencer plugin files a configuration leaves out: their picker rows go too where the base has them
    (cores before kn_core_rows.h kept the rows of plugins that never loaded; since 3.2 the core removes them at boot
    too), so the OP-1 never lists a type whose file isn't there."""
    shipped = files(config, catalog)
    kinds = row_kinds(catalog)
    return [i for i, (_, name) in file_choices(catalog).items() if name not in shipped and kinds.get(i) in ('synth', 'fx', 'seq', 'drum', 'lfo')]


def apply_hidden(members, catalog, hidden, optional=()):
    if not hidden and not optional:
        return members
    out = []
    for info, data in members:
        if info.name == 'content/op1_factory.db':
            info = copy.copy(info)
            data = hide_plugins(data, catalog, hidden, optional)
            info.size = len(data)
        out.append((info, data))
    return out


OWN_NAME = r'[a-z0-9][a-z0-9_-]{0,32}\.(?:knl|op1p|opmod)'      # kennel's file rule: one level, under 40 characters


def add_own(members, own):
    """The user's own plugin files ("Your plugins") in the firmware as content/<name>, like the release's own plugin
    files; the core loads .knl and .op1p from content/ and the Opus bridge reads content/*.opmod (a copy pushed to
    plugins/ or opus/ wins over this one). own: [(file name, bytes)]. A name that is already a member is refused: the
    caller leaves the workshop's file out first, or the user unticks it. -> members, [{path, bytes, sha256}]"""
    import re
    members, added = list(members), []
    names = {m.name for m, _ in members}
    template = next((m for m, d in members if m.name.startswith('content/') and m.isreg()), None)
    for name, data in own:
        if not re.fullmatch(OWN_NAME, name or ''):
            raise ValueError(f'Your plugin file name is not valid: {name}')
        if not data:
            raise ValueError(f'Your plugin file is empty: {name}')
        path = 'content/' + name
        stem = name.rpartition('.')[0]
        if path in names or (not name.endswith('.opmod') and any(f'content/{stem}.{e}' in names for e in ('knl', 'op1p'))):
            raise ValueError(f'{name} is already in the firmware. Untick the workshop plugin with that name, or remove your file.')
        if template is None:
            raise ValueError('The firmware has no content folder to add your plugin files to')
        info = copy.copy(template)
        info.name = path
        names.add(path)
        members.append((info, bytes(data)))
        added.append({'path': path, 'bytes': len(data), 'sha256': sha256(data)})
    return members, added


def patch(op1, base, variant, read_base, read_variant, log=lambda s: None, catalog=None, hidden=(), config=None, own=(), legacy=None):
    """config: the normalized configuration (its variant is variant_config of it). Its hidden op1r plugins without a
    file lose their picker rows; plugin files it doesn't choose are left out. Without config, hidden is used as given.
    own: [(file name, bytes)], the user's own plugin files, added to content/ after the choices are applied
    (add_own; the report lists them as own_files)."""
    choices = file_choices(catalog)
    if config is not None:
        hidden = [h for h in config.get('hidden', []) if h not in choices]
    checked(op1, base['original']['sha256'], 'Select the original, unmodified R246 firmware')
    log('Verified original R246. Applying ' + variant['config']['base'] + '…')
    original = unpack(op1)
    members = apply_manifest(original, base, read_base)
    log('Applying selected features…')
    members = apply_manifest(members, variant, read_variant)
    by_name = {m.name: data for m, data in members}
    validate_ldr(by_name['OP1_vdk.ldr'])
    if by_name['te-boot.ldr'] != dict((m.name, d) for m, d in original)['te-boot.ldr']:
        raise ValueError('Bootloader changed')
    checked(pack_tar(members, order=False), variant['result']['tar_sha256'], 'Selected features')
    rows = left_out_rows(config, catalog) if config is not None and choices else []
    if hidden or rows:
        log('Hiding ' + ', '.join(list(hidden) + rows) + '…')
        members = apply_hidden(members, catalog, hidden, rows)
    # plugin files (kennel): the variant has every file choice on; leave out the ones not chosen
    drop = set()
    if config is not None and choices:
        if variant['config'] != variant_config(config, catalog):
            raise ValueError('Configuration does not match the patch')
        drop = {'content/' + n for n in files(variant['config'], catalog) - files(config, catalog)}
    if drop:
        if not drop <= {m.name for m, _ in members}:
            raise ValueError('Variant lacks plugin files')
        log('Leaving out ' + ', '.join(sorted(n[8:] for n in drop)) + '…')
        members = [(m, d) for m, d in members if m.name not in drop]
    own_added = []
    if own:
        log('Adding your plugin files…')
        members, own_added = add_own(members, own)
    if legacy is not None and base.get('drumtrim'):      # the DB for cores that refuse a space in a path (see drumtrim_legacy_db)
        rows = [r for e in base['drumtrim']['files'].values() for r in e.get('rows', [])]
        if rows:
            db = next(d for m, d in members if m.name == 'content/op1_factory.db')
            legacy.append(('content/op1_factory.db', drumtrim_legacy_db(db, rows)))
    raw = pack_tar(members)
    log('Compressing and verifying your firmware…')
    out = pack_op1(raw)
    # Verify the compressed stream as well as the exact archive before handing it out.
    checked(lzma.decompress(out[4:], format=lzma.FORMAT_ALONE), sha256(raw), 'Output')
    config = config if config is not None and choices else dict(variant['config'], **({'hidden': list(hidden)} if hidden else {}))
    filename = variant.get('filename')
    if filename and catalog and filename.endswith('.op1'):
        prefix, sep, _ = filename[:-4].rpartition('-')
        if sep:
            filename = prefix + '-' + config_id(config, catalog) + '.op1'
    report = {'schema': 1, 'config': config, 'release': variant['release'],
              'product': variant['release'].get('product'),
              'upstream': {'stock': 'R246', 'op1r': variant['config']['base'],
                           'op1r_commit': variant['release']['op1r_commit'],
                           'maiko': ('kennel utilities' if config['base'].startswith('kennel') else '#249') if config.get('utilities') else None},
              'filename': filename,
              'input_sha256': sha256(op1), 'output_sha256': sha256(out),
              'tar_sha256': sha256(raw), 'bytes': len(out), 'presets': variant.get('presets')}
    if own_added:
        report['own_files'] = own_added
    return out, report


# ---- preset packs: one writer and one rule for the builder and the browser ----

PRESET_DATE = (2026, 10, 12, 0, 0, 0)


def preset_install_text(count, cap):
    return (f'Hundekraft preset collection — {count} patches for this configuration.\n\n'
            'Install the matching firmware first. Enter disk mode (Shift + COM, then T3).\n'
            'Copy the folders inside synth/ into the OP-1 disk’s synth/ directory, then eject.\n'
            'The OP-1 restarts by itself, syncs the new files and waits for a key press. Presets are separate from firmware.\n'
            f'Your firmware supports {cap} user synth presets TOTAL, including existing ones.\n'
            + ('This pack exceeds that limit: install only a subset.\n' if count > cap else '')
            + 'Granular presets are settings: load or record a sample into the slot first.\n'
            'Washer/Snowglobe sounds are synth patches using those effects; they are not standalone FX presets.\n'
            'An existing patch with the same filename may keep its old sound after sync; use a fresh name to replace it.\n')


def preset_zip(patches, config):
    """[(engine type, name, .aif bytes)] -> presets.zip bytes (fixed dates: the same patches give the same bytes)."""
    import zipfile
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w') as archive:
        def write(name, data):
            info = zipfile.ZipInfo(name, date_time=PRESET_DATE)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            archive.writestr(info, data)
        for kind, name, data in patches:
            write(f'synth/{kind}/{name}.aif', data)
        write('INSTALL.txt', preset_install_text(len(patches), config['preset_cap']).encode())
        write('config.json', (json.dumps(config, indent=2) + '\n').encode())
    return buf.getvalue()


def preset_meta(aif):
    """The patch JSON of an OP-1 .aif (APPL chunk "op-1" + JSON)."""
    at = aif.find(b'APPL')
    if at < 0:
        raise ValueError('Preset without patch data')
    size = struct.unpack('>I', aif[at + 4:at + 8])[0]
    body = aif[at + 8:at + 8 + size]
    if not body.startswith(b'op-1'):
        raise ValueError('Preset without patch data')
    return json.loads(body[4:].split(b'\0')[0].strip().decode())


def preset_effect(meta):
    """Only active processing is a preset dependency; off slots retain their last type."""
    return meta.get('fx_type') if meta.get('fx_active', True) else None


def preset_keep(kind, fx_type, config, catalog):
    """Kennel bases: a preset ships when its engine is in the build and its effect isn't left out.
    Engines: iter, the listed synths, and every op1r_plugins synth that isn't hidden (file or compiled in)."""
    hidden = set(config.get('hidden', []))
    plugins = catalog.get('op1r_plugins', [])
    # presets name engines and effects by their saved (type) names
    engines = {'iter'} | {saved_name(f) for f in catalog['synths'] if f['id'] in config['synths']} | \
        {saved_name(f) for f in plugins if f['kind'] == 'synth' and f['id'] not in hidden}
    left_out_fx = {saved_name(f) for f in catalog['effects'] if f['id'] not in config['effects']} | \
        {saved_name(f) for f in plugins if f['kind'] == 'fx' and f['id'] in hidden}
    return kind in engines and fx_type not in left_out_fx


def filter_preset_zip(data, config, catalog):
    """The variant's pack (made for variant_config(config)) -> the pack for config itself. 2.x bases: unchanged."""
    if not file_choices(catalog):
        return data
    import zipfile
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        patches = []
        for name in archive.namelist():
            if name.startswith('synth/') and name.endswith('.aif'):
                _, kind, file = name.split('/', 2)
                aif = archive.read(name)
                if preset_keep(kind, preset_effect(preset_meta(aif)), config, catalog):
                    patches.append((kind, file[:-4], aif))
    return preset_zip(patches, config)


def preset_info(data, cap):
    """count / by_engine / sha256 / exceeds_cap / items ([engine, fx_type or ''] per preset, in pack order) of a pack"""
    import zipfile
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        items = [[name.split('/')[1], preset_effect(preset_meta(archive.read(name))) or '']
                 for name in archive.namelist() if name.startswith('synth/') and name.endswith('.aif')]
    counts = {}
    for kind, _ in items:
        counts[kind] = counts.get(kind, 0) + 1
    return {'count': len(items), 'by_engine': counts, 'sha256': sha256(data), 'exceeds_cap': len(items) > cap,
            'items': items}


# ---- core patches: a new OP1_vdk.ldr from the one on the OP-1, without R246 (docs/sysex-update.md) ----
# Both cores are R246's OP1_vdk.ldr plus published ops (cores.json). The script copies what the OP-1's file already
# has and carries the rest: our code, and R246 bytes only where the old core changed them (their `old` values, which
# the manifests published). The OP-1 (devupd PATCH) checks the base's size and CRC before and the result's after.
PATCH_MAGIC = b'KNP1'


def _layout(size, ops, read=None):
    """R246 (size bytes) after ops: segments ['o', a, b] (R246 bytes a..b) or ['l', bytes|None, n] (ours; None:
    not loaded). Also {R246 offset: byte} for every R246 byte an op's `old` names."""
    segs, known = [['o', 0, size]], {}

    def cut(at):                                                   # segment boundary at output offset `at`
        pos = 0
        for i, s in enumerate(segs):
            n = s[2] - s[1] if s[0] == 'o' else s[2]
            if pos < at < pos + n:
                k = at - pos
                if s[0] == 'o':
                    segs[i:i + 1] = [['o', s[1], s[1] + k], ['o', s[1] + k, s[2]]]
                else:
                    segs[i:i + 1] = [['l', s[1] and s[1][:k], k], ['l', s[1] and s[1][k:], n - k]]
                return
            pos += n

    def span(a, b):                                                # indexes of the segments covering a..b
        cut(a); cut(b)
        pos, out = 0, []
        for i, s in enumerate(segs):
            n = s[2] - s[1] if s[0] == 'o' else s[2]
            if a <= pos and pos + n <= b and n:
                out.append(i)
            pos += n
        return out

    for op in ops:
        if op[0] == 'r':
            off, old, new = op[1], bytes.fromhex(op[2]), bytes.fromhex(op[3])
            at = 0
            for i in span(off, off + len(old)):
                s = segs[i]
                n = s[2] - s[1] if s[0] == 'o' else s[2]
                if s[0] == 'o':
                    for k in range(n):
                        known[s[1] + k] = old[at + k]
                elif s[1] is not None and s[1] != old[at:at + n]:
                    raise ValueError('Core patch: unexpected bytes at patch site')
                at += n
            i = span(off, off + len(old))
            segs[i[0]:i[-1] + 1] = [['l', new, len(new)]]
        elif op[0] == 'i':
            off, n = op[1], op[2]
            cut(off)
            pos, i = 0, 0
            while i < len(segs) and pos < off:
                pos += segs[i][2] - segs[i][1] if segs[i][0] == 'o' else segs[i][2]
                i += 1
            blob = checked(read(op[3]), op[4], op[3]) if read else None
            if blob is not None and len(blob) != n:
                raise ValueError('Core patch: blob size mismatch')
            segs.insert(i, ['l', blob, n])
        elif op[0] == 't':
            i = span(op[1], 1 << 31)
            del segs[i[0]:]
        else:
            raise ValueError('Unknown patch operation')
    return segs, known


def core_patch(stock_size, base, target, read):
    """Script turning the OP-1's OP1_vdk.ldr (cores.json ldr entry `base`) into `target` (read: site path -> bytes)."""
    bsegs, known = _layout(stock_size, base['ops'])
    tsegs, tknown = _layout(stock_size, target['ops'], read)
    known.update(tknown)
    where, pos = [], 0                                             # base file: R246 range -> file offset
    for s in bsegs:
        if s[0] == 'o':
            where.append((s[1], s[2], pos)); pos += s[2] - s[1]
        else:
            pos += s[2]
    if pos != base['size']:
        raise ValueError('Core patch: base size mismatch')
    recs = []

    def lit(b):
        if recs and recs[-1][0] == 'L':
            recs[-1][1] += b
        else:
            recs.append(['L', bytearray(b)])

    def copy_(src, n):
        if recs and recs[-1][0] == 'C' and recs[-1][1] + recs[-1][2] == src:
            recs[-1][2] += n
        else:
            recs.append(['C', src, n])

    for s in tsegs:
        if s[0] == 'l':
            lit(s[1])
            continue
        a = s[1]
        while a < s[2]:
            hit = next(((lo, hi, at) for lo, hi, at in where if lo <= a < hi), None)
            if hit:
                n = min(hit[1], s[2]) - a
                copy_(hit[2] + a - hit[0], n)
                a += n
            else:
                b = a
                while b < s[2] and not any(lo <= b < hi for lo, hi, _ in where):
                    if b not in known:
                        raise ValueError('Core patch: R246 bytes needed that no release published')
                    b += 1
                lit(bytes(known[k] for k in range(a, b)))
                a = b
    out = bytearray(PATCH_MAGIC + struct.pack('<5I', base['size'], base['crc'], target['size'], target['crc'], len(recs)))
    for r in recs:
        if r[0] == 'C':
            out += b'C' + struct.pack('<II', r[1], r[2])
        else:
            out += b'L' + struct.pack('<I', len(r[1])) + r[1]
    return bytes(out)


def apply_core_patch(base, script):
    """Reference for the OP-1's PATCH apply (synth_sdk/devupd/du.c du_patch_apply): every check it makes."""
    if script[:4] != PATCH_MAGIC or len(script) < 24:
        raise ValueError('Core patch: bad header')
    bsize, bcrc, osize, ocrc, n = struct.unpack_from('<5I', script, 4)
    if len(base) != bsize or binascii.crc32(base) != bcrc:
        raise ValueError('Core patch: the OP-1 has another core file')
    out, at = bytearray(), 24
    for _ in range(n):
        kind = script[at:at + 1]
        if at + (9 if kind == b'C' else 5) > len(script):
            raise ValueError('Core patch: truncated')
        if kind == b'C':
            src, k = struct.unpack_from('<II', script, at + 1); at += 9
            if src + k > bsize:
                raise ValueError('Core patch: copy out of range')
            out += base[src:src + k]
        elif kind == b'L':
            k = struct.unpack_from('<I', script, at + 1)[0]; at += 5
            if at + k > len(script):
                raise ValueError('Core patch: truncated')
            out += script[at:at + k]; at += k
        else:
            raise ValueError('Core patch: bad record')
    if at != len(script) or len(out) != osize or binascii.crc32(out) != ocrc:
        raise ValueError('Core patch: result mismatch')
    return bytes(out)


def core_update(cores, variant_id, disk, running, read):
    """A core update without R246: (files, None), or (None, reason) when the OP-1 needs the original R246 instead.
    cores: cores.json; variant_id: the selection's variant; disk: {'size', 'crc'} of the OP-1's /yaffs2/OP1_vdk.ldr
    (devupd STAT); running: the running core's identity (inventory). files: the patch (DU_PATCH_PATH) and the base's
    added files the OP-1's release doesn't have as they are; plugin files are planned by the page as for any update.
    The factory DB isn't sent, so the running release's must be the target's."""
    rel = cores['releases']
    target = next((r for r in rel if r['version'] == cores['current']), None)
    tcore = target and next((c for c in target['cores'] if c['variant'] == variant_id), None)
    if not tcore:
        return None, 'target'
    base = next((c['ldr'] for r in rel for c in r['cores'] if c['ldr']['size'] == disk['size'] and
                 c['ldr']['crc'] == disk['crc']), None)
    if not base:
        return None, 'disk'                                       # an rc, op1r, or a damaged file: not one we published
    now = next((r for r in rel if any(c['core'] and c['core']['start'] == running.get('start') and
                                      c['core']['len'] == running.get('len') and c['core']['crc'] == running.get('crc')
                                      for c in r['cores'])), None) if running else None
    if not now:
        return None, 'running'
    if now['factory'] != target['factory']:
        return None, 'factory'
    script = core_patch(rel[0]['cores'][0]['ldr']['size'], base, tcore['ldr'], read)
    files = [('OP1_vdk.ldr.knp', script)]
    for path, (digest, blob) in sorted(target['files'].items()):
        if (now['files'].get(path) or [None])[0] == digest:
            continue
        if not blob:
            return None, 'files'                                  # a changed copy of an R246 file
        files.append((path, checked(read('base/' + blob), digest, path)))
    return files, None
