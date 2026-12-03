// Shared sim helpers: Erlang B, geometry, formatting.

// Erlang B blocking probability for offered traffic E (Erlangs) on N circuits.
// Iterative and numerically stable; O(N) but capped with a normal approx for very large N.
export function erlangB(E, N) {
  if (E <= 0) return 0;
  if (N <= 0) return 1;
  N = Math.floor(N);
  if (N > 4000) {
    // large trunk groups: blocking is ~0 unless overloaded; use overflow approximation
    if (E < N * 0.95) return 0;
    return Math.max(0, 1 - N / E) + 0.002;
  }
  let inv = 1;
  for (let k = 1; k <= N; k++) inv = 1 + inv * k / E;
  return 1 / inv;
}

export const manhattan = (ax, ay, bx, by) => Math.abs(ax - bx) + Math.abs(ay - by);
export const inRect = (r, x, y) => r && x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1;
export const rectArea = r => (r.x1 - r.x0 + 1) * (r.y1 - r.y0 + 1);
export const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
export const lerp = (a, b, t) => a + (b - a) * t;
export function clampRect(r, W, H) {
  return { x0: clamp(Math.min(r.x0, r.x1), 0, W - 1), y0: clamp(Math.min(r.y0, r.y1), 0, H - 1), x1: clamp(Math.max(r.x0, r.x1), 0, W - 1), y1: clamp(Math.max(r.y0, r.y1), 0, H - 1) };
}
export function rectIntersects(a, b) { return a.x0 <= b.x1 && a.x1 >= b.x0 && a.y0 <= b.y1 && a.y1 >= b.y0; }

// length of a 0/45/90 path in tiles (diagonal step = sqrt2)
export function pathTiles(path) {
  let t = 0;
  for (let i = 1; i < path.length; i++) {
    const dx = Math.abs(path[i][0] - path[i - 1][0]), dy = Math.abs(path[i][1] - path[i - 1][1]);
    const d = Math.min(dx, dy), s = Math.max(dx, dy) - d;
    t += d * Math.SQRT2 + s;
  }
  return t;
}

// Simplify a path of unit steps into vertices (keeps only direction changes)
export function simplifyPath(pts) {
  if (pts.length <= 2) return pts.slice();
  const out = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const [ax, ay] = out[out.length - 1], [bx, by] = pts[i], [cx, cy] = pts[i + 1];
    const d1x = Math.sign(bx - ax), d1y = Math.sign(by - ay), d2x = Math.sign(cx - bx), d2y = Math.sign(cy - by);
    if (d1x !== d2x || d1y !== d2y) out.push(pts[i]);
  }
  out.push(pts[pts.length - 1]);
  return out;
}

// Snap a free path (list of clicked waypoints) into 0/45/90 segments.
export function snapPath(points) {
  if (points.length < 2) return points.slice();
  const out = [points[0].slice()];
  for (let i = 1; i < points.length; i++) {
    const [ax, ay] = out[out.length - 1];
    const [bx, by] = points[i];
    const dx = bx - ax, dy = by - ay, adx = Math.abs(dx), ady = Math.abs(dy);
    if (adx === 0 || ady === 0 || adx === ady) { out.push([bx, by]); continue; }
    // diagonal part then straight part
    const d = Math.min(adx, ady);
    const mid = [ax + Math.sign(dx) * d, ay + Math.sign(dy) * d];
    out.push(mid, [bx, by]);
  }
  return simplifyPath(out);
}

export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function fmtMoney(v) {
  const s = v < 0 ? '-' : '';
  v = Math.abs(v);
  if (v >= 1e9) return s + '$' + (v / 1e9).toFixed(2) + 'B';
  if (v >= 1e6) return s + '$' + (v / 1e6).toFixed(2) + 'M';
  if (v >= 1e4) return s + '$' + (v / 1e3).toFixed(0) + 'k';
  if (v >= 1e3) return s + '$' + (v / 1e3).toFixed(1) + 'k';
  return s + '$' + v.toFixed(0);
}
export function fmtNum(v) {
  if (v >= 1e6) return (v / 1e6).toFixed(1) + 'M';
  if (v >= 1e4) return (v / 1e3).toFixed(0) + 'k';
  if (v >= 1e3) return (v / 1e3).toFixed(1) + 'k';
  return Math.round(v).toString();
}
export function fmtMbps(v) {
  if (v >= 1000) return (v / 1000).toFixed(v >= 10000 ? 0 : 1) + ' Gbit/s';
  if (v >= 1) return v.toFixed(v >= 10 ? 0 : 1) + ' Mbit/s';
  return (v * 1000).toFixed(0) + ' kbit/s';
}
export function fmtPct(v, d = 2) { return (v * 100).toFixed(d) + '%'; }
export function fmtAvail(v) {
  // show enough decimals to see the nines
  if (v >= 0.99999) return (v * 100).toFixed(4) + '%';
  if (v >= 0.9999) return (v * 100).toFixed(3) + '%';
  return (v * 100).toFixed(2) + '%';
}
export function yearToDate(y) {
  const yr = Math.floor(y), m = Math.min(11, Math.floor((y - yr) * 12));
  return { yr, m, label: MONTHS[m] + ' ' + yr };
}
