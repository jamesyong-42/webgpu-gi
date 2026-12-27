import assert from 'node:assert/strict';
import { validatePrecision } from './precision.mjs';
import { measureShutter } from './shutter.mjs';
import { validateTransport } from './transport.mjs';
import { validateReuse } from './reuse.mjs';
import { validateReprojection } from './reprojection.mjs';
import { validateSampling } from './sampling.mjs';
import { validateReflections } from './reflections.mjs';
import { validateGloss } from './gloss.mjs';
import { validateFootprints } from './footprint.mjs';
import { validateShadows } from './shadows.mjs';
import { validateTubes } from './tubes.mjs';
import { validateTraversal } from './traversal.mjs';
import { validateFiltering } from './filter.mjs';
import { validateEdits } from './edits.mjs';

// The browser and the optional native runner use identical checks and tolerances.
export async function runFixtures(evaluate) {
  console.log('Half-precision history', await evaluate(validatePrecision));
  console.log('Temporal integration', await evaluate(validateSampling));
  console.log('GGX directional integration', await evaluate(validateGloss));
  console.log('Procedural tile coverage', await evaluate(validateFootprints));
  console.log('Directional sunlight and inclined receivers', await evaluate(validateShadows));
  console.log('Closed sculpture chart joins', await evaluate(validateTubes));
  console.log('Binary and compact traversal', await evaluate(validateTraversal));
  console.log('Visible reflection queue', await evaluate(validateReflections));
  console.log('Card filtering and thin dividers', await evaluate(validateFiltering));
  console.log('Display reuse versus full shading', await evaluate(validateEdits));
  const shutter = await evaluate(measureShutter);
  for (const { steps, error, meanError, closed, restored } of shutter) {
    const fast = steps === 12;
    assert(error < (fast ? 0.4 : 0.22), 'Per-texel shutter error');
    assert(meanError < (fast ? 0.18 : 0.11), 'Shutter response lag');
    assert(closed < (fast ? 0.05 : 0.01), 'Stale light behind the closed shutter');
    assert(Math.abs(restored - 1) < (fast ? 0.12 : 0.03), 'Light failed to return after reopening');
    console.log('Shutter response', { steps, error, meanError, closed, restored });
  }
  const stats = await evaluate(validateTransport);
  console.log('Analytic irradiance checks', stats);
  console.log('Visibility repair versus full retrace', await evaluate(validateReuse));
  console.log('Camera motion and disocclusion', await evaluate(validateReprojection));
}
