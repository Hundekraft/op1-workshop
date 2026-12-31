// The "Shortcuts" panel (design A, docs/design/shortcuts/): a list of actions and their keys, a short list of other keys
// for each, sent to the OP-1 without a restart (op1push.js session().shortcuts). Outside the build form: no part of the build.
// Copyright (C) 2026 Hundekraft. GPL-3.0-or-later.
import {session} from './op1push.js?v=3.4-shortcuts-20261230';
import {ACTIONS, layout, layoutOf, changed, usedBy, choose, onto, encode, decode, spoken} from './shortcuts.js?v=3.4-shortcuts-20261230';

export const UPDATE_FIRST = 'Your OP–1 needs an update before you can change its shortcuts. Update it above first.';
const NAMES = {hundekraft: 'Hundekraft', nfpafk: 'nfpafk', custom: 'Custom'};
const keysHtml = (a, choice, note = '') => `<span class="k" role="img" aria-label="${spoken(a.keys[choice])}${note && ', ' + note}">` +
  a.keys[choice].split(' ').map(k => `<img src="manual/keys/${k}.png" alt="">`).join('<i>+</i>') + (note && `<small>${note}</small>`) + '</span>';
// the errors of the update panel say what to do about an update; here they say what to do about this
const TEXTS = {
  'no-port': 'No OP–1 found. Connect it by USB and try again. If it’s already connected, unplug the cable and plug it back in.',
  'no-reply': 'Your OP–1 didn’t answer. Quit other music programs, switch the OP–1 off and on, and try again. If it doesn’t have hundekraft 3 or newer yet, install that first.',
};

// Reads the OP-1's shortcuts, or sets them first when there are picks: {picks, running}, or null on an older OP-1.
// read false: the page hasn't shown the OP-1's own yet, so those it has stay and only the page's changes go on top
export async function exchange(port, picks = null, {log = () => {}, read = true} = {}) {
  const s = session(port, {log});
  const now = await s.shortcuts();
  if (!now) return null;
  const at = decode(now);
  const has = id => at.running.includes(id), want = picks && !read ? onto(at.picks, picks, has) : picks;
  return want && changed(want, at.picks, has) ? decode(await s.shortcuts(encode(want, has))) : at;
}

export function initShortcuts({withDevice, openDevice, log = () => {}, doc = document}) {
  const $ = id => doc.getElementById(id), root = $('shortcuts');
  // picks: what's on the screen; base: the picks when the open row was opened (each choice in it starts from there, so
  // trying one that swaps leaves nothing behind); own: the last keys that are neither layout's; device: what the OP-1
  // has ({picks, running}), null before it was read; all: a layout was picked before that, so all its keys are sent
  const s = {picks: layout('hundekraft'), base: layout('hundekraft'), own: null, device: null, all: false, open: 0, busy: false};
  const has = id => !s.device || s.device.running.includes(id);
  const count = () => changed(s.picks, s.device ? s.device.picks : layout('hundekraft'), has);
  const set = picks => { s.picks = s.base = {...picks}; };

  function row(a) {
    const open = s.open === a.id, moved = s.picks[a.id] !== (s.device ? s.device.picks[a.id] : 0);
    return `<button type="button" class="r${moved ? ' ch' : ''}" data-row="${a.id}" aria-expanded="${open}"><span>${a.name}</span>${keysHtml(a, s.picks[a.id], a.note)}${moved ? '<span class="sr">, changed</span>' : ''}<i aria-hidden="true">›</i></button>` +
      (open ? `<div class="pop" role="radiogroup" aria-label="${a.name}">` + a.keys.map((_, i) => {
        const other = usedBy(s.base, a.id, i, has);
        return `<label class="o"><input type="radio" name="sc-${a.id}" value="${i}"${i === s.picks[a.id] ? ' checked' : ''}>${keysHtml(a, i)}${other ? `<span class="w">Used by ${other.name}. They swap.</span>` : ''}</label>`;
      }).join('') + '</div>' : '');
  }
  const group = g => { const on = ACTIONS.filter(a => a.group === g && has(a.id)); return on.length ? `<h3>${g}</h3>${on.map(row).join('')}` : ''; };
  function render(focus) {
    const name = layoutOf(s.picks, has), n = count(), unsent = n > 0 || s.all;
    if (name === 'custom') s.own = s.picks;
    $('sc-layouts').innerHTML = Object.keys(NAMES).filter(k => k !== 'custom' || s.own).map(k => `<button type="button" data-layout="${k}" aria-pressed="${k === name}">${NAMES[k]}</button>`).join('');
    $('sc-rows').innerHTML = `<div>${group('Tape')}</div><div>${group('Preset list')}${group('Keyboard')}</div>`;
    $('sc-count').textContent = n ? `${n} shortcut${n === 1 ? '' : 's'} changed` : '';
    $('sc-read').hidden = !!s.device;
    $('sc-undo').hidden = !s.device || !n;
    $('sc-reset').hidden = !changed(s.picks, layout('hundekraft'), has);
    $('sc-send').disabled = s.busy || !unsent;
    root.classList.toggle('unsent', unsent);
    root.querySelectorAll('#sc-layouts button,#sc-rows button,#sc-rows input,.link').forEach(b => { b.disabled = s.busy; });
    if (focus) root.querySelector(focus)?.focus();
  }
  const status = (text, error = false) => { $('sc-status').textContent = text; $('sc-status').classList.toggle('error', error); };
  // what the OP-1 has, with what's changed here and not sent yet kept on top
  function take(got, sent = false) {
    const mine = !sent && (count() || s.all) ? s.picks : null, merge = !s.device && !s.all;
    s.device = got; s.all = false;
    if (!has(s.open)) s.open = 0;
    set(!mine ? got.picks : merge ? onto(got.picks, mine, has) : {...got.picks, ...Object.fromEntries(Object.entries(mine).filter(([id]) => has(+id)))});
  }

  async function device(send, quiet = false) {
    if (s.busy) return;
    const from = quiet ? null : doc.activeElement?.id;
    let ran = false;
    s.busy = true; render(); status('');
    await withDevice(async () => {
      ran = true;
      let port;
      try {
        port = await openDevice();
        const got = await exchange(port, send ? s.picks : null, {log, read: !!s.device || s.all});
        if (!got) { status(UPDATE_FIRST, true); return; }
        take(got, send);
        if (send) status('Sent. Your OP–1 uses them now.');
        else if (!quiet && !count()) status('These are the shortcuts on your OP–1.');
      } catch (e) {
        if (quiet) log(`shortcuts: ${e.message}`);
        else status(TEXTS[e.code] || [e.message || String(e), e.hint].filter(Boolean).join(' '), true);
      }
      finally { port?.close(); }
    });
    if (!ran && !quiet) status('The OP–1 is busy with something else on this page, or in another tab. Try again when it’s done.', true);
    s.busy = false; render();
    // the button may be gone or off now: focus goes to what it said, or to Send
    if (from === 'sc-send' || from === 'sc-read') [$(from), $('sc-status'), $('sc-send')].find(b => !b.hidden && !b.disabled && (b.id !== 'sc-status' || b.textContent))?.focus({preventScroll: true});
  }

  root.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b || s.busy) return;
    if (b.dataset.row) { const id = +b.dataset.row; s.open = s.open === id ? 0 : id; s.base = s.picks; render(`[data-row="${id}"]`); }
    else if (b.dataset.layout) {
      const name = b.dataset.layout;
      set(name === 'custom' ? s.own : {...s.picks, ...layout(name)}); s.all = !s.device;
      status(''); render(`[data-layout="${name}"]`);
    }
    else if (b.id === 'sc-reset') { set(layout('hundekraft')); s.all = !s.device; status(''); render('[data-layout="hundekraft"]'); }
    else if (b.id === 'sc-undo') { set(s.device.picks); status(''); render('#sc-layouts [aria-pressed=true]'); }
    else if (b.id === 'sc-read') device(false);
    else if (b.id === 'sc-send') device(true);
  });
  root.addEventListener('change', e => {
    const id = +(e.target.name || '').slice(3);
    if (!id || s.busy) return;
    s.picks = choose(s.base, id, +e.target.value, has);
    status(''); render(`input[name="sc-${id}"]:checked`);
  });
  root.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || !s.open) return;
    const id = s.open; s.open = 0; render(`[data-row="${id}"]`);
  });
  render();
  // MIDI already allowed for this page: the OP-1 is read when the panel comes into view, so it never shows keys the OP-1 doesn't have
  const seen = globalThis.IntersectionObserver && new IntersectionObserver(async es => {
    if (!es.some(e => e.isIntersecting)) return;
    seen.disconnect();
    const ok = await navigator.permissions?.query({name: 'midi', sysex: true}).catch(() => null);
    if (ok?.state === 'granted' && !s.device) device(false, true);
  });
  seen?.observe(root);
  return {
    state: s,
    // on connect: the OP-1's shortcuts
    connected: async port => {
      try {
        const got = await exchange(port, null, {log});
        if (!got) { status(UPDATE_FIRST, true); return; }
        take(got); status('');
      } catch (e) { log(`shortcuts: ${e.message}`); }
      render();
    },
  };
}
