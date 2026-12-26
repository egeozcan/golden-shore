import { MathUtils } from 'three';
import type { MoldId } from '../types';

export const MOLD_DIMENSIONS = {
  tower: { radius: 1.65, peakH: 1.32 },
  keep: { radius: 2.45, peakH: 1.92 },
  wall: { radius: 2.35, peakH: 0.94 },
  pyramid: { radius: 2.25, peakH: 1.42 },
  turtle: { radius: 2.15, peakH: 0.72 },
};

const EMPTY_TOWER = { h: 0, det: 0, w: 0 };

const scuteCenters: [number, number, number][] = [
  [0, 0.0, 0.36],
  [0, 0.56, 0.30],
  [0, -0.56, 0.30],
  [-0.49, 0.28, 0.27],
  [0.49, 0.28, 0.27],
  [-0.49, -0.32, 0.27],
  [0.49, -0.32, 0.27],
];

const flippers = [
  [-1.16, 0.54, 0.68, 0.32, 0.44],
  [1.16, 0.54, 0.68, 0.32, -0.44],
  [-0.92, -0.92, 0.52, 0.27, -0.52],
  [0.92, -0.92, 0.52, 0.27, 0.52],
].map(([fx, fz, rx, rz, angle]) => ({ fx, fz, rx, rz, c: Math.cos(angle), s: Math.sin(angle) }));

// Smoothstep with either ascending or descending edges.
const smooth = (edge0: number, edge1: number, x: number): number => {
  const t = MathUtils.clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
};

// Tapered tower with a recessed courtyard and a ring of merlons.
const evalTower = (
  tx: number,
  tz: number,
  botR: number,
  topR: number,
  h: number,
  merlons: number,
  merlonH: number,
  flutes = 0
): { h: number; det: number; w: number } => {
  const skirtR = botR * 1.26;
  const r2 = tx * tx + tz * tz;
  if (r2 >= skirtR * skirtR) return EMPTY_TOWER;
  const r = Math.sqrt(r2);

  const ang = Math.atan2(tz, tx);
  const fluteOff = flutes > 0 ? Math.sin(ang * flutes) * 0.018 : 0;
  const effR = r + fluteOff;

  // The shaft reaches full height at the top radius.
  const shaft = smooth(botR * 1.08, topR * 0.96, effR) * h;
  const blendW = smooth(skirtR, botR * 0.92, r);
  const skirt = blendW * (h * 0.1);
  let outH = Math.max(shaft, skirt);
  let det = 0;

  // Round the outer rim of the parapet.
  if (r < topR * 1.05) {
    const rimRing = smooth(topR * 1.05, topR * 0.88, r) * smooth(topR * 0.50, topR * 0.68, r);
    const merlonWave = Math.cos(ang * merlons);
    // Flat tops give each merlon a broad surface.
    const merlonMask = smooth(-0.18, 0.16, merlonWave);
    outH += rimRing * (merlonH * 0.18 + merlonMask * merlonH);
    det += rimRing * (merlonMask * 0.32 - 0.14);

    // Clean sunken courtyard floor inside the battlement parapet
    const innerMask = smooth(topR * 0.58, topR * 0.40, r);
    outH -= innerMask * 0.13;
    det -= innerMask * 0.20;
  }

  return { h: outH, det, w: blendW };
};

/**
 * Evaluate a rotated mold at the exact sand vertices under the bucket.
 * The shape is independent of the current terrain, so it can be prepared
 * over several frames while the bucket descends. Contact uses the live bed.
 */
export function createMoldShape(
  wx: number, wz: number, moldId: MoldId, rotationY: number,
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number },
  halfSize: number, cellSize: number
) {
  const { minX, maxX, minZ, maxZ } = bounds;
  const width = maxX - minX + 1, rows = maxZ - minZ + 1;
  const cosR = Math.cos(-rotationY), sinR = Math.sin(-rotationY);
  // Height above local ground, weight and surface relief.
  const samples = new Float32Array(width * rows * 3);
  let nextRow = 0;

  function prepare(fraction: number): void {
    const end = Math.min(rows, Math.ceil(rows * fraction));
    for (; nextRow < end; nextRow++) {
      const z = (nextRow + minZ) * cellSize - halfSize;
      const dz = z - wz;
      for (let ix = minX; ix <= maxX; ix++) {
        const x = ix * cellSize - halfSize;
        const dx = x - wx;
        const lx = dx * cosR - dz * sinR;
        const lz = dx * sinR + dz * cosR;
        let shapeH = 0;
        let det = 0;
        let blendWeight = 0;

        if (moldId === 'tower') {
          if (lx * lx + lz * lz > 1.37 ** 2) continue;
          const t = evalTower(lx, lz, 1.08, 0.90, 1.12, 6, 0.19, 10);
          shapeH = t.h;
          det = t.det;
          blendWeight = t.w;

          // Recess the doorway on the +Z side.
          if (lz > 0.56 && lz < 1.16 && Math.abs(lx) < 0.30) {
            const archW = 1.0 - Math.pow(lx / 0.30, 2);
            const doorCarve = smooth(0.56, 0.94, lz) * archW;
            shapeH = Math.max(0.08, shapeH - doorCarve * 0.56);
            det -= doorCarve * 0.82;
          }
        } else if (moldId === 'keep') {
          // Battered square fortress keep core
          const ax = Math.abs(lx);
          const az = Math.abs(lz);
          const boxD = Math.max(ax, az);
          if (boxD >= 1.94) continue;
          if (boxD < 1.88) {
            const wallH = smooth(1.56, 1.26, boxD) * 1.12;
            const skirt = smooth(1.88, 1.40, boxD) * 0.12;
            let kH = Math.max(wallH, skirt);
            let kDet = 0;

            // Curtain wall battlements.
            if (boxD > 0.92 && boxD < 1.34) {
              const along = ax > az ? lz : lx;
              const mWave = smooth(-0.15, 0.18, Math.cos(along * 7.5));
              const rim = smooth(1.34, 1.18, boxD) * smooth(0.92, 1.06, boxD);
              kH += rim * (0.04 + mWave * 0.17);
              kDet += rim * (mWave * 0.28 - 0.12);
            } else if (boxD <= 0.92) {
              kH -= smooth(0.92, 0.72, boxD) * 0.12;
            }

            shapeH = kH;
            det = kDet;
            blendWeight = smooth(1.88, 1.42, boxD);
          }

          // The four turret skirts do not overlap. Only the corner in
          // this quadrant can contribute. Four merlons are mirror-symmetric.
          const ct = evalTower(ax - 1.18, az - 1.18, 0.60, 0.49, 1.42, 4, 0.16);
          if (ct.h > shapeH) {
            shapeH = ct.h;
            det = ct.det;
          }
          blendWeight = Math.max(blendWeight, ct.w);

          // Central tower.
          const center = evalTower(lx, lz, 0.76, 0.63, 1.82, 5, 0.19, 8);
          if (center.h > shapeH) {
            shapeH = center.h;
            det = center.det;
          }
          blendWeight = Math.max(blendWeight, center.w);

          // Carve the front gate.
          if (lz > 0.90 && lz < 1.62 && Math.abs(lx) < 0.38) {
            const archW = 1.0 - Math.pow(lx / 0.38, 2);
            const gateMask = smooth(0.90, 1.28, lz) * archW;
            shapeH = Math.max(0.12, shapeH - gateMask * 0.60);
            det -= gateMask * 0.85;
          }
        } else if (moldId === 'wall') {
          const ax = Math.abs(lx);
          const az = Math.abs(lz);
          if (ax < 2.02 && az < 0.88) {
            const mx = smooth(1.78, 1.54, ax);
            const mz = smooth(0.62, 0.42, az);
            const skirt = smooth(2.02, 1.6, ax) * smooth(0.88, 0.5, az) * 0.12;
            shapeH = Math.max(mx * mz * 0.76, skirt);
            if (ax < 1.62 && az > 0.16 && az < 0.48) {
              const merl = smooth(-0.18, 0.18, Math.cos(lx * 8.6));
              const edge = smooth(0.48, 0.35, az) * smooth(0.16, 0.26, az);
              shapeH += edge * (0.04 + merl * 0.18);
              det += edge * (merl * 0.28 - 0.10);
            } else if (ax < 1.5 && az <= 0.16) {
              shapeH -= 0.08;
              det -= 0.14;
            }
            blendWeight = smooth(2.02, 1.62, ax) * smooth(0.88, 0.54, az);
          }
        } else if (moldId === 'pyramid') {
          const box = Math.max(Math.abs(lx), Math.abs(lz));
          if (box < 2.0) {
            // Four nested tiers with beveled corners.
            const t1 = smooth(1.74, 1.50, box) * 0.33;
            const t2 = smooth(1.34, 1.12, box) * 0.33;
            const t3 = smooth(0.93, 0.73, box) * 0.33;
            const t4 = smooth(0.52, 0.34, box) * 0.31;
            const skirt = smooth(2.0, 1.62, box) * 0.08;
            shapeH = Math.max(skirt, t1 + t2 + t3 + t4);

            // Steps on the front face (+Z).
            if (lz > 0.18 && lz < 1.78 && Math.abs(lx) < 0.42) {
              const rampU = MathUtils.clamp((1.76 - lz) / 1.54, 0, 1);
              const stepIdx = Math.floor(rampU * 8);
              const stepFrac = rampU * 8 - stepIdx;
              const stairH = ((stepIdx + smooth(0.0, 0.28, stepFrac)) / 8) * 1.28 + 0.04;
              const cheek = smooth(0.42, 0.34, Math.abs(lx)) * smooth(0.24, 0.30, Math.abs(lx)) * 0.10;
              const treadEdge = smooth(0.36, 0.28, Math.abs(lx));
              shapeH = Math.max(shapeH, stairH * treadEdge + cheek);
              det += treadEdge * (stepFrac < 0.22 ? -0.32 : 0.22) + cheek * 1.4;
            }
            blendWeight = smooth(2.0, 1.64, box);
          }
        } else if (moldId === 'turtle') {
          if (Math.abs(lx) > 2 || Math.abs(lz) > 2) continue;
          // Turtle shell.
          const shellR = Math.sqrt((lx / 1.06) ** 2 + (lz / 1.24) ** 2);
          if (shellR < 1.22) {
            const dome = shellR < 1.0 ? Math.sqrt(Math.max(0, 1 - shellR * shellR)) * 0.62 + 0.08 : 0;
            // Rolled outer carapace collar rim
            const collar = smooth(1.16, 0.94, shellR) * smooth(0.76, 0.92, shellR) * 0.14;
            let tH = Math.max(dome, collar);
            let tDet = 0;

            // Seven hexagonal plates separated by grooves.
            if (shellR < 0.92) {
              let bestScute = 0;
              for (const [sx, sz, sr] of scuteCenters) {
                const dxS = Math.abs(lx - sx);
                const dzS = Math.abs(lz - sz);
                const hexD = Math.max(dxS * 0.866 + dzS * 0.5, dzS) / sr;
                const plate = smooth(0.98, 0.72, hexD);
                if (plate > bestScute) bestScute = plate;
              }
              tH += bestScute * 0.11 - (1 - bestScute) * 0.036;
              tDet += bestScute * 0.34 - (1 - bestScute) * 0.38;
            }

            shapeH = tH;
            det = tDet;
            blendWeight = smooth(1.22, 0.94, shellR);
          }

          // Head (+Z).
          const headD = Math.sqrt((lx / 0.38) ** 2 + ((lz - 1.38) / 0.46) ** 2);
          if (headD < 1.12) {
            const hh = smooth(1.12, 0.25, headD) * 0.46;
            if (hh > shapeH) {
              shapeH = hh;
              det = 0.18;
            }
            blendWeight = Math.max(blendWeight, smooth(1.12, 0.78, headD));
          }

          // Flippers.
          for (const { fx, fz, rx, rz, c, s } of flippers) {
            if (Math.abs(lx - fx) > rx * 1.15 || Math.abs(lz - fz) > rx * 1.15) continue;
            const plx = (lx - fx) * c - (lz - fz) * s;
            const plz = (lx - fx) * s + (lz - fz) * c;
            const fd = Math.sqrt((plx / rx) ** 2 + (plz / rz) ** 2);
            if (fd < 1.15) {
              const fh = smooth(1.15, 0.22, fd) * 0.28;
              if (fh > shapeH) {
                shapeH = fh;
                det = 0.14;
              }
              blendWeight = Math.max(blendWeight, smooth(1.15, 0.78, fd));
            }
          }

          // Tail (-Z).
          const tailD = Math.sqrt((lx / 0.18) ** 2 + ((lz + 1.32) / 0.34) ** 2);
          if (tailD < 1.05) {
            const th = smooth(1.05, 0.2, tailD) * 0.22;
            if (th > shapeH) shapeH = th;
            blendWeight = Math.max(blendWeight, smooth(1.05, 0.72, tailD));
          }
        }

        if (blendWeight <= 0.004) continue;
        const crumble = Math.sin(x * 11.4 + z * 9.8) * 0.009 + Math.cos(x * 19.7 - z * 17.3) * 0.005;
        const i = (nextRow * width + ix - minX) * 3;
        samples[i] = shapeH + crumble * blendWeight;
        samples[i + 1] = blendWeight;
        samples[i + 2] = det;
      }
    }
  }

  return { wx, wz, moldId, rotationY, bounds, samples, prepare };
}

export type MoldShape = ReturnType<typeof createMoldShape>;
