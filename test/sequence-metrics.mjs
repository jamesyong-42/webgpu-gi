import assert from 'node:assert/strict';
import { metrics } from './quality-tools.mjs';

// All receivers are fixed in world space. Exclude the settled starting
// frame from the error totals but use it for the first temporal difference.
// The same light-energy denominator keeps the two RMS errors comparable.
export function sequenceMetrics(sequence, references) {
  assert.equal(sequence.length, references.length);
  assert(sequence.length >= 2);
  const frames = [];
  let error = 0,
    deltaError = 0,
    change = 0,
    energy = 0;
  for (let t = 0; t < sequence.length; t++) {
    const x = sequence[t],
      ref = references[t];
    const frame = metrics(x, ref);
    frames.push(frame);
    if (t === 0) continue;
    assert.equal(ref.length, references[0].length);
    let referenceStep = 0,
      stepError = 0,
      frameEnergy = 0;
    for (let i = 0; i < ref.length; i++) {
      const dx = x[i] - sequence[t - 1][i];
      const dr = ref[i] - references[t - 1][i];
      error += (x[i] - ref[i]) ** 2;
      referenceStep += dr ** 2;
      stepError += (dx - dr) ** 2;
      frameEnergy += ref[i] ** 2;
    }
    frame.changeError = Math.sqrt(stepError / frameEnergy);
    frame.referenceChange = Math.sqrt(referenceStep / frameEnergy);
    deltaError += stepError;
    change += referenceStep;
    energy += frameEnergy;
  }
  return {
    normalizedRMSE: Math.sqrt(error / energy),
    changeError: Math.sqrt(deltaError / energy),
    referenceChange: Math.sqrt(change / energy),
    frames,
  };
}
