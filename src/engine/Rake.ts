import { MathUtils } from 'three';
import type { SandField } from './SandField';

export const TINE_COUNT = 7;
export const TINE_PITCH = 0.21;
export const RAKE_SCALE = 0.82;
export const RAKE_RADIUS = TINE_COUNT * TINE_PITCH * RAKE_SCALE / 2;

function split(height: Float32Array, i: number, offset: number, share: number): void {
  height[i - offset] += share;
  height[i + offset] += share;
}

/** Sweep the teeth along a straight segment ending at (x, z). */
export function sweepRake(
  sand: SandField, x: number, z: number, dirX: number, dirZ: number, radius: number, distance: number
) {
  const { gridSize: n, cellSize, height, detail } = sand;
  const pitch = 2 * radius / TINE_COUNT;
  // Deposit each scoop half a pitch to either side. Bilinear weights keep
  // both ridges at the same distance from the tooth on angled strokes.
  const half = pitch / (2 * cellSize);
  const sx = -dirZ * half, sz = dirX * half;
  const ox = Math.floor(sx), oz = Math.floor(sz);
  const offset = oz * n + ox;
  const fx = sx - ox, fz = sz - oz;
  const edge = Math.ceil(half) + 1;
  const reach = 0.07;
  const rx = radius * Math.abs(dirZ) + reach;
  const rz = radius * Math.abs(dirX) + reach;
  const fromX = x - distance * dirX, fromZ = z - distance * dirZ;
  const x0 = Math.max(edge, Math.floor(sand.worldToIndexFloat(Math.min(x, fromX) - rx)));
  const x1 = Math.min(n - edge - 1, Math.ceil(sand.worldToIndexFloat(Math.max(x, fromX) + rx)));
  const z0 = Math.max(edge, Math.floor(sand.worldToIndexFloat(Math.min(z, fromZ) - rz)));
  const z1 = Math.min(n - edge - 1, Math.ceil(sand.worldToIndexFloat(Math.max(z, fromZ) + rz)));

  for (let iz = z0; iz <= z1; iz++) {
    const dz = sand.indexToWorld(iz) - z;
    for (let ix = x0; ix <= x1; ix++) {
      const dx = sand.indexToWorld(ix) - x;
      const along = -dx * dirX - dz * dirZ;
      if (along < -reach || along > distance + reach) continue;
      const across = (dz * dirX - dx * dirZ) / pitch;
      const tooth = Math.round(across);
      if (Math.abs(tooth) > (TINE_COUNT - 1) / 2) continue;
      const taper = 1 - MathUtils.smoothstep(Math.abs(across - tooth), 0, 0.36);
      if (taper === 0) continue;
      // Integrating the contact profile between endpoints makes consecutive
      // segments add to the same furrow at any input or display rate.
      const coverage = MathUtils.smoothstep(along, -reach, reach)
        - MathUtils.smoothstep(along - distance, -reach, reach);
      const i = iz * n + ix;
      const cut = Math.min(Math.max(0, height[i] + 0.92), 0.028 * taper * coverage);
      height[i] -= cut;
      detail[i] = Math.max(-1, detail[i] - cut * 21);
      split(height, i, offset, cut * 0.5 * (1 - fx) * (1 - fz));
      split(height, i, offset + 1, cut * 0.5 * fx * (1 - fz));
      split(height, i, offset + n, cut * 0.5 * (1 - fx) * fz);
      split(height, i, offset + n + 1, cut * 0.5 * fx * fz);
    }
  }

  return { minX: x0 - edge, maxX: x1 + edge, minZ: z0 - edge, maxZ: z1 + edge };
}
