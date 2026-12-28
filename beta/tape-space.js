// Tape space (docs/design/tape-space/): what the panel says about recording time, from the inventory header's "space"
// field (op1push.js parseInventory; kennel kennel/kn_space.h, whose limits these are). No browser dependencies
// (tools/firmware/qa/tape_space_js_test.mjs runs it in Node). MB is 1024 x 1024 bytes, as on the OP-1's own pages.
const MB = 1 << 20, TRACK_MIN = 44100 * 2 * 60;                    // a minute on one track
export const REC_NEEDS = 32 * MB, REC_STOPS = 8 * MB, FULL_TAPE = 24 * TRACK_MIN;   // REC refuses / a take stops; four tracks of 6 minutes
export const minutes = (free, tracks) => free < REC_NEEDS ? 0 : Math.floor((free - REC_STOPS) / (TRACK_MIN * tracks));
const REST = 'OP–1 and plugins';
// A new install with the workshop's plugins, every tape empty (measured 2026-12-28: 53 of 519 million bytes in use)
const NEW = {total: 519e6, rest: 53e6};
const mins = n => `${n} minute${n === 1 ? '' : 's'}`;

// connected: an OP-1 with an inventory is there; space: its numbers, or null (firmware from before 3.4's tape space)
// -> {title, sub, level: '' | 'orange', parts: [[label, colour key, bytes]], list, note}
export function tapeSpace(connected, space) {
  if (!connected) return {title: 'Room for 3½ full tapes', sub: '6 minutes on four tracks each, no albums', level: '', list: false,
    parts: [[REST, 'rest', NEW.rest], ['Free', 'free', NEW.total - NEW.rest]],
    note: 'A full album takes as much space as a full tape. Connect your OP–1 to see your own tapes.'};
  if (!space) return {title: 'Not available yet', sub: '', level: '', parts: [], list: false, note: 'Update your OP–1 to see how much room your tapes have left.'};
  if (!space.ready) return {title: 'Still counting', sub: '', level: '', parts: [], list: false, note: 'Your OP–1 is adding up its files. Press Check again in a moment.'};
  const {free, tapes, sounds, total, full1} = space, four = minutes(free, 4), one = minutes(free, 1);
  const used = tapes.reduce((n, t) => n + t, 0) + sounds + free;
  const parts = [...tapes.map((n, i) => [`Tape ${i + 1}`, 't' + (i + 1), n]), ['Samples and undo', 'sounds', sounds], [REST, 'rest', Math.max(0, total - used)], ['Free', 'free', free]].filter(([, , n]) => n > 0);
  const on = full1 ? 'on tapes 2 to 4, using all four tracks' : 'using all four tracks';
  const notes = [];
  if (full1) notes.push('Tape 1 has its full size set aside, so recording on it takes no more space.');
  if (free < FULL_TAPE + REC_STOPS && tapes.slice(1).some(n => n >= MB)) notes.push('Erase tape 2, 3 or 4 to get its space back.');
  if (!notes.length) notes.push('Albums, samples and undo use the same space.');
  return {title: four ? `About ${mins(four)} left` : 'No room to record', sub: four ? `${on}, or ${one} using one` : `${full1 ? 'Tapes 2 to 4 need' : 'Recording needs'} 32 MB free`,
          level: free < FULL_TAPE + REC_STOPS ? 'orange' : '', parts, list: true, note: notes.join(' ')};
}
// a tape's minutes in the headline's unit (using all four tracks: a full tape is 6.0); '' for the other rows and for an old
// full-size tape 1, whose space is set aside rather than recorded
export const tapeMin = (key, bytes, full1) => !/^t[1-4]$/.test(key) || (key === 't1' && full1) ? '' : `${Math.max(.1, bytes / (4 * TRACK_MIN)).toFixed(1)} min`;
export const spaceMb = n => `${Math.max(1, Math.round(n / MB))} MB`;
