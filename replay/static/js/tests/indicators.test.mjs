import test from 'node:test';
import assert from 'node:assert/strict';
import { sma, ema, bollinger, vwap, rsi, atr, macd, stoch, volume, sessionBoxes, SESSIONS_NY, nyToServerMin, INDICATORS } from '../indicators.js';

const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;
const mk = (closes, start = 0, step = 60, vol = 1) => closes.map((c, i) => ({
  time: start + i * step, open: i ? closes[i - 1] : c, high: Math.max(c, i ? closes[i - 1] : c) + 0.5,
  low: Math.min(c, i ? closes[i - 1] : c) - 0.5, close: c, volume: typeof vol === 'function' ? vol(i) : vol,
}));
// deterministic pseudo-random walk
function walk(n, seed = 3) {
  let x = seed, p = 100; const out = [];
  for (let i = 0; i < n; i++) { x = (x * 16807) % 2147483647; p += ((x / 2147483647) - 0.5) * 2; out.push(+p.toFixed(4)); }
  return out;
}

test('sma/ema match hand values', () => {
  const b = mk([1, 2, 3, 4, 5]);
  assert.deepEqual(sma(b, { n: 3 }), [null, null, 2, 3, 4]);
  const e = ema(b, { n: 3 });                          // seed = SMA(1,2,3)=2, k=0.5
  assert.deepEqual(e, [null, null, 2, 3, 4]);
  const e2 = ema(mk([2, 4, 6, 8]), { n: 2 });          // seed 3, k=2/3: 3+(6-3)*2/3=5, 5+(8-5)*2/3=7
  assert.ok(near(e2[2], 5) && near(e2[3], 7));
});

test('rsi wilder matches reference series', () => {
  assert.equal(rsi(mk([1, 2, 3, 4, 5, 6]), { n: 3 })[5], 100);
  const closes = walk(60);
  const got = rsi(mk(closes), { n: 14 });
  // independent reference
  let ag = 0, al = 0;
  for (let i = 1; i <= 14; i++) { const d = closes[i] - closes[i - 1]; ag += Math.max(d, 0); al += Math.max(-d, 0); }
  ag /= 14; al /= 14;
  const ref = Array(60).fill(null); ref[14] = 100 - 100 / (1 + ag / al);
  for (let i = 15; i < 60; i++) {
    const d = closes[i] - closes[i - 1];
    ag = (ag * 13 + Math.max(d, 0)) / 14; al = (al * 13 + Math.max(-d, 0)) / 14;
    ref[i] = 100 - 100 / (1 + ag / al);
  }
  for (let i = 0; i < 60; i++) assert.ok(ref[i] === null ? got[i] === null : near(got[i], ref[i], 1e-9), `i=${i}`);
});

test('atr wilder starts at n', () => {
  const a = atr(mk(walk(30)), { n: 14 });
  assert.equal(a[12], null); assert.ok(a[13] > 0);
});

test('macd hist = macd - signal', () => {
  const m = macd(mk(walk(80)), { fast: 12, slow: 26, signal: 9 });
  assert.equal(m.macd[24], null);
  assert.ok(m.macd[25] !== null && m.signal[25 + 7] === null && m.signal[25 + 8] !== null);
  for (let i = 0; i < 80; i++) if (m.hist[i] !== null) assert.ok(near(m.hist[i], m.macd[i] - m.signal[i]));
});

test('bollinger mid is sma and bands are symmetric', () => {
  const b = bollinger(mk(walk(40)), { n: 20, k: 2 });
  const s = sma(mk(walk(40)), { n: 20 });
  for (let i = 19; i < 40; i++) { assert.ok(near(b.mid[i], s[i])); assert.ok(near(b.up[i] - b.mid[i], b.mid[i] - b.lo[i])); }
});

test('vwap resets at server midnight', () => {
  const day = 86400;
  const b = mk([10, 20, 30, 40], day - 120, 60, 1);   // two bars before midnight, two after
  const v = vwap(b, { anchor: 'day', bands: [] }).vwap;
  const tp = b.map((x) => (x.high + x.low + x.close) / 3);
  assert.ok(near(v[1], (tp[0] + tp[1]) / 2));
  assert.ok(near(v[2], tp[2]));                       // new day: only its own bar
  assert.ok(near(v[3], (tp[2] + tp[3]) / 2));
});

test('vwap with zero volume falls back to equal weights', () => {
  const b = mk([10, 20], 0, 60, 0);
  const v = vwap(b, { anchor: 'day', bands: [] }).vwap;
  assert.ok(Number.isFinite(v[1]));
});

test('stoch k bounded 0..100', () => {
  const s = stoch(mk(walk(60)), { k: 14, smooth: 3, d: 3 });
  for (const x of [...s.k, ...s.d]) if (x !== null) assert.ok(x >= 0 && x <= 100);
});

test('volume colors follow candle direction', () => {
  const v = volume(mk([1, 2, 1.5], 0, 60, (i) => i + 1));
  assert.deepEqual(v.map((x) => x.value), [1, 2, 3]);
  assert.notEqual(v[1].color, v[2].color);
});

test('indicators equal truncated recompute', () => {
  const bars = mk(walk(120), 0, 300, (i) => 1 + (i % 7));
  for (const [name, ind] of Object.entries(INDICATORS)) {
    if (!ind.compute) continue;
    const full = ind.compute(bars, ind.defaults);
    for (const k of [40, 77, 119]) {
      const part = ind.compute(bars.slice(0, k + 1), ind.defaults);
      const fv = JSON.stringify(ind.lastValue(full, k)), pv = JSON.stringify(ind.lastValue(part, k));
      assert.equal(fv, pv, `${name} peeks at k=${k}`);
    }
  }
});

test('session boxes use NY-defined hours in server time', () => {
  assert.equal(nyToServerMin('08:00'), 15 * 60);       // NY 08:00 = server 15:00 (server = NY+7)
  assert.equal(nyToServerMin('19:00'), 2 * 60);        // wraps past midnight
  const day = 86400 * 10;
  const bars = Array.from({ length: 24 * 4 }, (_, i) => ({ time: day + i * 900, open: 1, high: 1 + (i % 5), low: 0.5, close: 1, volume: 1 }));
  const boxes = sessionBoxes(bars, SESSIONS_NY, 900);
  const ny = boxes.find((b) => b.name === 'New York');
  assert.equal(ny.start, day + 15 * 3600);
  assert.equal(ny.end, day + 24 * 3600);
  const asia = boxes.find((b) => b.name === 'Asia');
  assert.equal(asia.start, day + 2 * 3600);
  assert.equal(asia.end, day + 10 * 3600);
});
