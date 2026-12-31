// Shortcuts without the page: what each action can be moved to, the layouts, swapping, and the message to and from the
// OP-1 (kennel arch/shortcuts.md, docs/inventory.md "Shortcuts"). The numbers are kennel's kn_shortcut.c's: append only.
// Copyright (C) 2026 Hundekraft. GPL-3.0-or-later.
// keys: the names of manual/keys/*.png; the first choice is the default. place: two actions clash only in the same one.
export const ACTIONS = [
  {id: 1, name: 'Undo', group: 'Tape', place: 'tape', keys: ['tape left', 'tape Shift left', 'tape right', 'tape Shift right']},
  {id: 2, name: 'Redo', group: 'Tape', place: 'tape', keys: ['tape right', 'tape Shift right', 'tape left', 'tape Shift left']},
  {id: 3, name: 'Edit a clip', group: 'Tape', place: 'tape', keys: ['tape scissors', 'tape Shift scissors', 'tape lift', 'tape Shift lift']},
  {id: 4, name: 'Copy the loop', group: 'Tape', place: 'tape', keys: ['tape lift', 'tape Shift lift', 'tape scissors', 'tape Shift scissors']},
  {id: 5, name: 'Punch-in', group: 'Tape', place: 'tape', keys: ['tape REC', 'tape Shift REC', 'tape metronome']},
  {id: 6, name: 'Count-in', group: 'Tape', place: 'tape', keys: ['REC metronome', 'REC scissors', 'REC lift']},
  {id: 7, name: 'Rename', group: 'Preset list', place: 'list', keys: ['knob-w', 'Shift knob-g', 'knob-g']},
  {id: 8, name: 'Save the name', group: 'Preset list', place: 'name', keys: ['knob-o', 'Shift knob-g', 'knob-g', 'knob-w']},
  {id: 9, name: 'Cancel', group: 'Preset list', place: 'name', keys: ['knob-w', 'knob-o', 'knob-g', 'Shift knob-g']},
  {id: 10, name: 'Delete', group: 'Preset list', place: 'list', note: 'hold', keys: ['Shift knob-w', 'knob-o', 'Shift knob-o']},
  {id: 11, name: 'Scale, chords and tuner', group: 'Keyboard', place: 'keys', keys: ['Shift synth', 'synth metronome']},
  {id: 12, name: 'Latch', group: 'Keyboard', place: 'envelope', note: 'on the envelope', keys: ['knob-o', 'knob-w', 'knob-b', 'knob-g']},
];
export const LAYOUTS = {hundekraft: {}, nfpafk: {7: 1, 8: 1, 9: 1, 10: 1}};
const SAID = {tape: 'tape', left: 'left', right: 'right', metronome: 'tempo', synth: 'synth', scissors: 'scissors', lift: 'lift',
  'knob-w': 'white push', 'knob-g': 'green push', 'knob-o': 'orange push', 'knob-b': 'blue push'};
export const spoken = keys => keys.split(' ').map(k => SAID[k] || k).join(' + ');

// picks: {action id: choice}, one for every action
export const layout = name => Object.fromEntries(ACTIONS.map(a => [a.id, LAYOUTS[name][a.id] ?? 0]));
export const layoutOf = (picks, has = () => true) => Object.keys(LAYOUTS).find(n => changed(picks, layout(n), has) === 0) || 'custom';
export const changed = (a, b, has = () => true) => ACTIONS.filter(x => has(x.id) && a[x.id] !== b[x.id]).length;
const keysOf = (a, picks) => a.keys[picks[a.id]];
// the action that has this choice's keys already (only among those on the OP-1), or null
export function usedBy(picks, id, choice, has = () => true) {
  const me = ACTIONS.find(a => a.id === id);
  return ACTIONS.find(a => a !== me && has(a.id) && a.place === me.place && keysOf(a, picks) === me.keys[choice]) || null;
}
// the picks with this choice made; the action that had its keys gets this one's old keys
export function choose(picks, id, choice, has = () => true) {
  const me = ACTIONS.find(a => a.id === id), other = usedBy(picks, id, choice, has), next = {...picks, [id]: choice};
  if (other) next[other.id] = Math.max(0, other.keys.indexOf(keysOf(me, picks)));
  return next;
}

// the OP-1's own picks with the choices made on the page before it was read (those that aren't the default) put on top
export function onto(device, picks, has = () => true) {
  let next = {...device};
  for (const a of ACTIONS) if (has(a.id) && picks[a.id] && next[a.id] !== picks[a.id]) next = choose(next, a.id, picks[a.id], has);
  return next;
}

export const VERSION = 1;
export function encode(picks, has = () => true) {
  const on = ACTIONS.filter(a => has(a.id));
  return Uint8Array.from([VERSION, on.length, ...on.flatMap(a => [a.id, picks[a.id]])]);
}
// the OP-1's answer: {picks, running: [ids]}. Actions this page doesn't know are skipped; one the OP-1 doesn't list isn't running.
export function decode(p) {
  if (p.length < 2 || p[0] !== VERSION || p.length !== 2 + 3 * p[1]) throw Error('The OP–1’s answer about its shortcuts couldn’t be read. Reload this page and try again.');
  const picks = layout('hundekraft'), running = [];
  for (let i = 2; i < p.length; i += 3) {
    const a = ACTIONS.find(x => x.id === p[i]);
    if (!a || !(p[i + 1] & 1)) continue;
    if (p[i + 2] >= a.keys.length) continue;                     // a choice from a newer firmware: not shown, not changed
    running.push(a.id); picks[a.id] = p[i + 2];
  }
  return {picks, running};
}
