// The task hub (direction A, owner 2026-11-25): five task tiles, one panel per task with a step strip, the review as a
// full-height drawer and the connection status in the header (docs/design/workshop-ux/proposal.md). View only: which
// panels show is body[data-task] plus CSS ([data-for] lists the tasks a panel belongs to). Nothing here touches the
// selection, the device or storage; app.js tells it what to show (progress, chip, drawer).
const TASKS = ['install', 'update', 'presets', 'backup', 'tape'];
const STEPS = {
  install: {title: 'Install hundekraft', steps: ['Choose plugins', 'Build the file', 'Install it']},
  update: {title: 'Update my OP–1', steps: ['Choose plugins', 'Connect', 'Check and send']},
};
const $ = id => document.getElementById(id);
let current = null, usb = true, state = {connected: false, file: false, built: false};

const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
// the task in the address (#install …), else the default: Update where this release updates over USB, else Install
// older links into the page: the file drop zone and the preset pack sit in a task now, the changelog is folded
const OLD = {'drop-zone': 'install', 'download-option': 'install', 'preset-pack': 'presets', 'presets-device': 'presets', 'tape-card': 'tape', 'device-card': 'update'};
function wanted() {
  let h = location.hash.slice(1);
  if (h === 'changelog') { const d = $('changelog'); if (d) d.open = true; }
  if (OLD[h]) h = OLD[h];
  if (TASKS.includes(h) && (usb || !['update', 'presets'].includes(h))) return h;
  return current || (usb ? 'update' : 'install');
}
function steps() {
  const s = STEPS[current], strip = $('step-strip');
  if (!s || !strip) return;
  $('task-title').textContent = s.title;
  const at = current === 'install' ? (state.built ? 3 : state.file ? 2 : 1) : (state.drawer ? 3 : state.connected ? 2 : 1);
  strip.replaceChildren(...s.steps.map((text, i) => {
    const li = document.createElement('li');
    li.textContent = `${i + 1} ${text}`;
    if (i + 1 === at) li.setAttribute('aria-current', 'step');
    else if (i + 1 < at) li.className = 'done';
    return li;
  }));
}
export function show(task, {scroll = false} = {}) {
  if (!TASKS.includes(task)) return;
  const changed = task !== current;
  current = task;
  document.body.dataset.task = task;
  for (const a of document.querySelectorAll('.task[data-task]')) {
    if (a.dataset.task === task) a.setAttribute('aria-current', 'true'); else a.removeAttribute('aria-current');
  }
  steps();
  if (changed) document.dispatchEvent(new CustomEvent('hub:task', {detail: task}));
  if (scroll) $('tasks-view')?.scrollIntoView({block: 'start', behavior: reduced() ? 'auto' : 'smooth'});
}
// go to a task (and put it in the address, so Back works)
export function go(task, opts = {}) {
  if (location.hash !== '#' + task) history.pushState(null, '', '#' + task);
  show(task, opts);
}
export const task = () => current;
// what the step strip shows: connected (update), file verified and built (install)
export function progress(next) { state = {...state, ...next}; steps(); }
// the header chip mirrors the device line (app.js deviceState): its text and tone
export function chip(text, tone) {
  const c = $('device-chip');
  if (!c) return;
  $('device-chip-text').textContent = text;
  if (tone) c.dataset.tone = tone; else delete c.dataset.tone;
}
// the review drawer: the device card itself, full height on the right while a review or a send is under way
export function drawer(open) {
  const card = $('device-card');
  if (!card || card.hidden) return;
  if (open && current !== 'update') show('update');
  card.classList.toggle('drawer', !!open);
  document.body.classList.toggle('drawer-open', !!open);
  $('drawer-close').hidden = !open;
  state.drawer = !!open; steps();
  if (open) card.scrollTop = 0;
}
export function initHub({usbUpdates = true} = {}) {
  usb = usbUpdates;
  for (const el of document.querySelectorAll('[data-usb]')) el.hidden = !usb;
  addEventListener('hashchange', () => {
    if (TASKS.includes(location.hash.slice(1))) {
      for (const d of document.querySelectorAll('dialog[open]')) d.close();   // Start clean's "back up to one zip" link
      show(wanted(), {scroll: true});
    }
  });
  addEventListener('popstate', () => show(wanted()));
  document.querySelector('.tasks')?.addEventListener('click', e => {
    const a = e.target.closest('.task[data-task]');
    if (!a) return;
    e.preventDefault(); go(a.dataset.task, {scroll: true});
  });
  // a link to #backup, #presets … anywhere on the page goes to that task
  document.addEventListener('click', e => {
    const a = e.target.closest('a[href^="#"]');
    const t = a?.getAttribute('href').slice(1);
    if (!a || a.closest('.tasks') || !TASKS.includes(t)) return;
    e.preventDefault();
    for (const d of document.querySelectorAll('dialog[open]')) d.close();
    go(t, {scroll: true});
  });
  $('device-chip')?.addEventListener('click', () => {
    go(usb ? 'update' : 'install');
    $('device-card')?.scrollIntoView({block: 'center', behavior: reduced() ? 'auto' : 'smooth'});
  });
  show(wanted());
  const old = location.hash.slice(1);
  if (OLD[old] || old === 'changelog') requestAnimationFrame(() => $(old)?.scrollIntoView({block: 'center'}));
}
