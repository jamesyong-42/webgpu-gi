// Five planes of nonnegative RGB binary16, little-endian. All planes
// share the rectangle order in docs/quality.json. A manual decode keeps
// the study usable on browsers that do not expose Float16Array or WebGPU.
export const planes = ['reference', 'original', 'updated', 'originalRaw', 'updatedRaw'];

export function unpackFields(buffer, receivers) {
  const source = new DataView(buffer);
  const stride = 3 * receivers;
  if (buffer.byteLength !== planes.length * 2 * stride) throw Error('Wrong field size');
  let offset = 0;
  const fields = {};
  for (const name of planes) {
    const values = new Float32Array(stride);
    for (let i = 0; i < stride; i++, offset += 2) {
      const bits = source.getUint16(offset, true);
      const e = bits >> 10;
      if (e >= 31) throw Error('Invalid light sample');
      values[i] = e === 0 ? bits * 2 ** -24 : (1024 + (bits & 1023)) * 2 ** (e - 25);
    }
    fields[name] = values;
  }
  return fields;
}

// Normalize every texel on a surface by the same RMS reference level.
// This keeps a dark corner from dominating because its local value is tiny.
export function compareFields(reference, estimate, valid) {
  const size = reference.length / 3;
  let count = 0,
    energy = 0,
    sum = 0;
  const errors = new Float32Array(size);
  for (let i = 0; i < size; i++) {
    if (valid && !valid[i]) continue;
    count++;
    let sq = 0;
    for (let j = 3 * i; j < 3 * i + 3; j++) {
      energy += reference[j] ** 2;
      const contribution = (estimate[j] - reference[j]) ** 2;
      sq += contribution;
      sum += contribution;
    }
    errors[i] = Math.sqrt(sq);
  }
  const level = Math.sqrt(energy / count);
  if (!(level > 0 && Number.isFinite(sum))) throw Error('Invalid reference energy');
  for (let i = 0; i < size; i++) errors[i] /= level;
  return { error: Math.sqrt(sum / energy), errors };
}

// The CPU tracer evaluates every texel center or one in each of 8 × 8 strata.
// Preserve empty strata. A sample inside another solid has no meaningful
// incident light, and must not contribute to the RMS denominator.
export const pathGridSize = 8;
export function pathGrids(layout, fields, paths, dense = false) {
  if (paths.signature !== layout.signature || paths.scene !== layout.id)
    throw Error('Unrelated path measurements');
  const points = new Map(paths.receivers.map((point) => [point.index, point]));
  let first = 0,
    matched = 0;
  const grids = layout.rectangles.map(([, , w, h], id) => {
    const width = dense ? w : pathGridSize;
    const height = dense ? h : pathGridSize;
    const samples = Object.fromEntries(planes.map((key) => [key, new Float64Array(3 * width * height)]));
    const valid = new Uint8Array(width * height);
    for (let i = 0; i < width * height; i++) {
      const x = Math.floor((((i % width) + 0.5) * w) / width);
      const y = Math.floor(((Math.floor(i / width) + 0.5) * h) / height);
      const index = first + y * w + x;
      const point = points.get(index);
      if (!point) continue;
      if (point.id !== id) throw Error('Path on the wrong surface');
      valid[i] = 1;
      matched++;
      for (const key of planes) {
        for (let k = 0; k < 3; k++) {
          samples[key][3 * i + k] =
            key === 'reference' ? (point.A[k] + point.B[k]) / 2 : fields[key][3 * index + k];
        }
      }
    }
    first += w * h;
    return { width, height, samples, valid, stats: paths.surfaces[id] };
  });
  if (matched !== paths.receivers.length) throw Error('Path outside the sampled grid');
  return { grids, pathsPerPoint: paths.pathsPerReceiver };
}
