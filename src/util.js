// Small shared helpers. No DOM access here: the simulation must run headless.

/** Seeded RNG whose whole state lives in `holder.rng` so it survives save/load. */
export function rand(holder) {
  let t = (holder.rng = (holder.rng + 0x6d2b79f5) | 0);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
export const randInt = (h, lo, hi) => lo + Math.floor(rand(h) * (hi - lo + 1));
export const randRange = (h, lo, hi) => lo + rand(h) * (hi - lo);
export const pick = (h, arr) => arr[Math.floor(rand(h) * arr.length)];
export function poisson(h, lambda) {
  const L = Math.exp(-lambda);
  let k = 0, p = 1;
  do { k++; p *= rand(h); } while (p > L && k < 50);
  return k - 1;
}

export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a, b, t) => a + (b - a) * t;

/** Deterministic 0..1 hash of an integer (used for staged fiber cut-overs, etc.). */
export function hash01(n) {
  let x = (n | 0) * 2654435761;
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}

/**
 * Piecewise curve over years. `table` is [[year, value], ...] sorted by year.
 * geometric=true interpolates in log space (for things that grow exponentially).
 */
export function curve(table, year, geometric = false) {
  if (year <= table[0][0]) return table[0][1];
  const last = table[table.length - 1];
  if (year >= last[0]) return last[1];
  for (let i = 1; i < table.length; i++) {
    const [y1, v1] = table[i];
    if (year <= y1) {
      const [y0, v0] = table[i - 1];
      const t = (year - y0) / (y1 - y0);
      if (geometric && v0 > 0 && v1 > 0) return Math.exp(lerp(Math.log(v0), Math.log(v1), t));
      return lerp(v0, v1, t);
    }
  }
  return last[1];
}
/** Step function: value of the last entry whose year <= year. */
export function step(table, year) {
  let v = table[0][1];
  for (const [y, val] of table) if (year >= y) v = val;
  return v;
}

/** Erlang-B blocking probability for A erlangs offered to N circuits. */
export function erlangB(A, N) {
  if (A <= 0) return 0;
  N = Math.floor(N);
  if (N <= 0) return 1;
  if (A < N * 0.55) return 0; // negligible; skip the loop
  if (N > 60000) return Math.max(0, 1 - N / A);
  let B = 1;
  for (let k = 1; k <= N; k++) B = (A * B) / (k + A * B);
  return B;
}

export function money(n) {
  const neg = n < 0;
  const a = Math.abs(n);
  let s;
  if (a >= 1e9) s = (a / 1e9).toFixed(2) + 'B';
  else if (a >= 1e6) s = (a / 1e6).toFixed(2) + 'M';
  else if (a >= 1e4) s = (a / 1e3).toFixed(0) + 'k';
  else if (a >= 1e3) s = (a / 1e3).toFixed(1) + 'k';
  else s = a.toFixed(0);
  return (neg ? '-$' : '$') + s;
}
export function bits(b) {
  const units = ['b', 'kb', 'Mb', 'Gb', 'Tb', 'Pb', 'Eb', 'Zb'];
  let i = 0;
  while (b >= 1000 && i < units.length - 1) { b /= 1000; i++; }
  return b.toFixed(b < 10 ? 2 : b < 100 ? 1 : 0) + ' ' + units[i];
}
export function bytes(b) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB', 'ZB'];
  let i = 0;
  while (b >= 1000 && i < units.length - 1) { b /= 1000; i++; }
  return b.toFixed(b < 10 ? 2 : b < 100 ? 1 : 0) + ' ' + units[i];
}
export function mbps(m) {
  if (m >= 1000) return (m / 1000).toFixed(m >= 10000 ? 0 : 1) + ' Gbps';
  if (m >= 1) return m.toFixed(m >= 10 ? 0 : 1) + ' Mbps';
  return (m * 1000).toFixed(0) + ' kbps';
}
export const pct = (x, d = 1) => (x * 100).toFixed(d) + '%';

/** Availability → "nines" (0.999 → 3). */
export const nines = (a) => (a >= 1 ? 6 : -Math.log10(Math.max(1e-9, 1 - a)));

export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const dateStr = (m) => `${MONTHS[m % 12]} ${1984 + Math.floor(m / 12)}`;
export const yearOf = (m) => 1984 + m / 12;
export const monthOf = (year, mon = 0) => (year - 1984) * 12 + mon;
