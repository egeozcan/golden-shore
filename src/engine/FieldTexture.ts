import * as THREE from 'three';

const scalar = new Float32Array(1);
const bits = new Uint32Array(scalar.buffer);

/**
 * Pack finite float32 field samples into WebGL binary16, rounding to nearest
 * even. Writing individual Float16Array elements is slow on some WebKit builds.
 */
export function encodeHalf(value: number): number {
  scalar[0] = value;
  const word = bits[0];
  const sign = (word >>> 16) & 0x8000;
  const magnitude = word & 0x7fffffff;
  if (magnitude < 0x38800000) {
    // Below 2^-14 the half step is 2^-24, the float32 spacing at 0.5.
    scalar[0] = Math.abs(scalar[0]) + 0.5;
    return sign | (bits[0] - 0x3f000000);
  }
  if (magnitude >= 0x477fe000) return sign | 0x7bff; // Clamp to 65504.
  // Change the exponent bias from 127 to 15 and round off 13 mantissa bits.
  const bias = 0xfff + ((magnitude >>> 13) & 1);
  return sign | ((magnitude - 0x38000000 + bias) >>> 13);
}

export function createFieldTexture(size: number, channels: 1 | 4) {
  const data = new Uint16Array(size * size * channels);
  const texture = new THREE.DataTexture(
    data, size, size, channels === 1 ? THREE.RedFormat : THREE.RGBAFormat, THREE.HalfFloatType
  );
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  return { texture, data };
}
