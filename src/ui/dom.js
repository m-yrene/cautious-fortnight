// Small DOM helpers, icons, formatting and the shared tooltip for the UI.
import { GLOSSARY, SPEEDS } from '../config.js';
import { fmtMoney, fmtNum, MONTHS } from '../sim/util.js';

export { fmtMoney, fmtNum };

// h('div.cls1.cls2', {attrs}, ...children)  — children: nodes, strings, arrays, null
export function h(sel, attrs, ...kids) {
  const [tag, ...cls] = sel.split('.');
  const el = document.createElement(tag || 'div');
  if (cls.length) el.className = cls.join(' ');
  if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) { kids.unshift(attrs); attrs = null; }
  if (attrs) {
    for (const k in attrs) {
      const v = attrs[k];
      if (v == null || v === false) continue;
      if (k === 'text') el.textContent = v;
      else if (k === 'html') el.innerHTML = v; // only used with static strings (icons)
      else if (k === 'style' && typeof v === 'object') { for (const sk in v) { if (sk.startsWith('--')) el.style.setProperty(sk, v[sk]); else el.style[sk] = v[sk]; } }
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (k === 'class') el.className += (el.className ? ' ' : '') + v;
      else if (k === 'tip') el.dataset.tip = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  add(el, kids);
  return el;
}
function add(el, kids) {
  for (const k of kids) {
    if (k == null || k === false) continue;
    if (Array.isArray(k)) add(el, k);
    else el.appendChild(k instanceof Node ? k : document.createTextNode(String(k)));
  }
}
export function setText(el, t) { t = String(t); if (el.textContent !== t) el.textContent = t; }
export function setTone(el, tone) {
  const want = tone ? 'tone-' + tone : '';
  if (el._tone === want) return;
  if (el._tone) el.classList.remove(el._tone);
  if (want) el.classList.add(want);
  el._tone = want;
}
export function show(el, on) { el.hidden = !on; }

// Keep `container` children in sync with `items` (reuse by index; create/remove as needed).
export function syncList(container, items, create, update) {
  const kids = container.children;
  while (kids.length > items.length) container.removeChild(container.lastChild);
  for (let i = 0; i < items.length; i++) {
    let el = kids[i];
    if (!el) { el = create(items[i], i); container.appendChild(el); }
    update(el, items[i], i);
  }
}

export const money = v => fmtMoney(v || 0);
export const signedMoney = v => (v > 0 ? '+' : v < 0 ? '−' : '') + fmtMoney(Math.abs(v || 0));
export const pct = (v, d = 1) => (v * 100).toFixed(d) + '%';
export const titleCase = k => k.replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, c => c.toUpperCase());
export const hexCss = n => '#' + (n >>> 0).toString(16).padStart(6, '0');
export function clockText(hour) {
  const hh = Math.floor(hour) % 24, mm = Math.floor((hour % 1) * 60 / 15) * 15;
  return String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0');
}

// Game speeds from config (SPEEDS without the 0 = pause), each with its hotkey: Z X C V …
const SPEED_KEYS = ['Z', 'X', 'C', 'V', 'B', 'N'];
export const speedSteps = () => SPEEDS.filter(v => v > 0).slice(0, SPEED_KEYS.length).map((v, i) => ({ v, key: SPEED_KEYS[i], label: v + '×' }));
// The calendar shown on the clocks: month + year, and how far through the month we are (from the
// game year alone, so it reads right whatever the clock rate is).
const MONTH_FULL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export function monthDial(year) {
  const y = Number.isFinite(year) ? year : 1984;
  const yr = Math.floor(y), mf = (y - yr) * 12, m = Math.max(0, Math.min(11, Math.floor(mf)));
  const frac = Math.max(0, Math.min(0.9999, mf - m));
  const days = m === 1 ? (yr % 4 === 0 ? 29 : 28) : [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m];
  const day = 1 + Math.floor(frac * days);
  return { label: `${MONTHS[m]} ${yr}`, frac, day, days, tip: `Day ${day} of ${MONTH_FULL[m]} ${yr}` };
}

// ---------- icons (24×24 stroke icons) ----------
const P = {
  inspect: '<path d="M5 3l13 7.5-5.5 1.6L10 18z"/><path d="M13 13l5 5"/>',
  co: '<path d="M4 21V8l8-4.5L20 8v13"/><path d="M3 21h18M9.5 21v-5h5v5M8 10h2M14 10h2M8 13h2M14 13h2"/>',
  sai: '<rect x="6.5" y="3" width="11" height="18" rx="1"/><path d="M12 3v18M9.5 10v3M14.5 10v3"/>',
  dlc: '<rect x="6" y="3" width="12" height="18" rx="1"/><path d="M13 6.5l-3 5.5h4l-3 5.5"/>',
  fttn: '<rect x="6" y="9" width="12" height="12" rx="1"/><path d="M12 9V6c0-2 2-3 5-3M9 14h6M9 17h6"/>',
  fdh: '<path d="M3 12h5l7-6h6M8 12h13M8 12l7 6h6"/><circle cx="8" cy="12" r="1.6"/>',
  link: '<circle cx="5" cy="18" r="2"/><circle cx="19" cy="6" r="2"/><path d="M6.5 16.5L10 13h4l3.5-5.5"/>',
  rect: '<rect x="4" y="4" width="16" height="16" rx="1" stroke-dasharray="3 2.4"/><path d="M15 15l5 5M20 15v5h-5"/>',
  fttp: '<path d="M3 21L21 3M8 21l13-13M3 16L16 3"/>',
  b_dlc: '<rect x="6" y="3" width="12" height="18" rx="1"/><path d="M13 6.5l-3 5.5h4l-3 5.5"/>',
  ug: '<path d="M2 11h20M5 11v8h14v-8M12 3v6M9.5 6.5L12 9l2.5-2.5"/>',
  coils: '<path d="M2 12h2c1-5 3-5 4 0s3 5 4 0 3-5 4 0 3 5 4 0h2"/>',
  batt: '<rect x="3" y="7" width="16" height="10" rx="1.5"/><path d="M19 10.5h2v3h-2M7 12h4M9 10v4"/>',
  ont: '<path d="M3.5 11L12 4l8.5 7v9h-17z"/><rect x="9" y="13" width="6" height="4"/><path d="M11 12v1M13 12v1"/>',
  usf: '<path d="M3 20h18M5 20V10l7-5 7 5v10"/><path d="M9.5 20v-6h5v6M9.5 14l5 6M14.5 14l-5 6"/>',
  demolish: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
  company: '<rect x="3" y="7.5" width="18" height="12.5" rx="1.5"/><path d="M8.5 7.5V5h7v2.5M3 13h18"/>',
  rules: '<path d="M4 6h8M16 6h4M4 12h3M11 12h9M4 18h11M19 18h1"/><circle cx="14" cy="6" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="18" r="2"/>',
  reports: '<path d="M4 3v17h17"/><path d="M8 16v-4M12 16V8M16 16v-6M20 16v-9"/>',
  finance: '<path d="M3 20h18"/><path d="M4 16l5-5 4 3 7-8"/><path d="M16 6h4v4"/>',
  glossary: '<path d="M5 4.5A1.5 1.5 0 016.5 3H19v15H6.5A1.5 1.5 0 005 19.5z"/><path d="M5 19.5A1.5 1.5 0 006.5 21H19M9 7h6M9 10h4"/>',
  settings: '<circle cx="12" cy="12" r="3.2"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/>',
  save: '<path d="M5 3h11.5L20 6.5V21H5z"/><path d="M8 3v5h8V3M8 21v-7h9v7"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 015 0c0 1.8-2.5 2-2.5 4M12 17v.5"/>',
  pause: '<path d="M8.5 5v14M15.5 5v14" stroke-width="3"/>',
  play: '<path d="M8 5l11 7-11 7z" fill="currentColor"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8"/>',
  moon: '<path d="M20 14.5A8 8 0 119.5 4a6.5 6.5 0 0010.5 10.5z"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  target: '<circle cx="12" cy="12" r="7"/><path d="M12 2v5M12 17v5M2 12h5M17 12h5"/>',
  eye: '<path d="M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  phone: '<path d="M5 4h4l2 5-2.5 1.5a11 11 0 005 5L15 13l5 2v4a2 2 0 01-2 2A16 16 0 013 6a2 2 0 012-2z"/>',
  news: '<path d="M4 5h13v14H6a2 2 0 01-2-2zM17 9h3v8a2 2 0 01-2 2"/><path d="M7 9h7M7 12h7M7 15h4"/>',
  warn: '<path d="M12 3l10 18H2z"/><path d="M12 10v5M12 17.5v.5"/>',
  layers: '<path d="M12 3l9 5-9 5-9-5z"/><path d="M3 12l9 5 9-5M3 16l9 5 9-5"/>',
  wire: '<path d="M5 21V3M2 6.5h6M5 6.5c4.5 0 8.5 2.5 11.5 7"/><path d="M13 21v-5.5l3.5-3 3.5 3V21z"/>',
  truck: '<path d="M2 7h11v9H2zM13 10h4.5l3.5 3.5V16h-8"/><circle cx="6" cy="17.5" r="1.8"/><circle cx="17" cy="17.5" r="1.8"/>',
  bolt: '<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>',
  check: '<path d="M4.5 12.5l5 5L20 7"/>',
  route: '<circle cx="5" cy="19" r="2"/><circle cx="19" cy="5" r="2"/><path d="M7 19h5v-7h5V7"/><path d="M12 15.5h.01M17 9.5h.01" stroke-width="3"/>',
  tract: '<path d="M3 4h7v7H3zM14 4h7v7h-7zM3 15h7v6H3z"/><path d="M14 15h7v6h-7z" stroke-dasharray="2.5 2"/><path d="M17.5 16.5v3M16 18h3"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13"/><circle cx="4" cy="6" r="1.2"/><circle cx="4" cy="12" r="1.2"/><circle cx="4" cy="18" r="1.2"/>',
};
export function icon(name, cls = '') {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('class', 'ico ' + cls);
  s.setAttribute('aria-hidden', 'true');
  s.innerHTML = P[name] || P.help;
  return s;
}

// ---------- glossary highlighting ----------
const TERM_KEYS = Object.keys(GLOSSARY).sort((a, b) => b.length - a.length);
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const TERM_RE = new RegExp('(' + TERM_KEYS.map(k => esc(k)).join('|') + ')', 'g');
// Returns an array of nodes for `text` with glossary terms wrapped in hoverable spans.
export function glossText(text, extra = []) {
  const out = [];
  let last = 0, m;
  const seen = new Set();
  TERM_RE.lastIndex = 0;
  while ((m = TERM_RE.exec(text))) {
    const t = m[1];
    // word-boundary-ish check so "DSL" doesn't light up inside "ADSL"
    const pre = text[m.index - 1], post = text[m.index + t.length];
    if ((pre && /[A-Za-z0-9]/.test(pre)) || (post && /[A-Za-z0-9]/.test(post) && post !== 's')) continue;
    if (m.index > last) out.push(document.createTextNode(text.slice(last, m.index)));
    out.push(termSpan(t, seen.has(t) ? 'term term-quiet' : 'term'));
    seen.add(t);
    last = m.index + t.length;
  }
  if (last < text.length) out.push(document.createTextNode(text.slice(last)));
  return out;
}
export function termSpan(t, cls = 'term') { const s = h('span', { class: cls, text: t }); s.dataset.term = t; s.tabIndex = 0; return s; }
export function termChip(t) { const s = h('span.chip', { text: t }); s.dataset.term = t; s.tabIndex = 0; return s; }

// ---------- single reusable tooltip ----------
export function createTooltip(root) {
  const tip = h('div.tip', { role: 'tooltip' });
  const tTitle = h('div.tip-title'), tBody = h('div.tip-body');
  tip.append(tTitle, tBody);
  tip.hidden = true;
  root.appendChild(tip);
  let cur = null;
  function place(target) {
    const r = target.getBoundingClientRect();
    tip.hidden = false;
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    let x = r.left + r.width / 2 - tw / 2, y = r.bottom + 8;
    if (y + th > innerHeight - 6) y = r.top - th - 8;
    x = Math.max(6, Math.min(innerWidth - tw - 6, x));
    y = Math.max(6, y);
    tip.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }
  function showFor(el) {
    const term = el.dataset.term;
    let title = '', body = '';
    if (term) { title = term; body = GLOSSARY[term] || ''; }
    else { const t = el.dataset.tip || ''; const i = t.indexOf('\n'); if (i > 0 && el.dataset.tipTitle !== 'no') { title = t.slice(0, i); body = t.slice(i + 1); } else body = t; }
    if (!title && !body) return hide();
    tTitle.textContent = title; tTitle.hidden = !title;
    tBody.textContent = body; tBody.hidden = !body;
    tip.classList.toggle('tip-term', !!term);
    cur = el;
    place(el);
  }
  function hide() { tip.hidden = true; cur = null; }
  root.addEventListener('pointerover', e => {
    const el = e.target.closest && e.target.closest('[data-tip],[data-term]');
    if (el && el !== cur) showFor(el);
    else if (!el && cur) hide();
  });
  root.addEventListener('pointerout', e => { if (cur && !(e.relatedTarget && cur.contains(e.relatedTarget))) hide(); });
  // focus tooltips only for keyboard users (not for programmatic focus or clicks)
  let kbd = false;
  addEventListener('keydown', e => { if (e.key === 'Tab') kbd = true; }, true);
  addEventListener('pointerdown', () => { kbd = false; }, true);
  root.addEventListener('focusin', e => { if (!kbd) return; const el = e.target.closest && e.target.closest('[data-tip],[data-term]'); if (el) showFor(el); });
  root.addEventListener('focusout', hide);
  root.addEventListener('pointerdown', () => { if (cur && !cur.isConnected) hide(); });
  return { hide, refresh() { if (cur) { if (!cur.isConnected) hide(); else showFor(cur); } } };
}
