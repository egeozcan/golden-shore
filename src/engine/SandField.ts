import * as THREE from 'three';
import type { LoadedTextures } from './TextureLoader';
import type { MoldId } from '../types';
import type { WaterSimulation } from './WaterSimulation';

export interface SandSnapshot {
  height: Float32Array;
  wetness: Float32Array;
  compaction: Float32Array;
  detail: Float32Array;
  waterDepth: Float32Array;
}

/**
 * AAA Photorealistic 361x361 Deformable Granular Sand Terrain (5.55 cm precision!):
 * - EVERY single bucket-made Castle Tower, Royal Keep, Fortress Wall, Pyramid, and Sea Turtle
 *   is sculpted 100% DIRECTLY into this real modifiable sand field! You can dig straight through
 *   castles, slice towers in half, pour dry sand over them, rake grooves across them, smooth them,
 *   or flood/erode them with water!
 * - Cohesion-aware granular physics: dry sand slumps at ~34°, packed damp castle sand holds crisp ~75° walls!
 * - World-space TRIPLANAR PBR quartz sand mapping + 5-step GPU Horizon Micro-Self-Shadowing!
 * - Coupled directly with WaterSimulation: pixel-accurate underwater caustics, physical wet-sand optics,
 *   and capillary moisture boundaries (zero blurry mud smudges!).
 */
export class SandField {
  public readonly gridSize = 361;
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

  /** 361x361 HalfFloat RGBA terrain map: R=height, G=wetness, B=detail, A=cavityAO */
  public readonly terrainTexture: THREE.DataTexture;
  private readonly terrainHalfData: Uint16Array;

  public readonly waterSim: WaterSimulation;

  private readonly shaderUniforms = {
    uTerrainTex: { value: null as THREE.DataTexture | null },
    uFluidTex: { value: null as THREE.DataTexture | null },
    uSandWetAlbedo: { value: null as THREE.Texture | null },
    uSandWetNormal: { value: null as THREE.Texture | null },
    uTime: { value: 0 },
    uSunDir: { value: new THREE.Vector3(0.4, 0.7, -0.5) },
    uBiolum: { value: 0 },
  };

  private dirtyMinX = 0;
  private dirtyMaxX = 0;
  private dirtyMinZ = 0;
  private dirtyMaxZ = 0;
  private isDirty = false;

  private slumpMinX = 0;
  private slumpMaxX = -1;
  private slumpMinZ = 0;
  private slumpMaxZ = -1;
  private slumpTimer = 0;

  private readonly undoStack: SandSnapshot[] = [];
  private readonly maxUndo = 15;

  public get seaLevel(): number {
    return this.waterSim.seaLevel;
  }

  constructor(textures: LoadedTextures, waterSim: WaterSimulation) {
    this.waterSim = waterSim;
    const N = this.gridSize;
    this.cellSize = this.worldSize / (N - 1);

    const count = N * N;
    this.height = new Float32Array(count);
    this.wetness = new Float32Array(count);
    this.compaction = new Float32Array(count);
    this.detail = new Float32Array(count);
    this.baseHeight = new Float32Array(count);

    this.terrainHalfData = new Uint16Array(count * 4);
    this.terrainTexture = new THREE.DataTexture(
      this.terrainHalfData,
      N,
      N,
      THREE.RGBAFormat,
      THREE.HalfFloatType
    );
    this.terrainTexture.minFilter = THREE.LinearFilter;
    this.terrainTexture.magFilter = THREE.LinearFilter;
    this.terrainTexture.wrapS = THREE.ClampToEdgeWrapping;
    this.terrainTexture.wrapT = THREE.ClampToEdgeWrapping;
    this.terrainTexture.flipY = false;

    this.shaderUniforms.uTerrainTex.value = this.terrainTexture;
    this.shaderUniforms.uFluidTex.value = waterSim.fluidTexture;
    this.shaderUniforms.uSandWetAlbedo.value = textures.sandWet.albedo;
    this.shaderUniforms.uSandWetNormal.value = textures.sandWet.normal;

    this.geometry = new THREE.PlaneGeometry(this.worldSize, this.worldSize, N - 1, N - 1);
    this.geometry.rotateX(-Math.PI / 2);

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
          uniform sampler2D uSandWetAlbedo;
          uniform sampler2D uSandWetNormal;
          uniform float uTime;
          uniform vec3 uSunDir;
          uniform float uBiolum;
          varying vec3 vSandWorldPos;
          varying vec3 vSandWorldNorm;
          varying vec2 vFieldUv;

          // World-space TRIPLANAR sampling: crisp individual sand grains even on steep castle walls!
          vec3 triplanarAlbedo(sampler2D tex, vec3 wp, vec3 wn, float scale) {
            if (wn.y > 0.93) {
              return texture2D(tex, wp.xz * scale).rgb;
            }
            vec3 blend = pow(abs(wn), vec3(4.5));
            blend /= max(0.0001, blend.x + blend.y + blend.z);
            vec3 cx = texture2D(tex, wp.zy * scale).rgb;
            vec3 cy = texture2D(tex, wp.xz * scale).rgb;
            vec3 cz = texture2D(tex, wp.xy * scale).rgb;
            return cx * blend.x + cy * blend.y + cz * blend.z;
          }

          vec3 triplanarNormal(sampler2D tex, vec3 wp, vec3 wn, float scale) {
            if (wn.y > 0.93) {
              return normalize(texture2D(tex, wp.xz * scale).xyz * 2.0 - 1.0);
            }
            vec3 blend = pow(abs(wn), vec3(4.5));
            blend /= max(0.0001, blend.x + blend.y + blend.z);
            vec3 nx = texture2D(tex, wp.zy * scale).xyz * 2.0 - 1.0;
            vec3 ny = texture2D(tex, wp.xz * scale).xyz * 2.0 - 1.0;
            vec3 nz = texture2D(tex, wp.xy * scale).xyz * 2.0 - 1.0;
            return normalize(nx * blend.x + ny * blend.y + nz * blend.z);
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
          vec2 clampedUv = clamp(vFieldUv, 0.001, 0.999);
          vec4 terr = texture2D(uTerrainTex, clampedUv);
          vec4 fluid = texture2D(uFluidTex, clampedUv);
          float hTerr = terr.r;
          float wetness = clamp(terr.g, 0.0, 1.0);
          float detailCh = clamp(terr.b, -1.0, 1.0);
          float cavityAO = clamp(terr.a, 0.32, 1.0);

          // Smooth pixel-accurate shoreline capillary moisture from exact height vs live water surface
          // (completely eliminates any coarse grid teeth along curved moat banks!)
          float waterSurfH = fluid.r;
          float simDepth = fluid.g;
          vec2 flowVel = fluid.ba;
          float subDepth = simDepth > 0.0015 ? max(0.0, waterSurfH - vSandWorldPos.y) : 0.0;
          float nearWaterCapillary = simDepth > 0.0005
            ? smoothstep(0.11, -0.01, vSandWorldPos.y - waterSurfH) * smoothstep(0.0005, 0.025, simDepth)
            : 0.0;
          // Soft 4-tap wetness smoothing removes any remaining 2:1 cell corner steps
          float duW = 1.0 / 360.0;
          float wetSmooth = (
            wetness * 2.0 +
            texture2D(uTerrainTex, clamp(clampedUv + vec2(duW, 0.0), 0.001, 0.999)).g +
            texture2D(uTerrainTex, clamp(clampedUv - vec2(duW, 0.0), 0.001, 0.999)).g +
            texture2D(uTerrainTex, clamp(clampedUv + vec2(0.0, duW), 0.001, 0.999)).g +
            texture2D(uTerrainTex, clamp(clampedUv - vec2(0.0, duW), 0.001, 0.999)).g
          ) / 6.0;
          wetness = max(wetSmooth, nearWaterCapillary);

          vec3 wn = normalize(vSandWorldNorm);

          // Multi-scale real quartz grain textures + crisp procedural mineral speckles
          // (eliminates any smooth clay/playdough feel on open sunlit beach sand!)
          vec3 dryGrain = triplanarAlbedo(map, vSandWorldPos, wn, 1.05);
          vec3 dryMicro = triplanarAlbedo(map, vSandWorldPos + vec3(3.7, 1.1, 2.3), wn, 2.85);
          dryGrain = mix(dryGrain, dryMicro, 0.42);

          vec3 wetGrain = triplanarAlbedo(uSandWetAlbedo, vSandWorldPos, wn, 1.02);
          vec3 wetMicro = triplanarAlbedo(uSandWetAlbedo, vSandWorldPos + vec3(2.1, 0.9, 4.3), wn, 2.65);
          wetGrain = mix(wetGrain, wetMicro, 0.38);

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
          vec3 wetRich = pow(max(wetGrain, vec3(0.001)), vec3(1.20));

          vec3 warmDry = dryRich * (vec3(0.86, 0.74, 0.56) + macroVar + mineralSpeck + rippleTone);
          vec3 richWet = mix(wetRich * (vec3(0.68, 0.57, 0.43) + mineralSpeck * 0.7), pow(max(warmDry, vec3(0.001)), vec3(1.30)) * 0.72, 0.40);

          vec3 baseSand = mix(warmDry, richWet, wetMix);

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
          vec4 tR = texture2D(uTerrainTex, clamp(vFieldUv, 0.001, 0.999));
          float wState = clamp(tR.g, 0.0, 1.0);
          float flatShore = smoothstep(0.72, 0.94, normalize(vSandWorldNorm).y);
          // Dry sand matte (0.88-0.96), damp castle sand granular (0.64), saturated fresh swash glistening (0.17)!
          float dampRough = mix(clamp(roughnessFactor, 0.85, 0.96), 0.62, smoothstep(0.10, 0.72, wState));
          roughnessFactor = mix(dampRough, 0.17, smoothstep(0.82, 0.98, wState) * flatShore);
          `
        )
        .replace(
          '#include <normal_fragment_maps>',
          /* glsl */ `
          vec3 nW = normalize(vSandWorldNorm);
          vec3 nDry = triplanarNormal(normalMap, vSandWorldPos, nW, 1.08);
          vec3 nDryMicro = triplanarNormal(normalMap, vSandWorldPos, nW, 3.1);
          vec3 nWet = triplanarNormal(uSandWetNormal, vSandWorldPos, nW, 1.02);
          float wN = clamp(texture2D(uTerrainTex, clamp(vFieldUv, 0.001, 0.999)).g, 0.0, 1.0);
          // Crisp tactile quartz-grain normal relief + gentle wind-ripple ridges on dry flat beach!
          vec3 dryComb = normalize(nDry * 0.56 + nDryMicro * 0.44);
          vec3 wetComb = normalize(nWet * 0.62 + nDryMicro * 0.38);
          vec3 mapN = mix(dryComb, wetComb, smoothstep(0.12, 0.88, wN));
          float nScale = mix(2.15, 0.92, smoothstep(0.18, 0.94, wN));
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
          vec4 stEnd = texture2D(uTerrainTex, clamp(vFieldUv, 0.001, 0.999));
          vec4 flEnd = texture2D(uFluidTex, clamp(vFieldUv, 0.001, 0.999));
          float dryMask = 1.0 - smoothstep(0.15, 0.68, stEnd.g);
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
            float shoreBand = smoothstep(0.55, 0.96, stEnd.g) * nearWaterY * flatMask * (1.0 - smoothstep(0.06, 0.35, flEnd.g));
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
    const N = this.gridSize;
    for (let iz = 0; iz < N; iz++) {
      const wz = this.indexToWorld(iz);
      for (let ix = 0; ix < N; ix++) {
        const wx = this.indexToWorld(ix);
        const idx = iz * N + ix;
        const h = this.evalNaturalBeachHeight(wx, wz);

        this.height[idx] = h;
        this.baseHeight[idx] = h;
        this.compaction[idx] = 0.18;
        this.detail[idx] = 0;
        this.wetness[idx] = THREE.MathUtils.clamp(1.0 - (h - this.seaLevel) / 0.52, 0, 1);
      }
    }

    this.waterSim.syncBedFromSand(this.height, N);
    this.waterSim.resetOcean();
    this.markDirty(0, N - 1, 0, N - 1);
    this.syncGeometry(true);
  }

  public pushUndo(): void {
    this.undoStack.push({
      height: new Float32Array(this.height),
      wetness: new Float32Array(this.wetness),
      compaction: new Float32Array(this.compaction),
      detail: new Float32Array(this.detail),
      waterDepth: new Float32Array(this.waterSim.depth),
    });
    if (this.undoStack.length > this.maxUndo) {
      this.undoStack.shift();
    }
  }

  public undo(): boolean {
    const snap = this.undoStack.pop();
    if (!snap) return false;
    this.height.set(snap.height);
    this.wetness.set(snap.wetness);
    this.compaction.set(snap.compaction);
    this.detail.set(snap.detail);
    this.waterSim.syncBedFromSand(this.height, this.gridSize);
    this.waterSim.restoreDepth(snap.waterDepth);
    this.markDirty(0, this.gridSize - 1, 0, this.gridSize - 1);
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
    const N = this.gridSize;
    const x0 = Math.max(0, Math.min(N - 1, minX));
    const x1 = Math.max(0, Math.min(N - 1, maxX));
    const z0 = Math.max(0, Math.min(N - 1, minZ));
    const z1 = Math.max(0, Math.min(N - 1, maxZ));

    if (!this.isDirty) {
      this.dirtyMinX = x0;
      this.dirtyMaxX = x1;
      this.dirtyMinZ = z0;
      this.dirtyMaxZ = z1;
      this.isDirty = true;
    } else {
      this.dirtyMinX = Math.min(this.dirtyMinX, x0);
      this.dirtyMaxX = Math.max(this.dirtyMaxX, x1);
      this.dirtyMinZ = Math.min(this.dirtyMinZ, z0);
      this.dirtyMaxZ = Math.max(this.dirtyMaxZ, z1);
    }
  }

  private markSlumpRegion(minX: number, maxX: number, minZ: number, maxZ: number): void {
    const N = this.gridSize;
    const pad = 7;
    const x0 = Math.max(1, minX - pad);
    const x1 = Math.min(N - 2, maxX + pad);
    const z0 = Math.max(1, minZ - pad);
    const z1 = Math.min(N - 2, maxZ + pad);
    if (this.slumpMaxX < this.slumpMinX) {
      this.slumpMinX = x0;
      this.slumpMaxX = x1;
      this.slumpMinZ = z0;
      this.slumpMaxZ = z1;
    } else {
      this.slumpMinX = Math.min(this.slumpMinX, x0);
      this.slumpMaxX = Math.max(this.slumpMaxX, x1);
      this.slumpMinZ = Math.min(this.slumpMinZ, z0);
      this.slumpMaxZ = Math.max(this.slumpMaxZ, z1);
    }
    this.slumpTimer = 0.95;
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
    const N = this.gridSize;
    const dryMax = this.cellSize * 0.68;
    const dampMax = this.cellSize * 1.14;
    const packedMax = this.cellSize * 3.2;

    const x0 = Math.max(4, minX);
    const x1 = Math.min(N - 5, maxX);
    const z0 = Math.max(4, minZ);
    const z1 = Math.min(N - 5, maxZ);

    for (let iter = 0; iter < iterations; iter++) {
      for (let iz = z0; iz <= z1; iz++) {
        for (let ix = x0; ix <= x1; ix++) {
          const idx = iz * N + ix;
          const h = this.height[idx];
          const w = this.wetness[idx];
          let c = this.compaction[idx];

          // Multi-scale thin-wall & diagonal shark-fin collapse check (2-cell and 4-cell spans!)
          const dX2 = Math.min(h - this.height[idx - 2], h - this.height[idx + 2]);
          const dZ2 = Math.min(h - this.height[idx - N * 2], h - this.height[idx + N * 2]);
          const dD1 = Math.min(h - this.height[idx - N * 2 - 2], h - this.height[idx + N * 2 + 2]);
          const dD2 = Math.min(h - this.height[idx - N * 2 + 2], h - this.height[idx + N * 2 - 2]);
          const dX4 = Math.min(h - this.height[idx - 4], h - this.height[idx + 4]);
          const dZ4 = Math.min(h - this.height[idx - N * 4], h - this.height[idx + N * 4]);
          if (
            dX2 > 0.14 ||
            dZ2 > 0.14 ||
            dD1 > 0.15 ||
            dD2 > 0.15 ||
            dX4 > 0.34 ||
            dZ4 > 0.34
          ) {
            c = Math.min(c, 0.10);
            this.compaction[idx] = c;
          }

          const baseMax = THREE.MathUtils.lerp(dryMax, dampMax, w);
          const maxDiff = THREE.MathUtils.lerp(baseMax, packedMax, c * Math.min(1, w * 1.4));

          const neighbors = [idx - 1, idx + 1, idx - N, idx + N];
          for (let k = 0; k < 4; k++) {
            const nIdx = neighbors[k];
            const diff = h - this.height[nIdx];
            if (diff > maxDiff) {
              const transfer = (diff - maxDiff) * 0.32;
              this.height[idx] -= transfer;
              this.height[nIdx] += transfer;
            }
          }
        }
      }
    }
    this.waterSim.syncBedFromSand(this.height, N, minX - 2, maxX + 2, minZ - 2, maxZ + 2);
    this.markDirty(minX - 2, maxX + 2, minZ - 2, maxZ + 2);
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
        const dist = Math.hypot(dx, dz) * invR;
        if (dist >= 1) continue;

        const falloff = Math.pow(1 - dist * dist, 1.55);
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
    this.markSlumpRegion(minX, maxX, minZ, maxZ);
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
        const d = Math.hypot(dx, dz);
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
    this.markSlumpRegion(minX, maxX, minZ, maxZ);
  }

  /** Pours real physical water into the coupled shallow-water fluid simulation! */
  public pourWater(wx: number, wz: number, radius: number, dt: number): void {
    // Inject real fluid volume (flows downhill, fills connected trenches/moats, overflows rims!)
    this.waterSim.addWater(wx, wz, radius * 0.62, 0.92, dt);

    // Immediate surface wetting where droplets splash
    const { minX, maxX, minZ, maxZ } = this.getBrushBounds(wx, wz, radius * 0.9);
    const N = this.gridSize;
    const invR = 1 / (radius * 0.9);
    for (let iz = minZ; iz <= maxZ; iz++) {
      const z = this.indexToWorld(iz);
      const dz = z - wz;
      for (let ix = minX; ix <= maxX; ix++) {
        const x = this.indexToWorld(ix);
        const dx = x - wx;
        const dist = Math.hypot(dx, dz) * invR;
        if (dist >= 1) continue;
        const falloff = 1 - dist * dist;
        const idx = iz * N + ix;
        this.wetness[idx] = Math.min(1.0, this.wetness[idx] + falloff * dt * 3.2);
      }
    }
    this.markDirty(minX, maxX, minZ, maxZ);
  }

  public rakeSand(wx: number, wz: number, dirX: number, dirZ: number, radius: number, dt: number): void {
    const { minX, maxX, minZ, maxZ } = this.getBrushBounds(wx, wz, radius);
    const N = this.gridSize;
    const invR = 1 / radius;
    const perpX = -dirZ;
    const perpZ = dirX;
    const teethFreq = (Math.PI * 2 * 5.0) / (radius * 2);

    for (let iz = minZ; iz <= maxZ; iz++) {
      const z = this.indexToWorld(iz);
      const dz = z - wz;
      for (let ix = minX; ix <= maxX; ix++) {
        const x = this.indexToWorld(ix);
        const dx = x - wx;
        const dist = Math.hypot(dx, dz) * invR;
        if (dist >= 1) continue;

        const falloff = Math.pow(1 - dist * dist, 1.15);
        const lateral = dx * perpX + dz * perpZ;
        const wave = Math.cos(lateral * teethFreq);
        const idx = iz * N + ix;

        const avg =
          (this.height[idx - 1] + this.height[idx + 1] + this.height[idx - N] + this.height[idx + N]) *
          0.25;
        const target = THREE.MathUtils.lerp(this.height[idx], avg, 0.24) + wave * 0.055 * falloff;
        this.height[idx] = THREE.MathUtils.lerp(this.height[idx], target, Math.min(1, dt * 14));
        this.detail[idx] = THREE.MathUtils.lerp(this.detail[idx], wave * 0.78, falloff * Math.min(1, dt * 16));
      }
    }

    this.waterSim.syncBedFromSand(this.height, N, minX, maxX, minZ, maxZ);
    this.markDirty(minX, maxX, minZ, maxZ);
  }

  public smoothSand(wx: number, wz: number, radius: number, dt: number): void {
    const { minX, maxX, minZ, maxZ } = this.getBrushBounds(wx, wz, radius);
    const N = this.gridSize;
    const invR = 1 / radius;
    const w = maxX - minX + 1;
    const copy = new Float32Array(w * (maxZ - minZ + 1));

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
        const dist = Math.hypot(x - wx, z - wz) * invR;
        if (dist >= 1) continue;
        const falloff = (1 - dist * dist) * Math.min(1, dt * 12);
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

  /**
   * 100% REAL MODIFIABLE SANDCASTLE MOLDS!
   * Sculpts crisp, architectural, hand-packed wet-sand structures DIRECTLY into the 361x361 SandField!
   * Every merlon, turret, archway, pyramid step, and turtle scute is real deformable sand!
   */
  public stampMold(
    wx: number,
    wz: number,
    moldId: MoldId,
    rotationY: number
  ): { baseY: number; topY: number } {
    const naturalY = Math.max(0.24, this.getBaseHeightAt(wx, wz));
    const localY = this.getHeightAt(wx, wz);
    // Anchor gracefully to local ground so you can build on dunes/terraces without infinite skyscraper stacking
    const baseY = Math.min(naturalY + 0.55, Math.max(naturalY - 0.18, localY));

    const cosR = Math.cos(-rotationY);
    const sinR = Math.sin(-rotationY);

    let radius = 1.65;
    let peakH = 1.32;
    if (moldId === 'keep') {
      radius = 2.45;
      peakH = 1.92;
    } else if (moldId === 'wall') {
      radius = 2.35;
      peakH = 0.94;
    } else if (moldId === 'pyramid') {
      radius = 2.25;
      peakH = 1.42;
    } else if (moldId === 'turtle') {
      radius = 2.15;
      peakH = 0.72;
    }

    const { minX, maxX, minZ, maxZ } = this.getBrushBounds(wx, wz, radius + 0.35);
    const N = this.gridSize;

    // Helper: GLSL-style smoothstep supporting both ascending (edge0 < edge1) and descending (edge0 > edge1) edges!
    const smooth = (edge0: number, edge1: number, x: number): number => {
      const t = THREE.MathUtils.clamp((x - edge0) / (edge1 - edge0), 0, 1);
      return t * t * (3 - 2 * t);
    };

    // Helper: crisp battered cylinder tower with bold iconic crenellations & deeply recessed courtyard!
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
      const r = Math.hypot(tx, tz);
      const skirtR = botR * 1.26;
      if (r >= skirtR) return { h: 0, det: 0, w: 0 };

      const ang = Math.atan2(tz, tx);
      const fluteOff = flutes > 0 ? Math.sin(ang * flutes) * 0.018 : 0;
      const effR = r + fluteOff;

      // Steep tapered hand-packed damp-sand shaft reaching full height cleanly at topR!
      const shaft = smooth(botR * 1.08, topR * 0.96, effR) * h;
      const skirt = smooth(skirtR, botR * 0.92, r) * (h * 0.1);
      let outH = Math.max(shaft, skirt);
      let det = 0;

      // Wide parapet ring with broad, chunky, flat-topped rounded beach-bucket merlons (ZERO spiky teeth!)
      if (r < topR * 1.05) {
        const rimRing = smooth(topR * 1.05, topR * 0.88, r) * smooth(topR * 0.50, topR * 0.68, r);
        const merlonWave = Math.cos(ang * merlons);
        // Broad flat-topped battlements spanning ~55% of each cycle so tops are chunky damp sand blocks, never spikes!
        const merlonMask = smooth(-0.18, 0.16, merlonWave);
        outH += rimRing * (merlonH * 0.18 + merlonMask * merlonH);
        det += rimRing * (merlonMask * 0.32 - 0.14);

        // Clean sunken courtyard floor inside the battlement parapet
        const innerMask = smooth(topR * 0.58, topR * 0.40, r);
        outH -= innerMask * 0.13;
        det -= innerMask * 0.20;
      }

      const blendW = smooth(skirtR, botR * 0.92, r);
      return { h: outH, det, w: blendW };
    };

    for (let iz = minZ; iz <= maxZ; iz++) {
      const z = this.indexToWorld(iz);
      const dz = z - wz;
      for (let ix = minX; ix <= maxX; ix++) {
        const x = this.indexToWorld(ix);
        const dx = x - wx;
        const lx = dx * cosR - dz * sinR;
        const lz = dx * sinR + dz * cosR;

        // Subtle organic damp-sand hand-molded micro-imperfection
        const crumble =
          Math.sin(x * 11.4 + z * 9.8) * 0.009 +
          Math.cos(x * 19.7 - z * 17.3) * 0.005;

        let shapeH = 0;
        let det = 0;
        let blendWeight = 0;

        if (moldId === 'tower') {
          const t = evalTower(lx, lz, 1.08, 0.90, 1.12, 6, 0.19, 10);
          shapeH = t.h;
          det = t.det;
          blendWeight = t.w;

          // Carved arched doorway indentation on front face (+Z)!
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
          if (boxD < 1.88) {
            const wallH = smooth(1.56, 1.26, boxD) * 1.12;
            const skirt = smooth(1.88, 1.40, boxD) * 0.12;
            let kH = Math.max(wallH, skirt);
            let kDet = 0;

            // Broad curtain wall battlements around keep perimeter!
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

          // 4 tall chunky crenellated corner turrets (4 broad merlons each -> zero spikes!)
          const corners: [number, number][] = [
            [-1.18, -1.18],
            [1.18, -1.18],
            [-1.18, 1.18],
            [1.18, 1.18],
          ];
          for (const [cx, cz] of corners) {
            const ct = evalTower(lx - cx, lz - cz, 0.60, 0.49, 1.42, 4, 0.16, 0);
            if (ct.h > shapeH) {
              shapeH = ct.h;
              det = ct.det;
            }
            blendWeight = Math.max(blendWeight, ct.w);
          }

          // Majestic central citadel tower rising cleanly from the keep roof!
          const center = evalTower(lx, lz, 0.76, 0.63, 1.82, 5, 0.19, 8);
          if (center.h > shapeH) {
            shapeH = center.h;
            det = center.det;
          }
          blendWeight = Math.max(blendWeight, center.w);

          // Grand carved arched front gateway + threshold steps (+Z)!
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
            // 4 clean softly-chamfered concentric stepped wet-sand ziggurat tiers (zero diagonal aliasing!)
            const t1 = smooth(1.74, 1.50, box) * 0.33;
            const t2 = smooth(1.34, 1.12, box) * 0.33;
            const t3 = smooth(0.93, 0.73, box) * 0.33;
            const t4 = smooth(0.52, 0.34, box) * 0.31;
            const skirt = smooth(2.0, 1.62, box) * 0.08;
            shapeH = Math.max(skirt, t1 + t2 + t3 + t4);

            // Bold framed central front temple staircase with crisp stepped treads (+Z)!
            if (lz > 0.18 && lz < 1.78 && Math.abs(lx) < 0.42) {
              const rampU = THREE.MathUtils.clamp((1.76 - lz) / 1.54, 0, 1);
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
          // Unmistakable sculpted damp-sand Sea Turtle with deeply carved hexagonal carapace plates!
          const shellR = Math.hypot(lx / 1.06, lz / 1.24);
          if (shellR < 1.22) {
            const dome = shellR < 1.0 ? Math.sqrt(Math.max(0, 1 - shellR * shellR)) * 0.62 + 0.08 : 0;
            // Rolled outer carapace collar rim
            const collar = smooth(1.16, 0.94, shellR) * smooth(0.76, 0.92, shellR) * 0.14;
            let tH = Math.max(dome, collar);
            let tDet = 0;

            // 7 raised hexagonal carapace scutes with crisp shadow grooves between them!
            if (shellR < 0.92) {
              const scuteCenters: [number, number, number][] = [
                [0, 0.0, 0.36],
                [0, 0.56, 0.30],
                [0, -0.56, 0.30],
                [-0.49, 0.28, 0.27],
                [0.49, 0.28, 0.27],
                [-0.49, -0.32, 0.27],
                [0.49, -0.32, 0.27],
              ];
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

          // Raised sculpted turtle head extending cleanly forward (+Z)
          const headD = Math.hypot(lx / 0.38, (lz - 1.38) / 0.46);
          if (headD < 1.12) {
            const hh = smooth(1.12, 0.25, headD) * 0.46;
            if (hh > shapeH) {
              shapeH = hh;
              det = 0.18;
            }
            blendWeight = Math.max(blendWeight, smooth(1.12, 0.78, headD));
          }

          // 4 prominent sculpted swimming flippers!
          const flippers: [number, number, number, number, number][] = [
            [-1.16, 0.54, 0.68, 0.32, 0.44],
            [1.16, 0.54, 0.68, 0.32, -0.44],
            [-0.92, -0.92, 0.52, 0.27, -0.52],
            [0.92, -0.92, 0.52, 0.27, 0.52],
          ];
          for (const [fx, fz, rx, rz, ang] of flippers) {
            const c = Math.cos(ang);
            const s = Math.sin(ang);
            const plx = (lx - fx) * c - (lz - fz) * s;
            const plz = (lx - fx) * s + (lz - fz) * c;
            const fd = Math.hypot(plx / rx, plz / rz);
            if (fd < 1.15) {
              const fh = smooth(1.15, 0.22, fd) * 0.28;
              if (fh > shapeH) {
                shapeH = fh;
                det = 0.14;
              }
              blendWeight = Math.max(blendWeight, smooth(1.15, 0.78, fd));
            }
          }

          // Cute rear tail (-Z)
          const tailD = Math.hypot(lx / 0.18, (lz + 1.32) / 0.34);
          if (tailD < 1.05) {
            const th = smooth(1.05, 0.2, tailD) * 0.22;
            if (th > shapeH) shapeH = th;
            blendWeight = Math.max(blendWeight, smooth(1.05, 0.72, tailD));
          }
        }

        if (blendWeight > 0.004) {
          const idx = iz * N + ix;
          const targetY = baseY + shapeH + crumble * blendWeight;
          const hardCap = this.baseHeight[idx] + 2.35;
          // Blend cleanly onto beach ground (replacing lower sand cleanly so molds stay crisp!)
          const blendedY = THREE.MathUtils.lerp(this.height[idx], targetY, blendWeight);
          this.height[idx] = Math.min(hardCap, Math.max(blendedY, targetY * blendWeight + this.height[idx] * (1 - blendWeight)));
          // Packed damp castle sand holds crisp ~75° walls until dug, smoothed, or flooded!
          this.compaction[idx] = Math.max(this.compaction[idx], 0.96 * blendWeight);
          const targetWet = moldId === 'turtle' ? 0.42 : 0.62;
          this.wetness[idx] = THREE.MathUtils.lerp(this.wetness[idx], Math.max(this.wetness[idx], targetWet), blendWeight);
          this.detail[idx] = THREE.MathUtils.lerp(this.detail[idx], det, blendWeight * 0.92);
        }
      }
    }

    // Soft 1-pass damp-sand bevel polish removes any single-vertex spiky tips while preserving crisp architecture!
    const tmpH = new Float32Array((maxX - minX + 1) * (maxZ - minZ + 1));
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
    return { baseY, topY: baseY + peakH };
  }

  public update(elapsed: number, dt: number, sunDir: THREE.Vector3, biolum: number): void {
    this.shaderUniforms.uTime.value = elapsed;
    this.shaderUniforms.uSunDir.value.copy(sunDir);
    this.shaderUniforms.uBiolum.value = biolum;

    // Granular angle-of-repose slumping + multi-cell thin-wall & diagonal shark-fin collapse!
    if (this.slumpTimer > 0 && this.slumpMaxX >= this.slumpMinX) {
      this.slumpTimer -= dt;
      const N = this.gridSize;
      const dryMaxDiff = this.cellSize * 0.68;
      const wetMaxDiff = this.cellSize * 1.14;
      const packedMaxDiff = this.cellSize * 3.2;

      const x0 = Math.max(4, this.slumpMinX);
      const x1 = Math.min(N - 5, this.slumpMaxX);
      const z0 = Math.max(4, this.slumpMinZ);
      const z1 = Math.min(N - 5, this.slumpMaxZ);

      for (let iz = z0; iz <= z1; iz++) {
        for (let ix = x0; ix <= x1; ix++) {
          const idx = iz * N + ix;
          const h = this.height[idx];
          const w = this.wetness[idx];
          let c = this.compaction[idx];

          // Real physics: thin 2-to-6-cell vertical blades & diagonal ridges collapse into rounded shoulders!
          const dX2 = Math.min(h - this.height[idx - 2], h - this.height[idx + 2]);
          const dZ2 = Math.min(h - this.height[idx - N * 2], h - this.height[idx + N * 2]);
          const dD1 = Math.min(h - this.height[idx - N * 2 - 2], h - this.height[idx + N * 2 + 2]);
          const dD2 = Math.min(h - this.height[idx - N * 2 + 2], h - this.height[idx + N * 2 - 2]);
          const dX4 = Math.min(h - this.height[idx - 4], h - this.height[idx + 4]);
          const dZ4 = Math.min(h - this.height[idx - N * 4], h - this.height[idx + N * 4]);
          if (dX2 > 0.14 || dZ2 > 0.14 || dD1 > 0.15 || dD2 > 0.15 || dX4 > 0.34 || dZ4 > 0.34) {
            c = Math.min(c, 0.10);
            this.compaction[idx] = c;
          }

          const looseMax = THREE.MathUtils.lerp(dryMaxDiff, wetMaxDiff, w);
          const maxDiff = THREE.MathUtils.lerp(looseMax, packedMaxDiff, c * Math.min(1, w * 1.4));

          const neighbors = [idx - 1, idx + 1, idx - N, idx + N];
          for (let k = 0; k < 4; k++) {
            const nIdx = neighbors[k];
            const diff = h - this.height[nIdx];
            if (diff > maxDiff) {
              const transfer = (diff - maxDiff) * 0.30;
              this.height[idx] -= transfer;
              this.height[nIdx] += transfer;
            }
          }
        }
      }
      this.waterSim.syncBedFromSand(
        this.height,
        N,
        this.slumpMinX - 1,
        this.slumpMaxX + 1,
        this.slumpMinZ - 1,
        this.slumpMaxZ + 1
      );
      this.markDirty(this.slumpMinX - 1, this.slumpMaxX + 1, this.slumpMinZ - 1, this.slumpMaxZ + 1);
      if (this.slumpTimer <= 0) {
        this.slumpMaxX = -1;
      }
    }

    // Gentle sunlit evaporation on dry-exposed upper beach sand
    const N = this.gridSize;
    const stride = 12;
    const phase = Math.floor(elapsed * 60) % stride;
    let evapChanged = false;
    let evMinZ = N;
    let evMaxZ = 0;
    for (let iz = phase; iz < N; iz += stride) {
      for (let ix = 0; ix < N; ix++) {
        const idx = iz * N + ix;
        if (this.wetness[idx] > 0.004) {
          const fz = Math.min(this.waterSim.gridSize - 1, iz >> 1);
          const fx = Math.min(this.waterSim.gridSize - 1, ix >> 1);
          const waterD = this.waterSim.depth[fz * this.waterSim.gridSize + fx];
          if (waterD < 0.002 && this.height[idx] > this.seaLevel + 0.16) {
            // Packed castles dry slowly so they stay crisp & warm while stray wet splashes dry gently
            const rate = this.compaction[idx] > 0.6 ? 0.003 : 0.011;
            this.wetness[idx] = Math.max(0, this.wetness[idx] - dt * rate * stride);
            evapChanged = true;
            if (iz < evMinZ) evMinZ = iz;
            if (iz > evMaxZ) evMaxZ = iz;
          }
        }
      }
    }
    if (evapChanged && evMinZ <= evMaxZ) {
      this.markDirty(0, N - 1, evMinZ, evMaxZ);
    }

    if (this.isDirty) {
      this.syncGeometry(false);
    }
  }

  public syncGeometry(fullNormals: boolean): void {
    const N = this.gridSize;
    const posAttr = this.geometry.attributes.position as THREE.BufferAttribute;
    const normAttr = this.geometry.attributes.normal as THREE.BufferAttribute;
    const posArr = posAttr.array as Float32Array;
    const normArr = normAttr.array as Float32Array;

    const x0 = fullNormals ? 0 : Math.max(0, this.dirtyMinX - 2);
    const x1 = fullNormals ? N - 1 : Math.min(N - 1, this.dirtyMaxX + 2);
    const z0 = fullNormals ? 0 : Math.max(0, this.dirtyMinZ - 2);
    const z1 = fullNormals ? N - 1 : Math.min(N - 1, this.dirtyMaxZ + 2);

    const inv2Cell = 1.0 / (2.0 * this.cellSize);
    const toHalf = THREE.DataUtils.toHalfFloat;
    const tHalf = this.terrainHalfData;

    for (let iz = z0; iz <= z1; iz++) {
      const zm = Math.max(0, iz - 1);
      const zp = Math.min(N - 1, iz + 1);
      const zm3 = Math.max(0, iz - 3);
      const zp3 = Math.min(N - 1, iz + 3);
      for (let ix = x0; ix <= x1; ix++) {
        const xm = Math.max(0, ix - 1);
        const xp = Math.min(N - 1, ix + 1);
        const xm3 = Math.max(0, ix - 3);
        const xp3 = Math.min(N - 1, ix + 3);

        const idx = iz * N + ix;
        const h = this.height[idx];
        posArr[idx * 3 + 1] = h;

        const dhdx = (this.height[iz * N + xp] - this.height[iz * N + xm]) * inv2Cell;
        const dhdz = (this.height[zp * N + ix] - this.height[zm * N + ix]) * inv2Cell;
        const invLen = 1.0 / Math.sqrt(dhdx * dhdx + 1.0 + dhdz * dhdz);
        const idx3 = idx * 3;
        normArr[idx3] = -dhdx * invLen;
        normArr[idx3 + 1] = invLen;
        normArr[idx3 + 2] = -dhdz * invLen;

        // Multi-scale Laplacian Cavity Ambient Occlusion (moats, arches, battlements, turtle scutes!)
        const avgNear =
          (this.height[iz * N + xm] +
            this.height[iz * N + xp] +
            this.height[zm * N + ix] +
            this.height[zp * N + ix]) *
          0.25;
        const avgFar =
          (this.height[iz * N + xm3] +
            this.height[iz * N + xp3] +
            this.height[zm3 * N + ix] +
            this.height[zp3 * N + ix]) *
          0.25;
        const cavity = Math.max(0, avgNear - h) * 5.2 + Math.max(0, avgFar - h) * 2.4;
        const ao = THREE.MathUtils.clamp(1.0 - cavity, 0.34, 1.0);

        const p = idx * 4;
        tHalf[p] = toHalf(h);
        tHalf[p + 1] = toHalf(THREE.MathUtils.clamp(this.wetness[idx], 0, 1));
        tHalf[p + 2] = toHalf(THREE.MathUtils.clamp(this.detail[idx], -1, 1));
        tHalf[p + 3] = toHalf(ao);
      }
    }

    posAttr.needsUpdate = true;
    normAttr.needsUpdate = true;
    this.terrainTexture.needsUpdate = true;
    this.geometry.computeBoundingSphere();
    this.isDirty = false;
  }
}
