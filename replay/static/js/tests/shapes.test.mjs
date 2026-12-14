import test from 'node:test';
import assert from 'node:assert/strict';
import { fibLevels, fibExtLevels, pitchforkMedian, thinPath, fibTimeLogicals } from '../geometry.js';
import { TOOLS, makeDrawing, measureText } from '../tools.js';

const box = { w: 1000, h: 500 };
const P = (q) => ({ x: q.t, y: q.p });
const close = (a, b) => Math.abs(a - b) < 1e-9;

test('fib retracement prices', () => {
  const lv = fibLevels(2000, 2100, [0, 0.618, 1]);
  assert.ok(close(lv[0], 2100) && close(lv[1], 2038.2) && close(lv[2], 2000));
});

test('fib extension from 3 anchors', () => {
  const lv = fibExtLevels(2000, 2100, 2050, [0, 1, 1.618]);
  assert.ok(close(lv[0], 2050) && close(lv[1], 2150) && close(lv[2], 2211.8));
});

test('schiff median shifts origin', () => {
  const a = { x: 0, y: 0 }, b = { x: 10, y: 100 }, c = { x: 20, y: 50 };
  assert.deepEqual(pitchforkMedian(a, b, c, 'andrews'), [{ x: 0, y: 0 }, { x: 15, y: 75 }]);
  assert.deepEqual(pitchforkMedian(a, b, c, 'schiff')[0], { x: 0, y: 50 });
  assert.deepEqual(pitchforkMedian(a, b, c, 'mschiff')[0], { x: 5, y: 50 });
});

test('time zones are bar counts not seconds', () => {
  assert.deepEqual(fibTimeLogicals(10, 12, 6), [10, 12, 14, 16, 20, 26]);    // unit = 2 bars: 0,1,2,3,5,8
});

test('brush thinning keeps ends', () => {
  const pts = [{ x: 0, y: 0 }, { x: 0.5, y: 0 }, { x: 1, y: 0 }, { x: 5, y: 0 }, { x: 5.2, y: 0 }];
  const t = thinPath(pts, 2);
  assert.deepEqual(t[0], pts[0]);
  assert.deepEqual(t[t.length - 1], pts[pts.length - 1]);
  assert.equal(t.length, 3);
});

test('ellipse hit inside, rectangle hit inside and on edge', () => {
  const e = makeDrawing('ellipse', [{ t: 100, p: 100 }, { t: 300, p: 200 }]);
  assert.deepEqual(TOOLS.ellipse.hit(e, P, 200, 150, 6, box), { kind: 'body' });
  assert.equal(TOOLS.ellipse.hit(e, P, 110, 110, 6, box), null);          // inside bbox corner, outside ellipse
  const r = makeDrawing('rect', [{ t: 100, p: 100 }, { t: 300, p: 200 }]);
  assert.deepEqual(TOOLS.rect.hit(r, P, 200, 150, 6, box), { kind: 'body' });
  assert.deepEqual(TOOLS.rect.hit(r, P, 300, 150, 6, box), { kind: 'body' });
  assert.equal(TOOLS.rect.hit(r, P, 400, 150, 6, box), null);
});

test('date range counts bars of current tf', () => {
  const d = makeDrawing('daterange', [{ t: 0, p: 1 }, { t: 3600 * 5, p: 1 }]);
  assert.match(measureText(d, { tfSec: 3600, logical: (t) => t / 3600 }), /5 bars/);
  assert.match(measureText(d, { tfSec: 900, logical: (t) => t / 900 }), /20 bars/);
});

test('every v1 tool is registered with the right anchor count', () => {
  const want = { rect: 2, rotrect: 3, ellipse: 2, triangle: 3, path: 'free', brush: 'free', highlighter: 'free',
    fib: 2, fibext: 3, fibchannel: 3, fibtime: 2, pitchfork: 3, schiff: 3, mschiff: 3,
    pricerange: 2, daterange: 2, datepricerange: 2, text: 1, callout: 2, note: 1, pricelabel: 1, arrowup: 1, arrowdown: 1 };
  for (const [k, n] of Object.entries(want)) {
    assert.ok(TOOLS[k], `missing ${k}`);
    assert.equal(TOOLS[k].anchors, n, k);
    assert.equal(typeof TOOLS[k].paint, 'function', k);
    assert.equal(typeof TOOLS[k].hit, 'function', k);
  }
});

test('fib levels are editable per drawing', () => {
  const d = makeDrawing('fib', [{ t: 0, p: 2000 }, { t: 60, p: 2100 }]);
  assert.ok(Array.isArray(d.style.levels) && d.style.levels.some((l) => l.r === 0.618 && l.on));
});
