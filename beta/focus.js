// Keyboard focus over a redraw: a button that is drawn again, removed or switched off while it works would otherwise drop
// the focus to the top of the page.
const STOPS = 'summary,a[href],button,input,select';
const doc = () => globalThis.document;
export const lostFocus = () => { const a = doc()?.activeElement; return !a || a === doc().body || !!a.disabled; };
// draw(), and the focus stays at the same place in root's list of controls (the next one after a removed row, the last
// one at the end), or goes to fallback when nothing is left there
export function keepFocus(root, draw, fallback = null) {
  const active = doc()?.activeElement, at = active && root?.contains?.(active) ? [...root.querySelectorAll(STOPS)].indexOf(active) : -1;
  draw();
  if (at < 0 || !lostFocus()) return;
  const now = [...root.querySelectorAll(STOPS)], from = Math.min(at, now.length - 1);
  const next = now.slice(Math.max(0, from)).find(e => !e.disabled) || now.slice(0, Math.max(0, from)).reverse().find(e => !e.disabled) || fallback;
  next?.focus?.({preventScroll: true});
}
// after a job that switched its own button off: back to that button, or to the first of the others that can be used.
// A focus the person moved meanwhile stays where it is.
export function returnFocus(...places) {
  if (!lostFocus()) return;
  places.find(e => e?.isConnected && !e.disabled && e.getClientRects?.().length)?.focus({preventScroll: true});
}
