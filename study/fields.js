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
export function compareFields(reference, estimate) {
  const count = reference.length / 3;
  let energy = 0,
    sum = 0;
  const errors = new Float32Array(count);
  for (let i = 0; i < count; i++) {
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
  for (let i = 0; i < count; i++) errors[i] /= level;
  return { error: Math.sqrt(sum / energy), errors };
}
