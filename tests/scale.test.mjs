import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BasketTracker, StabilityDetector, parseScaleLine } from '../web/js/scale.js';

test('continuous basket: each item = new stable reading minus previous', () => {
  const b = new BasketTracker();
  assert.equal(b.accept(1.25, true), 1.25);   // tomatoes
  assert.equal(b.accept(1.75, true), 0.5);    // onions added on top
  assert.equal(b.accept(2.0, true), 0.25);    // chillies
  assert.equal(b.pending(2.0), 0);
});

test('refuses unstable or empty readings', () => {
  const b = new BasketTracker();
  assert.throws(() => b.accept(1, false), /settle/);
  b.accept(1, true);
  assert.throws(() => b.accept(1.001, true), /first/);
  assert.throws(() => b.accept(0.5, true), /lighter/);
});

test('release and reset', () => {
  const b = new BasketTracker();
  b.accept(1, true); b.accept(1.5, true);
  b.release(0.5);
  assert.equal(b.pending(1.5), 0.5);
  b.reset(0);
  assert.equal(b.pending(0.8), 0.8);
});

test('stability needs a steady reading', () => {
  const d = new StabilityDetector(700);
  assert.equal(d.push(1.0, 0), false);
  assert.equal(d.push(1.001, 500), false);   // noise, still same reading
  assert.equal(d.push(1.001, 750), true);
  assert.equal(d.push(1.2, 800), false);     // changed
  assert.equal(d.push(1.2, 1600), true);
});

test('parses scale output formats', () => {
  assert.deepEqual(parseScaleLine('ST,GS,+  1.250kg'), { weight: 1.25, stable: true });
  assert.deepEqual(parseScaleLine('US,GS,+  0.800kg'), { weight: 0.8, stable: false });
  assert.equal(parseScaleLine('W: 1250 g').weight, 1.25);
  assert.equal(parseScaleLine('  0.345 kg').weight, 0.345);
  assert.equal(parseScaleLine('hello'), null);
});
