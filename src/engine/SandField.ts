import * as THREE from 'three';
import { sweepRake } from './Rake.ts';
import { createMoldShape, MOLD_DIMENSIONS, type MoldShape } from './MoldShape.ts';
import { createFieldTexture, encodeHalf } from './FieldTexture.ts';
import type { LoadedTextures } from './TextureLoader';
import type { MoldId } from '../types';
import type { WaterSimulation } from './WaterSimulation';

const TILE = 8;
const BRUSH_SETTLING_TICKS = 57;
const DAMP_SLOPE = 1.14;
const PICK_EPSILON = 1e-8;

/** Intersect a front-facing plane in cell coordinates, then test its triangular half. */
function hitTriangle(
  y: number, dy: number, u: number, v: number, du: number, dv: number,
  height: number, riseU: number, riseV: number
): number {
  const approach = du * riseU + dv * riseV - dy;
  if (approach <= 0) return Infinity;
  const t = (y - height - u * riseU - v * riseV) / approach;
  const x = u + t * du, z = v + t * dv;
  // Both triangles include their shared edge despite projection roundoff.
  if (t < -PICK_EPSILON || x < -PICK_EPSILON || z < -PICK_EPSILON || x + z > 1 + PICK_EPSILON) {
    return Infinity;
  }
  return Math.max(0, t);
}

export interface SandSnapshot {
  height: Float32Array;
  wetness: Float32Array;
  compaction: Float32Array;
  detail: Float32Array;
  waterDepth: Float32Array;
  sediment: Float32Array;
}

/**
 * The sand surface is a heightfield with moisture, packing and tool marks.
 * Molds and brushes edit the same vertices. Water samples every other one.
 * Local changes wake nearby grains and update only affected mesh regions.
 */
export class SandField {
  public readonly gridSize: number;
  public readonly worldSize = 20.0;
  public readonly halfSize = 10.0;
  public readonly cellSize: number;

  public readonly height: Float32Array;
  public readonly wetness: Float32Array;
  public readonly compaction: Float32Array;
  public readonly detail: Float32Array;
  public readonly baseHeight: Float32Array;

  public readonly mesh: THREE.Mesh;
  public readonly outerSkirtMesh: THREE.Mesh;
  public readonly geometry: THREE.BufferGeometry;
  // Covers the deepest channel and the highest mound on the headland.
  private readonly bounds = new THREE.Box3(
    new THREE.Vector3(-this.halfSize, -2, -this.halfSize),
    new THREE.Vector3(this.halfSize, 6, this.halfSize)
  );
  private readonly rayEntry = new THREE.Vector3();

  /** The water renderer and micro-shadows need only the elevation. */
  public readonly terrainTexture: THREE.DataTexture;
  private readonly terrainHalfData: Uint16Array;

  // Keep the material separate so evaporation never rebuilds vertices, normals or elevation.
  public readonly surfaceTexture: THREE.DataTexture;
  private readonly surfaceBytes: Uint8Array;
  private readonly wetRows: Uint8Array;
  private dryingPhase = 0;
  private simulationRemainder = 0;

  public readonly waterSim: WaterSimulation;

  private readonly shaderUniforms = {
    uTerrainTex: { value: null as THREE.DataTexture | null },
    uSurfaceTex: { value: null as THREE.DataTexture | null },
    uFluidTex: { value: null as THREE.DataTexture | null },
    uSandWetAlbedo: { value: null as THREE.Texture | null },
    uSandWetNormal: { value: null as THREE.Texture | null },
    uTime: { value: 0 },
    uSunDir: { value: new THREE.Vector3(0.4, 0.7, -0.5) },
    uBiolum: { value: 0 },
  };

  private readonly tileCount: number;
  private readonly dirtyTiles: Uint8Array;
  private isDirty = false;

  // Each disturbed patch settles independently, even during long strokes.
  private readonly settlingTicks: Uint8Array;
  private settling = false;
  private readonly neighborOffsets: number[];
  private brushScratch = new Float32Array(0);

  private readonly undoStack: SandSnapshot[] = [];
  private readonly maxUndo = 15;
  private spareSnapshot?: SandSnapshot;
  private readonly unwrittenBuffers: Float32Array[] = [];

  public get seaLevel(): number {
    return this.waterSim.seaLevel;
  }

  constructor(textures: LoadedTextures, waterSim: WaterSimulation) {
    this.waterSim = waterSim;
    // Every other sand vertex coincides exactly with a water sample.
    this.gridSize = 2 * (waterSim.gridSize - 1) + 1;
    const N = this.gridSize;
    this.cellSize = this.worldSize / (N - 1);
    this.tileCount = Math.ceil(N / TILE);
    this.dirtyTiles = new Uint8Array(this.tileCount ** 2);
    this.settlingTicks = new Uint8Array(this.tileCount ** 2);
    this.neighborOffsets = [-1, 1, -N, N, -N - 1, -N + 1, N - 1, N + 1];

    const count = N * N;
    this.height = new Float32Array(count);
    this.wetness = new Float32Array(count);
    this.compaction = new Float32Array(count);
    this.detail = new Float32Array(count);
    this.baseHeight = new Float32Array(count);

    this.surfaceBytes = new Uint8Array(count * 4);
    this.wetRows = new Uint8Array(N);
    this.surfaceTexture = new THREE.DataTexture(this.surfaceBytes, N, N, THREE.RGBAFormat);
    this.surfaceTexture.minFilter = this.surfaceTexture.magFilter = THREE.LinearFilter;
    this.shaderUniforms.uSurfaceTex.value = this.surfaceTexture;

    const terrain = createFieldTexture(N, 1);
    this.terrainHalfData = terrain.data;
    this.terrainTexture = terrain.texture;

    this.shaderUniforms.uTerrainTex.value = this.terrainTexture;
    this.shaderUniforms.uFluidTex.value = waterSim.fluidTexture;
    this.shaderUniforms.uSandWetAlbedo.value = textures.sandWet.albedo;
    this.shaderUniforms.uSandWetNormal.value = textures.sandWet.normal;

    this.geometry = new THREE.PlaneGeometry(this.worldSize, this.worldSize, N - 1, N - 1);
    this.geometry.rotateX(-Math.PI / 2);
    (this.geometry.attributes.position as THREE.BufferAttribute).setUsage(THREE.DynamicDrawUsage);
    (this.geometry.attributes.normal as THREE.BufferAttribute).setUsage(THREE.DynamicDrawUsage);
    this.geometry.boundingBox = this.bounds;
    this.geometry.boundingSphere = this.bounds.getBoundingSphere(new THREE.Sphere());

    const mat = new THREE.MeshStandardMaterial({
      map: textures.sandDry.albedo,
      normalMap: textures.sandDry.normal,
      normalScale: new THREE.Vector2(1.55, 1.55),
      roughnessMap: textures.sandDry.roughness,
      roughness: 0.92,
      metalness: 0.0,
      envMapIntensity: 0.78,
    });

    mat.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, this.shaderUniforms);

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          varying vec3 vSandWorldPos;
          varying vec3 vSandWorldNorm;
          varying vec2 vFieldUv;
          `
        )
        .replace(
          '#include <worldpos_vertex>',
          /* glsl */ `
          #include <worldpos_vertex>
          vec4 sandWP = modelMatrix * vec4(transformed, 1.0);
          vSandWorldPos = sandWP.xyz;
          vSandWorldNorm = normalize(mat3(modelMatrix) * objectNormal);
          vFieldUv = (sandWP.xz + 10.0) / 20.0;
          `
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          uniform sampler2D uTerrainTex;
          uniform sampler2D uFluidTex;
          uniform sampler2D uSurfaceTex;
          uniform sampler2D uSandWetAlbedo;
          uniform sampler2D uSandWetNormal;
          uniform float uTime;
          uniform vec3 uSunDir;
          uniform float uBiolum;
          varying vec3 vSandWorldPos;
          varying vec3 vSandWorldNorm;
          varying vec2 vFieldUv;

          // Share the projection weights across all seven material samples.
          // Compute derivatives before the material branches so mip levels
          // remain continuous across the wet edge and the lips of cliffs.
          vec3 sandWeights, sandDx, sandDy;
          vec3 sandSample(sampler2D tex, vec3 wp, float scale) {
            vec3 y = textureGrad(tex, wp.xz * scale, sandDx.xz * scale, sandDy.xz * scale).rgb;
            if (sandWeights.y == 1.0) return y;
            vec3 x = textureGrad(tex, wp.zy * scale, sandDx.zy * scale, sandDy.zy * scale).rgb;
            vec3 z = textureGrad(tex, wp.xy * scale, sandDx.xy * scale, sandDy.xy * scale).rgb;
            return x * sandWeights.x + y * sandWeights.y + z * sandWeights.z;
          }

          vec3 sandNormal(sampler2D tex, float scale) {
            return normalize(sandSample(tex, vSandWorldPos, scale) * 2.0 - 1.0);
          }

          float hashSparkle(vec2 p) {
            vec3 p3 = fract(vec3(p.xyx) * 0.1031);
            p3 += dot(p3, p3.yzx + 33.33);
            return fract((p3.x + p3.y) * p3.z);
          }

          // Smooth organic 3-direction non-orthogonal dappled sunlight caustics
          // (ZERO orthogonal + / X grid intersections, ZERO geometric cobwebs!)
          float causticsPattern(vec2 p, float t) {
            vec2 w = p + vec2(
              sin(p.y * 1.12 + p.x * 0.45 + t * 0.75) * 0.55,
              cos(p.x * 1.04 - p.y * 0.52 - t * 0.68) * 0.55
            );
            // 3 non-orthogonal wave axes (0°, 60°, 120°) with irrational frequencies -> purely organic light dapples!
            float a1 = sin(w.x * 2.15 + w.y * 0.38 + t * 0.95);
            float a2 = sin((w.x * -1.12 + w.y * 1.94) * 1.18 - t * 0.82);
            float a3 = sin((w.x * -1.03 - w.y * 1.88) * 1.31 + t * 1.08);
            float sum = (a1 + a2 + a3) / 3.0;
            // Smooth glowing bright focal patches where wave crests constructively interfere!
            float patch1 = smoothstep(0.22, 0.88, sum);
            float patch2 = smoothstep(0.28, 0.92, -sum * 0.75 + sin(w.x * 0.9 - w.y * 1.3 + t * 0.6) * 0.35);
            return clamp(patch1 * patch1 * 0.75 + patch2 * patch2 * 0.45, 0.0, 1.0);
          }

          // Fast 4-step GPU heightfield horizon micro-shadowing for crisp battlement & scute relief!
          float computeMicroShadow(vec2 uv, float h0, vec3 sunD) {
            if (sunD.y < 0.04) return 1.0;
            vec2 sunStepUV = (sunD.xz / max(0.28, sunD.y)) / 20.0;
            float occ = 0.0;
            float hs1 = texture2D(uTerrainTex, clamp(uv + sunStepUV * 0.08, 0.002, 0.998)).r;
            occ = max(occ, clamp((hs1 - (h0 + 0.075)) / 0.18, 0.0, 1.0));
            float hs2 = texture2D(uTerrainTex, clamp(uv + sunStepUV * 0.20, 0.002, 0.998)).r;
            occ = max(occ, clamp((hs2 - (h0 + 0.19)) / 0.26, 0.0, 1.0));
            float hs3 = texture2D(uTerrainTex, clamp(uv + sunStepUV * 0.40, 0.002, 0.998)).r;
            occ = max(occ, clamp((hs3 - (h0 + 0.39)) / 0.36, 0.0, 1.0));
            float hs4 = texture2D(uTerrainTex, clamp(uv + sunStepUV * 0.68, 0.002, 0.998)).r;
            occ = max(occ, clamp((hs4 - (h0 + 0.66)) / 0.48, 0.0, 1.0));
            return 1.0 - occ * 0.54;
          }
          `
        )
        .replace(
          '#include <map_fragment>',
          /* glsl */ `
          // Domain endpoints lie at texel centers, separately for the two resolutions.
          vec2 clampedUv = vFieldUv + (0.5 - vFieldUv) / vec2(textureSize(uTerrainTex, 0));
          vec2 fluidUv = vFieldUv + (0.5 - vFieldUv) / vec2(textureSize(uFluidTex, 0));
          vec4 surface = texture2D(uSurfaceTex, clampedUv);
          vec4 fluid = texture2D(uFluidTex, fluidUv);
          float hTerr = vSandWorldPos.y;
          float wetness = surface.r;
          float detailCh = (surface.b * 255.0 - 128.0) / 127.0;
          float cavityAO = surface.a;

          // Use the fine sand moisture to shape the leading edge of a wave.
          // The coarser water grid alone leaves steps across shallow banks.
          float waterSurfH = fluid.r;
          float simDepth = fluid.g;
          vec2 flowVel = fluid.ba;
          float subDepth = max(0.0, waterSurfH - hTerr);
          float nearWaterCapillary = (1.0 - smoothstep(-0.01, 0.11, hTerr - waterSurfH))
                                   * smoothstep(-0.055, 0.028, simDepth)
                                   * smoothstep(-0.06, 0.34, wetness);
          wetness = max(wetness, nearWaterCapillary);

          vec3 wn = normalize(vSandWorldNorm);
          sandDx = dFdx(vSandWorldPos);
          sandDy = dFdy(vSandWorldPos);
          sandWeights = vec3(0.0, 1.0, 0.0);
          if (wn.y <= 0.93) {
            vec3 weights = pow(abs(wn), vec3(4.5));
            sandWeights = weights / (weights.x + weights.y + weights.z);
          }

          // Multi-scale real quartz grain textures + crisp procedural mineral speckles
          // (eliminates any smooth clay/playdough feel on open sunlit beach sand!)
          vec3 dryGrain = sandSample(map, vSandWorldPos, 1.05);
          vec3 dryMicro = sandSample(map, vSandWorldPos + vec3(3.7, 1.1, 2.3), 2.85);
          dryGrain = mix(dryGrain, dryMicro, 0.42);

          // Procedural mineral quartz/shell/mica micro-speckles so sand ALWAYS reads as granular grains!
          vec2 gCell1 = floor(vSandWorldPos.xz * 56.0 + vSandWorldPos.y * 38.0);
          vec2 gCell2 = floor(vSandWorldPos.xz * 124.0 + vSandWorldPos.y * 82.0);
          float sp1 = hashSparkle(gCell1);
          float sp2 = hashSparkle(gCell2 + vec2(19.4, 73.1));
          float mineralSpeck = (sp1 - 0.5) * 0.11 + (sp2 - 0.5) * 0.08 - step(0.93, sp1) * 0.12 + step(0.95, sp2) * 0.07;

          // Subtle coastal wind-ripple shading on open flat dry beach sand
          float flatDryMask = smoothstep(0.86, 0.98, wn.y) * (1.0 - smoothstep(0.08, 0.42, wetness));
          float windRipple = sin(vSandWorldPos.z * 11.5 + sin(vSandWorldPos.x * 1.4 + vSandWorldPos.z * 0.7) * 1.8) * 0.5 + 0.5;
          float rippleTone = (windRipple - 0.5) * 0.065 * flatDryMask;

          // Subtle organic wind-drift tonal patches across the cove
          float macroVar = sin(vSandWorldPos.x * 0.48 + cos(vSandWorldPos.z * 0.44)) * 0.042
                         + cos(vSandWorldPos.x * 1.05 - vSandWorldPos.z * 0.92) * 0.028;

          // Physical capillary pore-scale wetness edge
          float grainPore = (dryMicro.r - 0.5) * 0.20
                          + (sin(vSandWorldPos.x * 3.8 + vSandWorldPos.z * 3.4) * 0.04
                          + cos(vSandWorldPos.x * 9.5 - vSandWorldPos.z * 8.7) * 0.022);
          float wetMix = smoothstep(0.06, 0.86, clamp(wetness + grainPore * smoothstep(0.02, 0.35, wetness), 0.0, 1.0));

          // Rich warm golden Mediterranean quartz sand (tamed exposure so sunlit ridges NEVER blow out chalk-white!)
          vec3 dryRich = pow(max(dryGrain, vec3(0.001)), vec3(1.24));
          vec3 warmDry = dryRich * (vec3(0.86, 0.74, 0.56) + macroVar + mineralSpeck + rippleTone);
          vec3 baseSand = warmDry;
          if (wetMix > 0.0) {
            vec3 wetGrain = sandSample(uSandWetAlbedo, vSandWorldPos, 1.02);
            vec3 wetMicro = sandSample(uSandWetAlbedo, vSandWorldPos + vec3(2.1, 0.9, 4.3), 2.65);
            wetGrain = mix(wetGrain, wetMicro, 0.38);
            vec3 wetRich = pow(max(wetGrain, vec3(0.001)), vec3(1.20));
            vec3 richWet = mix(wetRich * (vec3(0.68, 0.57, 0.43) + mineralSpeck * 0.7),
                               pow(max(warmDry, vec3(0.001)), vec3(1.30)) * 0.72, 0.40);
            baseSand = mix(warmDry, richWet, wetMix);
          }

          // Subtle organic granular variation on steep carved sand walls
          float steepness = clamp(1.0 - wn.y, 0.0, 1.0);
          float grainVar = sin(vSandWorldPos.y * 18.0 + sin(vSandWorldPos.x * 7.2 + vSandWorldPos.z * 6.8) * 2.5) * 0.5 + 0.5;
          baseSand *= mix(1.0, 0.95 + 0.06 * grainVar, smoothstep(0.28, 0.82, steepness));

          // Rake grooves, sculpted doorways, turtle scutes & multi-scale cavity AO!
          baseSand *= (1.0 + detailCh * 0.22);
          baseSand *= mix(0.56, 1.0, cavityAO);

          // Real GPU heightfield micro-shadowing for crisp battlement & scute shading!
          float microShad = computeMicroShadow(clampedUv, hTerr, normalize(uSunDir));
          baseSand *= microShad;

          // Subtle warm sunlit dune glow (clamped so it never washes out white!)
          float duneFactor = smoothstep(1.0, 1.65, vSandWorldPos.y);
          baseSand = mix(baseSand, baseSand * vec3(1.02, 0.99, 0.95), duneFactor * 0.25);

          // Submerged sand: bright golden-turquoise Mediterranean seabed + soft organic dappled sunlight!
          if (subDepth > 0.005) {
            float d = clamp(subDepth * 1.55, 0.0, 1.0);
            vec3 aquaTint = mix(vec3(0.98, 1.0, 0.97), vec3(0.42, 0.82, 0.84), d);
            baseSand *= aquaTint;
            float sunUp = smoothstep(0.08, 0.34, uSunDir.y);
            if (sunUp > 0.02) {
              vec2 caustUv = vSandWorldPos.xz * 1.35 - flowVel * 0.22 + vec2(uTime * 0.08, -uTime * 0.06);
              float caust = causticsPattern(caustUv, uTime);
              baseSand += vec3(0.75, 0.98, 0.94) * caust * (1.0 - d * 0.35) * 0.26 * sunUp * smoothstep(0.02, 0.14, subDepth);
            }
          }

          diffuseColor.rgb = baseSand;
          `
        )
        .replace(
          '#include <roughnessmap_fragment>',
          /* glsl */ `
          float roughnessFactor = roughness;
          vec4 texelRoughness = texture2D(roughnessMap, vSandWorldPos.xz * 0.95);
          roughnessFactor *= texelRoughness.g;
          float wState = wetness;
          float flatShore = smoothstep(0.72, 0.94, normalize(vSandWorldNorm).y);
          // Dry sand matte (0.88-0.96), damp castle sand granular (0.64), saturated fresh swash glistening (0.17)!
          float dampRough = mix(clamp(roughnessFactor, 0.85, 0.96), 0.62, smoothstep(0.10, 0.72, wState));
          roughnessFactor = mix(dampRough, 0.17, smoothstep(0.82, 0.98, wState) * flatShore);
          `
        )
        .replace(
          '#include <normal_fragment_maps>',
          /* glsl */ `
          vec3 nW = wn;
          vec3 nDryMicro = sandNormal(normalMap, 3.1);
          float wN = wetness;
          float wetWeight = smoothstep(0.12, 0.88, wN);
          vec3 mapN = vec3(0.0);
          if (wetWeight < 1.0) {
            mapN = normalize(sandNormal(normalMap, 1.08) * 0.56 + nDryMicro * 0.44);
          }
          if (wetWeight > 0.0) {
            vec3 wetComb = normalize(sandNormal(uSandWetNormal, 1.02) * 0.62 + nDryMicro * 0.38);
            mapN = mix(mapN, wetComb, wetWeight);
          }
          float nScale = mix(2.15, 0.92, smoothstep(0.18, 0.94, wN)) * (1.0 - 0.18 * surface.g);
          mapN.xy *= nScale;
          float rippleGrad = cos(vSandWorldPos.z * 11.5 + sin(vSandWorldPos.x * 1.4 + vSandWorldPos.z * 0.7) * 1.8);
          float rippleMask = smoothstep(0.86, 0.98, nW.y) * (1.0 - smoothstep(0.08, 0.42, wN));
          mapN.y += rippleGrad * 0.18 * rippleMask;
          vec3 refAxis = abs(nW.z) < 0.92 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
          vec3 tW = normalize(cross(nW, refAxis));
          vec3 bW = normalize(cross(nW, tW));
          vec3 pertW = normalize(tW * mapN.x + bW * mapN.y + nW * max(0.14, mapN.z));
          normal = normalize((viewMatrix * vec4(pertW, 0.0)).xyz);
          `
        )
        .replace(
          '#include <dithering_fragment>',
          /* glsl */ `
          // Sparkling sunlit micro-quartz crystal glints on dry & damp sand!
          vec3 viewDirW = normalize(cameraPosition - vSandWorldPos);
          vec3 halfVec = normalize(normalize(uSunDir) + viewDirW);
          float dryMask = 1.0 - smoothstep(0.15, 0.68, wetness);
          vec2 grainCell = floor(vSandWorldPos.xz * 78.0 + vSandWorldPos.y * 52.0);
          float gRnd1 = hashSparkle(grainCell);
          float gRnd2 = hashSparkle(grainCell + vec2(59.2, 13.7));
          vec3 microNorm = normalize(vSandWorldNorm + vec3((gRnd1 - 0.5) * 1.15, 0.0, (gRnd2 - 0.5) * 1.15));
          float glint = pow(max(dot(microNorm, halfVec), 0.0), 310.0) * step(0.81, gRnd1);
          float sunVis = smoothstep(0.05, 0.25, uSunDir.y) * max(dot(vSandWorldNorm, normalize(uSunDir)), 0.0);
          gl_FragColor.rgb += vec3(1.0, 0.96, 0.82) * glint * (0.25 + 0.75 * dryMask) * sunVis * 0.52;

          // Subtle twilight bioluminescence along wet shoreline sand
          if (uBiolum > 0.02) {
            float nearWaterY = 1.0 - smoothstep(0.28, 0.62, vSandWorldPos.y);
            float flatMask = smoothstep(0.72, 0.94, normalize(vSandWorldNorm).y);
            float shoreBand = smoothstep(0.55, 0.96, wetness) * nearWaterY * flatMask * (1.0 - smoothstep(0.06, 0.35, simDepth));
            float bioPulse = 0.55 + 0.45 * sin(uTime * 2.4 + vSandWorldPos.x * 1.3 + vSandWorldPos.z * 2.1);
            float bioGrain = smoothstep(0.85, 0.995, gRnd1);
            gl_FragColor.rgb += vec3(0.08, 0.76, 0.96) * shoreBand * (0.06 + 0.38 * bioGrain) * bioPulse * uBiolum;
          }

          #include <dithering_fragment>
          `
        );
    };

    this.mesh = new THREE.Mesh(this.geometry, mat);
    this.mesh.receiveShadow = true;
    this.mesh.castShadow = true;
    this.mesh.name = 'sand-terrain';

    // Seamless outer coastal sand & submerged seabed collar under the cliffs & offshore water
    this.outerSkirtMesh = this.buildOuterCoastalSkirt(textures);

    for (let z = 0; z < N; z++) {
      const wz = this.indexToWorld(z);
      for (let x = 0; x < N; x++) {
        this.baseHeight[z * N + x] = this.evalNaturalBeachHeight(this.indexToWorld(x), wz);
      }
    }
    this.resetBeach(false);
  }

  private buildOuterCoastalSkirt(textures: LoadedTextures): THREE.Mesh {
    const geo = new THREE.PlaneGeometry(52, 52, 48, 48);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const wx = pos.getX(i);
      const wz = pos.getZ(i);
      const insidePlayable = Math.abs(wx) < 9.5 && Math.abs(wz) < 9.5;
      let h = this.evalNaturalBeachHeight(wx, wz);
      if (insidePlayable) {
        h = -1.6;
      } else if (wz < -10.0) {
        // Keep outer rear skirt tucked low behind the granite headland boulders so blue sky shows above!
        h = Math.min(h, 0.75) - 0.35;
      } else {
        h = Math.min(h, 1.5) - 0.1;
      }
      pos.setY(i, h);
    }
    geo.computeVertexNormals();

    const skirtMat = new THREE.MeshStandardMaterial({
      map: textures.sandDry.albedo,
      normalMap: textures.sandDry.normal,
      color: new THREE.Color('#d2b48a'),
      roughness: 0.92,
      metalness: 0.0,
    });
    const m = new THREE.Mesh(geo, skirtMat);
    m.receiveShadow = true;
    return m;
  }

  private evalNaturalBeachHeight(wx: number, wz: number): number {
    const cx = THREE.MathUtils.clamp(wx, -11.5, 11.5);
    const cz = THREE.MathUtils.clamp(wz, -10.5, 11.5);
    const coveCurve = 0.0175 * cx * cx;
    const zRel = cz + coveCurve;

    let h: number;
    if (zRel < -4.6) {
      const d = Math.min(1.15, (-4.6 - zRel) / 5.4);
      h = 0.72 + d * d * 0.78 + Math.sin(cx * 0.5) * 0.07 * d + Math.cos(cx * 1.05 + cz * 0.6) * 0.03;
    } else if (zRel < 2.8) {
      const t = (zRel + 4.6) / 7.4;
      h = 0.72 - t * 0.27 + Math.sin(cx * 0.55 + cz * 0.42) * 0.018;
    } else {
      const t = Math.min(1.35, (zRel - 2.8) / 7.2);
      h = 0.45 - t * 1.52 + Math.sin(cx * 0.65) * 0.022;
    }

    const edgeX = Math.min(1.1, Math.max(0, Math.abs(cx) - 7.4) / 2.6);
    h += edgeX * edgeX * 0.58;

    const dryFactor = Math.max(0, Math.min(1, (h - 0.34) * 2.2));
    const windRipple =
      (Math.sin(cx * 2.1 + cz * 5.2 + Math.sin(cx * 0.9) * 1.1) * 0.0075 +
        Math.cos(cx * 3.4 - cz * 2.7) * 0.0035) *
      dryFactor;
    return h + windRipple;
  }

  public resetBeach(pushUndo = true): void {
    if (pushUndo) {
      this.pushUndo();
    }
    this.settlingTicks.fill(0);
    this.settling = false;
    const N = this.gridSize;
    this.height.set(this.baseHeight);
    this.compaction.fill(0.18);
    this.detail.fill(0);
    for (let i = 0; i < this.height.length; i++) {
      this.wetness[i] = THREE.MathUtils.clamp(1 - (this.height[i] - this.seaLevel) / 0.52, 0, 1);
    }

    this.waterSim.syncBedFromSand(this.height, N);
    this.waterSim.resetOcean();
    this.syncGeometry(true);
  }

  private allocateSnapshot(): SandSnapshot {
    return {
      height: new Float32Array(this.height.length),
      wetness: new Float32Array(this.wetness.length),
      compaction: new Float32Array(this.compaction.length),
      detail: new Float32Array(this.detail.length),
      waterDepth: new Float32Array(this.waterSim.depth.length),
      sediment: new Float32Array(this.waterSim.sediment.length),
    };
  }

  private prepareUndo(): void {
    if (this.undoStack.length === this.maxUndo) return;
    if (!this.spareSnapshot) {
      this.spareSnapshot = this.allocateSnapshot();
      this.unwrittenBuffers.push(...Object.values(this.spareSnapshot));
    }
    // Large typed arrays are backed lazily. Touch one field per frame so
    // the first stroke needn't fault in four megabytes of pages at once.
    this.unwrittenBuffers.pop()?.fill(0);
  }

  public pushUndo(): void {
    const reuse = this.undoStack.length === this.maxUndo ? this.undoStack.shift() : this.spareSnapshot;
    this.spareSnapshot = undefined;
    this.unwrittenBuffers.length = 0;
    const snap = reuse ?? this.allocateSnapshot();
    snap.height.set(this.height);
    snap.wetness.set(this.wetness);
    snap.compaction.set(this.compaction);
    snap.detail.set(this.detail);
    snap.waterDepth.set(this.waterSim.depth);
    snap.sediment.set(this.waterSim.sediment);
    this.undoStack.push(snap);
  }

  public undo(): boolean {
    const snap = this.undoStack.pop();
    if (!snap) return false;
    this.spareSnapshot = snap;
    this.unwrittenBuffers.length = 0;
    this.height.set(snap.height);
    this.wetness.set(snap.wetness);
    this.compaction.set(snap.compaction);
    this.detail.set(snap.detail);
    this.waterSim.syncBedFromSand(this.height, this.gridSize);
    this.settlingTicks.fill(0);
    this.settling = false;
    this.waterSim.restoreDepth(snap.waterDepth, snap.sediment);
    this.syncGeometry(true);
    return true;
  }

  public getUndoDepth(): number {
    return this.undoStack.length;
  }

  public worldToIndexFloat(w: number): number {
    return ((w + this.halfSize) / this.worldSize) * (this.gridSize - 1);
  }

  public indexToWorld(i: number): number {
    return -this.halfSize + i * this.cellSize;
  }

  /** Walk the cells crossed by the ray in front-to-back order (2D DDA). */
  public intersectRay(ray: THREE.Ray, out: THREE.Vector3): boolean {
    const { origin, direction } = ray;
    const entry = this.bounds.containsPoint(origin) ? origin : ray.intersectBox(this.bounds, this.rayEntry);
    if (!entry) return false;

    const N = this.gridSize;
    let ix = THREE.MathUtils.clamp(Math.floor(this.worldToIndexFloat(entry.x)), 0, N - 2);
    let iz = THREE.MathUtils.clamp(Math.floor(this.worldToIndexFloat(entry.z)), 0, N - 2);
    // The rendered vertices are float32. At a grid line the world-space
    // estimate can be one cell off and a vertical ray visits only one cell.
    const pos = this.geometry.attributes.position;
    if (ix > 0 && entry.x < pos.getX(ix)) ix--;
    else if (ix < N - 2 && entry.x > pos.getX(ix + 1)) ix++;
    if (iz > 0 && entry.z < pos.getZ(iz * N)) iz--;
    else if (iz < N - 2 && entry.z > pos.getZ((iz + 1) * N)) iz++;
    const stepX = Math.sign(direction.x);
    const stepZ = Math.sign(direction.z);
    const invX = 1 / direction.x;
    const invZ = 1 / direction.z;
    let startY = entry.y;
    while (ix >= 0 && ix < N - 1 && iz >= 0 && iz < N - 1) {
      const i = iz * N + ix;
      const x0 = pos.getX(i), x1 = pos.getX(i + 1);
      const z0 = pos.getZ(i), z1 = pos.getZ(i + N);
      const tx = stepX ? ((stepX > 0 ? x1 : x0) - entry.x) * invX : Infinity;
      const tz = stepZ ? ((stepZ > 0 ? z1 : z0) - entry.z) * invZ : Infinity;
      const endY = entry.y + direction.y * Math.min(tx, tz);
      const a = pos.getY(i), b = pos.getY(i + N), c = pos.getY(i + N + 1), d = pos.getY(i + 1);
      // Most crossed cells are entirely below the ray.
      if (Math.min(startY, endY) <= Math.max(a, b, c, d) + PICK_EPSILON &&
          Math.max(startY, endY) >= Math.min(a, b, c, d) - PICK_EPSILON) {
        const u = (entry.x - x0) / (x1 - x0), v = (entry.z - z0) / (z1 - z0);
        const du = direction.x / (x1 - x0), dv = direction.z / (z1 - z0);
        // PlaneGeometry splits the cell from B to D. Measure each triangle
        // from the opposite corner so they use the same inclusion test.
        const t = Math.min(
          hitTriangle(entry.y, direction.y, u, v, du, dv, a, d - a, b - a),
          hitTriangle(entry.y, direction.y, 1 - u, 1 - v, -du, -dv, c, b - c, d - c)
        );
        if (Number.isFinite(t)) {
          out.copy(entry).addScaledVector(direction, t);
          return true;
        }
      }
      startY = endY;
      if (tx < tz) {
        ix += stepX;
      } else if (stepZ) {
        iz += stepZ;
      } else {
        break;
      }
    }
    return false;
  }

  public getHeightAt(wx: number, wz: number): number {
    const N = this.gridSize;
    const fx = THREE.MathUtils.clamp(this.worldToIndexFloat(wx), 0, N - 1.001);
    const fz = THREE.MathUtils.clamp(this.worldToIndexFloat(wz), 0, N - 1.001);
    const x0 = Math.floor(fx);
    const z0 = Math.floor(fz);
    const tx = fx - x0;
    const tz = fz - z0;
    const i00 = z0 * N + x0;
    const h0 = this.height[i00] + (this.height[i00 + 1] - this.height[i00]) * tx;
    const h1 = this.height[i00 + N] + (this.height[i00 + N + 1] - this.height[i00 + N]) * tx;
    return h0 + (h1 - h0) * tz;
  }

  public getBaseHeightAt(wx: number, wz: number): number {
    const N = this.gridSize;
    const ix = THREE.MathUtils.clamp(Math.round(this.worldToIndexFloat(wx)), 0, N - 1);
    const iz = THREE.MathUtils.clamp(Math.round(this.worldToIndexFloat(wz)), 0, N - 1);
    return this.baseHeight[iz * N + ix];
  }

  public getNormalAt(wx: number, wz: number, out = new THREE.Vector3()): THREE.Vector3 {
    const eps = this.cellSize * 1.5;
    const dhdx = (this.getHeightAt(wx + eps, wz) - this.getHeightAt(wx - eps, wz)) / (2 * eps);
    const dhdz = (this.getHeightAt(wx, wz + eps) - this.getHeightAt(wx, wz - eps)) / (2 * eps);
    return out.set(-dhdx, 1.0, -dhdz).normalize();
  }

  public getWaterSurfaceAt(wx: number, wz: number): number {
    const d = this.waterSim.getWaterDepthAt(wx, wz);
    if (d > 0.002) {
      return this.waterSim.getWaterSurfaceAt(wx, wz);
    }
    return this.seaLevel - 0.5;
  }

  public getWaterDepthAt(wx: number, wz: number): number {
    return this.waterSim.getWaterDepthAt(wx, wz);
  }

  public isUnderwaterAt(wx: number, wz: number): boolean {
    return this.waterSim.getWaterDepthAt(wx, wz) > 0.025;
  }

  public markDirty(minX: number, maxX: number, minZ: number, maxZ: number): void {
    // Include the three-vertex footprint of cavity shading. A channel at one
    // end of the beach and a breaking wave at the other stay independent.
    const n = this.tileCount;
    const x0 = Math.max(0, Math.floor((minX - 3) / TILE));
    const x1 = Math.min(n - 1, Math.floor((maxX + 3) / TILE));
    const z0 = Math.max(0, Math.floor((minZ - 3) / TILE));
    const z1 = Math.min(n - 1, Math.floor((maxZ + 3) / TILE));
    for (let z = z0; z <= z1; z++) {
      for (let x = x0; x <= x1; x++) this.dirtyTiles[z * n + x] = 1;
    }
    this.isDirty = true;
  }

  private markErosion = (x: number, z: number, amount: number): void => {
    this.markDirty(x - 1, x + 1, z - 1, z + 1);
    if (amount >= 0) return;
    // Undercutting a steep bank removes support for the grains above it.
    // Wake just the lip, leaving distant packed walls and flat seabed alone.
    const n = this.gridSize, h = this.height, i = z * n + x;
    const lip = Math.max(h[i - 1], h[i + 1], h[i - n], h[i + n]);
    if (lip - h[i] > this.cellSize * DAMP_SLOPE) {
      this.scheduleSettling(x - 2, x + 2, z - 2, z + 2, 6);
    }
  };

  private readonly waterUpdates = {
    onBedChange: this.markErosion,
    onWetRow: (z: number) => {
      // The wetting stencil touches both neighbors of this sand row.
      this.wetRows[z - 1] = this.wetRows[z] = this.wetRows[z + 1] = 1;
    },
  };

  public stepWater(elapsed: number, dt: number, skipTextureUpload = false): number {
    return this.waterSim.step(
      elapsed, dt, this.height, this.wetness, this.compaction, this.gridSize,
      skipTextureUpload, this.waterUpdates
    ).surge;
  }

  private scheduleSettling(minX: number, maxX: number, minZ: number, maxZ: number, ticks = BRUSH_SETTLING_TICKS): void {
    const n = this.tileCount;
    const pad = ticks === BRUSH_SETTLING_TICKS ? 7 : 0;
    const x0 = Math.max(0, Math.floor((minX - pad) / TILE));
    const x1 = Math.min(n - 1, Math.floor((maxX + pad) / TILE));
    const z0 = Math.max(0, Math.floor((minZ - pad) / TILE));
    const z1 = Math.min(n - 1, Math.floor((maxZ + pad) / TILE));
    for (let z = z0; z <= z1; z++) {
      for (let i = z * n + x0; i <= z * n + x1; i++) {
        this.settlingTicks[i] = ticks ? Math.max(this.settlingTicks[i], ticks) : 0;
      }
    }
    if (ticks) this.settling = true;
  }

  private settlePatches(): void {
    this.settling = false;
    const n = this.tileCount;
    for (let z = 0; z < n; z++) {
      const row = z * n;
      for (let x = 0; x < n; x++) {
        if (!this.settlingTicks[row + x]) continue;
        const x0 = x;
        do {
          if (--this.settlingTicks[row + x] > 0) this.settling = true;
          x++;
        } while (x < n && this.settlingTicks[row + x]);
        this.settleRegion(x0 * TILE, x * TILE - 1, z * TILE, (z + 1) * TILE - 1, 1);
      }
    }
  }

  private getBrushBounds(wx: number, wz: number, radius: number) {
    const N = this.gridSize;
    const cx = this.worldToIndexFloat(wx);
    const cz = this.worldToIndexFloat(wz);
    const rCells = Math.ceil(radius / this.cellSize) + 2;
    return {
      minX: Math.max(1, Math.floor(cx - rCells)),
      maxX: Math.min(N - 2, Math.ceil(cx + rCells)),
      minZ: Math.max(1, Math.floor(cz - rCells)),
      maxZ: Math.min(N - 2, Math.ceil(cz + rCells)),
    };
  }

  /** Relaxes loose sand & collapses unsupported 2-6 cell thin damp-sand blades/fins into organic shoulders! */
  public relaxSlopes(wx: number, wz: number, radius: number, iterations = 5): void {
    const { minX, maxX, minZ, maxZ } = this.getBrushBounds(wx, wz, radius);
    this.settleRegion(minX, maxX, minZ, maxZ, iterations);
    // An explicit settle (e.g. carving the starter moat) consumes queued
    // slumping in that area. Later mold stamps must keep their packed edges.
    this.scheduleSettling(minX, maxX, minZ, maxZ, 0);
  }

  private settleRegion(minX: number, maxX: number, minZ: number, maxZ: number, iterations: number): void {
    const N = this.gridSize;
    let changed = false;

    const x0 = Math.max(4, minX);
    const x1 = Math.min(N - 5, maxX);
    const z0 = Math.max(4, minZ);
    const z1 = Math.min(N - 5, maxZ);

    for (let iter = 0; iter < iterations; iter++) {
      for (let iz = z0; iz <= z1; iz++) {
        if (this.settleRow(iz * N + x0, iz * N + x1)) changed = true;
      }
    }
    if (!changed) return;
    this.waterSim.syncBedFromSand(this.height, N, minX - 2, maxX + 2, minZ - 2, maxZ + 2);
    this.markDirty(minX - 2, maxX + 2, minZ - 2, maxZ + 2);
  }

  private settleRow(start: number, end: number): boolean {
    const { gridSize: n, height, wetness, compaction, detail, neighborOffsets: offsets, cellSize } = this;
    let changed = false;
    for (let i = start; i <= end; i++) {
      const h = height[i], w = wetness[i];
      let c = compaction[i];
      // Thin ridges lose their packed strength when unsupported on both sides.
      if (c > 0.101 && (
        (h - height[i - 2] > 0.14 && h - height[i + 2] > 0.14) ||
        (h - height[i - 2 * n] > 0.14 && h - height[i + 2 * n] > 0.14) ||
        (h - height[i - 2 * n - 2] > 0.15 && h - height[i + 2 * n + 2] > 0.15) ||
        (h - height[i - 2 * n + 2] > 0.15 && h - height[i + 2 * n - 2] > 0.15) ||
        (h - height[i - 4] > 0.34 && h - height[i + 4] > 0.34) ||
        (h - height[i - 4 * n] > 0.34 && h - height[i + 4 * n] > 0.34)
      )) {
        compaction[i] = c = 0.1;
        changed = true;
      }

      const loose = THREE.MathUtils.lerp(0.68, DAMP_SLOPE, w);
      const maxDiff = cellSize * THREE.MathUtils.lerp(loose, 3.2, c * Math.min(1, w * 1.4));
      // Slip down the steepest of eight slopes. Count the longer diagonal
      // distance and move a single share, even at a narrow isolated peak.
      let steepest = maxDiff;
      let downhill = i;
      for (let k = 0; k < offsets.length; k++) {
        const j = i + offsets[k];
        const slope = (h - height[j]) * (k < 4 ? 1 : Math.SQRT1_2);
        if (slope > steepest) {
          steepest = slope;
          downhill = j;
        }
      }
      if (steepest - maxDiff > 1e-6) {
        changed = true;
        const transfer = (steepest - maxDiff) * 0.4;
        height[i] -= transfer;
        height[downhill] += transfer;
        // The surface fields describe the top two centimetres. Sliding
        // grains carry moisture, lose packing and bury old tool marks.
        const cover = Math.min(1, transfer / 0.02);
        wetness[downhill] += (w - wetness[downhill]) * cover;
        compaction[downhill] += (Math.min(c, 0.1) - compaction[downhill]) * cover;
        detail[downhill] *= 1 - cover;
        detail[i] *= 1 - cover;
      }
    }
    return changed;
  }

  public pourSand(wx: number, wz: number, radius: number, strength: number, dt: number): void {
    const { minX, maxX, minZ, maxZ } = this.getBrushBounds(wx, wz, radius);
    const N = this.gridSize;
    const invR = 1 / radius;

    for (let iz = minZ; iz <= maxZ; iz++) {
      const z = this.indexToWorld(iz);
      const dz = z - wz;
      for (let ix = minX; ix <= maxX; ix++) {
        const x = this.indexToWorld(ix);
        const dx = x - wx;
        const dist2 = (dx * dx + dz * dz) * invR * invR;
        if (dist2 >= 1) continue;

        const falloff = Math.pow(1 - dist2, 1.55);
        const idx = iz * N + ix;
        const micro = 0.93 + 0.14 * Math.sin(x * 8.1 + z * 6.9);
        const cap = this.baseHeight[idx] + 2.65;
        this.height[idx] = Math.min(cap, this.height[idx] + strength * falloff * micro * dt);
        // Freshly poured dry sand is loose & dry -> avalanches organically at ~34°!
        this.wetness[idx] = Math.max(0, this.wetness[idx] - falloff * dt * 0.9);
        this.compaction[idx] = Math.max(0.05, this.compaction[idx] - falloff * dt * 1.6);
        this.detail[idx] = THREE.MathUtils.lerp(this.detail[idx], 0.06, falloff * 0.25);
      }
    }

    this.waterSim.syncBedFromSand(this.height, N, minX, maxX, minZ, maxZ);
    this.markDirty(minX, maxX, minZ, maxZ);
    this.scheduleSettling(minX, maxX, minZ, maxZ);
  }

  public digSand(wx: number, wz: number, radius: number, strength: number, dt: number): void {
    const outerRadius = radius * 1.42;
    const { minX, maxX, minZ, maxZ } = this.getBrushBounds(wx, wz, outerRadius);
    const N = this.gridSize;

    for (let iz = minZ; iz <= maxZ; iz++) {
      const z = this.indexToWorld(iz);
      const dz = z - wz;
      for (let ix = minX; ix <= maxX; ix++) {
        const x = this.indexToWorld(ix);
        const dx = x - wx;
        const d = Math.sqrt(dx * dx + dz * dz);
        if (d >= outerRadius) continue;

        const idx = iz * N + ix;
        if (d < radius) {
          const u = d / radius;
          const falloff = Math.pow(1 - u * u, 1.45);
          this.height[idx] = Math.max(-0.92, this.height[idx] - strength * falloff * dt);
          // Digging cuts cleanly right through packed castles & breaks compaction locally!
          this.compaction[idx] = Math.max(0.18, this.compaction[idx] - falloff * dt * 2.4);
          if (this.height[idx] < 0.34) {
            this.wetness[idx] = Math.min(1, this.wetness[idx] + falloff * dt * 0.85);
          }
          this.detail[idx] = THREE.MathUtils.lerp(this.detail[idx], -0.35, falloff * 0.35);
        } else {
          // Soften compaction along freshly carved walls so sliced towers crumble into organic rounded shoulders!
          const rimU = (d - radius) / (outerRadius - radius);
          const edgeSoften = (1 - rimU) * dt * 2.2;
          this.compaction[idx] = Math.max(0.16, this.compaction[idx] - edgeSoften);
          // Suppress knife-thin spoil rims near/below sea level so canals cut cleanly into the surf!
          const shoreSuppress = THREE.MathUtils.clamp((this.height[idx] - (this.seaLevel + 0.24)) / 0.34, 0, 1);
          const rim = Math.sin(rimU * Math.PI) * 0.14 * shoreSuppress;
          if (rim > 0.001) {
            const cap = this.baseHeight[idx] + 2.65;
            this.height[idx] = Math.min(cap, this.height[idx] + strength * rim * dt);
          }
        }
      }
    }

    this.waterSim.syncBedFromSand(this.height, N, minX, maxX, minZ, maxZ);
    this.markDirty(minX, maxX, minZ, maxZ);
    this.scheduleSettling(minX, maxX, minZ, maxZ);
  }

  /** Pours real physical water into the coupled shallow-water fluid simulation! */
  public pourWater(wx: number, wz: number, radius: number, dt: number): void {
    // Inject real fluid volume (flows downhill, fills connected trenches/moats, overflows rims!)
    this.waterSim.addWater(wx, wz, radius * 0.62, 0.92, dt);

    // Immediate surface wetting where droplets splash
    const { minX, maxX, minZ, maxZ } = this.getBrushBounds(wx, wz, radius * 0.9);
    this.wetRows.fill(1, minZ, maxZ + 1);
    const N = this.gridSize;
    const invR = 1 / (radius * 0.9);
    for (let iz = minZ; iz <= maxZ; iz++) {
      const z = this.indexToWorld(iz);
      const dz = z - wz;
      for (let ix = minX; ix <= maxX; ix++) {
        const x = this.indexToWorld(ix);
        const dx = x - wx;
        const dist2 = (dx * dx + dz * dz) * invR * invR;
        if (dist2 >= 1) continue;
        const falloff = 1 - dist2;
        const idx = iz * N + ix;
        this.wetness[idx] = Math.min(1.0, this.wetness[idx] + falloff * dt * 3.2);
      }
    }
  }

  public rakeSand(wx: number, wz: number, dirX: number, dirZ: number, radius: number, distance: number): void {
    if (distance <= 0) return;
    const { minX, maxX, minZ, maxZ } = sweepRake(this, wx, wz, dirX, dirZ, radius, distance);
    this.waterSim.syncBedFromSand(this.height, this.gridSize, minX, maxX, minZ, maxZ);
    this.markDirty(minX, maxX, minZ, maxZ);
    this.scheduleSettling(minX, maxX, minZ, maxZ, 6);
  }

  private getBrushScratch(size: number): Float32Array {
    if (this.brushScratch.length < size) this.brushScratch = new Float32Array(size);
    return this.brushScratch;
  }

  public smoothSand(wx: number, wz: number, radius: number, dt: number): void {
    const { minX, maxX, minZ, maxZ } = this.getBrushBounds(wx, wz, radius);
    const N = this.gridSize;
    const invR = 1 / radius;
    const w = maxX - minX + 1;
    const copy = this.getBrushScratch(w * (maxZ - minZ + 1));

    for (let iz = minZ; iz <= maxZ; iz++) {
      for (let ix = minX; ix <= maxX; ix++) {
        const idx = iz * N + ix;
        copy[(iz - minZ) * w + (ix - minX)] =
          (this.height[idx] * 2 +
            this.height[idx - 1] +
            this.height[idx + 1] +
            this.height[idx - N] +
            this.height[idx + N]) /
          6;
      }
    }

    for (let iz = minZ; iz <= maxZ; iz++) {
      const z = this.indexToWorld(iz);
      for (let ix = minX; ix <= maxX; ix++) {
        const x = this.indexToWorld(ix);
        const dist2 = ((x - wx) ** 2 + (z - wz) ** 2) * invR * invR;
        if (dist2 >= 1) continue;
        const falloff = (1 - dist2) * Math.min(1, dt * 12);
        const idx = iz * N + ix;
        this.height[idx] = THREE.MathUtils.lerp(
          this.height[idx],
          copy[(iz - minZ) * w + (ix - minX)],
          falloff
        );
        this.compaction[idx] = Math.max(0.2, this.compaction[idx] - falloff * 0.5);
        this.detail[idx] *= 1 - falloff * 0.75;
      }
    }

    this.waterSim.syncBedFromSand(this.height, N, minX, maxX, minZ, maxZ);
    this.markDirty(minX, maxX, minZ, maxZ);
  }

  public prepareMold(wx: number, wz: number, moldId: MoldId, rotationY: number): MoldShape {
    const { radius } = MOLD_DIMENSIONS[moldId];
    const bounds = this.getBrushBounds(wx, wz, radius + 0.35);
    return createMoldShape(wx, wz, moldId, rotationY, bounds, this.halfSize, this.cellSize);
  }

  public stampMold(wx: number, wz: number, moldId: MoldId, rotationY: number): { baseY: number; topY: number } {
    return this.applyMold(this.prepareMold(wx, wz, moldId, rotationY));
  }

  public applyMold(shape: MoldShape): { baseY: number; topY: number } {
    shape.prepare(1);
    const { wx, wz, moldId, bounds, samples } = shape;
    const { minX, maxX, minZ, maxZ } = bounds;
    const { peakH } = MOLD_DIMENSIONS[moldId];
    const naturalY = Math.max(0.24, this.getBaseHeightAt(wx, wz));
    const baseY = THREE.MathUtils.clamp(this.getHeightAt(wx, wz), naturalY - 0.18, naturalY + 0.55);
    const targetWet = moldId === 'turtle' ? 0.42 : 0.62;
    const N = this.gridSize;
    let sample = 0;
    for (let z = minZ; z <= maxZ; z++) {
      for (let x = minX; x <= maxX; x++, sample += 3) {
        const weight = samples[sample + 1];
        if (!weight) continue;
        const i = z * N + x;
        const target = baseY + samples[sample];
        this.height[i] = Math.min(this.baseHeight[i] + 2.35, THREE.MathUtils.lerp(this.height[i], target, weight));
        this.compaction[i] = Math.max(this.compaction[i], 0.96 * weight);
        this.wetness[i] += Math.max(0, targetWet - this.wetness[i]) * weight;
        this.detail[i] = THREE.MathUtils.lerp(this.detail[i], samples[sample + 2], weight * 0.92);
      }
    }

    // Soft 1-pass damp-sand bevel polish removes any single-vertex spiky tips while preserving crisp architecture!
    const tmpH = this.getBrushScratch((maxX - minX + 1) * (maxZ - minZ + 1));
    const bw = maxX - minX + 1;
    for (let iz = minZ; iz <= maxZ; iz++) {
      for (let ix = minX; ix <= maxX; ix++) {
        const idx = iz * N + ix;
        const avg4 = (this.height[idx - 1] + this.height[idx + 1] + this.height[idx - N] + this.height[idx + N]) * 0.25;
        // Gently round ONLY convex sharp spikes (where center protrudes > 3cm above neighbors)
        const spike = this.height[idx] - avg4;
        tmpH[(iz - minZ) * bw + (ix - minX)] = spike > 0.025 ? THREE.MathUtils.lerp(this.height[idx], avg4, 0.48) : this.height[idx];
      }
    }
    for (let iz = minZ; iz <= maxZ; iz++) {
      for (let ix = minX; ix <= maxX; ix++) {
        this.height[iz * N + ix] = tmpH[(iz - minZ) * bw + (ix - minX)];
      }
    }

    this.waterSim.syncBedFromSand(this.height, N, minX, maxX, minZ, maxZ);
    this.markDirty(minX, maxX, minZ, maxZ);
    this.scheduleSettling(minX, maxX, minZ, maxZ, 0);
    return { baseY, topY: baseY + peakH };
  }

  public update(elapsed: number, dt: number, sunDir: THREE.Vector3, biolum: number): void {
    this.shaderUniforms.uTime.value = elapsed;
    this.shaderUniforms.uSunDir.value.copy(sunDir);
    this.shaderUniforms.uBiolum.value = biolum;

    // Advance granular motion and drying at 60 Hz. Deriving a row from
    // wall time can skip half the beach on a 30 Hz display.
    const N = this.gridSize;
    const stride = 12;
    const wet = this.wetness;
    this.simulationRemainder += Math.min(dt, 0.05);
    const ticks = Math.floor(this.simulationRemainder * 60 + 1e-8);
    this.simulationRemainder -= ticks / 60;
    for (let tick = 0; tick < ticks; tick++) {
      if (this.settling) this.settlePatches();
      for (let z = this.dryingPhase; z < N; z += stride) {
        this.wetRows[z] = 1;
        if (z + 1 < N) this.wetRows[z + 1] = 1;
        const waterRow = (z >> 1) * this.waterSim.gridSize;
        for (let x = 0; x < N; x++) {
          const i = z * N + x;
          // Capillary spread. Exchange moisture across each shared edge
          // once per cycle. Steep cuts separate the surface layers.
          if (x + 1 < N) this.wick(i, i + 1);
          if (z + 1 < N) this.wick(i, i + N);
          if (wet[i] <= 0 || this.height[i] <= this.seaLevel + 0.16) continue;
          if (this.waterSim.depth[waterRow + (x >> 1)] < 0.002) {
            const rate = this.compaction[i] > 0.6 ? 0.003 : 0.011;
            wet[i] = Math.max(0, wet[i] - rate * stride / 60);
          }
        }
      }
      this.dryingPhase = (this.dryingPhase + 1) % stride;
    }

    // Sculpting and slumps already update the material in syncRegion.
    // Only wetting, drying and wicking can change moisture independently.
    let changed = false;
    const bytes = this.surfaceBytes;
    for (let z = 0; z < N; z++) {
      if (!this.wetRows[z]) continue;
      this.wetRows[z] = 0;
      const end = (z + 1) * N;
      for (let i = z * N; i < end; i++) {
        const w = (wet[i] * 255 + 0.5) | 0;
        if (bytes[4 * i] !== w) {
          bytes[4 * i] = w;
          changed = true;
        }
      }
    }
    if (changed) this.surfaceTexture.needsUpdate = true;

    if (this.isDirty) {
      this.syncGeometry(false);
    }
    this.prepareUndo();
  }

  private wick(i: number, j: number): void {
    const wet = this.wetness;
    const gradient = wet[i] - wet[j];
    if (Math.abs(gradient) < 0.01) return;
    const slope = (this.height[i] - this.height[j]) / this.cellSize;
    const transfer = 0.045 * gradient / (1 + slope * slope);
    wet[i] -= transfer;
    wet[j] += transfer;
  }

  public syncGeometry(fullNormals: boolean): void {
    const N = this.gridSize;
    const posAttr = this.geometry.attributes.position as THREE.BufferAttribute;
    const normAttr = this.geometry.attributes.normal as THREE.BufferAttribute;
    const tiles = this.dirtyTiles;
    const n = this.tileCount;
    if (fullNormals) {
      // A full refresh supersedes pending ranges, including the initial
      // terrain updates from before the first WebGL render.
      posAttr.clearUpdateRanges();
      normAttr.clearUpdateRanges();
      tiles.fill(1);
    }
    for (let z = 0; z < n; z++) {
      const row = z * n;
      const z0 = z * TILE;
      const z1 = Math.min(N - 1, z0 + TILE - 1);
      let firstX = N, lastX = -1;
      for (let x = 0; x < n; x++) {
        if (!tiles[row + x]) continue;
        const x0 = x * TILE;
        while (x + 1 < n && tiles[row + x + 1]) x++;
        const x1 = Math.min(N - 1, (x + 1) * TILE - 1);
        this.syncRegion(x0, x1, z0, z1);
        firstX = Math.min(firstX, x0);
        lastX = x1;
      }
      if (lastX < 0) continue;
      // Coalesce GPU updates into row bands instead of a call per tile.
      const first = (z0 * N + firstX) * 3;
      const count = ((z1 - z0) * N + lastX - firstX + 1) * 3;
      posAttr.addUpdateRange(first, count);
      normAttr.addUpdateRange(first, count);
    }
    posAttr.needsUpdate = true;
    normAttr.needsUpdate = true;
    this.surfaceTexture.needsUpdate = true;
    this.terrainTexture.needsUpdate = true;
    tiles.fill(0);
    this.isDirty = false;
  }

  private syncRegion(x0: number, x1: number, z0: number, z1: number): void {
    const N = this.gridSize;
    const posArr = this.geometry.attributes.position.array;
    const normArr = this.geometry.attributes.normal.array;
    const inv2Cell = 1.0 / (2.0 * this.cellSize);
    const tHalf = this.terrainHalfData;
    const { height, wetness, compaction, detail, surfaceBytes } = this;

    for (let z = z0; z <= z1; z++) {
      const row = z * N;
      const up = Math.max(0, z - 1) * N;
      const down = Math.min(N - 1, z + 1) * N;
      const up3 = Math.max(0, z - 3) * N;
      const down3 = Math.min(N - 1, z + 3) * N;
      for (let x = x0, i = row + x0; x <= x1; x++, i++) {
        const h = height[i];
        const left = height[x > 0 ? i - 1 : i];
        const right = height[x < N - 1 ? i + 1 : i];
        const top = height[up + x];
        const bottom = height[down + x];
        const dx = (right - left) * inv2Cell;
        const dz = (bottom - top) * inv2Cell;
        const invLen = 1 / Math.sqrt(dx * dx + 1 + dz * dz);
        const j = i * 3;
        posArr[j + 1] = h;
        normArr[j] = -dx * invLen;
        normArr[j + 1] = invLen;
        normArr[j + 2] = -dz * invLen;

        // Reuse the normal stencil for the near part of cavity occlusion.
        const near = (left + right + top + bottom) * 0.25;
        const far = (height[row + Math.max(0, x - 3)] + height[row + Math.min(N - 1, x + 3)] +
                     height[up3 + x] + height[down3 + x]) * 0.25;
        const cavity = Math.max(0, near - h) * 5.2 + Math.max(0, far - h) * 2.4;
        const p = i * 4;
        tHalf[i] = encodeHalf(h);
        surfaceBytes[p] = (wetness[i] * 255 + 0.5) | 0;
        surfaceBytes[p + 1] = (compaction[i] * 255 + 0.5) | 0;
        surfaceBytes[p + 2] = (128.5 + THREE.MathUtils.clamp(detail[i], -1, 1) * 127) | 0;
        surfaceBytes[p + 3] = (Math.max(0.34, 1 - cavity) * 255 + 0.5) | 0;
      }
    }
  }
}
