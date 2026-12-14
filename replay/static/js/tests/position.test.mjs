import test from 'node:test';
import assert from 'node:assert/strict';
import { TOOLS, makeDrawing, positionStats, orderPayload, applyTemplate, sizeLots } from '../tools.js';

const long = (entry, sl, tp) => makeDrawing('long', [{ t: 0, p: entry }, { t: 600, p: sl }, { t: 600, p: tp }]);
const short = (entry, sl, tp) => makeDrawing('short', [{ t: 0, p: entry }, { t: 600, p: sl }, { t: 600, p: tp }]);

test('long position rr and lots', () => {
  const s = positionStats(long(2000, 1995, 2015), { balance: 10000, riskPct: 1 });
  assert.equal(s.side, 'buy');
  assert.equal(s.rr, 3);
  assert.equal(s.lots, 0.2);
  assert.equal(s.riskUsd, 100);
});

test('short position mirrors', () => {
  const s = positionStats(short(2000, 2005, 1985), { balance: 10000, riskPct: 1 });
  assert.equal(s.side, 'sell');
  assert.equal(s.rr, 3);
  assert.equal(s.lots, 0.2);
});

test('sizeLots rounds down to 0.01 and returns 0 below min', () => {
  assert.equal(sizeLots(10000, 1, 2000, 1993), 0.14);          // 100 / 700 = 0.1428
  assert.equal(sizeLots(100, 0.1, 2000, 1900), 0);
});

test('order payload picks limit below price for long', () => {
  const p = orderPayload(long(2000, 1995, 2015), 2003, 1);
  assert.deepEqual(p, { side: 'buy', type: 'limit', price: 2000, sl: 1995, tps: [{ price: 2015, pct: 100 }], risk_pct: 1 });
  assert.equal(orderPayload(long(2000, 1995, 2015), 1998, 1).type, 'stop');
  assert.equal(orderPayload(short(2000, 2005, 1985), 1998, 1).type, 'limit');
  const m = orderPayload(long(2000, 1995, 2015), 2000.004, 1);
  assert.equal(m.type, 'market'); assert.equal(m.price, null);
});

test('position tool is registered with 3 stored anchors and a one-click place()', () => {
  for (const k of ['long', 'short']) {
    assert.equal(TOOLS[k].anchors, 3);
    const pts = TOOLS[k].place({ t: 1000, p: 2000 }, { tfSec: 60 });
    assert.equal(pts.length, 3);
    assert.equal(pts[0].p, 2000);
    if (k === 'long') assert.ok(pts[1].p < 2000 && pts[2].p > 2000); else assert.ok(pts[1].p > 2000 && pts[2].p < 2000);
    assert.ok(pts[1].t > 1000 && pts[1].t === pts[2].t);
  }
});

test('template applies style only', () => {
  const d = makeDrawing('trend', [{ t: 0, p: 1 }, { t: 60, p: 2 }]);
  const out = applyTemplate(d, { name: 'red', type: 'trend', style: { color: '#ff0000', width: 3 } });
  assert.equal(out.style.color, '#ff0000');
  assert.equal(out.style.width, 3);
  assert.deepEqual(out.points, d.points);
  assert.equal(out.id, d.id);
});
