import {resolveConflicts} from './conflicts.js';
export {resolveConflicts} from './conflicts.js';
// Firmware update over USB MIDI SysEx (op1r devupd, docs/sysex-update.md): the host side of the protocol, a port of
// op1r-src tools/op1push.py. No browser APIs here: a port is {send(Uint8Array), onSysex(callback)}, so the same code
// runs on Web MIDI and in the Node tests. Message: F0 00 20 76 7D cmd seq_lo seq_hi <7-bit packed payload> F7.
export const HDR = [0xF0, 0x00, 0x20, 0x76, 0x7D];
export const HELLO = 1, BEGIN = 2, DATA = 3, END = 4, COMMIT = 5, ABORT = 6;
export const OK = 0, E_STATE = 2, WAIT_KEY = 9;
export const MAX_MSG = 256, MAX_DATA = 192;
// The OP-1's stock USB-MIDI input takes at most 32 USB-MIDI packets (96 MIDI bytes) per OUT transfer; a longer
// SysEx (macOS sends each message as one transfer) stops all MIDI input until the OP-1 restarts (owner's unit,
// 2026-10-15: 96 bytes pass, 99 don't). So every message stays at or below 96 bytes: 72 data bytes per DATA, and
// one message in flight so the host can't merge two into one transfer.
export const USB_MAX_MSG = 96, USB_MAX_DATA = 72;
const STATUS = ['ok', 'format', 'state', 'path', 'size', 'offset', 'crc', 'io', 'full', 'wait key'];
export const statusText = s => STATUS[s] || `status ${s}`;

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
export function crc32(bytes, crc = 0) {
  crc = ~crc >>> 0;
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
  return ~crc >>> 0;
}
export function pack7(bytes) {
  const out = [];
  for (let i = 0; i < bytes.length; i += 7) {
    const g = bytes.subarray(i, i + 7);
    let hi = 0;
    g.forEach((b, k) => { hi |= (b >> 7 & 1) << k; });
    out.push(hi, ...Array.from(g, b => b & 0x7F));
  }
  return out;
}
export function unpack7(bytes) {
  const out = [];
  for (let i = 0; i < bytes.length;) {
    const hi = bytes[i++];
    for (let k = 0; k < 7 && i < bytes.length; k++, i++) out.push(bytes[i] | (hi >> k & 1) << 7);
  }
  return Uint8Array.from(out);
}
export function build(cmd, seq, payload = new Uint8Array(0), max = USB_MAX_MSG) {
  const m = Uint8Array.from([...HDR, cmd, seq & 0x7F, seq >> 7 & 0x7F, ...pack7(payload), 0xF7]);
  if (m.length > max) throw Error('SysEx message too long');
  return m;
}
// reply: [cmd, seq, status, payload] or null (not a devupd reply)
export function parseReply(m) {
  if (m.length < 10 || HDR.some((b, i) => m[i] !== b) || m[m.length - 1] !== 0xF7 || !(m[5] & 0x40)) return null;
  const pl = unpack7(m.subarray(8, m.length - 1));
  return [m[5] & 0x3F, m[6] | m[7] << 7, pl[0], pl.subarray(1)];
}
// the device's allow-list (du_path_ok): OP1_vdk.ldr(.knp, a core patch), content/..., plugins/<file>.knl|.op1p (kennel),
// never te-boot
// User presets (kennel devupd, HELLO capability 16; docs/sysex-update.md "Presets"): presets/<synth|drum>/<folder>/<name>.aif,
// folder 1..24 and name 1..32 of a-z 0-9 space _ -, no space at either end, folder not "user". A DELETE of that path
// removes the preset. Capability 32: PRESET_APPLY puts them in at once (no restart), PRESET_LIST reads them back.
export const CAP_PRESETS = 16, CAP_PRESET_LIVE = 32, PRESET_APPLY = 13, PRESET_LIST = 14, PRESET_FOLDER = 24, PRESET_NAME = 32;
export const PRESET_BATCH = 128;
export const UPDATE_FILES = 128;                                    // files and removals in one update (du.h DU_MAX_FILES)
// what the OP-1 did with each sent preset (kennel kn_presets.c), PRESET_LIST what 2
export const PRESET_RESULT = {1: 'added', 2: 'replaced', 3: 'deleted', 4: 'not on the OP–1', 16: 'not an OP–1 preset file',
  17: 'the preset text can’t be read', 18: 'the sample must be 16-bit mono, up to 6 s (synth) or 12 s (kit)',
  19: 'no room for more synth presets', 20: 'no room for more sampler presets', 21: 'no room for more kits',
  22: 'the OP–1 refused the sound settings', 23: 'couldn’t be written', 24: 'the OP–1 didn’t report its preset limit',
  25: 'couldn’t be deleted', 26: 'name not allowed', 27: 'this OP–1 doesn’t have that effect', 28: 'no room for more FX presets',
  29: 'the OP–1 has it open', 30: 'the OP–1 can’t read this song', 31: 'the OP–1 has 64 songs already. Delete one first'};                                   // files per update (du.h DU_MAX_FILES)
export function presetPath(p) {
  const m = /^presets\/(synth|drum)\/([a-z0-9 _-]+)\/([a-z0-9 _-]+)\.aif$/.exec(p || '');
  if (!m || p.length >= 96) return false;
  const [, , folder, name] = m, trim = x => x === x.trim();
  return folder.length <= PRESET_FOLDER && name.length <= PRESET_NAME && trim(folder) && trim(name) && folder !== 'user';
}
// FX presets (kennel devupd, HELLO byte 5 bit value 32 with the fxpresets feature; docs/sysex-update.md "FX presets"):
// presets/fx/<fx type>/<name>.json, type 1..24 and name 1..32 of a-z 0-9 space _ -, no space at either end ("user" is a
// type name like any other here). They go in live like the .aif presets; PRESET_LIST what 4 lists them.
export const CAP2_FX_PRESETS = 32;
export function fxPresetPath(p) {
  const m = /^presets\/fx\/([a-z0-9 _-]+)\/([a-z0-9 _-]+)\.json$/.exec(p || '');
  if (!m || p.length >= 96) return false;
  const [, type, name] = m, trim = x => x === x.trim();
  return type.length <= PRESET_FOLDER && name.length <= PRESET_NAME && trim(type) && trim(name);
}
// LFO and sequencer presets (kennel devupd, HELLO byte 5 bit value 4 together with 32; docs/sysex-update.md "LFO and
// sequencer presets"): presets/lfo/<lfo type>/<name>.json, presets/seq-synth/<sequencer>/<name>.json and
// presets/seq-drum/<sequencer>/<name>.json, the same type and name rule as FX. Live like the others; PRESET_LIST what 5
// (lfo), 6 (seq-synth) and 7 (seq-drum) list them.
export const CAP2_MORE_PRESETS = 4;
export const MORE_PRESET_KINDS = ['lfo', 'seq-synth', 'seq-drum'];
export function morePresetPath(p) {
  const m = /^presets\/(lfo|seq-synth|seq-drum)\/(.+)$/.exec(p || '');
  return !!m && fxPresetPath(`presets/fx/${m[2]}`) && p.length - m[1].length + 2 < 96;
}
// any preset that is a .json file (FX, LFO, sequencer)
export const jsonPresetPath = p => fxPresetPath(p) || morePresetPath(p);
// DX voice banks (kennel devupd, HELLO capability 64; docs/sysex-update.md "DX voice banks"): user/dx/<name>.syx, name
// 1..13 of a-z 0-9 _ -, exactly 4104 bytes (32 voices) or 163 (one voice). A DELETE of that path removes the bank. Both
// are applied at the restart (T1), like plugin files.
export const CAP_DX_BANKS = 64, DX_NAME = 13, DX_BANK = 4104, DX_VOICE = 163, DX_MAX_BANKS = 16;
export const dxPath = p => /^user\/dx\/[a-z0-9_-]{1,13}\.syx$/.test(p || '') && !/te-boot|te_boot|teboot/.test(p);
// TUNER's Scala files (kennel devupd, HELLO byte 5 = capability word 2, bit 1; docs/sysex-update.md): user/tuner/<name>.scl,
// name 1..13 of a-z 0-9 _ -, 1..4096 bytes. A DELETE of that path removes it. Both are applied at the restart (T1). The
// OP-1 keeps the first 16 files and doesn't list them. Older cores send a 5-byte reply: no byte 5 means no capability.
export const CAP2_TUNER_SCL = 1, SCL_NAME = 13, SCL_BYTES = 4096, SCL_MAX_FILES = 16;
export const sclPath = p => /^user\/tuner\/[a-z0-9_-]{1,13}\.scl$/.test(p || '') && !/te-boot|te_boot|teboot/.test(p);
// Amp's own cabinet IRs (kennel devupd, HELLO byte 5 bit value 64, docs/sysex-update.md): user/amp/<name>.cab, name 1..13 of
// a-z 0-9 _ -, exactly 1,040 bytes (cab-files.js: the CAB1 header and 512 taps). A DELETE of that path removes it. Both are
// applied at the restart (T1). Amp reads the first 16 by name and the OP-1 doesn't list them.
export const CAP2_AMP_CAB = 64, CAB_NAME = 13, CAB_BYTES = 1040, CAB_MAX_FILES = 16;
export const cabPath = p => /^user\/amp\/[a-z0-9_-]{1,13}\.cab$/.test(p || '') && !/te-boot|te_boot|teboot/.test(p);
// HITS's own samples (kennel devupd, HELLO byte 5 bit value 128): user/hits/NN_<name>.wav, NN the pad 01..06, name 1..13 of
// a-z 0-9 _ -, 1..384,100 bytes (hits-files.js sends plain 16-bit mono 44.1 kHz, at most 2 s). A DELETE of that path removes
// it. Both are applied at the restart (T1). HITS reads one file per pad and the OP-1 doesn't list them.
export const CAP2_HITS_WAV = 128, HITS_NAME = 13, HITS_MAX_BYTES = 384100, HITS_PADS = 6;
export const hitsPath = p => /^user\/hits\/0[1-6]_[a-z0-9_-]{1,13}\.wav$/.test(p || '') && !/te-boot|te_boot|teboot/.test(p);
// MIDI songs (kennel devupd, HELLO byte 6 = capability word 3, bit value 2; kennel docs/inventory.md "MIDI songs"):
// user/songs/<name>.mseq, name 1..13 of a-z 0-9 _ -, 4 KB plus 0..2048 slots of 512 bytes (midi-songs.js encodeSong). Sent
// and deleted live with PRESET_APPLY, no restart; the song the MIDI sequencer has open is refused. PRESET_LIST what 8 lists them.
export const CAP3_SONGS = 2, SONG_FILE = 13;
// The shortcuts (HELLO byte 6 bit value 4; kennel docs/inventory.md "Shortcuts"): one message, read or set (shortcuts.js)
export const SHORTCUTS = 21, CAP3_SHORTCUTS = 4;
export const songPath = p => /^user\/songs\/[a-z0-9_-]{1,13}\.mseq$/.test(p || '') && !/te-boot|te_boot|teboot/.test(p);
// The plugin bridge (kennel synth_sdk/opus, HELLO capability 128): Opus plugin files the user picks go to
// opus/<name>.opmod (kn_foreign_path_ok: name 1..33 of a-z 0-9 _ -); a DELETE of that path removes one. Both are
// applied at the restart (T1). Files the workshop bundles ship as content/<name>.opmod, beside the .knl files.
export const CAP_FOREIGN = 128;
export const opusPath = p => /^opus\/[a-z0-9_-]{1,33}\.opmod$/.test(p || '');
// TE's factory drum kits, two of them with a space in the name (the drum kit trim; kennel du_kit_path, HELLO byte 5 bit 16)
export const CAP2_KITS = 16;
export const kitPath = p => /^content\/audio\/factory_drum\/[A-Za-z0-9_-]{1,40}(?: [A-Za-z0-9_-]{1,40})*\.raw$/.test(p || '') && p.length - 27 <= 43 && !/te-boot|te_boot|teboot/i.test(p);
export const kitSpacePath = p => kitPath(p) && p.slice(27).includes(' ');
// A trimmed kit goes as a patch of the OP-1's stock kit (<kit path>.knp, app.js pushKits) to a core with
// DU_CAP_FILE_PATCH (3.2 on): an unspaced name to any of them, a spaced one only with byte 5 bit 16 (kennel du_path_ok
// takes the spaced .knp since branch kit-patches; push() leaves the spaced kits out on older cores anyway).
export const kitPatchOk = (p, caps, caps2) => kitPath(p) && !!(caps & CAP_FILE_PATCH) && (!kitSpacePath(p) || !!(caps2 & CAP2_KITS));
export function pathOk(p) {
  if (presetPath(p) || jsonPresetPath(p) || dxPath(p) || sclPath(p) || cabPath(p) || hitsPath(p) || songPath(p) || opusPath(p) || kitSpacePath(p)) return true;
  if (!p || p.length >= 96 || !/^[A-Za-z0-9_.\/-]+$/.test(p) || p.startsWith('/') || p.endsWith('/')) return false;
  if (/te-boot|te_boot|teboot/i.test(p) || p.includes('..') || p.includes('//')) return false;
  return p === 'OP1_vdk.ldr' || p === CORE_PATCH || p.startsWith('content/') || /^plugins\/[^/.][^/]*\.(knl|op1p)$/.test(p);
}
// The OP-1's MIDI port is there but nothing answers HELLO: no USB update on it. Released units get it with 3.0, so the unit
// runs hundekraft 2.7 or older, op1r or TE's firmware (or it's busy restarting), and needs one install through the update menu.
export const NO_UPDATE_TEXT = "Your OP–1 is connected but didn't answer. If it has hundekraft 3 already, quit other music programs, switch the OP–1 off and on, and try again. If you just confirmed an update, wait for the tape screen first. hundekraft 2.7 and older, op1r and TE's own firmware can't be updated over USB. Then install 3.0 or newer once through the update menu: download the firmware, switch the OP–1 off, hold COM while you switch it on, press T1 and copy the file to the OP–1 disk. After that, Send to OP–1 works.";
// a plugin file the OP-1 may delete (du_plugin_path): content/ or plugins/ <file>.knl|.op1p
// error.code on the connection failures below, so the page can tell them apart without reading the text:
// 'no-midi' (no Web MIDI), 'midi-denied', 'no-port' (no OP-1 port), 'port-busy' (it wouldn't open), 'no-reply' (error.cmd got no answer)
const coded = (error, code, cmd) => Object.assign(error, {code}, cmd === undefined ? {} : {cmd});
export const BUSY_TEXT = "Your OP–1 is connected, but the browser couldn't open it. Quit other music programs, close other tabs that use the OP–1 and try again.";
export const pluginPath = p => pathOk(p) && (/^(content|plugins)\/[^/.][^/]*\.(knl|op1p)$/.test(p) || /^content\/[a-z0-9_-]{1,33}\.opmod$/.test(p));
const u32 = v => [v & 0xFF, v >>> 8 & 0xFF, v >>> 16 & 0xFF, v >>> 24 & 0xFF];
const rd32 = b => (b[0] | b[1] << 8 | b[2] << 16 | b[3] << 24) >>> 0;

// Collects SysEx messages from a port (whole messages or byte runs) and lets the protocol wait for a reply.
class Inbox {
  constructor(port) {
    this.buf = []; this.msgs = []; this.waiter = null;
    port.onSysex(bytes => {
      for (const b of bytes) {
        if (b >= 0xF8) continue;                                   // realtime bytes (MIDI clock) can sit inside SysEx
        if (b === 0xF0) this.buf = [];
        this.buf.push(b);
        if (b === 0xF7) {
          const r = parseReply(Uint8Array.from(this.buf)); this.buf = [];
          if (r) { this.msgs.push(r); if (this.waiter) { const w = this.waiter; this.waiter = null; w(); } }
        }
      }
    });
  }
  async next(timeoutMs, signal) {
    if (signal?.aborted) throw Error('Cancelled device read.');
    if (!this.msgs.length) {
      await new Promise((resolve, reject) => {
        const finish = error => { clearTimeout(timer); this.waiter = null; signal?.removeEventListener('abort', abort); error ? reject(error) : resolve(); };
        const abort = () => finish(Error('Cancelled device read.'));
        const timer = setTimeout(() => finish(), timeoutMs);
        this.waiter = () => finish();
        signal?.addEventListener('abort', abort, {once: true});
        if (signal?.aborted) abort();
      });
    }
    return this.msgs.shift() || null;
  }
}

// Plugin patches (kennel devupd, HELLO capability 8, DU_CAP_FILE_PATCH; docs/sysex-update.md "Plugin patches"): a staged
// content/<file>.knp is a KNP1 script (CORE_PATCH's format) that the OP-1 builds into content/<file> at the restart,
// against its own copy, checking that copy's size and CRC and the result's CRC before anything changes. The release
// ships the scripts (tools/firmware/content_patches.py); push() sends one instead of the file only when STAT shows the
// OP-1 has exactly the script's base and the script's result is exactly the file it replaces.
export const CAP_FILE_PATCH = 8, PATCH_EXT = '.knp';
export const contentPatchPath = p => /^content\/.+\.knp$/.test(p || '') && p !== CORE_PATCH && !/\.knp\.knp$/.test(p);
// A KNP1 script's header: {baseSize, baseCrc, size, crc} or null
export function patchHeader(s) {
  if (!s || s.length < 24 || s[0] !== 0x4B || s[1] !== 0x4E || s[2] !== 0x50 || s[3] !== 0x31) return null;
  return {baseSize: rd32(s.subarray(4)), baseCrc: rd32(s.subarray(8)), size: rd32(s.subarray(12)), crc: rd32(s.subarray(16))};
}
// Several DATA messages in flight (window > 1, a test switch for now: app.js ?window=N): each later message of a burst
// is sent spacingMs after the one before (Web MIDI send(data, timestamp)), so the host sends each as its own USB
// transfer and the stock 128-byte input limit holds (docs/usb-speed-plan-2026-11-20.md option 1). Window 1 sends as
// before, without a timestamp. If a reply goes missing with window > 1, push() goes on one message at a time.
export const WINDOW_MAX = 8, SPACING_MS = 2;
const clock = () => (globalThis.performance?.now ? globalThis.performance.now() : Date.now());
// How long push() waits for T1 or T2 on the OP-1 (the key prompt after COMMIT) before it gives up and sends ABORT.
export const CONFIRM_TIMEOUT_MS = 60000;

// Compressed files (kennel devupd, HELLO byte 5 bit value 2, DU_CAP2_COMPRESS; docs/sysex-update.md "Compressed files"):
// BEGIN carries u32 0x80000000 | original size, u32 CRC of the original, path, 0, u32 stream size; DATA offsets and
// replies count stream bytes. Stream: blocks of at most 32,768 original bytes, each u16 original length, u16 stored
// length (0: the original bytes follow; else one independent LZ4 block of that many bytes). The OP-1 decodes as the data
// arrive and stages the original. A file goes compressed only when the stream is smaller and its path fits the BEGIN
// (63 characters at most); older cores never see the flag (no bit) and would refuse it with "size" anyway.
export const CAP2_COMPRESS = 2, Z_FLAG = 0x80000000, Z_BLOCK = 32768, Z_PATH = 63;
// one LZ4 block (the published block format) of src[a, a + n) into dst from o0; returns the end. Greedy, 4-byte hash;
// matches stay inside the block, the last 5 bytes are literals and no match starts in the last 12 (LZ4's end rules).
// Byte-identical to kennel harness/du_z_enc.h (the device tests' encoder).
function lz4Block(src, a, n, dst, o0) {
  const ht = new Int32Array(1 << 14).fill(-1), rd = i => (src[i] | src[i + 1] << 8 | src[i + 2] << 16 | src[i + 3] << 24) >>> 0;
  let i = 0, anchor = 0, o = o0;
  const len = v => { for (; v >= 255; v -= 255) dst[o++] = 255; dst[o++] = v; };
  while (n >= 13 && i + 12 <= n) {
    const v = rd(a + i), h = Math.imul(v, 2654435761) >>> 18, r = ht[h];
    ht[h] = i;
    if (r < 0 || i - r > 65535 || rd(a + r) !== v) { i++; continue; }
    let m = 4;
    while (i + m < n - 5 && src[a + r + m] === src[a + i + m]) m++;
    const lit = i - anchor;
    dst[o++] = Math.min(lit, 15) << 4 | Math.min(m - 4, 15);
    if (lit >= 15) len(lit - 15);
    dst.set(src.subarray(a + anchor, a + i), o); o += lit;
    dst[o++] = (i - r) & 255; dst[o++] = (i - r) >> 8;
    if (m - 4 >= 15) len(m - 4 - 15);
    i += m; anchor = i;
  }
  const lit = n - anchor;
  dst[o++] = Math.min(lit, 15) << 4;
  if (lit >= 15) len(lit - 15);
  dst.set(src.subarray(a + anchor, a + n), o); o += lit;
  return o;
}
// file bytes -> the stream (a block that doesn't shrink is stored)
export function compressStream(src) {
  const dst = new Uint8Array(src.length + Math.ceil(src.length / Z_BLOCK) * (4 + Z_BLOCK / 255 + 16) + 16);
  let o = 0;
  for (let at = 0; at < src.length; at += Z_BLOCK) {
    const u = Math.min(Z_BLOCK, src.length - at), end = lz4Block(src, at, u, dst, o + 4), c = end - o - 4;
    dst[o] = u & 255; dst[o + 1] = u >> 8;
    if (c < u) { dst[o + 2] = c & 255; dst[o + 3] = c >> 8; o = end; }
    else { dst[o + 2] = dst[o + 3] = 0; dst.set(src.subarray(at, at + u), o + 4); o += 4 + u; }
  }
  return dst.slice(0, o);
}

// files: [[path, Uint8Array], ...]. events: log(text), progress(sent, total), confirm() (the OP-1 shows its prompt).
// resume: an object the caller keeps between attempts with the same files. push() records where it is in it; the
// next push() with it continues in the middle of the file it stopped in, if the OP-1 still has that file open (it
// wasn't switched off). Otherwise it starts over. Every file is still checked by its CRC at the end, and all of them
// again before anything is installed.
// check(inventory): called before anything is sent with what the OP-1 has installed ({records, off, offBoot}, see
// readInventory) or null (a build without the inventory); it may throw to stop the push with nothing changed.
// kennel only (HELLO capability, see planPlugins): deletes = plugin file paths to remove, off = the new switched-off
// list. All of it is applied at the restart, after T1. Without files and deletes the OP-1 just restarts (RESTART).
// patches(path, bytes): [{base_size, base_crc, size, crc, load: async () => script}] for a content/ plugin file the
// release has patches for (only those whose base the inventory showed), or a trimmed factory kit (kitPatchOk), or null;
// used only with capability 8. A kit whose STAT already matches the file is left out of the send; a candidate with
// keepOnly (a kit patch tried in an earlier send) is used only for that check.
// window: DATA messages in flight (1..WINDOW_MAX), spacingMs between the messages of a burst.
// compress: false sends every file as it is; otherwise files go compressed where the OP-1 has HELLO byte 5 bit 2.
// Resolves when the OP-1 accepted COMMIT (it then restarts and applies) with {patched: [paths sent as patches], kept: [kits
// left out because STAT showed the OP-1 has them already]}.
// signal: an AbortSignal, checked before each message sent (never mid-packet); it throws 'Cancelled'.
// confirmTimeoutMs (default CONFIRM_TIMEOUT_MS) caps the wait for T1 / T2; now: its clock (tests).
// Throws on refusal, cancel, silence or the T1 wait running out (ABORT is sent first, so a later T1 installs nothing).
export async function push(port, files, {window = 1, spacingMs = SPACING_MS, timeoutMs = 10000, tries = 8, dataTimeoutMs = 3000, dataTries = 5,
                                         resume = {}, log = () => {}, progress = () => {}, confirm = () => {}, check, signal,
                                         deletes = [], off, apply = false, patches, compress, legacy, confirmTimeoutMs = CONFIRM_TIMEOUT_MS, now = clock} = {}) {
  window = Math.max(1, Math.min(WINDOW_MAX, Math.floor(window) || 1));
  for (const [p] of files) if (!pathOk(p)) throw Error(`${p}: not allowed (only OP1_vdk.ldr, content/ and plugin files)`);
  for (const p of deletes) if (!pluginPath(p) && !presetPath(p) && !jsonPresetPath(p) && !dxPath(p) && !sclPath(p) && !cabPath(p) && !hitsPath(p) && !songPath(p) && !opusPath(p)) throw Error(`${p}: only plugin files can be removed`);
  if (apply && [...files.map(([p]) => p), ...deletes].some(p => !presetPath(p) && !jsonPresetPath(p) && !songPath(p))) throw Error('Only presets and MIDI songs go in without a restart');
  for (const [p] of files) {                                       // BEGIN must fit in one USB transfer too
    try { build(BEGIN, 0, Uint8Array.from([0, 0, 0, 0, 0, 0, 0, 0, ...new TextEncoder().encode(p), 0])); }
    catch { throw Error(`${p}: path too long to send over USB MIDI`); }
  }
  if (check) await check(await readInventory(port, {timeoutMs, tries, log}));   // its own session, before ours
  const inbox = new Inbox(port);
  let seq = 0;
  const stop = () => { if (signal?.aborted) throw Error('Cancelled'); };
  // control steps touch the OP-1's file system (create, close, delete files) and may take seconds: long timeout
  async function ask(cmd, payload, ms = timeoutMs, n = tries) {
    for (let t = 0; t < n; t++) {
      stop();
      seq = (seq + 1) & 0x3FFF; const want = seq;
      port.send(build(cmd, want, payload));
      for (;;) {
        const r = await inbox.next(ms);
        if (!r) break;                                              // lost: send again with a new seq
        if (r[0] === cmd && r[1] === want) return [r[2], r[3], t];
      }
    }
    return null;
  }
  const silent = cmd => coded(Error(NO_UPDATE_TEXT), 'no-reply', cmd);
  async function remove(paths) {
    for (const p of paths) {
      const r = await ask(DELETE, Uint8Array.from([...new TextEncoder().encode(p), 0]));
      if (!r) throw silent(DELETE);
      if (r[0] !== OK) { resume.key = null; throw Error(`${p}: removing refused (${statusText(r[0])})`); }
      log(`${p}: ${apply ? 'to be removed' : 'removed at the restart'}`);
    }
  }
  const hello = await ask(HELLO);
  if (!hello) throw silent(HELLO);
  log(`OP–1 update protocol ${rd32(hello[1])}`);
  if ((deletes.length || off !== undefined) && !(hello[1][4] & CAP_PLUGINS))
    throw Error('This OP–1 cannot apply plugin choices over USB. Install the downloaded firmware through the update menu.');
  if ([...files.map(([p]) => p), ...deletes].some(presetPath) && !(hello[1][4] & (apply ? CAP_PRESET_LIVE : CAP_PRESETS)))
    throw coded(Error('This OP–1 can’t take presets over USB yet. Update it to the newest hundekraft first.'), 'no-presets');
  if ([...files.map(([p]) => p), ...deletes].some(fxPresetPath) && !((hello[1][5] & CAP2_FX_PRESETS) && (hello[1][4] & (apply ? CAP_PRESET_LIVE : CAP_PRESETS))))
    throw coded(Error('This OP–1 can’t take FX presets over USB yet. Update it to the newest hundekraft first.'), 'no-fx-presets');
  if ([...files.map(([p]) => p), ...deletes].some(morePresetPath) && !((hello[1][5] & CAP2_FX_PRESETS) && (hello[1][5] & CAP2_MORE_PRESETS) && (hello[1][4] & (apply ? CAP_PRESET_LIVE : CAP_PRESETS))))
    throw coded(Error('This OP–1 can’t take LFO or sequencer presets over USB yet. Update it to the newest hundekraft first.'), 'no-more-presets');
  if ([...files.map(([p]) => p), ...deletes].some(dxPath) && !(hello[1][4] & CAP_DX_BANKS))
    throw coded(Error('This OP–1 can’t take DX banks over USB yet. Update it to the newest hundekraft first.'), 'no-dx');
  if ([...files.map(([p]) => p), ...deletes].some(sclPath) && !(hello[1][5] & CAP2_TUNER_SCL))
    throw coded(Error('This OP–1 can’t take scale files over USB yet. Update it to the newest hundekraft first.'), 'no-scl');
  if ([...files.map(([p]) => p), ...deletes].some(cabPath) && !(hello[1][5] & CAP2_AMP_CAB))
    throw coded(Error('This OP–1 can’t take cabinet files for Amp over USB yet. Update it to the newest hundekraft first.'), 'no-cab');
  if ([...files.map(([p]) => p), ...deletes].some(hitsPath) && !(hello[1][5] & CAP2_HITS_WAV))
    throw coded(Error('This OP–1 can’t take samples for HITS over USB yet. Update it to the newest hundekraft first.'), 'no-hits');
  if ([...files.map(([p]) => p), ...deletes].some(songPath) && !(hello[1][6] & CAP3_SONGS))
    throw coded(Error('Your OP–1 needs an update before it can take MIDI songs.'), 'no-songs');
  if ([...files.map(([p]) => p), ...deletes].some(opusPath) && !(hello[1][4] & CAP_FOREIGN))   // (bundled content/ files ride a full update to any core)
    throw coded(Error('This OP–1 can’t take Opus plugin files yet. Update it to the newest hundekraft first.'), 'no-opus');
  if (files.some(([p]) => kitSpacePath(p)) && !(hello[1][5] & CAP2_KITS)) {
    // An older core refuses a space in a path. Its two kits stay as R246 has them, and so do their rows in the factory
    // DB: `legacy` is [path, bytes] of the DB with those rows put back (runtime.drumtrim_legacy_db).
    if (!legacy) throw coded(Error('This OP–1 can’t take every drum kit over USB yet. Update it to the newest hundekraft first.'), 'no-kits');
    files = files.filter(([p]) => !kitSpacePath(p)).map(f => f[0] === legacy[0] ? legacy : f);
    log('This OP–1 can’t take file names with a space: two drum kits stay as they are.');
  }
  if (files.some(([p]) => contentPatchPath(p)) && !(hello[1][4] & CAP_FILE_PATCH))
    throw Error('This OP–1 can’t take plugin patches. Send the whole files instead.');
  const patched = [], kept = [];
  // Screens, sounds and databases the OP-1 has already stay out: a send is at most UPDATE_FILES files and removals together,
  // and 3.3.2 to 3.4 is past that with them. (Factory kits are compared below.) Still past it: the plugin files too. The
  // inventory has compared those, but not after a start that skipped them all.
  if ((hello[1][4] & CAP_FILE_PATCH) && !apply) {
    const leaveOut = async which => {
      const left = [];
      for (const f of files) {
        if (f[0].startsWith('content/') && !kitPath(f[0]) && !contentPatchPath(f[0]) && which(f[0])) {
          const have = await statFile(ask, f[0]);
          if (have && have.size === f[1].length && have.crc === crc32(f[1])) { kept.push(f[0]); continue; }
        }
        left.push(f);
      }
      files = left;
    };
    await leaveOut(p => !pluginPath(p));
    if (files.length + deletes.length > UPDATE_FILES) await leaveOut(pluginPath);
    if (kept.length) log(`${kept.length} files are already on the OP–1`);
  }
  if (patches && (hello[1][4] & CAP_FILE_PATCH) && !apply) {       // a patch instead of the file where the OP-1 has its base
    files = files.slice();
    for (let i = 0; i < files.length; i++) {
      const [path, data] = files[i], kit = kitPatchOk(path, hello[1][4], hello[1][5]);
      const cands = (pluginPath(path) && path.startsWith('content/')) || kit ? patches(path, data) : null;
      if (!cands?.length) continue;
      const crc = crc32(data), fits = cands.filter(c => c.size === data.length && c.crc === crc);
      if (!fits.length) continue;
      try { build(BEGIN, 0, Uint8Array.from([0, 0, 0, 0, 0, 0, 0, 0, ...new TextEncoder().encode(path + PATCH_EXT), 0])); }
      catch { continue; }                                          // (the .knp path must fit a BEGIN too)
      const have = await statFile(ask, path);
      if (kit && have && have.size === data.length && have.crc === crc) {   // the OP-1 has this kit already: nothing to send
        files.splice(i--, 1);
        kept.push(path);
        log(`${path}: already on the OP–1`);
        continue;
      }
      const c = have && fits.find(c => !c.keepOnly && c.base_size === have.size && c.base_crc === have.crc);
      if (!c) continue;
      let script;
      try { script = await c.load(); } catch (e) { log(`${path}: patch not loaded (${e.message}), sending the file`); continue; }
      const h = patchHeader(script);
      if (!h || h.baseSize !== have.size || h.baseCrc !== have.crc || h.size !== data.length || h.crc !== crc || script.length >= data.length) continue;
      files[i] = [path + PATCH_EXT, script];
      patched.push(path);
      log(`${path}: patch of the OP–1’s copy, ${script.length} bytes instead of ${data.length}`);
    }
  }
  if (files.length + deletes.length > UPDATE_FILES)                 // (said now, not after ten minutes of sending)
    throw coded(Error(`This update changes ${files.length + deletes.length} files, and the OP–1 takes ${UPDATE_FILES} at a time over USB. Install the downloaded firmware through the update menu instead.`), 'too-many');
  // compressed files (HELLO byte 5 bit 2): what goes over the wire per file, the same bytes again on a resume
  const z = !!(hello[1][5] & CAP2_COMPRESS) && compress !== false;
  const key = files.map(([p, d]) => `${p}:${d.length}:${crc32(d)}`).join('|') + JSON.stringify({deletes, off, z});
  if (resume.key !== key) resume.plain = [];
  const wireOf = (path, data) => {
    if (!z || path.length > Z_PATH || (resume.plain || []).includes(path)) return null;
    const stream = compressStream(data);
    return stream.length < data.length ? stream : null;
  };
  const wires = files.map(([p, d]) => wireOf(p, d));
  const wire = i => wires[i] || files[i][1];
  let total = files.reduce((n, _, i) => n + wire(i).length, 0);
  const dataMsg = (data, off) => Uint8Array.from([...u32(off), ...data.subarray(off, off + Math.min(USB_MAX_DATA, data.length - off))]);
  let first = 0, acked = 0;
  if (resume.key === key && resume.open) {                          // continue inside the file we stopped in
    const data = wire(resume.index);
    const r = await ask(DATA, dataMsg(data, resume.acked), dataTimeoutMs, dataTries);
    if (r && (r[0] === OK || r[0] === 5)) {                         // the OP-1 still has it open: its byte count
      first = resume.index; acked = rd32(r[1]);
      log(`continuing ${files[first][0]} at ${acked} bytes`);
    }
  }
  if (!first && !acked) {                                           // start over: staging on the OP-1 cleared
    if (!await ask(ABORT)) throw silent(ABORT);
    Object.assign(resume, {key, index: 0, open: false, acked: 0});
    // File removals are staged before the files, so the OP-1 applies them first (du_fw.c walks the staged list in
    // order): a retired port's file is gone before its replacement goes in. A resumed send staged them already.
    // Preset removals stay after the files: the apply's results (presets.js) are read in that order.
    await remove(deletes.filter(p => !presetPath(p) && !jsonPresetPath(p)));
  }
  let done = files.slice(0, first).reduce((n, _, i) => n + wire(i).length, 0);
  for (let i = first; i < files.length; i++) {
    const [path, orig] = files[i], data = wire(i), zipped = !!wires[i];
    // the OP-1 refused the stream (DATA 1, or END 1 / 4 / 6): it removed the staged copy, so the file goes again plain
    const unzip = () => { log(`${path}: the OP–1 refused the compressed copy, sending it as it is`); total += orig.length - data.length;
                          wires[i] = null; resume.plain = [...(resume.plain || []), path]; resume.open = false; acked = 0; i--; };
    if (!(i === first && acked)) {
      const name = new TextEncoder().encode(path);
      const r = await ask(BEGIN, zipped ? Uint8Array.from([...u32((Z_FLAG | orig.length) >>> 0), ...u32(crc32(orig)), ...name, 0, ...u32(data.length)])
                                        : Uint8Array.from([...u32(data.length), ...u32(crc32(data)), ...name, 0]));
      if (!r) throw silent(BEGIN);
      // BEGIN is not idempotent: "state" after a resend means the first BEGIN opened the file (ABORT came first)
      if (r[0] !== OK && !(r[0] === E_STATE && r[2])) throw Error(`${path}: refused (${statusText(r[0])})`);
      acked = 0;
    }
    Object.assign(resume, {index: i, open: true, acked});
    let next = acked, quiet = 0, at = 0, refused = false; const inflight = new Map();
    while (acked < data.length) {
      while (next < data.length && inflight.size < window) {
        stop();
        seq = (seq + 1) & 0x3FFF;
        if (window > 1) {                                           // spaced: one message per USB transfer
          at = Math.max(clock(), at + spacingMs);
          port.send(build(DATA, seq, dataMsg(data, next)), at);
        } else port.send(build(DATA, seq, dataMsg(data, next)));
        inflight.set(seq, next); next += Math.min(USB_MAX_DATA, data.length - next);
      }
      const r = await inbox.next(dataTimeoutMs);
      if (!r) {                                                     // lost: resend everything not confirmed
        if (++quiet >= dataTries) throw Error('The OP–1 stopped answering. Check the USB cable, then press Send again to continue.');
        if (window > 1) { window = 1; log('a reply went missing: going on with one message at a time'); }
        inflight.clear(); next = acked; continue;
      }
      quiet = 0;
      if (r[0] !== DATA || !inflight.has(r[1])) continue;           // stale reply from before a resync
      inflight.delete(r[1]);
      if (zipped && r[2] === 1) { refused = true; break; }
      if (r[2] !== OK && r[2] !== 5) throw Error(`${path}: data refused (${statusText(r[2])})`);
      const written = rd32(r[3]);
      if (r[2] === 5) { inflight.clear(); next = written; }         // gap (dropped message): resend from there
      acked = Math.max(acked, written);
      resume.acked = acked;
      progress(done + acked, total);
    }
    if (refused) { unzip(); continue; }
    const end = await ask(END);
    if (!end) throw Error('The OP–1 stopped answering. Check the USB cable, then press Send again.');
    if (zipped && [1, 4, 6].includes(end[0])) { unzip(); continue; }
    resume.open = false; resume.index = i + 1;
    if (end[0] !== OK) { resume.key = null; throw Error(`${path}: refused at the end (${statusText(end[0])})`); }
    done += data.length; acked = 0;
    log(`${path}: sent (${zipped ? `${data.length} bytes compressed from ${orig.length}` : `${data.length} bytes`})`);
  }
  await remove(deletes.filter(p => presetPath(p) || jsonPresetPath(p)));
  let final = ask, cmd = COMMIT;
  if (off) {                                                       // kennel: the switched-off list
    const s = session(port, {timeoutMs, tries, log});               // (from here on its inbox gets the replies)
    if (!(await s.hello()).plugins) throw Error('This OP–1 can only take a full update. Send the whole firmware instead.');
    await s.setOff(off); log(`switched off: ${off.length ? off.join(', ') : 'nothing'}`);
    final = async c => { const r = await s.ask(c); return [r[2], r[3]]; };
  }
  if (!files.length && !deletes.length) cmd = RESTART;              // nothing staged: only the restart
  if (apply) {                                                      // presets: in at once, no key, no restart
    const r = await final(PRESET_APPLY);
    if (!r) throw silent(PRESET_APPLY);
    resume.key = null;
    if (r[0] !== OK) throw Error(`The OP–1 refused the ${[...files.map(([p]) => p), ...deletes].every(songPath) ? 'song' : 'presets'} (${statusText(r[0])})`);
    log('applied on the OP–1');
    return {apply: rd32(r[1])};
  }
  log('confirm on the OP-1: T1 restart, T2 cancel');
  let asked = false;
  const since = now();                                              // the T1 / T2 wait is capped (CONFIRM_TIMEOUT_MS)
  for (;;) {
    const r = await final(cmd);
    if (!r) throw silent(cmd);
    if (r[0] === OK) { resume.key = null; return {patched, kept}; }
    if (r[0] === E_STATE && asked) { resume.key = null; throw Error(off !== undefined ? 'Cancelled on the OP–1. File installation was cancelled; plugin on/off choices are already saved for the next restart.' : 'Cancelled on the OP–1. No file changes were installed.'); }
    if (r[0] !== WAIT_KEY) { resume.key = null; throw Error(`The OP–1 refused the update (${statusText(r[0])})`); }
    if (!asked) { asked = true; confirm(); }
    if (now() - since >= confirmTimeoutMs) {                         // give up, and tell the OP-1: a later T1 must not install after this error
      resume.key = null;
      const gone = await ask(ABORT).catch(() => null);
      if (!gone || gone[0] !== OK) throw Error('No key press on the OP–1 within a minute, and the OP–1 did not confirm the cancel. Reconnect the OP–1 and send again.');
      throw Error('No key press on the OP–1 within a minute, so the update was cancelled. ' + (off !== undefined ? 'File installation was cancelled; plugin on/off choices are already saved for the next restart.' : 'No file changes were installed.') + ' Send again when ready.');
    }
    await new Promise(r => setTimeout(r, 300));
  }
}

// Web MIDI: the OP-1's input and output ports as a protocol port. Needs a SysEx grant.
// debug: log every message to the console (the page turns it on with ?debug in the URL)
export async function openWebMidi(nav = globalThis.navigator, debug = false, {signal} = {}) {
  const cancelled = () => Error('Cancelled connection. Nothing has been sent.');
  const wait = promise => !signal ? promise : new Promise((resolve, reject) => {
    const abort = () => { signal.removeEventListener('abort', abort); reject(cancelled()); };
    if (signal.aborted) { Promise.resolve(promise).catch(() => {}); reject(cancelled()); return; }
    signal.addEventListener('abort', abort, {once: true});
    Promise.resolve(promise).then(value => { signal.removeEventListener('abort', abort); if (signal.aborted) reject(cancelled()); else resolve(value); },
      error => { signal.removeEventListener('abort', abort); reject(error); });
  });
  if (!nav?.requestMIDIAccess) throw coded(Error("This browser can't talk to MIDI devices. Use Chrome, Edge or Firefox on a computer, or install the downloaded firmware as usual."), 'no-midi');
  let access;
  try { access = await wait(nav.requestMIDIAccess({sysex: true})); }
  catch { if (signal?.aborted) throw cancelled(); throw coded(Error('MIDI access was blocked. Allow it in the site settings, or install the downloaded firmware as usual.'), 'midi-denied'); }
  // the OP-1's own port: not a name that only contains the letters ("Loop1"), and an OP-1 field only when there is no other
  const field = p => /op-?1 ?f/i.test(p.name);
  const find = ports => [...ports.values()].filter(p => p.state !== 'disconnected' && /(^|[^a-z])op-?1(?!\d)/i.test(p.name || '')).sort((a, b) => field(a) - field(b))[0];
  const output = find(access.outputs), input = find(access.inputs);
  if (!output || !input) {
    const error = coded(Error('No OP–1 found. Connect it by USB and try again.'), 'no-port');
    error.hint = 'If you just confirmed an update, wait for the tape screen. If it is already connected, unplug the USB cable and plug it back in.';
    throw error;
  }
  // Open both ports and start listening before the first message: setting onmidimessage opens the input
  // asynchronously, and the OP-1's reply to HELLO can arrive before it is open (then each try waits for its timeout).
  let cb = null; const early = [];
  const hex = d => [...d].slice(0, 16).map(b => b.toString(16).padStart(2, '0')).join(' ');
  const receive = e => { if (debug && e.data[0] !== 0xF8) console.log('op1push in', hex(e.data)); if (cb) cb(e.data); else early.push(e.data); };
  input.onmidimessage = receive;
  try { await wait(Promise.all([input.open(), output.open()])); }
  catch (error) {                                                 // Windows: another program has the port
    if (input.onmidimessage === receive) input.onmidimessage = null;
    throw signal?.aborted ? error : coded(Error(BUSY_TEXT), 'port-busy');
  }
  return {
    name: output.name,
    watchConnection: f => {
      const changed = () => f(input.state !== 'disconnected' && output.state !== 'disconnected');
      access.addEventListener('statechange', changed);
      return () => access.removeEventListener('statechange', changed);
    },
    // at: a performance.now() time to send at (window > 1 only); without it the message goes out at once, as always
    send: (bytes, at) => { if (debug) console.log('op1push out', hex(bytes), bytes.length); if (at === undefined) output.send(bytes); else output.send(bytes, at); },
    onSysex: f => { cb = f; early.splice(0).forEach(f); },
    close: () => { if (input.onmidimessage === receive) input.onmidimessage = null; }
  };
}

// ---- Inventory (kennel firmware, kennel docs/inventory.md): what is on the OP-1 and what its boot decided ----
// LIST pages through a text the OP-1 builds once per boot; OFF_GET / OFF_SET read and write the switched-off list
// ("kennel.off", applied at the next boot). HELLO's byte 4 says whether the firmware has them: stock 2.x devupd
// builds answer with 4 bytes, and then list() / getOff() return null and setOff() returns false.
export const LIST = 7, OFF_GET = 8, OFF_SET = 9, DELETE = 10, RESTART = 11, CAP_INVENTORY = 1, CAP_PLUGINS = 2, OFF_MAX = 1023;
// core patches (kennel docs: devupd du.h): STAT reads the CRC of the OP-1's own OP1_vdk.ldr; CORE_PATCH is staged
// and applied to it at the restart, so a new core needs no R246 (docs/sysex-update.md "Core patches")
export const STAT = 12, CAP_PATCH = 4, CORE_PATCH = 'OP1_vdk.ldr.knp', STAT_MAX = 0x40000;
// READ (HELLO byte 6 = capability word 3, bit 1; kennel devupd du.h "READ"): a user kit's sample, read only, for the backups now
// that disk mode shows kits without audio (kitmirror.js). Path "kit/<folder>/<name>". op 0: the CRC over up to STAT_MAX
// bytes (chained, as STAT); op 1: 64 bytes from an offset. Nothing else on the OP-1 can be read this way.
export const READ = 20, CAP3_READ = 1, READ_CHUNK = 64;
const OFF_CHUNK = 64;
const E_OFFSET = 5;
// the LIST text -> {core: {start, len, crc} or null, records: [...]}; the header's core field: CRC of the running
// core's code and constants (compare ldrRangeCrc of a build's OP1_vdk.ldr)
export function parseInventory(text) {
  const lines = text.split('\n'), head = lines[0].split('\t');
  if (head[0] !== 'kennel-inventory 1') throw Error('Unknown inventory format from the OP–1');
  const c = (head.find(f => f.startsWith('core ')) || '').split(' ');
  const core = c.length === 4 ? {start: parseInt(c[1], 16), len: parseInt(c[2], 16), crc: parseInt(c[3], 16) >>> 0} : null;
  const pc = (head.find(f => f.startsWith('presets ')) || '').split(' ');   // 'presets N cap C' (newer kennel cores)
  const presets = pc.length === 4 && pc[2] === 'cap' ? {count: parseInt(pc[1], 10), cap: parseInt(pc[3], 10)} : null;
  const ma = (head.find(f => f.startsWith('memory arena ')) || '').split(' ');   // 'memory arena <used> <room> decl ...' (hex bytes of the code arena)
  const arena = ma.length >= 4 && /^[0-9a-f]+$/i.test(ma[2]) && /^[0-9a-f]+$/i.test(ma[3]) ? {used: parseInt(ma[2], 16), room: parseInt(ma[3], 16)} : null;
  // 'space <ready> <full1> <total> <free> <sounds> <tape 1> .. <tape 4>' (hex bytes; kennel kn_inv.c): what the tapes take
  const sp = (head.find(f => f.startsWith('space ')) || '').split(' '), hex = i => parseInt(sp[i], 16);
  const space = sp.length === 10 ? {ready: sp[1] === '1', full1: sp[2] === '1', total: hex(3), free: hex(4), sounds: hex(5), tapes: [6, 7, 8, 9].map(hex)} : null;
  return {presets, arena, space, core: core && core.len ? core : null, records: lines.slice(1).filter(l => l).map(l => {
    const [kind, name, source, path, version, author, size, crc, state, claims, reason, scr] = l.split('\t');
    // '<svg> <cost> <l|e>' (hex bytes; kennel kn_inv.c, cores after 3.4 beta 28): the screen SVG in the file, what its parsed page takes of
    // the drawing memory (0: not parsed since the start), and l for a page that is only parsed while it is in use
    const sm = /^([0-9a-f]{8}) ([0-9a-f]{8}) ([le])$/.exec(scr || ''), screen = sm && {svg: parseInt(sm[1], 16), cost: parseInt(sm[2], 16), lazy: sm[3] === 'l'};
    let list = (claims ? claims.split(',') : []).map(c => ({name: c.slice(1), state: {'+': 'won', '!': 'lost', '~': 'none'}[c[0]] || 'none'}));
    // the plugin bridge's files carry their manifest's CPU figure as a "cpu N" line (plan D8: shown, never a claim)
    const cpu = source === 'foreign' ? list.find(c => /^cpu \d+$/.test(c.name))?.name.slice(4) ?? null : null;
    if (source === 'foreign') list = list.filter(c => !/^cpu /.test(c.name));
    // a bridge file goes by its path: the inventory cuts the manifest id at 15 characters, so two files could share a name
    return {kind, name: source === 'foreign' && path ? path : name, source, path, version, author, size: +size, crc: parseInt(crc, 16) >>> 0, state, reason: reason || '',
            claims: list, ...(screen ? {screen} : {}), ...(source === 'foreign' ? {cpu: cpu === null ? null : +cpu, id: name} : {})};
  })};
}
// the OP-1's last boot put its plugins in the small fixed 2.5 MiB range instead of the full plugin memory (kennel
// kn_boot.c arena_init: when heap 0 refused the block, or before 2026-12-12 past 128 files), so files were left out
// below 100 %. It matters only when the page's own estimate (pageNeed) is larger
export const ARENA_FIXED = 0x280000;
export function arenaShort(arena, pageNeed = 0) {
  return !!arena && arena.room === ARENA_FIXED && pageNeed > ARENA_FIXED;
}
// the OP-1's last boot refused files for plugin memory (kennel kn_boot.c "plugin memory full")
export function arenaFull(inv) {
  return !!inv?.records?.some(r => /plugin memory full/.test(r.reason || ''));
}
// STAT (capability 4; content/ paths with 8): {size, crc} of a whole file on the OP-1, the CRC chained over 256 KB reads;
// null when the OP-1 can't read it (no such file) or it changed size while read. ask(cmd, payload) -> [status, payload]
// or null (no answer). strict: a refusal throws (the core file must be there).
async function statFile(ask, path, strict = false) {
  const name = new TextEncoder().encode(path);
  let off = 0, crc = 0, size = 0;
  for (;;) {
    const r = await ask(STAT, Uint8Array.from([...u32(off), ...u32(STAT_MAX), ...u32(crc), ...name, 0]));
    if (!r) throw coded(Error(NO_UPDATE_TEXT), 'no-reply', STAT);
    if (r[0] !== OK) { if (strict) throw Error(`The OP–1 couldn't read its firmware file (${statusText(r[0])})`); return null; }
    size = rd32(r[1]); crc = rd32(r[1].subarray(4)); const n = rd32(r[1].subarray(8));
    off += n;
    if (!n || off >= size) break;                                  // (the whole file read: no empty last read)
  }
  return off === size ? {size, crc} : null;
}
// a protocol session on a port: one message in flight, every reply matched by command and sequence number
export function session(port, {timeoutMs = 3000, tries = 5, log = () => {}, signal} = {}) {
  const inbox = new Inbox(port);
  let seq = 0, hello = null;
  async function ask(cmd, payload) {
    for (let t = 0; t < tries; t++) {
      if (signal?.aborted) throw Error('Cancelled device read.');
      seq = (seq + 1) & 0x3FFF; const want = seq;
      port.send(build(cmd, want, payload));
      for (;;) {
        const r = await inbox.next(timeoutMs, signal);
        if (!r) break;
        if (r[0] === cmd && r[1] === want) return r;
      }
    }
    throw coded(Error(NO_UPDATE_TEXT), 'no-reply', cmd);
  }
  const s = {
    ask,
    async hello() {                                                // {version, inventory, plugins}
      if (!hello) {
        const r = await ask(HELLO), caps = r[3].length > 4 ? r[3][4] : 0, caps2 = r[3].length > 5 ? r[3][5] : 0;
        hello = {version: rd32(r[3]), inventory: !!(caps & CAP_INVENTORY), plugins: !!(caps & CAP_PLUGINS), patch: !!(caps & CAP_PATCH),
                 presets: !!(caps & CAP_PRESETS), presetsLive: !!(caps & CAP_PRESET_LIVE), dxBanks: !!(caps & CAP_DX_BANKS),
                 foreign: !!(caps & CAP_FOREIGN), tunerScl: !!(caps2 & CAP2_TUNER_SCL), ampCab: !!(caps2 & CAP2_AMP_CAB), hitsWav: !!(caps2 & CAP2_HITS_WAV), filePatch: !!(caps & CAP_FILE_PATCH),
                 compress: !!(caps2 & CAP2_COMPRESS), fxPresets: !!(caps2 & CAP2_FX_PRESETS),
                 morePresets: !!(caps2 & CAP2_FX_PRESETS) && !!(caps2 & CAP2_MORE_PRESETS),
                 read: !!((r[3].length > 6 ? r[3][6] : 0) & CAP3_READ),
                 songs: !!((r[3].length > 6 ? r[3][6] : 0) & CAP3_SONGS),
                 shortcuts: !!((r[3].length > 6 ? r[3][6] : 0) & CAP3_SHORTCUTS)};
        log(`OP–1 update protocol ${hello.version}${hello.inventory ? ', inventory' : ''}`);
      }
      return hello;
    },
    async coreFile() {                                             // {size, crc} of the OP-1's OP1_vdk.ldr, or null
      if (!(await s.hello()).patch) return null;
      return statFile(async (cmd, payload) => { const r = await ask(cmd, payload); return [r[2], r[3]]; }, 'OP1_vdk.ldr', true);
    },
    // a user kit's sample as the OP-1 stores it (16-bit mono, little-endian), checked against the OP-1's CRC; null when
    // the OP-1 can't (no READ: an older core). path: "kit/<folder>/<name>" (kitmirror.js readPath). onBytes(n) per chunk.
    async readKit(path, {onBytes} = {}) {
      if (!(await s.hello()).read) return null;
      const name = new TextEncoder().encode(path);
      let off = 0, crc = 0, size = 0;
      for (;;) {                                                   // op 0: size and CRC, chained over STAT_MAX reads
        const r = await ask(READ, Uint8Array.from([0, ...u32(off), ...u32(STAT_MAX), ...u32(crc), ...name, 0]));
        if (r[2] !== OK) throw Error(`The OP–1 couldn't read the kit ${path.slice(4)} (${statusText(r[2])})`);
        size = rd32(r[3]); crc = rd32(r[3].subarray(4)); const n = rd32(r[3].subarray(8));
        off += n;
        if (!n || off >= size) break;
      }
      const out = new Uint8Array(size);
      for (let at = 0; at < size;) {                               // op 1: the bytes
        const r = await ask(READ, Uint8Array.from([1, ...u32(at), ...name, 0]));
        if (r[2] !== OK || rd32(r[3]) !== size || rd32(r[3].subarray(4)) !== at) throw Error(`Reading the kit ${path.slice(4)} failed (${statusText(r[2])})`);
        const d = r[3].subarray(8);
        if (!d.length) throw Error(`Reading the kit ${path.slice(4)} failed (no data)`);
        out.set(d.subarray(0, size - at), at); at += d.length; onBytes?.(d.length);
      }
      if (crc32(out) !== crc) throw Error(`The kit ${path.slice(4)} changed while it was read. Try again.`);
      return out;
    },
    async presetAsk(what, from) {                                  // PRESET_LIST: the payload after the status
      const r = await ask(PRESET_LIST, Uint8Array.from([what, ...u32(from)]));
      if (r[2] !== OK) throw Error(`The OP–1 refused the preset list (${statusText(r[2])})`);
      return r[3];
    },
    // [{kind, folder, name, sampler, cut}] or null. cut: a row too long for one record, its folder and name shortened
    // (a fourth field "c"); out.incomplete: an older OP-1 stopped on such a row, so the rest of that list is missing.
    // With HELLO byte 5 bit 32 also the FX presets (what 4): kind 'fx', folder = the FX type; with bit 4 too the LFO
    // (what 5, kind 'lfo') and sequencer presets (what 6 'seq-synth', 7 'seq-drum'), folder = the LFO / sequencer type.
    async presets() {
      const h = await s.hello();
      if (!h.presetsLive) return null;
      const out = [];
      for (const [what, kind] of [[0, 'synth'], [1, 'drum'], ...(h.fxPresets ? [[4, 'fx']] : []),
                                   ...(h.morePresets ? [[5, 'lfo'], [6, 'seq-synth'], [7, 'seq-drum']] : [])]) {
        let from = 0;
        for (;;) {
          const p = await s.presetAsk(what, from), last = rd32(p);
          for (const line of new TextDecoder().decode(p.subarray(5)).split('\n').filter(l => l)) {
            const [folder, name, t, c] = line.split('\t');
            if (name === undefined || t === undefined) continue;   // a broken record: left out
            out.push({kind, folder, name, sampler: t === 's', cut: c === 'c'});
          }
          if (!p[4]) break;
          if (last === from) { out.incomplete = true; break; }
          from = last;
        }
      }
      return out;
    },
    // the shortcuts' table as bytes, after setting it when there is a payload (shortcuts.js encode / decode); null: an older OP-1
    async shortcuts(payload = new Uint8Array(0)) {
      if (!(await s.hello()).shortcuts) return null;
      const r = await ask(SHORTCUTS, payload);
      if (r[2] !== OK) throw Error('The OP–1 didn’t take these shortcuts. Nothing was changed.');
      return r[3];
    },
    // the MIDI songs: {sw: 'on' | 'off' | 'none' (the MIDI SEQ switch; none: no MIDI sequencer), open: a file name or '.',
    // songs: [{file ('.' = Song 1), name, bpm, length (tape samples); 0 = not known}]}, or null (an older OP-1)
    async songs() {
      if (!(await s.hello()).songs) return null;
      const out = {sw: 'none', open: '.', songs: []};
      for (let from = 0, k = 0; k < 200; k++) {
        const p = await s.presetAsk(8, from), next = rd32(p), row = new TextDecoder().decode(p.subarray(5)).split('\n')[0].split('\t');
        if (!from) { out.sw = row[0]; out.open = row[1] || '.'; }
        else if (row.length > 3) out.songs.push({file: row[0], name: row[1] || row[0], bpm: +row[2] / 256 || 0, length: +row[3] || 0});
        if (!p[4] || next <= from) break;
        from = next;
      }
      return out;
    },
    async presetResults() {                                        // {apply, running, results: [code per sent file]}
      const p = await s.presetAsk(2, 0), n = p[5], results = [...p.subarray(6)];
      while (results.length < n) results.push(...(await s.presetAsk(2, results.length)).subarray(6));
      return {apply: rd32(p), running: !!p[4], results: results.slice(0, n)};
    },
    async presetCounts() {                                         // {synth, sampler, drum}: {have, cap (null: unknown)}
      const p = await s.presetAsk(3, 0), v = i => p[i] | p[i + 1] << 8, c = i => v(i) === 0xFFFF ? null : v(i);
      return {synth: {have: v(0), cap: c(2)}, sampler: {have: v(4), cap: c(6)}, drum: {have: v(8), cap: c(10)}};
    },
    async list() {                                                 // [{kind, name, source, path, ..., claims}] or null
      return (await s.inventory())?.records ?? null;
    },
    async inventory() {                                            // {core, records} or null
      if (!(await s.hello()).inventory) return null;
      const parts = []; let got = 0, total = Infinity;
      while (got < total) {
        const r = await ask(LIST, Uint8Array.from(u32(got)));
        if (r[2] !== OK) throw Error(`The OP–1 refused the inventory request (${statusText(r[2])})`);
        total = rd32(r[3]);
        const chunk = r[3].subarray(4);
        if (!chunk.length && got < total) throw Error('Inventory reply without data');
        parts.push(chunk); got += chunk.length;
      }
      const all = new Uint8Array(got); let o = 0;
      for (const p of parts) { all.set(p, o); o += p.length; }
      return parseInventory(new TextDecoder().decode(all));
    },
    // the header's tape space again: reading the list made the OP-1 count anew, so wait up to ~2.5 s for that. was: the
    // numbers so far, kept when the OP-1 doesn't answer
    async space(was) {
      try {
        for (let k = 0; k < 8; k++) {
          let text = '';
          while (!text.includes('\n')) {
            const r = await ask(LIST, Uint8Array.from(u32(text.length)));
            if (r[2] !== OK || r[3].length < 5) return was;
            text += new TextDecoder().decode(r[3].subarray(4));
          }
          was = parseInventory(text.slice(0, text.indexOf('\n') + 1)).space || was;
          if (was.ready) break;
          await new Promise(r => setTimeout(r, 300));
        }
      } catch { /* the panel says it is still counting */ }
      return was;
    },
    async getOff({atBoot = false} = {}) {                          // names switched off (stored, or in effect), or null
      if (!(await s.hello()).inventory) return null;
      let text = '', total = Infinity;
      while (text.length < total) {
        const r = await ask(OFF_GET, Uint8Array.from([atBoot ? 1 : 0, text.length & 0xFF, text.length >> 8]));
        if (r[2] !== OK) throw Error(`Reading the switched-off list failed (${statusText(r[2])})`);
        total = rd32(r[3]);
        const chunk = r[3].subarray(4);
        if (!chunk.length && text.length < total) throw Error('Switched-off list reply without data');
        text += new TextDecoder().decode(chunk);
      }
      return text.split(',').filter(n => n);
    },
    async setOff(names) {                                          // store the list (next boot); false: not supported
      const v = names.join(',');
      if (names.some(n => !/^[A-Za-z0-9 ._:-]+$/.test(n))) throw Error('A name has characters the OP–1 does not allow');
      if (v.length > OFF_MAX) throw Error(`The switched-off list is longer than ${OFF_MAX} characters`);
      if (!(await s.hello()).inventory) return false;
      const bytes = new TextEncoder().encode(v);
      let at = 0;
      do {
        const n = Math.min(OFF_CHUNK, bytes.length - at);
        const r = await ask(OFF_SET, Uint8Array.from([at & 0xFF, at >> 8, bytes.length & 0xFF, bytes.length >> 8, ...bytes.subarray(at, at + n)]));
        const have = r[3].length >= 2 ? r[3][0] | r[3][1] << 8 : 0;
        if (r[2] === OK) at += n;
        else if (r[2] === E_OFFSET) at = have;                     // a reply was lost: the OP-1 says where it is
        else throw Error(`Storing the switched-off list failed (${statusText(r[2])})`);
      } while (at < bytes.length);
      const back = await s.getOff();                               // read back: the stored list is what we sent
      if (back.join(',') !== names.filter(n => n).join(',')) throw Error('The OP–1 stored a different switched-off list');
      return true;
    }
  };
  return s;
}
// everything the page needs from a kennel OP-1 in one session: {records, core, plugins, off, offBoot}, or null without
// the inventory. plugins: the OP-1 takes single plugin files (DELETE, RESTART, plugins/ paths)
export async function readInventory(port, opts) {
  const s = session(port, opts);
  const inv = await s.inventory();
  if (!inv) return null;
  if (inv.space) inv.space = await s.space(inv.space);
  return {...inv, plugins: (await s.hello()).plugins, patch: (await s.hello()).patch, presetsLive: (await s.hello()).presetsLive,
          dxBanks: (await s.hello()).dxBanks, tunerScl: (await s.hello()).tunerScl, ampCab: (await s.hello()).ampCab, hitsWav: (await s.hello()).hitsWav, foreign: (await s.hello()).foreign, filePatch: (await s.hello()).filePatch,
          off: await s.getOff(), offBoot: await s.getOff({atBoot: true})};
}
export const list = (port, opts) => session(port, opts).list();
export const readCoreFile = (port, opts) => session(port, opts).coreFile();
export const getOff = (port, opts) => session(port, opts).getOff(opts);
export const setOff = (port, names, opts) => session(port, opts).setOff(names);

// ---- Single plugin files (kennel, HELLO capability 2): what to send, delete and switch off ----
const KINDS = {1: 'synth', 2: 'fx', 3: 'feature'};
// what a .knl or .op1p file says: {name, kind, crc (the CRC it carries, as LIST reports it), claims, author, version}
// A .knl's header: after the screen SVG's NUL and the per-panel SVG chunks ('K' 'V' code 0 | u32 size | text | NUL),
// on the next 4-byte boundary, as kennel's loader finds it (kn_load.c header_offset / skip_svg_chunks). svgEnd: the end
// of the screen SVG and its chunks (0 without a screen). A malformed chunk ends the walk, and the KNPL check then fails.
export function knlHeader(d) {
  if (d[0] !== 0x3C) return {h: 0, svgEnd: 0};
  let p = 0;
  while (p < d.length && d[p]) p++;
  p++;
  while (p + 8 <= d.length && d[p] === 0x4B && d[p + 1] === 0x56) {
    const n = (d[p + 4] | d[p + 5] << 8 | d[p + 6] << 16 | d[p + 7] << 24) >>> 0;
    if (d[p + 3] || n < 10 || n > 1 << 22 || p + n > d.length || d[p + n - 1]) break;
    p += n;
  }
  return {h: (p + 3) & ~3, svgEnd: Math.min(p, d.length)};
}
export function pluginInfo(path, d) {
  const id = path.split('/').pop().replace(/\.(knl|op1p)$/i, '');
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength), cstr = (o, max) => {
    let e = o; while (e < Math.min(d.length, o + max) && d[e]) e++;
    return new TextDecoder().decode(d.subarray(o, e));
  };
  if (path.endsWith('.opmod')) {                                   // the plugin bridge: named by its path, as parseInventory names it
    const m = opmodManifest(d);
    return {name: path, savedName: m.id || id, kind: 'fx', crc: dv.getUint32(12, true), claims: [], claimsKnown: true,
            author: m.author || '', version: m.version || '', size: d.length};
  }
  if (path.endsWith('.op1p')) {                                    // trailer: magic, bin_off, bin_len, crc32
    const t = d.length - 16, bin = dv.getUint32(t + 4, true);
    return {name: id, savedName: cstr(bin + 16, 16), kind: dv.getUint32(bin + 12, true) === 1 ? 'fx' : 'synth', crc: dv.getUint32(t + 12, true),
            claims: [], claimsKnown: false, author: '', version: '', size: d.length};
  }
  const {h} = knlHeader(d);                                        // .knl: header after the screen SVG and its chunks
  if (cstr(h, 4) !== 'KNPL') throw Error(`${path}: not a kennel plugin file`);
  const info = {name: id, savedName: cstr(h + 20, 16), kind: KINDS[d[h + 18]] || '-', crc: dv.getUint32(h + 12, true),
                claims: [], claimsKnown: false, author: '', version: '', size: d.length};
  for (let e = dv.getUint32(h + 140, true); e && e + 4 <= d.length;) {   // extension table: tag, length, bytes
    const tag = dv.getUint16(e, true), n = dv.getUint16(e + 2, true);
    if (!tag) break;
    const v = d.subarray(e + 4, e + 4 + n);
    if (tag === 1) { info.claims = new TextDecoder().decode(v).split('\0').filter(c => c); info.claimsKnown = true; }
    if (tag === 2) info.author = cstr(e + 4, n);
    if (tag === 3) info.version = cstr(e + 4, n);
    e += 4 + ((n + 3) & ~3);
  }
  return info;
}
// an .opmod's manifest lines as {key: first value} (the header's offset 0x10 / length 0x14); {} when it has none
export function opmodManifest(d) {
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength), out = {};
  if (d.length < 0x60 || dv.getUint32(0, true) !== 0x444D504F) return out;
  const at = dv.getUint32(0x10, true), n = dv.getUint32(0x14, true);
  if (at + n > d.length) return out;
  for (const line of new TextDecoder().decode(d.subarray(at, at + n)).split('\n')) {
    const m = /^(\S+)\s+(.*?)\s*$/.exec(line);
    if (m && !m[1].startsWith('#') && !(m[1] in out)) out[m[1]] = m[2];
  }
  return out;
}
// ---- Your own plugin files (BYOP): the loader's checks (kennel kn_load.c kn_parse, plugload/op1p_load.c op1p_parse)
// on the page, so a file the OP-1 would skip at boot is refused before it is sent ----
export const PLUGIN_API = 3;                                       // OP1_PLUGIN_API, synth_sdk/op1_plugin.h: a .knl may be OLDEST..this
export const PLUGIN_API_OLDEST = 1;                                // OP1_PLUGIN_API_OLDEST
export const OP1P_API = 1;                                         // plugload/op1p_load.h OP1P_API: the .op1p format's own, not OP1_PLUGIN_API
export const PLUGIN_MAX = 0x80000;                                // kn_boot.c KN_FILE_MAX before kn_mem.h: loader limit, not transport limit
// the release's own core says its limit (release.json plugin_max, kn_mem.h KN_FILE_MAX: 1 MiB from 2026-10-21); own files
// only reach an OP-1 running that core (a core mismatch sends the whole update first), so older cores keep 512 KB
export const sizeText = n => n >= 0x100000 && n % 0x100000 === 0 ? `${n / 0x100000} MB` : `${Math.round(n / 1024)} KB`;
const crcSkipping = (d, at) => { const c = d.slice(); c.fill(0, at, at + 4); return crc32(c); };
// fileName, bytes -> {path: plugins/<type name>.knl|.op1p, info (pluginInfo)}; throws an Error that says what's wrong
export function checkPlugin(fileName, d, max = PLUGIN_MAX) {
  const ext = /\.op1p$/i.test(fileName) ? 'op1p' : /\.knl$/i.test(fileName) ? 'knl' : null;
  const bad = why => Error(`${fileName}: ${why}`);
  if (!ext) throw bad('not a plugin file (.knl or .op1p)');
  if (d.length < 16 || (ext === 'knl' && d.length % 4)) throw bad('the file is cut short or damaged');   // .knl is padded, op1r's .op1p isn't
  if (d.length > max) throw bad(`too big to load (${sizeText(max)} at most)`);
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  let name, svgEnd = 0;
  try {
    if (ext === 'op1p') {
      const t = d.length - 16, binOff = dv.getUint32(t + 4, true), binLen = dv.getUint32(t + 8, true);
      if (dv.getUint32(t, true) !== 0x5431504F) throw bad('not an op1r plugin file');
      if (binOff % 4 || binOff > t || binLen > t - binOff || binLen < 76) throw bad('the file is cut short or damaged');
      if (crc32(d.subarray(binOff, binOff + binLen)) !== dv.getUint32(t + 12, true)) throw bad('damaged (CRC mismatch)');
      if (dv.getUint32(binOff, true) !== 0x5031504F) throw bad('not an op1r plugin file');
      if (dv.getUint32(binOff + 4, true) !== 1 || dv.getUint32(binOff + 8, true) !== OP1P_API) throw bad('built for a different core');
      if (dv.getUint32(binOff + 12, true) > 1) throw bad('not a synth or an effect');
      name = new TextDecoder().decode(d.subarray(binOff + 16, binOff + 32)).replace(/\0[\s\S]*$/, '');
      if (!/^[a-z0-9 _-]{1,15}$/.test(name)) throw bad('the plugin name is invalid');
      while (svgEnd < binOff && d[svgEnd]) svgEnd++;
    } else {
      const k = knlHeader(d), h = k.h;
      svgEnd = k.svgEnd;
      if (h + 144 > d.length || new TextDecoder().decode(d.subarray(h, h + 4)) !== 'KNPL') throw bad('not a kennel plugin file');
      if (dv.getUint16(h + 4, true) !== 1) throw bad('plugin format not supported');
      if (dv.getUint16(h + 6, true) < 144 || h + dv.getUint16(h + 6, true) > d.length) throw bad('the file is cut short or damaged');
      if (dv.getUint32(h + 8, true) !== d.length) throw bad('the file is cut short or damaged');
      if (crcSkipping(d, h + 12) !== dv.getUint32(h + 12, true)) throw bad('damaged (CRC mismatch)');
      const api = dv.getUint16(h + 16, true);
      if (api < PLUGIN_API_OLDEST || api > PLUGIN_API) throw bad('built for a different core');
      if (d[h + 18] < 1 || d[h + 18] > 3) throw bad('not a synth, an effect or a feature');
      if (d[h + 19] > 31) throw bad('invalid header (order)');
      const nm = d.subarray(h + 20, h + 36), len = nm.indexOf(0);
      if (len < 1 || nm.subarray(0, len).some(c => c < 0x20 || c > 0x7E)) throw bad('the plugin name is invalid');
      name = new TextDecoder().decode(nm.subarray(0, len));
    }
  } catch (e) {
    if (e instanceof RangeError) throw bad('the file is cut short or damaged');
    throw e;
  }
  // R246's SVG parser hangs the boot on numbers with more than 4 decimals (the workshop builder refuses them too)
  if (svgEnd && /\d\.\d{5,}/.test(new TextDecoder().decode(d.subarray(0, svgEnd))))
    throw bad('its screen has numbers with more than 4 decimals, which stop the OP–1 at boot. Round them in the SVG');
  // kennel's naming rule (plugin-format.md "Names"): the id is the shown name with spaces as underscores, [a-z0-9_-],
  // at most 15 characters; the file is <id>.knl / .op1p
  const id = name === 'drum+' ? 'drumplus' : name.replace(/ /g, '_');
  if (!/^[a-z0-9_-]{1,15}$/.test(id)) throw bad(`its name "${name}" doesn't follow the plugin naming rule (lowercase letters, digits, spaces, - and _)`);
  return {path: `plugins/${id}.${ext}`, info: pluginInfo(`plugins/${id}.${ext}`, d)};
}

// CRC-32 of the bytes an OP1_vdk.ldr loads into start .. start + len, or null if its blocks don't cover all of them.
// A kennel core with a far code block (link.ld .kn_far2_text, loaded at 0x02B00000 since 2026-12-17) reports one
// identity over two ranges: kn_inv.c continues the CRC over that block and counts it in len (release.core_identity
// does the same), so when the LDR loads bytes at 0x02B00000 the window part is len minus the block's length.
const KN_FAR2_LO = 0x02B00000;
function ldrBytes(ldr, start, len) {
  const out = new Uint8Array(len), have = new Uint8Array(len);
  const dv = new DataView(ldr.buffer, ldr.byteOffset, ldr.byteLength);
  for (let o = 0; o + 16 <= ldr.length;) {
    const flags = dv.getUint16(o, true), addr = dv.getUint32(o + 4, true), count = dv.getUint32(o + 8, true);
    o += 16;
    const fill = flags & 0x100;
    for (let a = Math.max(addr, start); a < Math.min(addr + count, start + len); a++) {
      out[a - start] = fill ? 0 : ldr[o + a - addr]; have[a - start] = 1;
    }
    if (!fill) o += count;
  }
  return have.every(b => b) ? out : null;
}
function ldrFarLen(ldr) {                       // bytes of the loaded (not fill) block at KN_FAR2_LO, 0 if none
  const dv = new DataView(ldr.buffer, ldr.byteOffset, ldr.byteLength);
  for (let o = 0; o + 16 <= ldr.length;) {
    const flags = dv.getUint16(o, true), addr = dv.getUint32(o + 4, true), count = dv.getUint32(o + 8, true);
    o += 16;
    if (!(flags & 0x100)) { if (addr === KN_FAR2_LO) return count; o += count; }
  }
  return 0;
}
export function ldrRangeCrc(ldr, start, len) {
  const far = ldrFarLen(ldr);
  if (far > 0 && far < len) {
    const a = ldrBytes(ldr, start, len - far), b = ldrBytes(ldr, KN_FAR2_LO, far);
    if (!a || !b) return null;
    const both = new Uint8Array(len); both.set(a); both.set(b, a.length);
    return crc32(both);
  }
  const out = ldrBytes(ldr, start, len);
  return out ? crc32(out) : null;
}
// Compare only conventional numeric release versions. Unknown/prerelease labels are not ordered.
export function comparePluginVersions(a, b) {
  const parse = v => /^v?\d+(?:\.\d+){0,3}$/.test(v || '') ? v.replace(/^v/, '').split('.').map(Number) : null;
  const x = parse(a), y = parse(b);
  if (!x || !y || [...x, ...y].some(n => !Number.isSafeInteger(n))) return null;
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0) ? -1 : 1;
  }
  return 0;
}
// The plan for a kennel OP-1 whose core matches the build: inv from readInventory, wanted = the build's plugin files
// ([[path, bytes]]). Files with the same path and CRC stay; changed or new ones are sent; content/ plugin files the
// build no longer has are removed (plugins/ files the user added by hand stay). Claims: every plugin that will run
// is checked; where two want the same page, view or key combo, one keeps it (winners[claim], else the one that has
// it now, else a built-in, else the first by name) and the others are switched off.
// Your own files built into a firmware sit at content/<name> (runtime.add_own), beside the release's files, not at plugins/ or
// opus/: ownContentPath is that path, ownTwin the path an own file counts as when the OP-1 (inventory) or this send's build
// (wanted) already holds the same bytes there, so the review keeps it instead of deleting it and sending a second copy.
export const ownContentPath = p => 'content/' + String(p).split('/').pop();
export function ownTwin(p, d, inv, wanted = [], drop = []) {
  const cp = ownContentPath(p);
  if (cp === p || drop.includes(p) || (inv?.records || []).some(r => r.path === p)) return p;
  let crc;
  try { crc = pluginInfo(cp, d).crc; } catch { return p; }
  // an .opmod whose name an earlier build bundled (the LizardMan starter pack, fetched from oplug1 since 2026-11-30) and that the
  // OP-1 still holds at content/ is updated where it is: one name, one file, the same path a firmware build gives it
  if (/\.opmod$/.test(p) && (inv?.records || []).some(r => r.path === cp)) return cp;
  const held = (inv?.records || []).some(r => r.path === cp && r.crc === crc && r.state !== 'failed');
  return held || wanted.some(([wp, wd]) => wp === cp && wd.length === d.length && pluginInfo(wp, wd).crc === crc) ? cp : p;
}
// The own files a firmware build takes: [[plugins/ or opus/ path, bytes, file name]] -> [[file name, bytes]] for runtime.patch
// (own=). shipped: the file names (content/<name>) the chosen workshop plugins ship; ticked: those plugins' names (catalog ids);
// retired: {content/ path: ...} the retired ports. An own file named like a ticked workshop plugin is refused (the
// loader keeps one file a name); one named like an unticked plugin takes its place, the build leaves that file out.
export function ownBuildFiles(own, {shipped = new Set(), ticked = new Set(), retired = {}} = {}) {
  const out = [], seen = new Set();
  for (const [p, d] of own) {
    const name = String(p).split('/').pop(), stem = name.replace(/\.(knl|op1p|opmod)$/, ''), opmod = name.endsWith('.opmod');
    const info = pluginInfo(p, d);
    const clash = [...shipped].some(n => n === name || (!opmod && !n.endsWith('.opmod') && n.replace(/\.(knl|op1p)$/, '') === stem)) || (!opmod && ticked.has(info.name));
    if (clash) throw Error(`Your plugin “${opmod ? stem : info.name}” has the same name as a plugin you have ticked in the workshop. Untick that one, or remove yours from Your plugins. Nothing has been built.`);
    if ((retired || {})['content/' + name]) throw Error(`“${name}” is the name of a retired workshop plugin and would be removed again. Rename your plugin file. Nothing has been built.`);
    if (seen.has(name)) throw Error(`Two of your plugin files are called ${name}. Remove one. Nothing has been built.`);
    seen.add(name); out.push([name, d]);
  }
  return out;
}
// Your own files (BYOP, checkPlugin): own = [[plugins/ path, bytes]]. They go in with the build's files; one with the
// same name as a build file or a file on the OP-1 replaces it (that one is left out or removed: the loader would skip
// the second file with a name), one named like a built-in replaces the built-in (replaces = what it takes over).
// stale: plugins/ paths of workshop files this selection leaves out (plugin-state.js unticked): an old copy left by an earlier install
// (a full update keeps plugins/) is removed like content/ files are; never a file in wanted (the browser's own uploads win by path).
// keepContent: send only own files, keep everything else on the OP-1 (no build to compare with). drop: plugins/
// files on the OP-1 the user chose to remove. Rows the user may remove (plugins/ files that stay) get removable.
// Opus plugin files the user added (opus/<name>.opmod, named by path) travel as own files: drop removes one, and a
// pushed opus/ file the OP-1 has stays unless dropped (only content/ files follow the build).
// retired: {path: replacement name} of plugin files retired from the workshop (3.3.1: the six ports, content/<id>.knl;
// app.js retiredFiles from the catalog's replaced_by). One on the OP-1 is always removed, whatever else is chosen and
// with keepContent too, and never sent; its removed row carries retired = the replacement's name. Matched by path only:
// the Opus dx and dimension that replace two of them have the ports' names.
// -> {send, deletes, off, offChanged, conflicts: [{claim, names, winner}], entries, removed, changed}
export function planPlugins(inv, wanted, {winners = {}, own = [], drop = [], keepContent = false, metadata = {}, builtins, forceOn = [], forceOff = [], retired = {}, stale = []} = {}) {
  const gone = new Map(Object.entries(retired || {}));
  own = own.map(([p, d]) => [ownTwin(p, d, inv, wanted, drop), d]);
  const ownNames = new Set(own.map(([p, d]) => pluginInfo(p, d).name)), ownPaths = new Set(own.map(([p]) => p));
  const installedOwn = new Set((inv.records || []).filter(r => r.path?.startsWith('plugins/') && !drop.includes(r.path)).map(r => r.name));
  const replaced = new Map();                                      // own name -> what it takes over
  wanted = [...wanted.filter(([p, d]) => {
    if (gone.has(p)) return false;                                 // a retired file never goes back
    const n = pluginInfo(p, d).name;
    if (ownNames.has(n) || installedOwn.has(n)) { replaced.set(n, 'the workshop’s ' + n); return false; }
    return true;
  }), ...own];
  const info = new Map(wanted.map(([p, d]) => [p, pluginInfo(p, d)]));
  inv = {...inv, off: inv.off || []};
  const files = inv.records.filter(r => r.source !== 'builtin' && r.path);
  const byPath = new Map(files.map(r => [r.path, r]));
  // a failed file goes again (a damaged copy); an Opus file the bridge refused (plugin memory, a missing part) would
  // only be refused again, so the same bytes stay and Your plugins shows why
  const send = wanted.filter(([p]) => !(byPath.get(p) && byPath.get(p).crc === info.get(p).crc && (byPath.get(p).state !== 'failed' || opusPath(p))));
  const removed = files.filter(r => (pluginPath(r.path) || opusPath(r.path)) && !info.has(r.path) && (gone.has(r.path) ||
    (r.path.startsWith('content/') && !keepContent) || ownNames.has(r.name) || drop.includes(r.path) || stale.includes(r.path)));
  for (const r of removed) if (ownNames.has(r.name) && !replaced.has(r.name)) replaced.set(r.name, r.path);
  for (const r of inv.records) if (r.source === 'builtin' && ownNames.has(r.name)) replaced.set(r.name, 'the built-in ' + r.name);
  const entries = [];
  for (const [p] of wanted) {
    const i = info.get(p), now = byPath.get(p), previous = now || inv.records.find(r => r.name === i.name && !gone.has(r.path));
    if (!ownPaths.has(p)) {
      const m = metadata[i.name];
      if (m && (!m.path || m.path === p)) {
        i.claims = m.claims ?? i.claims; i.claimsKnown = m.claimsKnown ?? i.claimsKnown;
        i.priority = m.priority ?? null;
      }
    }
    entries.push({...i, path: p, source: ownPaths.has(p) ? 'own' : p.endsWith('.op1p') ? 'op1p' : 'knl',
                  action: !now ? 'install' : now.crc === i.crc ? 'keep' : 'update', was: previous || null,
                  versionOrder: previous ? comparePluginVersions(i.version, previous.version) : null,
                  replaces: ownPaths.has(p) ? replaced.get(i.name) || null : null,
                  restoration: !ownPaths.has(p) && files.some(r => r.path.startsWith('plugins/') && r.name === i.name && drop.includes(r.path)),
                  downgrade: !!previous && (previous.path !== p || previous.crc !== i.crc) && comparePluginVersions(i.version, previous.version) === -1});
  }
  // Older inventory cannot prove an explicit empty declaration for a retained file. (The bridge's files claim nothing.)
  for (const r of files) if (!info.has(r.path) && !removed.includes(r))
    entries.push({...r, claimsKnown: r.source === 'builtin' || r.source === 'foreign' || !!r.claims?.length, claims: (r.claims || []).map(c => typeof c === 'string' ? c : c.name), action: 'keep', was: r, removable: r.path.startsWith('plugins/') || opusPath(r.path)});
  const names = new Set(entries.map(e => e.name));
  for (const r of builtins ?? inv.records.filter(r => r.source === 'builtin'))
    if (!names.has(r.name)) entries.push({...r, claimsKnown: Array.isArray(r.claims), claims: (r.claims || []).map(c => typeof c === 'string' ? c : c.name), action: 'built-in', was: r,
                                          locked: ALWAYS_ON.includes(r.name)});
  const holder = new Map();                                        // who holds a claim on the OP-1 now
  for (const r of inv.records) for (const c of r.claims || []) if (c.state === 'won') holder.set(c.name, r.name);
  const off = new Set(inv.off);
  for (const r of inv.records) if (r.name && r.state === 'off' && entries.some(e => e.name === r.name && (e.path || null) === (r.path || null))) off.add(r.name);
  for (const [p] of wanted) off.delete(info.get(p).name);          // chosen in this build: on
  for (const name of forceOn) off.delete(name);
  for (const name of forceOff) off.add(name);
  for (const e of entries) if (e.locked) off.delete(e.name);       // never switched off (an older page allowed it)
  // Do not retain stale off names for plugins being deleted.
  for (const name of [...off]) if (!entries.some(e => e.name === name)) off.delete(name);
  const resolution = resolveConflicts(entries, {winners, off: [...off], holder: Object.fromEntries(holder)});
  const offChanged = resolution.off.join(',') !== [...inv.off].sort().join(',');
  const restartNeeded = (Array.isArray(inv.offBoot) && resolution.off.join(',') !== [...inv.offBoot].sort().join(',')) ||
    resolution.entries.some(e => e.was && ['off', 'skipped', 'failed'].includes(e.was.state) && e.on);
  return {...resolution, initialOff: [...off], send, deletes: removed.map(r => r.path), offChanged, restartNeeded,
          removed: removed.map(r => gone.has(r.path) ? {...r, retired: gone.get(r.path)} : stale.includes(r.path) && !drop.includes(r.path) && !ownNames.has(r.name) ? {...r, stale: true} : r),
          changed: !!(send.length || removed.length || offChanged || restartNeeded)};
}

// Leftovers an install without a format can leave (docs/clean-install-helper-2026-11-04.md, check A). workshop: Map
// file id -> display name of every catalog plugin; own: names of the uploads this browser holds. old: plugins/ files
// named like a workshop plugin that aren't this browser's uploads (op1r's .op1p, an earlier build's copy): the loader
// reads plugins/ first and refuses the shipped content/ file of the same name, and planPlugins keeps such a file as the
// user's own. blocks: that refusal is in the inventory. noNumber: files refused for want of a plugin number (the
// op1.db number map keeps every name it has seen). skippedAll: the crash marker made the last boot skip every file.
export function leftovers(inv, {workshop = new Map(), own = []} = {}) {
  const records = inv?.records || [], files = records.filter(r => r.path);
  const sameName = r => r.state === 'failed' && /same name/.test(r.reason) && r.path.startsWith('content/');
  const old = files.filter(r => r.path.startsWith('plugins/') && workshop.has(r.name) && !own.includes(r.name))
    .map(r => ({name: r.name, path: r.path, label: workshop.get(r.name), source: r.source, version: r.version || '',
                blocks: files.some(c => c.name === r.name && sameName(c))}));
  return {old, noNumber: files.filter(r => r.state === 'failed' && /no free plugin number/.test(r.reason)).map(r => r.name),
          skippedAll: files.length > 0 && files.every(r => r.state === 'skipped')};
}
// Built-ins that are never switched off: settings is the T3 page, the only place on the OP-1 for count-in and the
// features' on / off switches (kennel kn_features.c ignores an off list naming it)
export const ALWAYS_ON = ['settings'];
// A new core supplies its own built-ins. Installed file plugins survive unless the build replaces/removes them.
export function planFullUpdate(inv, wanted, opts = {}) {
  return planPlugins(inv || {records: [], off: []}, wanted.filter(([p]) => pluginPath(p)),
    {...opts, builtins: opts.builtins || []});
}
export function assertResolvedPlan(plan) {
  if (!plan.resolved) throw Error(plan.errors?.[0] || 'Choose which plugins to keep before sending.');
  return plan;
}
