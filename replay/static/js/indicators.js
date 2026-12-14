// Pure indicator math over revealed bars ({time, open, high, low, close, volume}); null = warm-up.
// Every value at bar i uses only bars 0..i, so nothing can peek past the replay cursor.

const src = (bars, key = 'close') => bars.map((b) => b[key]);

function smaArr(xs, n) {
  const out = Array(xs.length).fill(null);
  let s = 0, cnt = 0;
  for (let i = 0; i < xs.length; i++) {
    if (xs[i] === null) { s = 0; cnt = 0; continue; }
    s += xs[i]; cnt++;
    if (cnt > n) { s -= xs[i - n]; cnt = n; }
    if (cnt === n) out[i] = s / n;
  }
  return out;
}
function emaArr(xs, n) {
  const out = Array(xs.length).fill(null);
  const k = 2 / (n + 1);
  let start = xs.findIndex((x) => x !== null);
  if (start < 0 || xs.length - start < n) return out;
  let e = 0;
  for (let i = start; i < start + n; i++) e += xs[i];
  e /= n;
  out[start + n - 1] = e;
  for (let i = start + n; i < xs.length; i++) { e = e + (xs[i] - e) * k; out[i] = e; }
  return out;
}

export const sma = (bars, { n = 20, source = 'close' } = {}) => smaArr(src(bars, source), n);
export const ema = (bars, { n = 20, source = 'close' } = {}) => emaArr(src(bars, source), n);

export function bollinger(bars, { n = 20, k = 2 } = {}) {
  const c = src(bars), mid = smaArr(c, n), up = Array(c.length).fill(null), lo = Array(c.length).fill(null);
  for (let i = n - 1; i < c.length; i++) {
    let v = 0;
    for (let j = i - n + 1; j <= i; j++) v += (c[j] - mid[i]) ** 2;
    const sd = Math.sqrt(v / n);
    up[i] = mid[i] + k * sd; lo[i] = mid[i] - k * sd;
  }
  return { mid, up, lo };
}

const anchorKey = (t, anchor) => (anchor === 'week' ? Math.floor((Math.floor(t / 86400) + 3) / 7) : Math.floor(t / 86400));

export function vwap(bars, { anchor = 'day', bands = [1, 2] } = {}) {
  const out = { vwap: [] };
  for (const b of bands) { out[`up${b}`] = []; out[`lo${b}`] = []; }
  let key = null, sw = 0, swp = 0, swp2 = 0;
  for (const b of bars) {
    const k = anchorKey(b.time, anchor);
    if (k !== key) { key = k; sw = 0; swp = 0; swp2 = 0; }
    const tp = (b.high + b.low + b.close) / 3, w = b.volume > 0 ? b.volume : 1;
    sw += w; swp += w * tp; swp2 += w * tp * tp;
    const v = swp / sw, sd = Math.sqrt(Math.max(swp2 / sw - v * v, 0));
    out.vwap.push(v);
    for (const m of bands) { out[`up${m}`].push(v + m * sd); out[`lo${m}`].push(v - m * sd); }
  }
  return out;
}

export function volume(bars) {
  return bars.map((b) => ({ time: b.time, value: b.volume || 0, color: b.close >= b.open ? 'rgba(46,204,113,0.5)' : 'rgba(231,76,60,0.5)' }));
}

export function rsi(bars, { n = 14 } = {}) {
  const c = src(bars), out = Array(c.length).fill(null);
  if (c.length <= n) return out;
  let ag = 0, al = 0;
  for (let i = 1; i <= n; i++) { const d = c[i] - c[i - 1]; ag += Math.max(d, 0); al += Math.max(-d, 0); }
  ag /= n; al /= n;
  const val = () => (al === 0 ? 100 : 100 - 100 / (1 + ag / al));
  out[n] = val();
  for (let i = n + 1; i < c.length; i++) {
    const d = c[i] - c[i - 1];
    ag = (ag * (n - 1) + Math.max(d, 0)) / n; al = (al * (n - 1) + Math.max(-d, 0)) / n;
    out[i] = val();
  }
  return out;
}

export function atr(bars, { n = 14 } = {}) {
  const out = Array(bars.length).fill(null);
  const tr = bars.map((b, i) => (i ? Math.max(b.high - b.low, Math.abs(b.high - bars[i - 1].close), Math.abs(b.low - bars[i - 1].close)) : b.high - b.low));
  if (bars.length < n) return out;
  let a = tr.slice(0, n).reduce((s, x) => s + x, 0) / n;
  out[n - 1] = a;
  for (let i = n; i < bars.length; i++) { a = (a * (n - 1) + tr[i]) / n; out[i] = a; }
  return out;
}

export function macd(bars, { fast = 12, slow = 26, signal = 9 } = {}) {
  const c = src(bars), f = emaArr(c, fast), s = emaArr(c, slow);
  const m = c.map((_, i) => (f[i] !== null && s[i] !== null ? f[i] - s[i] : null));
  const sig = emaArr(m, signal);
  return { macd: m, signal: sig, hist: m.map((x, i) => (x !== null && sig[i] !== null ? x - sig[i] : null)) };
}

export function stoch(bars, { k = 14, smooth = 3, d = 3 } = {}) {
  const raw = bars.map((b, i) => {
    if (i < k - 1) return null;
    let hh = -Infinity, ll = Infinity;
    for (let j = i - k + 1; j <= i; j++) { hh = Math.max(hh, bars[j].high); ll = Math.min(ll, bars[j].low); }
    return hh === ll ? 50 : ((b.close - ll) / (hh - ll)) * 100;
  });
  const kk = smaArr(raw, smooth);
  return { k: kk, d: smaArr(kk, d) };
}

// ------------------------------------------------------------------ sessions (defined in NY time; server = NY + 7 h)
export const SESSIONS_NY = [
  { name: 'Asia', start: '19:00', end: '03:00', color: '#4aa3ff' },
  { name: 'London', start: '03:00', end: '11:00', color: '#9b59b6' },
  { name: 'New York', start: '08:00', end: '17:00', color: '#e67e22' },
];
export function nyToServerMin(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return (h * 60 + m + 7 * 60) % 1440;
}
export function sessionBoxes(bars, sessions = SESSIONS_NY, tfSec = 60) {
  const out = [];
  for (const s of sessions) {
    const S = nyToServerMin(s.start), E = nyToServerMin(s.end);
    const groups = new Map();
    for (const b of bars) {
      const m = Math.floor((b.time % 86400) / 60);
      const inside = S < E ? m >= S && m < E : m >= S || m < E;
      if (!inside) continue;
      const key = Math.floor((b.time / 60 - S) / 1440);
      const g = groups.get(key);
      if (!g) groups.set(key, { name: s.name, color: s.color, start: b.time, end: b.time + tfSec, high: b.high, low: b.low });
      else { g.end = b.time + tfSec; g.high = Math.max(g.high, b.high); g.low = Math.min(g.low, b.low); }
    }
    out.push(...groups.values());
  }
  return out;
}

// ------------------------------------------------------------------ registry
// lastValue(out, i): the value(s) at bar i (used by the no-peek test and the legend).
const at = (arr, i) => arr[i];
const pick = (keys) => (out, i) => keys.map((k) => out[k][i]);
export const INDICATORS = {
  sma: { label: 'SMA', pane: 'main', defaults: { n: 20 }, color: '#4aa3ff', compute: sma, lastValue: at },
  ema: { label: 'EMA', pane: 'main', defaults: { n: 50 }, color: '#d4a017', compute: ema, lastValue: at },
  bollinger: { label: 'Bollinger Bands', pane: 'main', defaults: { n: 20, k: 2 }, color: '#7d8590', compute: bollinger, lastValue: pick(['mid', 'up', 'lo']) },
  vwap: { label: 'VWAP', pane: 'main', defaults: { anchor: 'day', bands: [1, 2] }, color: '#e67e22', compute: vwap, lastValue: pick(['vwap', 'up1', 'lo1']) },
  volume: { label: 'Volume', pane: 'new', defaults: {}, color: '#7d8590', compute: volume, lastValue: (o, i) => o[i].value },
  rsi: { label: 'RSI', pane: 'new', defaults: { n: 14 }, color: '#9b59b6', compute: rsi, lastValue: at, guides: [30, 70] },
  atr: { label: 'ATR', pane: 'new', defaults: { n: 14 }, color: '#e74c3c', compute: atr, lastValue: at },
  macd: { label: 'MACD', pane: 'new', defaults: { fast: 12, slow: 26, signal: 9 }, color: '#4aa3ff', compute: macd, lastValue: pick(['macd', 'signal', 'hist']) },
  stoch: { label: 'Stochastic', pane: 'new', defaults: { k: 14, smooth: 3, d: 3 }, color: '#2ecc71', compute: stoch, lastValue: pick(['k', 'd']), guides: [20, 80] },
  levels: { label: 'Prev day/week levels', pane: 'main', defaults: { pd: true, pw: true, dopen: true, wopen: false }, color: '#d4a017' },
  sessions: { label: 'Session boxes', pane: 'main', defaults: { asia: true, london: true, newyork: true }, color: '#4aa3ff' },
};
