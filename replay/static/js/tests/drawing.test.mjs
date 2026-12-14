import test from 'node:test';
import assert from 'node:assert/strict';
import { distToSegment, extendLine, channelOffset, linearFit } from '../geometry.js';
import { TOOLS, makeDrawing } from '../tools.js';
import { DrawingStore } from '../drawings.js';

const box = { w: 1000, h: 500 };
// identity mapping: t -> x, p -> y (pixels), for pure hit tests
const P = (pt) => ({ x: pt.t, y: pt.p });

test('extended line hits beyond anchors', () => {
  const [a, b] = extendLine({ x: 100, y: 100 }, { x: 200, y: 200 }, box, { left: true, right: true });
  assert.equal(a.x, 0); assert.equal(a.y, 0);
  assert.equal(b.x, 500); assert.equal(b.y, 500);
  const [c, d] = extendLine({ x: 100, y: 100 }, { x: 200, y: 100 }, box, { left: false, right: true });
  assert.deepEqual([c.x, d.x], [100, 1000]);
});

test('distance to segment', () => {
  assert.equal(distToSegment({ x: 5, y: 5 }, { x: 0, y: 0 }, { x: 10, y: 0 }), 5);
  assert.equal(distToSegment({ x: 15, y: 0 }, { x: 0, y: 0 }, { x: 10, y: 0 }), 5);
});

test('channel third anchor sets parallel offset', () => {
  // line from (0,100) to (10,110); point at x=5 price 120 -> line value 105 -> offset 15
  assert.equal(channelOffset({ x: 0, y: 100 }, { x: 10, y: 110 }, { x: 5, y: 120 }), 15);
});

test('regression uses only bars between anchors', () => {
  const f = linearFit([0, 1, 2, 3], [1, 3, 5, 7]);
  assert.ok(Math.abs(f.slope - 2) < 1e-9 && Math.abs(f.intercept - 1) < 1e-9 && f.sd < 1e-9);
  const bars = [0, 1, 2, 3, 4, 5].map((i) => ({ time: i * 60, close: i < 2 ? 100 : 10 + i }));
  const d = makeDrawing('regression', [{ t: 120, p: 0 }, { t: 300, p: 0 }]);
  const fit = TOOLS.regression.fit(d, { bars, tfSec: 60 });
  assert.equal(fit.n, 4);
  assert.ok(Math.abs(fit.slope - 1) < 1e-9);
});

test('hit prefers anchor over body', () => {
  const d = makeDrawing('trend', [{ t: 100, p: 100 }, { t: 300, p: 100 }]);
  assert.deepEqual(TOOLS.trend.hit(d, P, 102, 101, 6, box), { kind: 'anchor', idx: 0 });
  assert.deepEqual(TOOLS.trend.hit(d, P, 200, 103, 6, box), { kind: 'body' });
  assert.equal(TOOLS.trend.hit(d, P, 200, 120, 6, box), null);
  assert.equal(TOOLS.trend.hit(d, P, 400, 100, 6, box), null);          // past the segment end
  const r = makeDrawing('ray', [{ t: 100, p: 100 }, { t: 300, p: 100 }]);
  assert.deepEqual(TOOLS.ray.hit(r, P, 800, 100, 6, box), { kind: 'body' });
});

test('horizontal and vertical lines hit across the pane', () => {
  const h = makeDrawing('hline', [{ t: 100, p: 250 }]);
  assert.deepEqual(TOOLS.hline.hit(h, P, 900, 252, 6, box), { kind: 'body' });
  const v = makeDrawing('vline', [{ t: 400, p: 0 }]);
  assert.deepEqual(TOOLS.vline.hit(v, P, 401, 480, 6, box), { kind: 'body' });
});

test('every line tool has anchors, defaults, paint and hit', () => {
  for (const k of ['trend', 'ray', 'extended', 'info', 'hline', 'hray', 'vline', 'cross', 'arrow', 'channel', 'regression']) {
    assert.ok(TOOLS[k], k);
    assert.ok(Number.isInteger(TOOLS[k].anchors) || TOOLS[k].anchors === 'free', k);
    assert.equal(typeof TOOLS[k].paint, 'function', k);
    assert.equal(typeof TOOLS[k].hit, 'function', k);
  }
});

test('undo restores previous state; redo reapplies', () => {
  const s = new DrawingStore();
  const d = s.add(makeDrawing('trend', [{ t: 0, p: 1 }, { t: 60, p: 2 }]));
  s.update(d.id, { points: [{ t: 0, p: 5 }, { t: 60, p: 2 }] });
  assert.equal(s.get(d.id).points[0].p, 5);
  s.undo();
  assert.equal(s.get(d.id).points[0].p, 1);
  s.undo();
  assert.equal(s.get(d.id), undefined);
  s.redo(); s.redo();
  assert.equal(s.get(d.id).points[0].p, 5);
});

test('style patch merges, does not replace', () => {
  const s = new DrawingStore();
  const d = s.add(makeDrawing('hline', [{ t: 0, p: 1 }]));
  s.update(d.id, { style: { color: '#ffffff' } });
  assert.equal(s.get(d.id).style.color, '#ffffff');
  assert.equal(s.get(d.id).style.width, 1);
});

test('visible(tf) respects tfs filter and hidden', () => {
  const s = new DrawingStore();
  const a = s.add(makeDrawing('hline', [{ t: 0, p: 1 }]));
  const b = s.add({ ...makeDrawing('hline', [{ t: 0, p: 2 }]), tfs: ['H1', 'H4'] });
  const c = s.add({ ...makeDrawing('hline', [{ t: 0, p: 3 }]), hidden: true });
  assert.deepEqual(s.visible('M5').map((x) => x.id), [a.id]);
  assert.deepEqual(s.visible('H4').map((x) => x.id), [a.id, b.id]);
  assert.ok(c);
});

test('clone shifts by dt and dp with a new id', () => {
  const s = new DrawingStore();
  const d = s.add(makeDrawing('trend', [{ t: 0, p: 1 }, { t: 60, p: 2 }]));
  const c = s.clone(d.id, 120, 10);
  assert.notEqual(c.id, d.id);
  assert.deepEqual(c.points, [{ t: 120, p: 11 }, { t: 180, p: 12 }]);
});

test('onChange fires with JSON on every edit', () => {
  const s = new DrawingStore();
  let calls = 0;
  s.onChange = (json) => { calls += 1; assert.ok(Array.isArray(json)); };
  const d = s.add(makeDrawing('hline', [{ t: 0, p: 1 }]));
  s.remove(d.id);
  assert.equal(calls, 2);
});
