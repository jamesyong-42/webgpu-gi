import test from 'node:test';
import assert from 'node:assert/strict';
import { sequenceMetrics } from './sequence-metrics.mjs';

test('A fixed bias affects the lighting level but cancels across consecutive frames', () => {
  const ref = [[2], [3], [4]];
  const result = sequenceMetrics([[3], [4], [5]], ref);
  assert.equal(result.changeError, 0);
  assert.equal(result.normalizedRMSE, Math.sqrt(2 / 25));
  assert.equal(result.referenceChange, Math.sqrt(2 / 25));
  assert.equal(result.frames[1].referenceChange, 1 / 3);
  assert.equal(result.frames[0].changeError, undefined);
});

test('Alternating errors have twice the temporal RMS at constant illumination', () => {
  const ref = [
    [4, 3],
    [4, 3],
    [4, 3],
  ];
  const result = sequenceMetrics(
    [
      [5, 3],
      [3, 3],
      [5, 3],
    ],
    ref
  );
  assert.equal(result.referenceChange, 0);
  assert.equal(result.normalizedRMSE, 0.2);
  assert.equal(result.changeError, 0.4);
  assert.equal(result.frames[1].changeError, 0.4);
});

test('The initial state contributes only to the first change in lighting', () => {
  const ref = [[2], [3], [4]];
  const result = sequenceMetrics([[1], [3], [4]], ref);
  assert.equal(result.normalizedRMSE, 0);
  assert.equal(result.changeError, 0.2);
  assert.equal(result.frames[2].changeError, 0);
  assert.throws(() => sequenceMetrics([[1], [2]], [[2], [3, 4]]));
});
