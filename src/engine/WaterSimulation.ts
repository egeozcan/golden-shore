import * as THREE from 'three';
import { createFieldTexture, encodeHalf } from './FieldTexture.ts';

const GRAVITY = 9.81;
// Effective depth of the moving layer. On the deep side the bed below it is
// quiescent. This bounds wave speed even when a player digs a deep hole.
const FLOW_DEPTH = 0.65;
const DRY = 0.0001;
const FOAM_SPEED = 0.18;
const BED_STEP = 1 / 20;
const DRY_HEIGHT = encodeHalf(-2);
const DRY_DEPTH = encodeHalf(-0.07);

interface WaterStep {
  sandDirty: boolean;
  minSX: number;
  maxSX: number;
  minSZ: number;
  maxSZ: number;
  surge: number;
}

interface SurfaceFrame {
  dt: number;
  travel: number;
  foamDecay: number;
  dryDecay: number;
  sandN: number;
  sandHeight: Float32Array;
  sandWetness: Float32Array;
  sandCompaction: Float32Array;
  updates?: {
    onBedChange(x: number, z: number, amount: number): void;
    onWetRow(z: number): void;
  };
  change: WaterStep;
}

/** Signed discharge per metre of shared edge (m²/s), positive east or south. */
function edgeFlow(
  previous: number, leftH: number, leftBed: number, rightH: number, rightBed: number,
  dt: number, pressure: number
): number {
  // A dry step blocks flow until the upstream free surface overtops it.
  const h = Math.min(FLOW_DEPTH, Math.max(leftH, rightH) - Math.max(leftBed, rightBed));
  if (h < DRY) return 0;
  // Quadratic bottom friction dissipates a breaking wave as it thins out.
  // Multiply through by the two depth terms for a single division per edge.
  const scale = (h + 0.01) * (h + 0.006);
  const drag = 0.55 * scale + 0.036 * (h + 0.01) + 0.18 * Math.abs(previous);
  const flow = (previous + pressure * h * (leftH - rightH)) * scale / (scale + dt * drag);
  // Limit jets across nearly vertical freshly dug banks.
  return flow > 0
    ? Math.min(flow, 3.5 * Math.min(h, leftH - leftBed))
    : Math.max(flow, -3.5 * Math.min(h, rightH - rightBed));
}

/**
 * Shallow water over the deformable beach. Each cell shares a signed flux
 * with its eastern and southern neighbors. All four edges use the same donor
 * limit, so an outgoing volume is always an equal incoming volume next door.
 */
export class WaterSimulation {
  public readonly gridSize = 241;
  public readonly worldSize = 20.0;
  public readonly halfSize = 10.0;
  public readonly cellSize: number;

  public readonly bed: Float32Array;
  public readonly depth: Float32Array;
  public readonly surfaceH: Float32Array;
  private readonly flowX: Float32Array;
  private readonly flowZ: Float32Array;
  public readonly vx: Float32Array;
  public readonly vz: Float32Array;
  public readonly foam: Float32Array;
  public readonly foamNext: Float32Array;
  /** Suspended sand as an equivalent bed thickness per water cell, in metres. */
  public readonly sediment: Float32Array;
  private readonly incomingSand: Float32Array;

  public readonly fluidTexture: THREE.DataTexture;
  private readonly fluidHalfData: Uint16Array;

  public readonly foamTexture: THREE.DataTexture;
  private readonly foamByteData: Uint8Array;

  public seaLevel = 0.04;
  public currentSwashWaterY = 0.1;
  public currentSwashZ = 5.8;
  public swashIntensity = 0.35;

  private bigWaveTimer = 0;
  private bedTime = 0;
  private readonly bigWaveDuration = 5.6;

  // Zero for dry, one for water, two and three for the two shoreline rings.
  private readonly extMask: Uint8Array;

  constructor() {
    const N = this.gridSize;
    this.cellSize = this.worldSize / (N - 1);
    const count = N * N;

    this.bed = new Float32Array(count);
    this.depth = new Float32Array(count);
    this.surfaceH = new Float32Array(count);
    this.flowX = new Float32Array(count);
    this.flowZ = new Float32Array(count);
    this.vx = new Float32Array(count);
    this.vz = new Float32Array(count);
    this.foam = new Float32Array(count);
    this.foamNext = new Float32Array(count);
    this.sediment = new Float32Array(count);
    this.incomingSand = new Float32Array(count);

    this.extMask = new Uint8Array(count);

    const fluid = createFieldTexture(N, 4);
    this.fluidHalfData = fluid.data;
    this.fluidTexture = fluid.texture;
    this.surfaceH.fill(-2);
    for (let p = 0; p < fluid.data.length; p += 4) {
      fluid.data[p] = DRY_HEIGHT;
      fluid.data[p + 1] = DRY_DEPTH;
    }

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

  /** Syncs the 241x241 fluid bed elevation from the 481x481 SandField height array (exact 2:1 coupling) */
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

  private resetMotion(): void {
    this.bigWaveTimer = 0;
    this.bedTime = 0;
    this.flowX.fill(0);
    this.flowZ.fill(0);
    this.vx.fill(0);
    this.vz.fill(0);
    this.foam.fill(0);
    this.foamNext.fill(0);
  }

  /** Resets fluid state to natural calm coastal ocean at sea level */
  public resetOcean(): void {
    const N = this.gridSize;
    this.resetMotion();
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
    this.sampleSurf();
    this.uploadTextures();
  }

  /** Restores depth snapshot for undo & zeroes momentum */
  public restoreDepth(snapshotDepth: Float32Array, sediment?: Float32Array): void {
    this.resetMotion();
    this.depth.set(snapshotDepth);
    if (sediment) this.sediment.set(sediment);
    else this.sediment.fill(0);
    this.sampleSurf();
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
        const dist2 = (dx * dx + dz * dz) * invR * invR;
        if (dist2 >= 1) continue;

        const falloff = Math.pow(1 - dist2, 1.4);
        const idx = fz * N + fx;
        const addD = rate * falloff * dt;
        this.depth[idx] = Math.min(2.2, this.depth[idx] + addD);

        // Bubbly aerated splash foam right where the watering stream hits!
        this.foam[idx] = Math.min(1.0, this.foam[idx] + falloff * dt * 2.6);

        // Gentle radial splash impulse so concentric ripples radiate smoothly outward!
        const impulse = addD * 0.65 / (Math.sqrt(dx * dx + dz * dz) + 0.05);
        this.flowX[dx < 0 ? idx - 1 : idx] += dx * impulse;
        this.flowZ[dz < 0 ? idx - N : idx] += dz * impulse;
      }
    }
  }

  /** A drop or hull displaces existing water by pushing on shared edges. */
  public disturbSurface(wx: number, wz: number, radius: number, speed: number): void {
    const { gridSize: N, depth, flowX, flowZ, foam } = this;
    const cx = this.worldToIndexFloat(wx), cz = this.worldToIndexFloat(wz);
    const r = Math.max(1.5, radius / this.cellSize);
    const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(N - 2, Math.ceil(cx + r));
    const z0 = Math.max(0, Math.floor(cz - r)), z1 = Math.min(N - 2, Math.ceil(cz + r));
    for (let z = z0; z <= z1; z++) {
      const dz = (z - cz) / r;
      const edgeZ = (z + 0.5 - cz) / r;
      for (let x = x0; x <= x1; x++) {
        const i = z * N + x;
        const h = Math.min(depth[i], 0.12);
        if (h < 0.003) continue;
        const dx = (x - cx) / r;
        const edgeX = (x + 0.5 - cx) / r;
        // Evaluate each impulse at its edge midpoint to keep the ring symmetric.
        const fx = Math.max(0, 1 - edgeX * edgeX - dz * dz);
        const fz = Math.max(0, 1 - dx * dx - edgeZ * edgeZ);
        flowX[i] += speed * Math.min(h, depth[i + 1]) * edgeX * fx * fx;
        flowZ[i] += speed * Math.min(h, depth[i + N]) * edgeZ * fz * fz;
        const splash = Math.max(0, 1 - dx * dx - dz * dz);
        foam[i] = Math.min(1, foam[i] + speed * splash * splash * 0.65);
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

  // Follow the sea inland along several transects. A filled moat beyond a
  // dry bank must not move the shoreline or drive the sound of the surf.
  private sampleSurf(): void {
    const { gridSize: N, depth, bed, vz, foam } = this;
    let rows = 0, levels = 0, intensity = 0, samples = 0;
    for (let k = 1; k < 10; k++) {
      let front = (N - 1) * N + Math.round((N - 1) * k / 10);
      if (depth[front] < 0.01) continue;
      while (front >= N && depth[front - N] >= 0.01) front -= N;
      rows += Math.floor(front / N);
      levels += bed[front] + depth[front];
      // Sample just behind the leading edge, where the flow is still strong.
      const i = Math.min(front + 3 * N, front % N + (N - 1) * N);
      intensity += Math.min(1, Math.max(0, -vz[i]) * 0.85 + foam[i] * 0.5);
      samples++;
    }
    this.currentSwashZ = samples ? this.indexToWorld(rows / samples) : this.halfSize;
    this.currentSwashWaterY = samples ? levels / samples : this.seaLevel;
    this.swashIntensity = samples ? intensity / samples : 0;
  }

  private advanceFlow(time: number, dt: number, surge: number): void {
    const N = this.gridSize;
    const { depth, bed, incomingSand } = this;
    const coast = (N - 1) * N;
    const dtOverLength = dt / this.cellSize;
    const blend = 1 - Math.exp(-dt * 44);

    // Empty beach above the first pool requires no pressure solve. Include
    // one dry row for the advancing front and clear any receding momentum.
    let first = 0;
    while (first < coast && depth[first] === 0) first++;
    const start = Math.max(0, Math.floor(first / N) - 1);
    const offset = start * N;
    this.flowX.fill(0, 0, offset);
    this.flowZ.fill(0, 0, offset);
    this.vx.fill(0, 0, offset);
    this.vz.fill(0, 0, offset);
    incomingSand.fill(0, offset);

    // Prescribed offshore reservoir. The other three boundaries are closed.
    for (let x = 0; x < N; x++) {
      const level = this.getOceanBoundaryHeight(this.indexToWorld(x), time, surge);
      depth[coast + x] = Math.max(0, level - bed[coast + x]);
    }

    // Visit each edge once. By the time we bound a donor's total outflow,
    // the west and north faces have already been computed in this sweep.
    for (let z = start; z < N - 1; z++) this.computeFlux(z, dt, dtOverLength);
    for (let z = start; z < N - 1; z++) this.transport(z, dtOverLength, blend);
  }

  private computeFlux(z: number, dt: number, dtOverLength: number): void {
    const { gridSize: N, depth, bed, flowX, flowZ, sediment, incomingSand } = this;
    const pressure = dtOverLength * GRAVITY;
    const maxRate = this.cellSize / dt;
    for (let x = 0, i = z * N; x < N; x++, i++) {
      const d = depth[i];
      if (d === 0 && depth[i + 1] < DRY && depth[i + N] < DRY) {
        flowX[i] = flowZ[i] = 0;
        continue;
      }
      const h = bed[i] + d;
      const right = x === N - 1 ? 0 :
        edgeFlow(flowX[i], h, bed[i], bed[i + 1] + depth[i + 1], bed[i + 1], dt, pressure);
      const down = edgeFlow(flowZ[i], h, bed[i], bed[i + N] + depth[i + N], bed[i + N], dt, pressure);
      flowX[i] = right;
      flowZ[i] = down;
      const left = x > 0 ? flowX[i - 1] : 0;
      const up = z > 0 ? flowZ[i - N] : 0;
      const out = Math.max(0, right) + Math.max(0, down) - Math.min(0, left) - Math.min(0, up);
      if (out > d * maxRate) {
        const scale = d * maxRate / out;
        if (left < 0) flowX[i - 1] *= scale;
        if (up < 0) flowZ[i - N] *= scale;
        if (right > 0) flowX[i] *= scale;
        if (down > 0) flowZ[i] *= scale;
      }
      // Upwind transport. Use the same volume limit for the suspended load.
      // Queue arrivals so a grain never travels twice in one sweep.
      if (sediment[i] > 0 && out > 0 && d > 0) {
        const moved = sediment[i] * Math.min(1, out * dtOverLength / d);
        const perFlux = moved / out;
        sediment[i] -= moved;
        if (left < 0) incomingSand[i - 1] -= left * perFlux;
        if (up < 0) incomingSand[i - N] -= up * perFlux;
        if (right > 0) incomingSand[i + 1] += right * perFlux;
        if (down > 0) incomingSand[i + N] += down * perFlux;
      }
    }
  }

  private transport(z: number, dtOverLength: number, blend: number): void {
    const { gridSize: N, depth, flowX, flowZ, vx, vz, sediment, incomingSand } = this;
    for (let x = 0, i = z * N; x < N; x++, i++) {
      const left = x > 0 ? flowX[i - 1] : 0;
      const up = z > 0 ? flowZ[i - N] : 0;
      const right = flowX[i];
      const down = flowZ[i];
      const old = depth[i];
      const d = Math.max(0, old + dtOverLength * (left - right + up - down));
      depth[i] = d;
      sediment[i] += incomingSand[i];
      if (d > 0.001) {
        const inv = 1 / Math.max(0.04, old + d);
        vx[i] += (THREE.MathUtils.clamp((left + right) * inv, -3.5, 3.5) - vx[i]) * blend;
        vz[i] += (THREE.MathUtils.clamp((up + down) * inv, -3.5, 3.5) - vz[i]) * blend;
      } else {
        vx[i] = vz[i] = 0;
      }
    }
  }

  private advectFoam(
    i: number, fx: number, fz: number, speed: number, travel: number, foamDecay: number, dt: number
  ): void {
    const { gridSize: N, vx, vz, depth, foam, foamNext } = this;
    // Trace bubbles backwards through the current. Whitewater forms
    // mainly at shallow breaking fronts, not across the entire swell.
    const srcX = Math.max(0, Math.min(N - 1.001, fx - vx[i] * travel));
    const srcZ = Math.max(0, Math.min(N - 1.001, fz - vz[i] * travel));
    const x = srcX | 0, z = srcZ | 0;
    const tx = srcX - x, tz = srcZ - z;
    const j = z * N + x;
    const a = foam[j] + (foam[j + 1] - foam[j]) * tx;
    const b = foam[j + N] + (foam[j + N + 1] - foam[j + N]) * tx;
    const bubbles = (a + (b - a) * tz) * foamDecay;
    if (speed <= FOAM_SPEED) {
      foamNext[i] = bubbles;
      return;
    }
    const breaking = Math.max(0, 1 - depth[i] * 3.5) * (speed - FOAM_SPEED);
    const churn = Math.max(0, speed - 0.95);
    foamNext[i] = Math.min(1, bubbles + dt * Math.min(3, breaking * 4 + churn));
  }

  private wetBank(
    i: number, center: number, sandN: number, sandHeight: Float32Array, sandWetness: Float32Array,
    d: number, dt: number
  ): boolean {
    // Even films too thin to render can soak into exposed sand. A dry
    // surface absorbs faster. Leave submerged basins water-tight.
    let absorbed = 0;
    if (this.bed[i] > this.seaLevel + 0.06) {
      const dryness = 1 - sandWetness[center];
      absorbed = Math.min(d, (0.00045 + dryness * dryness * 0.024) * dt);
      this.depth[i] = d - absorbed;
    }

    // Saturated seabed is common. Avoid recomputing the full wetting
    // stencil when none of its samples could take up more moisture.
    const north = center - sandN, south = center + sandN;
    if (sandWetness[center] >= 0.999 && sandWetness[center - 1] >= 0.999 && sandWetness[center + 1] >= 0.999 &&
        sandWetness[north] >= 0.999 && sandWetness[north - 1] >= 0.999 && sandWetness[north + 1] >= 0.999 &&
        sandWetness[south] >= 0.999 && sandWetness[south - 1] >= 0.999 && sandWetness[south + 1] >= 0.999) return false;

    // A symmetric tent gives every fine vertex the same total exposure
    // under a flat pool. Test the actual fine elevation on sloping banks.
    const level = this.bed[i] + d;
    const soak = Math.min(1, absorbed / 0.02 + dt * (3.2 + d * 10) * Math.min(1, d * 20));
    let changed = false;
    for (let oz = -1; oz <= 1; oz++) {
      const row = center + oz * sandN;
      const weight = oz === 0 ? soak : 0.5 * soak;
      for (let ox = -1; ox <= 1; ox++) {
        const j = row + ox;
        if (sandWetness[j] >= 0.999) continue;
        const target = Math.min(1, 0.78 + (level - sandHeight[j]) * 5.8);
        if (sandWetness[j] < target) {
          sandWetness[j] += (target - sandWetness[j]) * (ox === 0 ? weight : weight * 0.5);
          changed = true;
        }
      }
    }
    return changed;
  }

  /**
   * Exchange sediment with an overlapping tent on the 2:1 sand lattice.
   * The weights sum to four sand cells, the area of one water cell. Measure
   * the actual transfer so hitting the dig floor cannot create extra sand.
   */
  private exchangeSand(
    i: number, center: number, n: number, height: Float32Array, compaction: Float32Array, amount: number
  ): void {
    let transfer = 0;
    for (let z = -1; z <= 1; z++) {
      const row = center + z * n;
      const weight = z === 0 ? amount : 0.5 * amount;
      for (let x = -1; x <= 1; x++) {
        const j = row + x;
        const old = height[j];
        const delta = x === 0 ? weight : weight * 0.5;
        height[j] = old + Math.max(delta, Math.min(0, -0.95 - old));
        const change = height[j] - old;
        transfer += change;
        if (change < 0) compaction[j] = Math.max(0, compaction[j] + change * 3.5);
      }
    }
    // Discard the rounding remainder after settling the entire load. It can
    // be smaller than a float32 height increment and never settle otherwise.
    this.sediment[i] = amount === this.sediment[i] ? 0 : Math.max(0, this.sediment[i] - transfer * 0.25);
  }

  /**
   * Advance flow, wet the banks and exchange suspended sand with the bed.
   * Returns the bounds of changes in elevation. Moisture has a separate render path.
   */
  public step(
    elapsed: number,
    dt: number,
    sandHeight: Float32Array,
    sandWetness: Float32Array,
    sandCompaction: Float32Array,
    sandN: number,
    skipTextureUpload = false,
    updates?: SurfaceFrame['updates']
  ): WaterStep {
    const clampedDt = Math.min(0.05, Math.max(0, dt));

    // Big wave surge envelope
    let surge = 0;
    if (this.bigWaveTimer > 0) {
      this.bigWaveTimer = Math.max(0, this.bigWaveTimer - clampedDt);
      const u = 1 - this.bigWaveTimer / this.bigWaveDuration;
      // Sharp rising wave crest, smooth receding backwash!
      surge = Math.sin(Math.pow(u, 0.72) * Math.PI);
    }

    const N = this.gridSize;
    const l = this.cellSize;
    // Keep the 2D Courant number below 0.56. Only long frames need
    // subdivision, in contrast to running six full sweeps at every refresh.
    const maxStep = 0.56 * l / Math.sqrt(GRAVITY * FLOW_DEPTH);
    const substeps = Math.ceil(clampedDt / maxStep);
    for (let s = 0; s < substeps; s++) {
      const subDt = clampedDt / substeps;
      this.advanceFlow(elapsed - clampedDt + (s + 1) * subDt, subDt, surge);
    }

    const change = { sandDirty: false, minSX: sandN, maxSX: -1, minSZ: sandN, maxSZ: -1, surge };
    const frame: SurfaceFrame = {
      dt: clampedDt, travel: clampedDt / l,
      foamDecay: Math.exp(-clampedDt * 1.25), dryDecay: Math.exp(-clampedDt * 8),
      sandHeight, sandWetness, sandCompaction, sandN, updates, change,
    };
    // Transport grains on every fluid substep. The much slower exchange
    // with the bed (at most 0.9 mm per tick of erosion) runs at 20 Hz.
    // Stagger bands so the renderer can update a few strips each frame.
    const previousBedTime = this.bedTime;
    this.bedTime += clampedDt;
    for (let fz = 0; fz < N - 1; fz++) {
      const phase = (Math.floor(fz / 16) % 3) / 3 + 1e-8;
      const exchange = Math.floor(this.bedTime / BED_STEP + phase) > Math.floor(previousBedTime / BED_STEP + phase);
      this.updateSurfaceRow(fz, exchange, frame);
    }
    this.foam.set(this.foamNext);
    this.sampleSurf();
    const { minSX, maxSX, minSZ, maxSZ } = change;
    change.sandDirty = maxSX >= minSX;
    if (change.sandDirty) this.syncBedFromSand(sandHeight, sandN, minSX, maxSX, minSZ, maxSZ);
    if (!skipTextureUpload) this.uploadTextures();
    return change;
  }

  private updateSurfaceRow(fz: number, exchange: boolean, frame: SurfaceFrame): void {
    const { gridSize: N, cellSize: l, depth, bed, vx, vz, foam, foamNext, sediment } = this;
    const { dt, travel, foamDecay, dryDecay, sandN, sandHeight, sandWetness, sandCompaction, updates, change } = frame;
    const sz = Math.max(1, fz * 2);
    let wetted = false;
    for (let fx = 0, i = fz * N; fx < N; fx++, i++) {
      const d = depth[i];
      const load = sediment[i];
      if (d <= 0.001) {
        foamNext[i] = foam[i] > 0.002 ? foam[i] * dryDecay : 0;
        if (load === 0 && (d === 0 || bed[i] <= this.seaLevel + 0.06)) continue;
      }

      const sx = Math.max(1, Math.min(sandN - 2, fx * 2));
      const center = sz * sandN + sx;
      const speed2 = vx[i] * vx[i] + vz[i] * vz[i];
      // Slower currents still carry bubbles but cannot break or erode.
      const speed = speed2 > FOAM_SPEED * FOAM_SPEED ? Math.sqrt(speed2) : 0;
      if (d > 0.001) {
        this.advectFoam(i, fx, fz, speed, travel, foamDecay, dt);
      }
      if (d > 0 && this.wetBank(i, center, sandN, sandHeight, sandWetness, d, dt)) wetted = true;

      // Fast, shallow currents entrain grains. As flow slows or the film
      // dries up, suspended grains settle out even at zero velocity.
      if (!exchange && (d > 0.001 || load === 0)) continue;
      let capacity = 0;
      if (speed > 0.38 && d > 0.002 && d < 0.85 && fx > 0 && fx < N - 1 && fz > 0) {
        const dx = bed[i + 1] - bed[i - 1];
        const dz = bed[i + N] - bed[i - N];
        const slope = Math.min(1.4, Math.sqrt(dx * dx + dz * dz) / (2 * l));
        capacity = 0.012 * (speed - 0.38) * Math.min(1, d * 10) * (0.55 + slope);
      }
      let amount = 0;
      if (load < capacity && bed[i] > -0.92) {
        const resistance = 1 - sandCompaction[center] * 0.78;
        const rate = (capacity - load) * resistance;
        if (rate < 0.0006) continue;
        amount = -Math.min(0.018, rate) * BED_STEP;
      } else if (load > capacity) {
        const settling = Math.min(1, BED_STEP * (1.1 + 0.08 / (d + 0.01)));
        amount = d <= 0.001 || load < 0.00001 ? load : (load - capacity) * settling;
      }
      if (amount === 0) continue;
      this.exchangeSand(i, center, sandN, sandHeight, sandCompaction, amount);
      updates?.onBedChange(sx, sz, amount);
      change.minSX = Math.min(change.minSX, sx - 1);
      change.maxSX = Math.max(change.maxSX, sx + 1);
      change.minSZ = Math.min(change.minSZ, sz - 1);
      change.maxSZ = Math.max(change.maxSZ, sz + 1);
    }
    if (wetted) updates?.onWetRow(sz);
  }

  /** Prepare the surface, flow, foam and suspended-sand textures for rendering. */
  public uploadTextures(): void {
    const N = this.gridSize;
    const { bed, depth, surfaceH, vx, vz, sediment, foam, extMask } = this;
    const fluid = this.fluidHalfData;
    const effects = this.foamByteData;
    let firstWet = N * N;

    for (let i = 0; i < depth.length; i++) {
      const p = i * 4;
      const d = depth[i];
      if (d > 0.0012) {
        if (firstWet > i) firstWet = i;
        extMask[i] = 1;
        surfaceH[i] = bed[i] + d;
        fluid[p] = encodeHalf(surfaceH[i]);
        fluid[p + 1] = encodeHalf(d);
        fluid[p + 2] = encodeHalf(vx[i]);
        fluid[p + 3] = encodeHalf(vz[i]);
        effects[p] = (foam[i] * 255 + 0.5) | 0;
        const load = sediment[i];
        effects[p + 1] = load ? Math.min(255, (255 * 65 * load / (d + 0.03) + 0.5) | 0) : 0;
        effects[p + 2] = 255;
      } else if (extMask[i]) {
        // Dry vertices outside the shoreline rings stay below even a deep
        // cut. A coarse bed sample can otherwise poke through a steep bank.
        surfaceH[i] = -2;
        fluid[p] = DRY_HEIGHT;
        fluid[p + 1] = DRY_DEPTH;
        extMask[i] = 0;
        fluid[p + 2] = fluid[p + 3] = 0;
        effects[p] = effects[p + 1] = effects[p + 2] = 0;
      }
    }

    // Extend only from the preceding ring. This keeps shoreline triangles
    // level without copying two full heightfields and masks between passes.
    const startZ = Math.max(0, Math.floor(firstWet / N) - 2);
    for (let pass = 1; pass <= 2; pass++) {
      for (let z = startZ; z < N; z++) {
        for (let x = 0, i = z * N; x < N; x++, i++) {
          if (extMask[i]) continue;
          // Reject dry interiors before visiting individual neighbors. The
          // bounded loop below still decides which samples can contribute.
          if (x > 0 && x < N - 1 && z > 0 && z < N - 1 &&
              !(extMask[i - N - 1] | extMask[i - N] | extMask[i - N + 1] |
                extMask[i - 1] | extMask[i + 1] |
                extMask[i + N - 1] | extMask[i + N] | extMask[i + N + 1])) continue;
          let sum = 0, weight = 0;
          for (let oz = Math.max(-1, -z); oz <= Math.min(1, N - 1 - z); oz++) {
            for (let ox = Math.max(-1, -x); ox <= Math.min(1, N - 1 - x); ox++) {
              const j = i + oz * N + ox;
              if (extMask[j] !== pass) continue;
              const w = ox === 0 || oz === 0 ? 2 : 1;
              sum += surfaceH[j] * w;
              weight += w;
            }
          }
          if (weight === 0) continue;
          surfaceH[i] = sum / weight;
          extMask[i] = pass + 1;
          fluid[i * 4] = encodeHalf(surfaceH[i]);
          // A negative display depth fades the capillary fringe across the
          // extrapolation rings. The simulated depth itself stays zero.
          fluid[i * 4 + 1] = encodeHalf(-0.035 * pass);
          effects[i * 4] = (foam[i] * 255 + 0.5) | 0;
          effects[i * 4 + 2] = 255;
        }
      }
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
