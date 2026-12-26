import * as THREE from 'three';

/**
 * True Real-Time Coupled 2D Shallow-Water Virtual-Pipe Fluid Engine (Mei et al. 2007):
 * - 181x181 fluid grid (exact 2:1 subgrid of 361x361 SandField over 20m x 20m playable cove)
 * - Volume-conserving 4-pipe outflow flux solver with Manning depth-dependent friction (unconditionally stable!)
 * - ONE unified water domain: Mediterranean ocean waves + shore swash + flowing streams + dug canals + moats
 * - Pouring water on slopes streams downhill under gravity, splits around castles, pools level, & overflows rims
 * - Digging a canal to the ocean makes real ocean water rush in; breaching a moat drains water out to sea
 * - Coupled capillary sand wetting, realistic seepage into dry sand, and velocity-driven hydraulic erosion
 * - Exports HalfFloat fluidDataTex (surfaceH, depth, vx, vz) + foamDataTex for pixel-accurate GPU rendering!
 */
export class WaterSimulation {
  public readonly gridSize = 181;
  public readonly worldSize = 20.0;
  public readonly halfSize = 10.0;
  public readonly cellSize: number;

  public readonly bed: Float32Array;
  public readonly depth: Float32Array;
  public readonly surfaceH: Float32Array;
  public readonly fluxL: Float32Array;
  public readonly fluxR: Float32Array;
  public readonly fluxT: Float32Array;
  public readonly fluxB: Float32Array;
  public readonly vx: Float32Array;
  public readonly vz: Float32Array;
  public readonly foam: Float32Array;
  public readonly foamNext: Float32Array;
  public readonly sediment: Float32Array;

  public readonly fluidTexture: THREE.DataTexture;
  private readonly fluidHalfData: Uint16Array;

  public readonly foamTexture: THREE.DataTexture;
  private readonly foamByteData: Uint8Array;

  public seaLevel = 0.04;
  public currentSwashWaterY = 0.1;
  public currentSwashZ = 5.8;
  public swashIntensity = 0.35;

  private bigWaveTimer = 0;
  private readonly bigWaveDuration = 5.6;

  // Scratch masks for horizontal water-surface extrapolation (prevents upward-creeping shoreline artifacts!)
  private readonly extH: Float32Array;
  private readonly extMask: Uint8Array;
  private readonly extMask2: Uint8Array;

  constructor() {
    const N = this.gridSize;
    this.cellSize = this.worldSize / (N - 1);
    const count = N * N;

    this.bed = new Float32Array(count);
    this.depth = new Float32Array(count);
    this.surfaceH = new Float32Array(count);
    this.fluxL = new Float32Array(count);
    this.fluxR = new Float32Array(count);
    this.fluxT = new Float32Array(count);
    this.fluxB = new Float32Array(count);
    this.vx = new Float32Array(count);
    this.vz = new Float32Array(count);
    this.foam = new Float32Array(count);
    this.foamNext = new Float32Array(count);
    this.sediment = new Float32Array(count);

    this.extH = new Float32Array(count);
    this.extMask = new Uint8Array(count);
    this.extMask2 = new Uint8Array(count);

    this.fluidHalfData = new Uint16Array(count * 4);
    this.fluidTexture = new THREE.DataTexture(
      this.fluidHalfData,
      N,
      N,
      THREE.RGBAFormat,
      THREE.HalfFloatType
    );
    this.fluidTexture.minFilter = THREE.LinearFilter;
    this.fluidTexture.magFilter = THREE.LinearFilter;
    this.fluidTexture.wrapS = THREE.ClampToEdgeWrapping;
    this.fluidTexture.wrapT = THREE.ClampToEdgeWrapping;
    this.fluidTexture.flipY = false;

    this.foamByteData = new Uint8Array(count * 4);
    this.foamTexture = new THREE.DataTexture(
      this.foamByteData,
      N,
      N,
      THREE.RGBAFormat,
      THREE.UnsignedByteType
    );
    this.foamTexture.minFilter = THREE.LinearFilter;
    this.foamTexture.magFilter = THREE.LinearFilter;
    this.foamTexture.wrapS = THREE.ClampToEdgeWrapping;
    this.foamTexture.wrapT = THREE.ClampToEdgeWrapping;
    this.foamTexture.flipY = false;
  }

  public worldToIndexFloat(w: number): number {
    return ((w + this.halfSize) / this.worldSize) * (this.gridSize - 1);
  }

  public indexToWorld(i: number): number {
    return -this.halfSize + i * this.cellSize;
  }

  /** Syncs the 181x181 fluid bed elevation from the 361x361 SandField height array (exact 2:1 coupling) */
  public syncBedFromSand(
    sandHeight: Float32Array,
    sandN: number,
    minSX = 0,
    maxSX = sandN - 1,
    minSZ = 0,
    maxSZ = sandN - 1
  ): void {
    const FN = this.gridSize;
    const fx0 = Math.max(0, Math.floor(minSX / 2));
    const fx1 = Math.min(FN - 1, Math.ceil(maxSX / 2));
    const fz0 = Math.max(0, Math.floor(minSZ / 2));
    const fz1 = Math.min(FN - 1, Math.ceil(maxSZ / 2));

    for (let fz = fz0; fz <= fz1; fz++) {
      const sz = Math.min(sandN - 1, fz * 2);
      const szm = Math.max(0, sz - 1);
      const szp = Math.min(sandN - 1, sz + 1);
      for (let fx = fx0; fx <= fx1; fx++) {
        const sx = Math.min(sandN - 1, fx * 2);
        const sxm = Math.max(0, sx - 1);
        const sxp = Math.min(sandN - 1, sx + 1);
        // Center-weighted 5-tap average preserves narrow hand-dug channels cleanly
        const hC = sandHeight[sz * sandN + sx];
        const hN =
          (sandHeight[sz * sandN + sxm] +
            sandHeight[sz * sandN + sxp] +
            sandHeight[szm * sandN + sx] +
            sandHeight[szp * sandN + sx]) *
          0.25;
        this.bed[fz * FN + fx] = hC * 0.65 + hN * 0.35;
      }
    }
  }

  /** Resets fluid state to natural calm coastal ocean at sea level */
  public resetOcean(): void {
    const N = this.gridSize;
    this.fluxL.fill(0);
    this.fluxR.fill(0);
    this.fluxT.fill(0);
    this.fluxB.fill(0);
    this.vx.fill(0);
    this.vz.fill(0);
    this.foam.fill(0);
    this.sediment.fill(0);

    for (let fz = 0; fz < N; fz++) {
      const wz = this.indexToWorld(fz);
      for (let fx = 0; fx < N; fx++) {
        const idx = fz * N + fx;
        const b = this.bed[idx];
        // Fill offshore ocean cleanly up to seaLevel
        if (wz > 3.2 && b < this.seaLevel) {
          this.depth[idx] = this.seaLevel - b;
        } else {
          this.depth[idx] = 0;
        }
      }
    }
    this.uploadTextures();
  }

  /** Restores depth snapshot for undo & zeroes momentum */
  public restoreDepth(snapshotDepth: Float32Array): void {
    this.depth.set(snapshotDepth);
    this.fluxL.fill(0);
    this.fluxR.fill(0);
    this.fluxT.fill(0);
    this.fluxB.fill(0);
    this.vx.fill(0);
    this.vz.fill(0);
    this.foam.fill(0);
    this.uploadTextures();
  }

  /** Injects real physical water volume + outward splash ripple velocity impulse (Watering Can!) */
  public addWater(wx: number, wz: number, radius: number, rate: number, dt: number): void {
    const N = this.gridSize;
    const cx = this.worldToIndexFloat(wx);
    const cz = this.worldToIndexFloat(wz);
    const rCells = Math.ceil(radius / this.cellSize) + 1;
    const minX = Math.max(1, Math.floor(cx - rCells));
    const maxX = Math.min(N - 2, Math.ceil(cx + rCells));
    const minZ = Math.max(1, Math.floor(cz - rCells));
    const maxZ = Math.min(N - 2, Math.ceil(cz + rCells));
    const invR = 1 / radius;

    for (let fz = minZ; fz <= maxZ; fz++) {
      const z = this.indexToWorld(fz);
      const dz = z - wz;
      for (let fx = minX; fx <= maxX; fx++) {
        const x = this.indexToWorld(fx);
        const dx = x - wx;
        const dist = Math.hypot(dx, dz) * invR;
        if (dist >= 1) continue;

        const falloff = Math.pow(1 - dist * dist, 1.4);
        const idx = fz * N + fx;
        const addD = rate * falloff * dt;
        this.depth[idx] = Math.min(2.2, this.depth[idx] + addD);

        // Bubbly aerated splash foam right where the watering stream hits!
        this.foam[idx] = Math.min(1.0, this.foam[idx] + falloff * dt * 2.6);

        // Gentle radial splash impulse so concentric ripples radiate smoothly outward!
        const rLen = Math.hypot(dx, dz) + 0.05;
        const impulse = addD * 0.12;
        if (dx < 0) this.fluxL[idx] += (-dx / rLen) * impulse;
        else this.fluxR[idx] += (dx / rLen) * impulse;
        if (dz < 0) this.fluxT[idx] += (-dz / rLen) * impulse;
        else this.fluxB[idx] += (dz / rLen) * impulse;
      }
    }
  }

  /** Fills a dug basin smoothly up to a physical water surface elevation (for starter diorama moat!) */
  public fillBasinToLevel(wx: number, wz: number, radius: number, waterLevel: number): void {
    const N = this.gridSize;
    const cx = this.worldToIndexFloat(wx);
    const cz = this.worldToIndexFloat(wz);
    const rCells = Math.ceil(radius / this.cellSize) + 1;
    const minX = Math.max(1, Math.floor(cx - rCells));
    const maxX = Math.min(N - 2, Math.ceil(cx + rCells));
    const minZ = Math.max(1, Math.floor(cz - rCells));
    const maxZ = Math.min(N - 2, Math.ceil(cz + rCells));

    for (let fz = minZ; fz <= maxZ; fz++) {
      const z = this.indexToWorld(fz);
      for (let fx = minX; fx <= maxX; fx++) {
        const x = this.indexToWorld(fx);
        if (Math.hypot(x - wx, z - wz) > radius) continue;
        const idx = fz * N + fx;
        const need = waterLevel - this.bed[idx];
        if (need > this.depth[idx]) {
          this.depth[idx] = need;
        }
      }
    }
  }

  public triggerBigWave(): void {
    this.bigWaveTimer = this.bigWaveDuration;
  }

  public isBigWaveActive(): boolean {
    return this.bigWaveTimer > 0;
  }

  /** Evaluates the ocean wave elevation along the offshore boundary (z = +10m) */
  public getOceanBoundaryHeight(wx: number, elapsed: number, surge: number): number {
    const swell1 = Math.sin(elapsed * 1.15 + Math.sin(wx * 0.22) * 0.85) * 0.11;
    const swell2 = Math.sin(elapsed * 1.92 - wx * 0.36) * 0.032;
    return this.seaLevel + 0.08 + swell1 + swell2 + surge * 0.56;
  }

  /**
   * Runs one frame of coupled Shallow-Water Fluid Physics + Capillary Sand Wetting + Hydraulic Erosion!
   * Returns dirty sand bounding box if hydraulic erosion or wetting modified the SandField.
   */
  public step(
    elapsed: number,
    dt: number,
    sandHeight: Float32Array,
    sandWetness: Float32Array,
    sandCompaction: Float32Array,
    sandN: number,
    skipTextureUpload = false
  ): {
    sandDirty: boolean;
    minSX: number;
    maxSX: number;
    minSZ: number;
    maxSZ: number;
    surge: number;
  } {
    const clampedDt = Math.min(0.034, Math.max(0.004, dt));

    // Big wave surge envelope
    let surge = 0;
    if (this.bigWaveTimer > 0) {
      this.bigWaveTimer = Math.max(0, this.bigWaveTimer - clampedDt);
      const u = 1 - this.bigWaveTimer / this.bigWaveDuration;
      // Sharp rising wave crest, smooth receding backwash!
      surge = Math.sin(Math.pow(u, 0.72) * Math.PI);
    }

    const naturalSwash = Math.sin(elapsed * 1.15) * 0.5 + 0.5;
    this.swashIntensity = Math.min(1, naturalSwash * 0.62 + surge * 0.95);
    this.currentSwashWaterY = this.seaLevel + 0.08 + naturalSwash * 0.12 + surge * 0.52;
    this.currentSwashZ = 6.2 - naturalSwash * 1.1 - surge * 3.8;

    const N = this.gridSize;
    const l = this.cellSize;
    const cellArea = l * l;
    const invCellArea = 1.0 / cellArea;
    const g = 9.81;
    // Pipe cross-section tuned for snappy, lively beach-water flow speed
    const pipeCoeff = g * 0.34 * l;

    const substeps = 6;
    const subDt = clampedDt / substeps;

    const bed = this.bed;
    const depth = this.depth;
    const fL = this.fluxL;
    const fR = this.fluxR;
    const fT = this.fluxT;
    const fB = this.fluxB;
    const vx = this.vx;
    const vz = this.vz;
    const foam = this.foam;

    for (let s = 0; s < substeps; s++) {
      const subTime = elapsed - clampedDt + (s + 1) * subDt;

      // 1. Drive physical Mediterranean ocean boundary along bottom 3 rows (z = +9.78..+10.0m)
      for (let fz = N - 3; fz < N; fz++) {
        const blend = fz === N - 1 ? 1.0 : fz === N - 2 ? 0.65 : 0.32;
        for (let fx = 0; fx < N; fx++) {
          const wx = this.indexToWorld(fx);
          const idx = fz * N + fx;
          const targetY = this.getOceanBoundaryHeight(wx, subTime, surge);
          const targetD = Math.max(0, targetY - bed[idx]);
          depth[idx] += (targetD - depth[idx]) * blend;
          if (surge > 0.15 && fz === N - 2) {
            // Inward shore wave momentum push during big wave!
            fT[idx] = Math.max(fT[idx], surge * 0.055 * targetD);
          }
        }
      }

      // Open outflow / reflective edges on left, right, and rear cliff boundaries
      for (let fx = 0; fx < N; fx++) {
        fT[fx] = 0;
        fB[(N - 1) * N + fx] = 0;
      }
      for (let fz = 0; fz < N; fz++) {
        fL[fz * N] = 0;
        fR[fz * N + (N - 1)] = 0;
      }

      // 2. Virtual-Pipe Outflow Flux Update + Volume Conservation Scaling
      const dtPipe = subDt * pipeCoeff;
      for (let fz = 1; fz < N - 1; fz++) {
        const row = fz * N;
        for (let fx = 1; fx < N - 1; fx++) {
          const idx = row + fx;
          const d = depth[idx];
          if (d < 0.00015) {
            fL[idx] = 0;
            fR[idx] = 0;
            fT[idx] = 0;
            fB[idx] = 0;
            continue;
          }

          const H = bed[idx] + d;
          // Depth-dependent Manning friction: deep water flows freely with waves; ultra-thin films settle gently!
          const damp = Math.exp(-subDt * (0.85 + 0.052 / (d + 0.016)));

          let lOut = fL[idx] * damp + dtPipe * (H - (bed[idx - 1] + depth[idx - 1]));
          let rOut = fR[idx] * damp + dtPipe * (H - (bed[idx + 1] + depth[idx + 1]));
          let tOut = fT[idx] * damp + dtPipe * (H - (bed[idx - N] + depth[idx - N]));
          let bOut = fB[idx] * damp + dtPipe * (H - (bed[idx + N] + depth[idx + N]));

          if (lOut < 0) lOut = 0;
          if (rOut < 0) rOut = 0;
          if (tOut < 0) tOut = 0;
          if (bOut < 0) bOut = 0;

          const totalOut = lOut + rOut + tOut + bOut;
          if (totalOut > 1e-8) {
            const maxOut = (d * cellArea) / subDt;
            if (totalOut > maxOut) {
              const K = maxOut / totalOut;
              lOut *= K;
              rOut *= K;
              tOut *= K;
              bOut *= K;
            }
          }

          fL[idx] = lOut;
          fR[idx] = rOut;
          fT[idx] = tOut;
          fB[idx] = bOut;
        }
      }

      // 3. Conservative Depth Update + Velocity Field
      const lastSub = s === substeps - 1;
      for (let fz = 1; fz < N - 1; fz++) {
        const row = fz * N;
        for (let fx = 1; fx < N - 1; fx++) {
          const idx = row + fx;
          const inFlow = fR[idx - 1] + fL[idx + 1] + fB[idx - N] + fT[idx + N];
          const outFlow = fL[idx] + fR[idx] + fT[idx] + fB[idx];
          const dOld = depth[idx];
          let dNew = dOld + subDt * (inFlow - outFlow) * invCellArea;
          if (dNew < 0.00008) dNew = 0;
          depth[idx] = dNew;

          if (lastSub) {
            const dAvg = 0.5 * (dOld + dNew);
            if (dAvg > 0.0015) {
              const wxFlow = 0.5 * (fR[idx - 1] - fL[idx] + fR[idx] - fL[idx + 1]);
              const wzFlow = 0.5 * (fB[idx - N] - fT[idx] + fB[idx] - fT[idx + N]);
              const invDen = 1.0 / (l * Math.max(0.025, dAvg));
              const nvx = THREE.MathUtils.clamp(wxFlow * invDen, -3.5, 3.5);
              const nvz = THREE.MathUtils.clamp(wzFlow * invDen, -3.5, 3.5);
              vx[idx] = vx[idx] * 0.45 + nvx * 0.55;
              vz[idx] = vz[idx] * 0.45 + nvz * 0.55;
            } else {
              vx[idx] *= 0.6;
              vz[idx] *= 0.6;
            }
          }
        }
      }
    }

    // 4. Foam Advection/Generation + Coupled Sand Wetting, Infiltration & Hydraulic Erosion!
    let sandDirty = false;
    let minSX = sandN;
    let maxSX = -1;
    let minSZ = sandN;
    let maxSZ = -1;

    const foamDecay = Math.exp(-clampedDt * 0.95);
    const foamNext = this.foamNext;

    for (let fz = 1; fz < N - 1; fz++) {
      const row = fz * N;
      const sz = fz * 2;
      for (let fx = 1; fx < N - 1; fx++) {
        const idx = row + fx;
        const d = depth[idx];
        const sx = fx * 2;
        const sIdx = sz * sandN + sx;
        const spd = Math.hypot(vx[idx], vz[idx]);

        // Semi-Lagrangian foam advection along real fluid velocity!
        const srcX = THREE.MathUtils.clamp(fx - (vx[idx] * clampedDt) / l, 1, N - 2);
        const srcZ = THREE.MathUtils.clamp(fz - (vz[idx] * clampedDt) / l, 1, N - 2);
        const sx0 = Math.floor(srcX);
        const sz0 = Math.floor(srcZ);
        const tx = srcX - sx0;
        const tz = srcZ - sz0;
        const i00 = sz0 * N + sx0;
        const advFoam =
          (foam[i00] * (1 - tx) + foam[i00 + 1] * tx) * (1 - tz) +
          (foam[i00 + N] * (1 - tx) + foam[i00 + N + 1] * tx) * tz;

        let newFoam = advFoam * foamDecay;

        if (d > 0.002) {
          // Generate aerated white foam on fast streams, shallow breaking fronts, and wave surges!
          const shallowWaveFront = d < 0.22 ? THREE.MathUtils.clamp((spd - 0.16) * 2.2, 0, 1) : 0;
          const fastStream = THREE.MathUtils.clamp((spd - 0.34) * 1.8, 0, 1);
          const dryEdgeHit =
            depth[idx - 1] < 0.004 || depth[idx + 1] < 0.004 || depth[idx - N] < 0.004 || depth[idx + N] < 0.004
              ? THREE.MathUtils.clamp(spd * 2.1, 0, 0.85)
              : 0;
          const gen = Math.max(shallowWaveFront, fastStream, dryEdgeHit);
          newFoam = Math.min(1.0, newFoam + gen * clampedDt * 2.8);

          // Smooth continuous capillary moisture weighted by actual water depth (ZERO coarse grid sawtooth!)
          const depthFactor = Math.min(1.0, d * 16.0);
          const wetBoost = Math.min(1.0, clampedDt * (3.2 + d * 10.0) * depthFactor);
          for (let oz = -1; oz <= 1; oz++) {
            const nz = sz + oz;
            if (nz < 0 || nz >= sandN) continue;
            for (let ox = -1; ox <= 1; ox++) {
              const nx = sx + ox;
              if (nx < 0 || nx >= sandN) continue;
              const nIdx = nz * sandN + nx;
              const distW = ox === 0 && oz === 0 ? 1.0 : ox === 0 || oz === 0 ? 0.65 : 0.35;
              const targetW = Math.min(1.0, (0.72 + depthFactor * 0.28) * distW + (1 - distW) * 0.55);
              if (sandWetness[nIdx] < targetW - 0.005) {
                sandWetness[nIdx] += (targetW - sandWetness[nIdx]) * wetBoost * distW;
                sandDirty = true;
                if (nx < minSX) minSX = nx;
                if (nx > maxSX) maxSX = nx;
                if (nz < minSZ) minSZ = nz;
                if (nz > maxSZ) maxSZ = nz;
              }
            }
          }

          // Realistic infiltration into dry high sand (pooled wet basins retain water cleanly!)
          const localWet = sandWetness[sIdx];
          if (bed[idx] > this.seaLevel + 0.06) {
            const seepRate = localWet < 0.86 ? (1.0 - localWet) * 0.024 : 0.00045;
            depth[idx] = Math.max(0, d - seepRate * clampedDt);
          }

          // Real Coupled Hydraulic Erosion & Sediment Deposition (gentle, tactile, physically grounded!)
          if (spd > 0.28 && fz < N - 8) {
            const dhx = (bed[idx + 1] - bed[idx - 1]) / (2 * l);
            const dhz = (bed[idx + N] - bed[idx - N]) / (2 * l);
            const slope = Math.min(1.4, Math.hypot(dhx, dhz));
            const capacity = 0.032 * spd * Math.min(1.0, d * 6.0) * (0.3 + slope * 1.4);
            const curSed = this.sediment[idx];
            const comp = sandCompaction[sIdx];
            // Packed wet sandcastles resist erosion 3x longer than loose dry sand, but heavy floods erode them!
            const resist = 1.0 - comp * 0.68;

            if (capacity > curSed) {
              const erode = Math.min(0.012, (capacity - curSed) * 0.42 * resist * clampedDt);
              if (erode > 0.00005 && sandHeight[sIdx] > -0.92) {
                // Smoothly distribute erosion across the 2x2 sand footprint so no spiky aliasing appears!
                for (let oz = 0; oz <= 1; oz++) {
                  for (let ox = 0; ox <= 1; ox++) {
                    const ex = Math.min(sandN - 1, sx + ox);
                    const ez = Math.min(sandN - 1, sz + oz);
                    const eIdx = ez * sandN + ex;
                    const w = ox === 0 && oz === 0 ? 1.0 : 0.55;
                    sandHeight[eIdx] = Math.max(-0.95, sandHeight[eIdx] - erode * w);
                    // Heavy water flow gradually softens packed castle sand
                    sandCompaction[eIdx] = Math.max(0.15, sandCompaction[eIdx] - erode * 3.5);
                    if (ex < minSX) minSX = ex;
                    if (ex > maxSX) maxSX = ex;
                    if (ez < minSZ) minSZ = ez;
                    if (ez > maxSZ) maxSZ = ez;
                  }
                }
                bed[idx] -= erode * 0.78;
                this.sediment[idx] += erode;
                sandDirty = true;
              }
            } else if (curSed > 0.0001) {
              const deposit = Math.min(curSed, (curSed - capacity) * 0.32 * clampedDt);
              sandHeight[sIdx] += deposit;
              bed[idx] += deposit;
              this.sediment[idx] -= deposit;
              sandDirty = true;
              if (sx < minSX) minSX = sx;
              if (sx > maxSX) maxSX = sx;
              if (sz < minSZ) minSZ = sz;
              if (sz > maxSZ) maxSZ = sz;
            }
          }
        } else {
          // Receding foam lingers briefly as delicate bubbles on glistening wet sand
          newFoam *= 0.88;
        }

        foamNext[idx] = newFoam;
      }
    }

    this.foam.set(foamNext);
    if (!skipTextureUpload) {
      this.uploadTextures();
    }

    return { sandDirty, minSX, maxSX, minSZ, maxSZ, surge };
  }

  /**
   * Computes horizontally extrapolated water surface elevation (eliminating jagged shoreline polygons!)
   * and uploads fluidTexture (HalfFloat RGBA) + foamTexture (RGBA8) to GPU.
   */
  public uploadTextures(): void {
    const N = this.gridSize;
    const bed = this.bed;
    const depth = this.depth;
    const surf = this.surfaceH;
    const extH = this.extH;
    const mask = this.extMask;
    const mask2 = this.extMask2;

    // Pass 0: Mark wet cells
    for (let i = 0; i < N * N; i++) {
      if (depth[i] > 0.0012) {
        extH[i] = bed[i] + depth[i];
        mask[i] = 1;
      } else {
        extH[i] = bed[i] - 0.14;
        mask[i] = 0;
      }
    }

    // Pass 1 & 2: Dilate water surface height horizontally across ALL 8 neighbors (including diagonals!)
    // so EVERY shoreline triangle stays dead-flat horizontally — ZERO jagged sawtooth edges!
    for (let pass = 0; pass < 2; pass++) {
      mask2.set(mask);
      surf.set(extH);
      for (let fz = 1; fz < N - 1; fz++) {
        const row = fz * N;
        for (let fx = 1; fx < N - 1; fx++) {
          const idx = row + fx;
          if (mask[idx]) continue;
          let sum = 0;
          let wSum = 0;
          if (mask[idx - 1]) { sum += extH[idx - 1] * 2; wSum += 2; }
          if (mask[idx + 1]) { sum += extH[idx + 1] * 2; wSum += 2; }
          if (mask[idx - N]) { sum += extH[idx - N] * 2; wSum += 2; }
          if (mask[idx + N]) { sum += extH[idx + N] * 2; wSum += 2; }
          if (mask[idx - N - 1]) { sum += extH[idx - N - 1]; wSum += 1; }
          if (mask[idx - N + 1]) { sum += extH[idx - N + 1]; wSum += 1; }
          if (mask[idx + N - 1]) { sum += extH[idx + N - 1]; wSum += 1; }
          if (mask[idx + N + 1]) { sum += extH[idx + N + 1]; wSum += 1; }
          if (wSum > 0) {
            surf[idx] = sum / wSum;
            mask2[idx] = 1;
          }
        }
      }
      extH.set(surf);
      mask.set(mask2);
    }

    // Pack into GPU HalfFloat fluidTexture & foamTexture
    const toHalf = THREE.DataUtils.toHalfFloat;
    const fHalf = this.fluidHalfData;
    const fmByte = this.foamByteData;
    const vx = this.vx;
    const vz = this.vz;
    const foam = this.foam;

    for (let i = 0; i < N * N; i++) {
      const p = i * 4;
      fHalf[p] = toHalf(surf[i]);
      fHalf[p + 1] = toHalf(depth[i]);
      fHalf[p + 2] = toHalf(vx[i]);
      fHalf[p + 3] = toHalf(vz[i]);

      const spd = Math.min(1, Math.hypot(vx[i], vz[i]) * 0.65);
      fmByte[p] = Math.round(Math.min(1, foam[i]) * 255);
      fmByte[p + 1] = Math.round(spd * 255);
      fmByte[p + 2] = mask[i] ? 255 : 0;
      fmByte[p + 3] = 255;
    }

    this.fluidTexture.needsUpdate = true;
    this.foamTexture.needsUpdate = true;
  }

  public getWaterDepthAt(wx: number, wz: number): number {
    const N = this.gridSize;
    const fx = THREE.MathUtils.clamp(this.worldToIndexFloat(wx), 0, N - 1.001);
    const fz = THREE.MathUtils.clamp(this.worldToIndexFloat(wz), 0, N - 1.001);
    const x0 = Math.floor(fx);
    const z0 = Math.floor(fz);
    const tx = fx - x0;
    const tz = fz - z0;
    const i00 = z0 * N + x0;
    const d0 = this.depth[i00] + (this.depth[i00 + 1] - this.depth[i00]) * tx;
    const d1 = this.depth[i00 + N] + (this.depth[i00 + N + 1] - this.depth[i00 + N]) * tx;
    return d0 + (d1 - d0) * tz;
  }

  public getWaterSurfaceAt(wx: number, wz: number): number {
    const N = this.gridSize;
    const fx = THREE.MathUtils.clamp(this.worldToIndexFloat(wx), 0, N - 1.001);
    const fz = THREE.MathUtils.clamp(this.worldToIndexFloat(wz), 0, N - 1.001);
    const x0 = Math.floor(fx);
    const z0 = Math.floor(fz);
    const tx = fx - x0;
    const tz = fz - z0;
    const i00 = z0 * N + x0;
    const h0 = this.surfaceH[i00] + (this.surfaceH[i00 + 1] - this.surfaceH[i00]) * tx;
    const h1 = this.surfaceH[i00 + N] + (this.surfaceH[i00 + N + 1] - this.surfaceH[i00 + N]) * tx;
    return h0 + (h1 - h0) * tz;
  }

  public getVelocityAt(wx: number, wz: number, out = new THREE.Vector2()): THREE.Vector2 {
    const N = this.gridSize;
    const fx = THREE.MathUtils.clamp(this.worldToIndexFloat(wx), 0, N - 1.001);
    const fz = THREE.MathUtils.clamp(this.worldToIndexFloat(wz), 0, N - 1.001);
    const x0 = Math.floor(fx);
    const z0 = Math.floor(fz);
    const tx = fx - x0;
    const tz = fz - z0;
    const i00 = z0 * N + x0;
    const vx0 = this.vx[i00] + (this.vx[i00 + 1] - this.vx[i00]) * tx;
    const vx1 = this.vx[i00 + N] + (this.vx[i00 + N + 1] - this.vx[i00 + N]) * tx;
    const vz0 = this.vz[i00] + (this.vz[i00 + 1] - this.vz[i00]) * tx;
    const vz1 = this.vz[i00 + N] + (this.vz[i00 + N + 1] - this.vz[i00 + N]) * tx;
    return out.set(vx0 + (vx1 - vx0) * tz, vz0 + (vz1 - vz0) * tz);
  }
}
