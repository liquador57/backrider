import test from 'node:test';
import assert from 'node:assert/strict';
import { makeSaver } from '../drawings.js';

test('pending save keeps the session it was scheduled for', () => {
  const calls = [];
  const s = makeSaver((sid, json) => calls.push([sid, json]), 500);
  s.schedule('A', [1]);
  s.flush();                                        // e.g. switching to session B flushes A's edit to A
  assert.deepEqual(calls, [['A', [1]]]);
  s.flush();
  assert.equal(calls.length, 1);                    // nothing pending any more
});

test('later schedule for the same session replaces the pending one', () => {
  const calls = [];
  const s = makeSaver((sid, json) => calls.push([sid, json]), 500);
  s.schedule('A', [1]); s.schedule('A', [1, 2]);
  s.flush();
  assert.deepEqual(calls, [['A', [1, 2]]]);
});

test('scheduling another session flushes the first one immediately', () => {
  const calls = [];
  const s = makeSaver((sid, json) => calls.push([sid, json]), 500);
  s.schedule('A', [1]); s.schedule('B', [9]);
  assert.deepEqual(calls, [['A', [1]]]);
  s.flush();
  assert.deepEqual(calls, [['A', [1]], ['B', [9]]]);
});
