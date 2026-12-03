// Lightweight canvas 2D charts (no libraries). One y-axis per chart; thin 2px lines; recessive grid.
const INK = '#2b3138', INK2 = '#6b6f73', GRID = 'rgba(43,49,56,0.09)', SURF = '#fbf8f1';
const FONT = '11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

function setup(cv) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = cv.clientWidth || 400, hgt = cv.clientHeight || 150;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(hgt * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(hgt * dpr); }
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, hgt);
  return { g, w, h: hgt };
}
function nice(span) {
  const p = Math.pow(10, Math.floor(Math.log10(span || 1)));
  const f = span / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
}
function shortFmt(v, fmt) {
  const s = fmt(v);
  return s.replace(/\.00(?=[MBk%])/, '');
}

// series: [{key, label, color, dash}] · opts: {fmt, hover (0..1 x), ref:{v,label}, zero, avail}
// Returns the index of the hovered row (or the last row).
export function drawLineChart(cv, data, series, opts = {}) {
  const { g, w, h } = setup(cv);
  const n = data.length;
  if (!n) return -1;
  const fmt = opts.fmt || (v => String(v));
  const pad = { l: 58, r: 10, t: 8, b: 20 };
  const pw = w - pad.l - pad.r, ph = h - pad.t - pad.b;
  const nines = v => Math.max(1, Math.min(5.5, -Math.log10(Math.max(1e-7, 1 - v))));
  const tf = opts.avail ? nines : (v => v);
  let lo = Infinity, hi = -Infinity;
  for (const r of data) for (const s of series) { const v = r[s.key] || 0; if (v < lo) lo = v; if (v > hi) hi = v; }
  if (lo > 0 || opts.zero) lo = Math.min(0, lo);
  if (hi - lo < 1e-9) hi = lo + 1;
  const step = nice((hi - lo) / 4);
  const y0 = opts.avail ? 1 : Math.floor(lo / step) * step, y1 = opts.avail ? 5.5 : Math.ceil(hi / step) * step;
  const X = i => pad.l + (n === 1 ? pw / 2 : i / (n - 1) * pw);
  const Y = v => pad.t + ph - (tf(v) - y0) / (y1 - y0) * ph;
  // grid + y labels
  g.font = FONT; g.textBaseline = 'middle'; g.textAlign = 'right';
  g.strokeStyle = GRID; g.lineWidth = 1;
  const ticks = [];
  if (opts.avail) ticks.push(0.9, 0.99, 0.999, 0.9999, 0.99999);
  else for (let v = y0; v <= y1 + step * 0.01; v += step) ticks.push(v);
  for (const v of ticks) {
    const y = Math.round(Y(v)) + 0.5;
    g.beginPath(); g.moveTo(pad.l, y); g.lineTo(w - pad.r, y); g.stroke();
    g.fillStyle = INK2; g.fillText(opts.avail ? ['90%', '99%', '99.9%', '99.99%', '99.999%'][ticks.indexOf(v)] : shortFmt(v, fmt), pad.l - 6, y);
  }
  if (!opts.avail && y0 < 0 && y1 > 0) { g.strokeStyle = 'rgba(43,49,56,0.35)'; const y = Math.round(Y(0)) + 0.5; g.beginPath(); g.moveTo(pad.l, y); g.lineTo(w - pad.r, y); g.stroke(); }
  // x labels (years)
  g.textAlign = 'center'; g.textBaseline = 'top'; g.fillStyle = INK2;
  const ya = Math.floor(data[0].y), yb = Math.floor(data[n - 1].y);
  const span = yb - ya, every = span > 24 ? 10 : span > 10 ? 5 : span > 4 ? 2 : 1;
  for (let yr = Math.ceil(ya / every) * every; yr <= yb; yr += every) {
    let i = data.findIndex(r => r.y >= yr);
    if (i < 0) continue;
    g.fillText(String(yr), X(i), h - pad.b + 5);
    g.strokeStyle = GRID; g.beginPath(); g.moveTo(Math.round(X(i)) + 0.5, pad.t); g.lineTo(Math.round(X(i)) + 0.5, pad.t + ph); g.stroke();
  }
  // reference line
  if (opts.ref) {
    const y = Math.round(Y(opts.ref.v)) + 0.5;
    g.setLineDash([2, 3]); g.strokeStyle = INK; g.globalAlpha = 0.55;
    g.beginPath(); g.moveTo(pad.l, y); g.lineTo(w - pad.r, y); g.stroke();
    g.setLineDash([]); g.globalAlpha = 1;
    g.textAlign = 'right'; g.textBaseline = 'bottom'; g.fillStyle = INK2; g.fillText(opts.ref.label, w - pad.r - 2, y - 2);
  }
  // series (2px lines; 2nd series dashed for secondary encoding)
  g.lineJoin = 'round'; g.lineCap = 'round';
  for (const s of series) {
    g.strokeStyle = s.color; g.lineWidth = 2;
    g.setLineDash(s.dash ? [6, 3] : []);
    g.beginPath();
    for (let i = 0; i < n; i++) { const x = X(i), y = Y(opts.avail ? (data[i][s.key] ?? 1) : (data[i][s.key] || 0)); if (i) g.lineTo(x, y); else g.moveTo(x, y); }
    g.stroke();
  }
  g.setLineDash([]);
  // hover crosshair
  let idx = n - 1;
  if (opts.hover != null) {
    const px = opts.hover * w;
    idx = Math.max(0, Math.min(n - 1, Math.round((px - pad.l) / pw * (n - 1))));
    const x = Math.round(X(idx)) + 0.5;
    g.strokeStyle = 'rgba(43,49,56,0.45)'; g.lineWidth = 1;
    g.beginPath(); g.moveTo(x, pad.t); g.lineTo(x, pad.t + ph); g.stroke();
    for (const s of series) {
      const y = Y(opts.avail ? (data[idx][s.key] ?? 1) : (data[idx][s.key] || 0));
      g.fillStyle = s.color; g.strokeStyle = SURF; g.lineWidth = 2;
      g.beginPath(); g.arc(x, y, 4, 0, Math.PI * 2); g.fill(); g.stroke();
    }
  }
  return idx;
}

// Small per-year availability bars (height by nines), with year labels every few bars.
export function drawSparkBars(cv, items, cb) {
  const { g, w, h } = setup(cv);
  const n = items.length;
  if (!n) return;
  const pad = { l: 4, r: 4, t: 6, b: 16 };
  const pw = w - pad.l - pad.r, ph = h - pad.t - pad.b;
  const bw = Math.max(2, Math.min(18, pw / n - 2));
  const nines = v => Math.min(5.5, -Math.log10(Math.max(1e-7, 1 - v)));
  const col = v => v >= 0.9999 ? (cb ? '#009e73' : '#2e9e5b') : v >= 0.999 ? (cb ? '#56b4e9' : '#3a8fb7') : v >= 0.99 ? (cb ? '#e69f00' : '#d98a00') : (cb ? '#d55e00' : '#d64235');
  // 3-nines guide
  const yWin = pad.t + ph - 3 / 5.5 * ph;
  g.setLineDash([2, 3]); g.strokeStyle = 'rgba(43,49,56,0.45)'; g.beginPath(); g.moveTo(pad.l, Math.round(yWin) + 0.5); g.lineTo(w - pad.r, Math.round(yWin) + 0.5); g.stroke(); g.setLineDash([]);
  g.font = FONT; g.textAlign = 'center'; g.textBaseline = 'top';
  for (let i = 0; i < n; i++) {
    const x = pad.l + (i + 0.5) * pw / n;
    const bh = Math.max(2, nines(items[i].v) / 5.5 * ph);
    g.fillStyle = col(items[i].v);
    const y = pad.t + ph - bh;
    g.beginPath();
    if (g.roundRect) g.roundRect(x - bw / 2, y, bw, bh, [2, 2, 0, 0]); else g.rect(x - bw / 2, y, bw, bh);
    g.fill();
    if (n <= 12 || i % Math.ceil(n / 10) === 0 || i === n - 1) { g.fillStyle = INK2; g.fillText("'" + items[i].label.slice(-2), x, h - pad.b + 3); }
  }
  g.textAlign = 'right'; g.textBaseline = 'bottom'; g.fillStyle = INK2; g.fillText('99.9%', w - pad.r, yWin - 2);
}
