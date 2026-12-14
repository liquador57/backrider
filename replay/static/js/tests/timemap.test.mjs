import test from 'node:test';
import assert from 'node:assert/strict';
import { timeToLogical, logicalToTime, snapToOHLC } from '../timemap.js';

const H = 3600;

test('inside bar uses fraction', () => {
  assert.equal(timeToLogical([0, H, 2 * H], H, 1.5 * H), 1.5);
  assert.equal(timeToLogical([0, H, 2 * H], H, H), 1);
});

test('gap clamps to end of bar', () => {
  const times = [0, H, 60 * H];                     // weekend-like gap after bar 1
  const l = timeToLogical(times, H, 30 * H);
  assert.ok(l > 1.99 && l < 2, `got ${l}`);
});

test('beyond ends extrapolates', () => {
  const times = [10 * H, 11 * H, 12 * H];
  assert.equal(timeToLogical(times, H, 8 * H), -2);
  assert.equal(timeToLogical(times, H, 15 * H), 5);
});

test('round trip M1 anchor on H4', () => {
  const H4 = 4 * H;
  const times = [0, H4, 2 * H4, 3 * H4];
  for (const t of [60, 5 * 60 * 7, H4 + 37 * 60, 3 * H4 + 119 * 60]) {
    assert.equal(logicalToTime(times, H4, timeToLogical(times, H4, t)), t);
  }
});

test('same anchor different tf same time', () => {
  const t = 2 * H + 15 * 60;
  const m15 = Array.from({ length: 20 }, (_, i) => i * 900);
  const h1 = [0, H, 2 * H, 3 * H];
  assert.equal(logicalToTime(m15, 900, timeToLogical(m15, 900, t)), t);
  assert.equal(logicalToTime(h1, H, timeToLogical(h1, H, t)), t);
});

test('logicalToTime beyond ends', () => {
  assert.equal(logicalToTime([0, H], H, 3), 3 * H);
  assert.equal(logicalToTime([0, H], H, -1), -H);
});

test('empty times give null', () => {
  assert.equal(timeToLogical([], H, 5), null);
  assert.equal(logicalToTime([], H, 1), null);
});

test('magnet snaps to nearest OHLC within tolerance', () => {
  const bar = { open: 10, high: 12, low: 9, close: 11 };
  assert.equal(snapToOHLC(bar, 11.9, 0.3), 12);
  assert.equal(snapToOHLC(bar, 10.5, 0.2), null);
});
