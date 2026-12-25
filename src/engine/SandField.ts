import * as THREE from 'three';
import type { LoadedTextures } from './TextureLoader';
import type { MoldId } from '../types';

export interface SandSnapshot {
  height: Float32Array;
  wetness: Float32Array;
  detail: Float32Array;
  poolWater: Float32Array;
}

/**
 * AAA Photorealistic Deformable Granular Sand Terrain (300x300 = 90k vertices):
 * - World-space TRIPLANAR PBR texture sampling (ZERO stretched vertical cliffs!)
 * - Crisp macro-quartz sand grain detail + damp wet-sand internal-reflection darkening
 * - Live Laplacian Cavity Ambient Occlusion baked directly into the GPU state map
 * - Granular angle-of-repose slumping (dry dunes slump softly; wet sand holds crisp walls)
 * - Continuous, height-capped organic sandcastle molds sculpted seamlessly into the sand!
 */
export class SandField {
  public readonly gridSize = 240;
  public readonly worldSize = 24.0;
  public readonly halfSize = 12.0;
  public readonly cellSize: number;

  public readonly height: Float32Array;
  public readonly wetness: Float32Array;
  public readonly detail: Float32Array;
  public readonly poolWater: Float32Array;
  public readonly baseHeight: Float32Array;

  public readonly mesh: THREE.Mesh;
  public readonly geometry: THREE.BufferGeometry;
  public readonly stateTexture: THREE.DataTexture;
  private readonly stateData: Uint8Array;

  private readonly shaderUniforms = {
    uSandStateTex: { value: null as THREE.DataTexture | null },
    uSandWetAlbedo: { value: null as THREE.Texture | null },
    uSandWetNormal: { value: null as THREE.Texture | null },
    uTime: { value: 0 },
    uSunDir: { value: new THREE.Vector3(0.4, 0.7, -0.5) },
    uWaterLevel: { value: 0.02 },
    uSwashZ: { value: 6.4 },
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

  public seaLevel = 0.02;

  constructor(textures: LoadedTextures) {
    const N = this.gridSize;
    this.cellSize = this.worldSize / (N - 1);

    const count = N * N;
    this.height = new Float32Array(count);
    this.wetness = new Float32Array(count);
    this.detail = new Float32Array(count);
    this.poolWater = new Float32Array(count);
    this.baseHeight = new Float32Array(count);
    this.stateData = new Uint8Array(count * 4);

    this.stateTexture = new THREE.DataTexture(
      this.stateData,
      N,
      N,
      THREE.RGBAFormat,
      THREE.UnsignedByteType
    );
    this.stateTexture.minFilter = THREE.LinearFilter;
    this.stateTexture.magFilter = THREE.LinearFilter;
    this.stateTexture.wrapS = THREE.ClampToEdgeWrapping;
    this.stateTexture.wrapT = THREE.ClampToEdgeWrapping;
    this.stateTexture.flipY = false;

    this.shaderUniforms.uSandStateTex.value = this.stateTexture;
    this.shaderUniforms.uSandWetAlbedo.value = textures.sandWet.albedo;
    this.shaderUniforms.uSandWetNormal.value = textures.sandWet.normal;

    this.geometry = new THREE.PlaneGeometry(this.worldSize, this.worldSize, N - 1, N - 1);
    this.geometry.rotateX(-Math.PI / 2);

    this.resetBeach(false);

    const mat = new THREE.MeshStandardMaterial({
      map: textures.sandDry.albedo,
      normalMap: textures.sandDry.normal,
      normalScale: new THREE.Vector2(1.5, 1.5),
      roughnessMap: textures.sandDry.roughness,
      roughness: 0.93,
      metalness: 0.0,
      envMapIntensity: 0.65,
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
          vFieldUv = (sandWP.xz + 12.0) / 24.0;
          `
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          uniform sampler2D uSandStateTex;
          uniform sampler2D uSandWetAlbedo;
          uniform sampler2D uSandWetNormal;
          uniform float uTime;
          uniform vec3 uSunDir;
          uniform float uWaterLevel;
          uniform float uSwashZ;
          uniform float uBiolum;
          varying vec3 vSandWorldPos;
          varying vec3 vSandWorldNorm;
          varying vec2 vFieldUv;

          // Adaptive TRIPLANAR sampling: 1 fast tap on flat beach, full 3-axis triplanar on castle walls & trenches!
          vec3 triplanarAlbedo(sampler2D tex, vec3 wp, vec3 wn, float scale) {
            if (wn.y > 0.94) {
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
            if (wn.y > 0.94) {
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

          float causticsPattern(vec2 p, float t) {
            vec2 i = floor(p);
            vec2 f = fract(p);
            float minDist = 1.0;
            for (int y = -1; y <= 1; y++) {
              for (int x = -1; x <= 1; x++) {
                vec2 neighbor = vec2(float(x), float(y));
                vec2 rnd = vec2(
                  hashSparkle(i + neighbor),
                  hashSparkle(i + neighbor + vec2(17.3, 41.9))
                );
                vec2 pt = neighbor + 0.5 + 0.42 * sin(t * 1.35 + 6.2831 * rnd) - f;
                minDist = min(minDist, length(pt));
              }
            }
            return pow(clamp(minDist, 0.0, 1.0), 2.5);
          }
          `
        )
        .replace(
          '#include <map_fragment>',
          /* glsl */ `
          vec4 sandState = texture2D(uSandStateTex, clamp(vFieldUv, 0.001, 0.999));
          float wetness = clamp(sandState.r, 0.0, 1.0);
          float detailCh = (sandState.g - 0.5) * 2.0; // -1..+1
          float subDepth = sandState.b;
          float cavityAO = clamp(sandState.a, 0.35, 1.0);

          vec3 wn = normalize(vSandWorldNorm);

          // Razor-sharp close-up quartz grain scale + subtle natural wind-tone variation
          vec3 dryGrain = triplanarAlbedo(map, vSandWorldPos, wn, 0.88);
          vec3 wetGrain = triplanarAlbedo(uSandWetAlbedo, vSandWorldPos, wn, 0.82);

          // Macro natural beach color undulation so large flat expanses look organic, never tiled
          float macroVar = sin(vSandWorldPos.x * 0.42 + cos(vSandWorldPos.z * 0.38)) * 0.045
                         + cos(vSandWorldPos.x * 0.95 - vSandWorldPos.z * 0.85) * 0.025;

          // Organic scalloped shoreline wetness edge (eliminates any grid stair-stepping!)
          float wetEdgeNoise = (sin(vSandWorldPos.x * 1.45 + vSandWorldPos.z * 2.2) * 0.45
                              + cos(vSandWorldPos.x * 3.7 - vSandWorldPos.z * 3.1) * 0.35
                              + sin(vSandWorldPos.x * 7.2 + vSandWorldPos.z * 5.9) * 0.20) * 0.14;
          float wetMix = smoothstep(0.08, 0.88, clamp(wetness + wetEdgeNoise, 0.0, 1.0));

          // Rich tactile quartz grain contrast
          vec3 dryRich = pow(max(dryGrain, vec3(0.001)), vec3(1.16));
          vec3 wetRich = pow(max(wetGrain, vec3(0.001)), vec3(1.10));

          // Authentic warm sunlit quartz sand vs damp golden-amber packed castle/shore sand
          vec3 warmDry = dryRich * (vec3(0.98, 0.86, 0.68) + macroVar);
          vec3 richWet = wetRich * (vec3(0.78, 0.67, 0.52) + macroVar * 0.6);

          vec3 baseSand = mix(warmDry, richWet, wetMix);

          // Steep carved wet-sand castle walls show realistic compacted grain strata!
          float steepness = clamp(1.0 - wn.y, 0.0, 1.0);
          float strata = sin(vSandWorldPos.y * 42.0 + sin(vSandWorldPos.x * 4.2 + vSandWorldPos.z * 3.8) * 1.4) * 0.5 + 0.5;
          baseSand *= mix(1.0, 0.91 + 0.14 * strata, smoothstep(0.22, 0.72, steepness));

          // Rake grooves, sculpted doorways & real Laplacian cavity AO!
          baseSand *= (1.0 + detailCh * 0.18);
          baseSand *= mix(0.62, 1.02, cavityAO);

          // Warm golden dune crest lightness
          float duneFactor = smoothstep(0.85, 1.45, vSandWorldPos.y);
          baseSand = mix(baseSand, baseSand * vec3(1.04, 1.01, 0.96), duneFactor * 0.35);

          // Submerged sand absorbs warm red wavelengths & receives dancing sunlight caustics!
          if (subDepth > 0.004) {
            float d = clamp(subDepth * 2.2, 0.0, 1.0);
            vec3 aquaTint = mix(vec3(0.94, 0.96, 0.94), vec3(0.30, 0.60, 0.66), d);
            baseSand *= aquaTint;
            float caust = causticsPattern(vSandWorldPos.xz * 1.85 + vec2(uTime * 0.12, -uTime * 0.09), uTime);
            float sunUp = smoothstep(0.02, 0.25, uSunDir.y);
            baseSand += vec3(0.62, 0.86, 0.88) * caust * (1.0 - d * 0.4) * 0.52 * sunUp * smoothstep(0.004, 0.08, subDepth);
          }

          diffuseColor.rgb = baseSand;
          `
        )
        .replace(
          '#include <roughnessmap_fragment>',
          /* glsl */ `
          float roughnessFactor = roughness;
          vec4 texelRoughness = texture2D(roughnessMap, vSandWorldPos.xz * 0.88);
          roughnessFactor *= texelRoughness.g;
          float wState = texture2D(uSandStateTex, clamp(vFieldUv, 0.001, 0.999)).r;
          // Damp sculpted castle sand (wState ~0.5-0.75) stays authentically matte-granular (0.62),
          // while water-saturated shoreline swash sand (wState > 0.82) gets glassy sky-mirror sheen!
          float dampRough = mix(clamp(roughnessFactor, 0.82, 0.96), 0.62, smoothstep(0.12, 0.72, wState));
          roughnessFactor = mix(dampRough, 0.17, smoothstep(0.80, 0.98, wState));
          `
        )
        .replace(
          '#include <normal_fragment_maps>',
          /* glsl */ `
          vec3 nW = normalize(vSandWorldNorm);
          vec3 nDry = triplanarNormal(normalMap, vSandWorldPos, nW, 0.92);
          vec3 nDryMicro = triplanarNormal(normalMap, vSandWorldPos, nW, 2.35);
          vec3 nWet = triplanarNormal(uSandWetNormal, vSandWorldPos, nW, 0.88);
          float wN = texture2D(uSandStateTex, clamp(vFieldUv, 0.001, 0.999)).r;
          vec3 mapN = mix(normalize(nDry * 0.65 + nDryMicro * 0.35), nWet, smoothstep(0.12, 0.86, wN));
          float nScale = mix(1.65, 0.55, smoothstep(0.16, 0.92, wN));
          mapN.xy *= nScale;
          vec3 refAxis = abs(nW.z) < 0.92 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
          vec3 tW = normalize(cross(nW, refAxis));
          vec3 bW = normalize(cross(nW, tW));
          vec3 pertW = normalize(tW * mapN.x + bW * mapN.y + nW * max(0.12, mapN.z));
          normal = normalize((viewMatrix * vec4(pertW, 0.0)).xyz);
          `
        )
        .replace(
          '#include <dithering_fragment>',
          /* glsl */ `
          // Delicate 3D-hashed quartz crystal micro-glints on sunlit dry grains (never streaks on walls!)
          vec3 viewDirW = normalize(cameraPosition - vSandWorldPos);
          vec3 halfVec = normalize(normalize(uSunDir) + viewDirW);
          vec4 stEnd = texture2D(uSandStateTex, clamp(vFieldUv, 0.001, 0.999));
          float dryMask = 1.0 - smoothstep(0.12, 0.58, stEnd.r);
          vec2 grainCell = floor(vSandWorldPos.xz * 72.0 + vSandWorldPos.y * 47.0);
          float gRnd1 = hashSparkle(grainCell);
          float gRnd2 = hashSparkle(grainCell + vec2(59.2, 13.7));
          vec3 microNorm = normalize(vSandWorldNorm + vec3((gRnd1 - 0.5) * 1.15, 0.0, (gRnd2 - 0.5) * 1.15));
          float glint = pow(max(dot(microNorm, halfVec), 0.0), 320.0) * step(0.82, gRnd1);
          float sunVis = smoothstep(0.05, 0.25, uSunDir.y) * max(dot(vSandWorldNorm, normalize(uSunDir)), 0.0);
          gl_FragColor.rgb += vec3(1.0, 0.95, 0.80) * glint * dryMask * sunVis * 0.48;

          // Subtle bioluminescent wet-shoreline sparkle strictly near the ocean tide & moat waterline!
          if (uBiolum > 0.02) {
            float nearWaterY = 1.0 - smoothstep(0.28, 0.62, vSandWorldPos.y);
            float shoreBand = smoothstep(0.45, 0.95, stEnd.r) * nearWaterY * (1.0 - smoothstep(0.14, 0.55, stEnd.b));
            float bioPulse = 0.55 + 0.45 * sin(uTime * 2.4 + vSandWorldPos.x * 1.3 + vSandWorldPos.z * 2.1);
            float bioGrain = smoothstep(0.84, 0.995, gRnd1);
            gl_FragColor.rgb += vec3(0.08, 0.78, 1.0) * shoreBand * (0.12 + 0.58 * bioGrain) * bioPulse * uBiolum;
          }

          #include <dithering_fragment>
          `
        );
    };

    this.mesh = new THREE.Mesh(this.geometry, mat);
    this.mesh.receiveShadow = true;
    this.mesh.castShadow = true;
    this.mesh.name = 'sand-terrain';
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

        const coveCurve = 0.0155 * wx * wx;
        const zRel = wz + coveCurve;

        let h: number;
        if (zRel < -5.2) {
          const d = (-5.2 - zRel) / 6.8;
          h = 0.72 + d * d * 0.92 + Math.sin(wx * 0.45) * 0.09 * d + Math.cos(wx * 0.95 + wz * 0.6) * 0.04;
        } else if (zRel < 3.4) {
          const t = (zRel + 5.2) / 8.6;
          h = 0.72 - t * 0.28 + Math.sin(wx * 0.55 + wz * 0.4) * 0.02;
        } else {
          const t = (zRel - 3.4) / 8.6;
          h = 0.44 - t * 1.62 + Math.sin(wx * 0.65) * 0.025;
        }

        const edgeX = Math.max(0, Math.abs(wx) - 8.6) / 3.4;
        h += edgeX * edgeX * 0.64;

        // Delicate natural beach wind-ripples on upper dry sand
        const dryFactor = Math.max(0, Math.min(1, (h - 0.34) * 2.2));
        const windRipple =
          (Math.sin(wx * 1.9 + wz * 4.8 + Math.sin(wx * 0.8) * 1.2) * 0.0085 +
            Math.cos(wx * 3.1 - wz * 2.4) * 0.004) *
          dryFactor;
        h += windRipple;

        this.height[idx] = h;
        this.baseHeight[idx] = h;
        this.detail[idx] = windRipple * 18;
        this.poolWater[idx] = -10;
        this.wetness[idx] = THREE.MathUtils.clamp(1.0 - (h - 0.02) / 0.58, 0, 1);
      }
    }

    this.markDirty(0, N - 1, 0, N - 1);
    this.syncGeometry(true);
  }

  public pushUndo(): void {
    this.undoStack.push({
      height: new Float32Array(this.height),
      wetness: new Float32Array(this.wetness),
      detail: new Float32Array(this.detail),
      poolWater: new Float32Array(this.poolWater),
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
    this.detail.set(snap.detail);
    this.poolWater.set(snap.poolWater);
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
    const h00 = this.height[i00];
    const h10 = this.height[i00 + 1];
    const h01 = this.height[i00 + N];
    const h11 = this.height[i00 + N + 1];
    const h0 = h00 + (h10 - h00) * tx;
    const h1 = h01 + (h11 - h01) * tx;
    return h0 + (h1 - h0) * tz;
  }

  public getBaseHeightAt(wx: number, wz: number): number {
    const N = this.gridSize;
    const ix = THREE.MathUtils.clamp(Math.round(this.worldToIndexFloat(wx)), 0, N - 1);
    const iz = THREE.MathUtils.clamp(Math.round(this.worldToIndexFloat(wz)), 0, N - 1);
    return this.baseHeight[iz * N + ix];
  }

  public getWaterSurfaceAt(wx: number, wz: number): number {
    const N = this.gridSize;
    const ix = THREE.MathUtils.clamp(Math.round(this.worldToIndexFloat(wx)), 0, N - 1);
    const iz = THREE.MathUtils.clamp(Math.round(this.worldToIndexFloat(wz)), 0, N - 1);
    const idx = iz * N + ix;
    return Math.max(this.seaLevel, this.poolWater[idx]);
  }

  public isUnderwaterAt(wx: number, wz: number): boolean {
    return this.getWaterSurfaceAt(wx, wz) > this.getHeightAt(wx, wz) + 0.03;
  }

  private markDirty(minX: number, maxX: number, minZ: number, maxZ: number): void {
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
    const pad = 5;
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
    this.slumpTimer = 0.85;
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

        const falloff = Math.pow(1 - dist * dist, 1.65);
        const idx = iz * N + ix;
        const micro = 0.92 + 0.16 * Math.sin(x * 7.3 + z * 6.1);
        const cap = this.baseHeight[idx] + 2.35;
        this.height[idx] = Math.min(cap, this.height[idx] + strength * falloff * micro * dt);
        this.wetness[idx] = Math.max(0, this.wetness[idx] - falloff * dt * 0.55);
        this.detail[idx] = THREE.MathUtils.lerp(this.detail[idx], 0.1, falloff * 0.2);
      }
    }

    this.markDirty(minX, maxX, minZ, maxZ);
    this.markSlumpRegion(minX, maxX, minZ, maxZ);
  }

  public digSand(wx: number, wz: number, radius: number, strength: number, dt: number): void {
    const outerRadius = radius * 1.48;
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
          const falloff = Math.pow(1 - u * u, 1.5);
          this.height[idx] = Math.max(-0.95, this.height[idx] - strength * falloff * dt);
          if (this.height[idx] < 0.35) {
            this.wetness[idx] = Math.min(1, this.wetness[idx] + falloff * dt * 0.9);
          }
          this.detail[idx] = THREE.MathUtils.lerp(this.detail[idx], -0.42, falloff * 0.35);
        } else {
          const rimU = (d - radius) / (outerRadius - radius);
          const rim = Math.sin(rimU * Math.PI) * 0.2;
          const cap = this.baseHeight[idx] + 2.35;
          this.height[idx] = Math.min(cap, this.height[idx] + strength * rim * dt);
        }
      }
    }

    this.markDirty(minX, maxX, minZ, maxZ);
    this.markSlumpRegion(minX, maxX, minZ, maxZ);
  }

  public pourWater(wx: number, wz: number, radius: number, dt: number): void {
    const { minX, maxX, minZ, maxZ } = this.getBrushBounds(wx, wz, radius);
    const N = this.gridSize;
    const invR = 1 / radius;
    const centerH = this.getHeightAt(wx, wz);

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
        this.wetness[idx] = Math.min(1.0, this.wetness[idx] + falloff * dt * 2.9);

        const localH = this.height[idx];
        if (localH < 0.42) {
          const targetPool = Math.min(0.35, Math.max(this.seaLevel + 0.04, centerH + 0.26));
          const currentPool = Math.max(localH - 0.01, this.poolWater[idx]);
          this.poolWater[idx] = Math.min(targetPool, currentPool + falloff * dt * 0.38);
        }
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
    const teethFreq = (Math.PI * 2 * 4.5) / (radius * 2);

    for (let iz = minZ; iz <= maxZ; iz++) {
      const z = this.indexToWorld(iz);
      const dz = z - wz;
      for (let ix = minX; ix <= maxX; ix++) {
        const x = this.indexToWorld(ix);
        const dx = x - wx;
        const dist = Math.hypot(dx, dz) * invR;
        if (dist >= 1) continue;

        const falloff = Math.pow(1 - dist * dist, 1.2);
        const lateral = dx * perpX + dz * perpZ;
        const wave = Math.cos(lateral * teethFreq);
        const idx = iz * N + ix;

        const avg =
          (this.height[idx - 1] + this.height[idx + 1] + this.height[idx - N] + this.height[idx + N]) *
          0.25;
        const target = THREE.MathUtils.lerp(this.height[idx], avg, 0.22) + wave * 0.068 * falloff;
        this.height[idx] = THREE.MathUtils.lerp(this.height[idx], target, Math.min(1, dt * 14));
        this.detail[idx] = THREE.MathUtils.lerp(this.detail[idx], wave * 0.72, falloff * Math.min(1, dt * 16));
      }
    }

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
        const falloff = (1 - dist * dist) * Math.min(1, dt * 11);
        const idx = iz * N + ix;
        this.height[idx] = THREE.MathUtils.lerp(
          this.height[idx],
          copy[(iz - minZ) * w + (ix - minX)],
          falloff
        );
        this.detail[idx] *= 1 - falloff * 0.65;
      }
    }

    this.markDirty(minX, maxX, minZ, maxZ);
  }

  /**
   * Sculpts realistic, hand-packed, height-capped organic wet-sand castles directly
   * into the continuous 300x300 triplanar sand heightfield!
   * Zero floating Lego blocks, zero stretched cliffs, zero infinite vertical stacking!
   */
  public stampMold(
    wx: number,
    wz: number,
    moldId: MoldId,
    rotationY: number
  ): { baseY: number; topY: number } {
    // Anchor cleanly to natural beach ground level (+ modest terrace allowance) so rapid taps NEVER stack skyscrapers!
    const naturalY = Math.max(0.28, this.getBaseHeightAt(wx, wz));
    const localY = this.getHeightAt(wx, wz);
    const baseY = Math.min(naturalY + 0.35, Math.max(naturalY - 0.15, localY));

    const cosR = Math.cos(-rotationY);
    const sinR = Math.sin(-rotationY);

    let radius = 1.65;
    let peakH = 1.15;
    if (moldId === 'keep') {
      radius = 2.35;
      peakH = 1.48;
    } else if (moldId === 'wall') {
      radius = 2.35;
      peakH = 0.85;
    } else if (moldId === 'pyramid') {
      radius = 2.25;
      peakH = 1.38;
    } else if (moldId === 'turtle') {
      radius = 2.05;
      peakH = 0.68;
    }

    const { minX, maxX, minZ, maxZ } = this.getBrushBounds(wx, wz, radius + 0.45);
    const N = this.gridSize;

    for (let iz = minZ; iz <= maxZ; iz++) {
      const z = this.indexToWorld(iz);
      const dz = z - wz;
      for (let ix = minX; ix <= maxX; ix++) {
        const x = this.indexToWorld(ix);
        const dx = x - wx;
        const lx = dx * cosR - dz * sinR;
        const lz = dx * sinR + dz * cosR;

        // Subtle organic damp-sand crumble & hand-packed imperfection (never sterile CAD geometry!)
        const crumble =
          Math.sin(x * 8.7 + z * 7.1) * 0.018 +
          Math.cos(x * 15.3 - z * 13.9) * 0.01;

        let shapeH = 0;
        let det = 0;
        let blendWeight = 0;

        if (moldId === 'tower') {
          const r = Math.hypot(lx, lz);
          if (r < 1.62) {
            const talus = THREE.MathUtils.smoothstep(1.62, 1.02, r) * 0.22;
            const body = THREE.MathUtils.smoothstep(1.16, 0.88, r) * 1.02;
            const ang = Math.atan2(lz, lx);
            // Crisp organically beveled battlements around the turret crown!
            const crenel = THREE.MathUtils.smoothstep(-0.08, 0.14, Math.sin(ang * 8));
            const rimMask = THREE.MathUtils.smoothstep(0.54, 0.64, r) * THREE.MathUtils.smoothstep(1.0, 0.86, r);
            const cup = THREE.MathUtils.smoothstep(0.64, 0.44, r) * -0.14;
            const doorMask =
              THREE.MathUtils.smoothstep(0.32, 0.16, Math.abs(lx)) *
              THREE.MathUtils.smoothstep(0.55, 0.85, lz) *
              THREE.MathUtils.smoothstep(1.28, 0.92, lz);

            shapeH = Math.max(0, talus + body + rimMask * crenel * 0.28 + cup - doorMask * 0.42 + crumble);
            det = rimMask * crenel * 0.42 - doorMask * 0.85;
            blendWeight = THREE.MathUtils.smoothstep(1.62, 1.15, r);
          }
        } else if (moldId === 'keep') {
          const ax = Math.abs(lx);
          const az = Math.abs(lz);
          const box = Math.max(ax, az);
          if (box < 2.28) {
            const talus = THREE.MathUtils.smoothstep(2.28, 1.58, box) * 0.22;
            const keepWall = THREE.MathUtils.smoothstep(1.62, 1.28, box) * 0.96;
            const courtyard = THREE.MathUtils.smoothstep(1.12, 0.82, box) * -0.14;

            // 4 crisp taller crenellated corner turrets!
            const cx = ax - 1.26;
            const cz = az - 1.26;
            const cornerR = Math.hypot(cx, cz);
            const cornerTurret = THREE.MathUtils.smoothstep(0.62, 0.36, cornerR) * 0.64;
            const cAng = Math.atan2(cz, cx);
            const cMerlon =
              THREE.MathUtils.smoothstep(0.22, 0.32, cornerR) *
              THREE.MathUtils.smoothstep(0.54, 0.4, cornerR) *
              THREE.MathUtils.smoothstep(-0.08, 0.16, Math.sin(cAng * 6)) *
              0.22;

            // Central grand raised citadel tower with battlements
            const centerR = Math.hypot(lx, lz);
            const centralSpire = THREE.MathUtils.smoothstep(0.82, 0.52, centerR) * 0.68;
            const centerMerlon =
              THREE.MathUtils.smoothstep(0.34, 0.44, centerR) *
              THREE.MathUtils.smoothstep(0.68, 0.54, centerR) *
              THREE.MathUtils.smoothstep(-0.08, 0.16, Math.sin(Math.atan2(lz, lx) * 8)) *
              0.24;

            // Deep arched gateway on +Z
            const gateMask =
              THREE.MathUtils.smoothstep(0.42, 0.2, ax) *
              THREE.MathUtils.smoothstep(0.92, 1.26, lz) *
              THREE.MathUtils.smoothstep(1.85, 1.4, lz);

            shapeH = Math.max(
              0,
              talus + keepWall + courtyard + cornerTurret + cMerlon + centralSpire + centerMerlon - gateMask * 0.55 + crumble
            );
            det = 0.26 - gateMask * 0.9;
            blendWeight = THREE.MathUtils.smoothstep(2.28, 1.65, box);
          }
        } else if (moldId === 'wall') {
          const ax = Math.abs(lx);
          const az = Math.abs(lz);
          if (ax < 2.3 && az < 1.1) {
            const talus = THREE.MathUtils.smoothstep(2.3, 1.7, ax) * THREE.MathUtils.smoothstep(1.1, 0.52, az) * 0.2;
            const rampart = THREE.MathUtils.smoothstep(1.95, 1.55, ax) * THREE.MathUtils.smoothstep(0.75, 0.38, az) * 0.72;
            const crenelMask =
              THREE.MathUtils.smoothstep(1.75, 1.5, ax) *
              THREE.MathUtils.smoothstep(0.16, 0.26, az) *
              THREE.MathUtils.smoothstep(0.56, 0.42, az);
            const merlon = THREE.MathUtils.smoothstep(-0.1, 0.25, Math.sin(lx * 7.8)) * 0.16;
            shapeH = Math.max(0, talus + rampart + crenelMask * merlon + crumble);
            det = crenelMask * 0.3;
            blendWeight = THREE.MathUtils.smoothstep(2.3, 1.75, ax) * THREE.MathUtils.smoothstep(1.1, 0.65, az);
          }
        } else if (moldId === 'pyramid') {
          const box = Math.max(Math.abs(lx), Math.abs(lz));
          if (box < 2.2) {
            const raw = Math.max(0, 1 - box / 2.08);
            const steps = 4;
            const stepped =
              (Math.floor(raw * steps) + THREE.MathUtils.smoothstep(0.14, 0.44, (raw * steps) % 1)) / steps;
            // Central front stone stairway ramp on +Z
            const stairMask = THREE.MathUtils.smoothstep(0.42, 0.24, Math.abs(lx)) * THREE.MathUtils.smoothstep(0.0, 0.35, lz);
            const smoothRamp = raw * 1.32;
            shapeH = Math.max(0, THREE.MathUtils.lerp(stepped * 1.38, smoothRamp, stairMask * 0.75) + crumble * 0.8);
            det = 0.22;
            blendWeight = THREE.MathUtils.smoothstep(2.2, 1.75, box);
          }
        } else if (moldId === 'turtle') {
          const shellR = Math.hypot(lx / 1.08, lz / 1.28);
          let h = 0;
          if (shellR < 1.12) {
            const dome = shellR < 1.0 ? Math.sqrt(Math.max(0, 1 - shellR * shellR)) * 0.64 : 0;
            const rim = THREE.MathUtils.smoothstep(1.12, 0.85, shellR) * 0.08;
            // Sculpted hexagonal carapace scutes
            const hex = Math.sin(lx * 7.8) * Math.cos(lz * 7.8) * 0.045 * Math.max(0, 1 - shellR);
            h = Math.max(h, dome + rim + hex);
            det = 0.35;
          }
          const headR = Math.hypot(lx / 0.39, (lz - 1.42) / 0.46);
          if (headR < 1.0) {
            h = Math.max(h, Math.sqrt(1 - headR * headR) * 0.34);
          }
          const fFlipR = Math.hypot((Math.abs(lx) - 1.2) / 0.7, (lz - 0.5) / 0.34);
          if (fFlipR < 1.0) {
            h = Math.max(h, Math.sqrt(1 - fFlipR * fFlipR) * 0.18);
          }
          const bFlipR = Math.hypot((Math.abs(lx) - 0.94) / 0.48, (lz + 0.96) / 0.3);
          if (bFlipR < 1.0) {
            h = Math.max(h, Math.sqrt(1 - bFlipR * bFlipR) * 0.15);
          }
          if (h > 0.005) {
            shapeH = h + crumble * 0.5;
            blendWeight = Math.min(1, h * 5.0);
          }
        }

        if (blendWeight > 0.004) {
          const idx = iz * N + ix;
          const targetY = baseY + shapeH;
          // Smoothly blend toward capped castle shape — prevents vertical stacking glitches while merging seamlessly!
          const merged = Math.max(this.height[idx] * (1 - blendWeight * 0.82) + targetY * (blendWeight * 0.82), targetY);
          const hardCap = this.baseHeight[idx] + 2.05;
          this.height[idx] = Math.min(hardCap, THREE.MathUtils.lerp(this.height[idx], merged, blendWeight));
          // Damp sculpted sand (0.64) — matte packed castle sand, never glossy chocolate!
          this.wetness[idx] = Math.max(this.wetness[idx], 0.64 * Math.min(1, blendWeight * 1.35));
          this.detail[idx] = THREE.MathUtils.lerp(this.detail[idx], det, blendWeight * 0.85);
        }
      }
    }

    this.markDirty(minX, maxX, minZ, maxZ);
    return { baseY, topY: baseY + peakH };
  }

  public applyOceanSwash(swashWaterY: number, isBigWave: boolean, dt: number): void {
    const N = this.gridSize;
    let changed = false;
    let minZ = N;
    let maxZ = 0;

    const startZ = Math.floor(N * 0.42);
    for (let iz = startZ; iz < N; iz++) {
      for (let ix = 0; ix < N; ix++) {
        const idx = iz * N + ix;
        const h = this.height[idx];
        if (h < swashWaterY + 0.1) {
          const prevW = this.wetness[idx];
          const nextW = Math.min(1.0, prevW + dt * 3.6);
          if (nextW - prevW > 0.004) {
            this.wetness[idx] = nextW;
            changed = true;
            if (iz < minZ) minZ = iz;
            if (iz > maxZ) maxZ = iz;
          }
          if (isBigWave && ix > 1 && ix < N - 2 && iz < N - 2) {
            if (h < swashWaterY - 0.04) {
              this.poolWater[idx] = Math.max(this.poolWater[idx], swashWaterY - 0.06);
            }
            const avg =
              (this.height[idx - 1] + this.height[idx + 1] + this.height[idx - N] + this.height[idx + N]) *
              0.25;
            const erodeRate = (1.0 - prevW * 0.65) * dt * 1.1;
            this.height[idx] = THREE.MathUtils.lerp(h, avg, Math.min(0.22, erodeRate));
            changed = true;
            if (iz < minZ) minZ = iz;
            if (iz > maxZ) maxZ = iz;
          }
        }
      }
    }

    if (changed && minZ <= maxZ) {
      this.markDirty(0, N - 1, minZ, maxZ);
    }
  }

  public update(elapsed: number, dt: number, sunDir: THREE.Vector3, swashZ: number, biolum: number): void {
    this.shaderUniforms.uTime.value = elapsed;
    this.shaderUniforms.uSunDir.value.copy(sunDir);
    this.shaderUniforms.uWaterLevel.value = this.seaLevel;
    this.shaderUniforms.uSwashZ.value = swashZ;
    this.shaderUniforms.uBiolum.value = biolum;

    if (this.slumpTimer > 0 && this.slumpMaxX >= this.slumpMinX) {
      this.slumpTimer -= dt;
      const N = this.gridSize;
      const dryMaxDiff = this.cellSize * 0.66;
      const wetMaxDiff = this.cellSize * 2.4;

      for (let iz = this.slumpMinZ; iz <= this.slumpMaxZ; iz++) {
        for (let ix = this.slumpMinX; ix <= this.slumpMaxX; ix++) {
          const idx = iz * N + ix;
          const h = this.height[idx];
          const w = this.wetness[idx];
          const maxDiff = THREE.MathUtils.lerp(dryMaxDiff, wetMaxDiff, w);

          const neighbors = [idx - 1, idx + 1, idx - N, idx + N];
          for (let k = 0; k < 4; k++) {
            const nIdx = neighbors[k];
            const diff = h - this.height[nIdx];
            if (diff > maxDiff) {
              const transfer = (diff - maxDiff) * 0.24;
              this.height[idx] -= transfer;
              this.height[nIdx] += transfer;
            }
          }
        }
      }
      this.markDirty(this.slumpMinX - 1, this.slumpMaxX + 1, this.slumpMinZ - 1, this.slumpMaxZ + 1);
      if (this.slumpTimer <= 0) {
        this.slumpMaxX = -1;
      }
    }

    // Slow sunlit evaporation on upper beach
    const N = this.gridSize;
    const stride = 9;
    const phase = Math.floor(elapsed * 60) % stride;
    let evapChanged = false;
    for (let iz = phase; iz < N; iz += stride) {
      for (let ix = 0; ix < N; ix++) {
        const idx = iz * N + ix;
        const h = this.height[idx];
        const waterY = Math.max(this.seaLevel, this.poolWater[idx]);
        if (h > waterY + 0.12 && this.wetness[idx] > 0.002) {
          this.wetness[idx] = Math.max(0, this.wetness[idx] - dt * 0.018 * stride);
          evapChanged = true;
        }
        if (this.poolWater[idx] > this.seaLevel + 0.02) {
          this.poolWater[idx] -= dt * 0.0035 * stride;
          evapChanged = true;
        }
      }
    }
    if (evapChanged) {
      this.markDirty(0, N - 1, 0, N - 1);
    }

    if (this.isDirty) {
      this.syncGeometry(false);
    }
  }

  private syncGeometry(fullNormals: boolean): void {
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

    for (let iz = z0; iz <= z1; iz++) {
      const zm = Math.max(0, iz - 1);
      const zp = Math.min(N - 1, iz + 1);
      const zm2 = Math.max(0, iz - 2);
      const zp2 = Math.min(N - 1, iz + 2);
      for (let ix = x0; ix <= x1; ix++) {
        const xm = Math.max(0, ix - 1);
        const xp = Math.min(N - 1, ix + 1);
        const xm2 = Math.max(0, ix - 2);
        const xp2 = Math.min(N - 1, ix + 2);

        const idx = iz * N + ix;
        const h = this.height[idx];
        posArr[idx * 3 + 1] = h;

        // Analytical central-difference normals
        const dhdx = (this.height[iz * N + xp] - this.height[iz * N + xm]) * inv2Cell;
        const dhdz = (this.height[zp * N + ix] - this.height[zm * N + ix]) * inv2Cell;
        const invLen = 1.0 / Math.sqrt(dhdx * dhdx + 1.0 + dhdz * dhdz);
        const idx3 = idx * 3;
        normArr[idx3] = -dhdx * invLen;
        normArr[idx3 + 1] = invLen;
        normArr[idx3 + 2] = -dhdz * invLen;

        // Real multi-radius Laplacian Cavity Ambient Occlusion (moats, doorways, turret crevices!)
        const avgNear =
          (this.height[iz * N + xm] +
            this.height[iz * N + xp] +
            this.height[zm * N + ix] +
            this.height[zp * N + ix]) *
          0.25;
        const avgFar =
          (this.height[iz * N + xm2] +
            this.height[iz * N + xp2] +
            this.height[zm2 * N + ix] +
            this.height[zp2 * N + ix]) *
          0.25;
        const cavity = Math.max(0, avgNear - h) * 3.8 + Math.max(0, avgFar - h) * 2.2;
        const ao = THREE.MathUtils.clamp(1.0 - cavity, 0.35, 1.0);

        const waterY = Math.max(this.seaLevel, this.poolWater[idx]);
        const subDepth = Math.max(0, Math.min(1, (waterY - h) / 0.85));

        const p = idx * 4;
        this.stateData[p] = Math.round(THREE.MathUtils.clamp(this.wetness[idx], 0, 1) * 255);
        this.stateData[p + 1] = Math.round(THREE.MathUtils.clamp(this.detail[idx] * 0.5 + 0.5, 0, 1) * 255);
        this.stateData[p + 2] = Math.round(subDepth * 255);
        this.stateData[p + 3] = Math.round(ao * 255);
      }
    }

    posAttr.needsUpdate = true;
    normAttr.needsUpdate = true;
    this.stateTexture.needsUpdate = true;
    this.geometry.computeBoundingSphere();
    this.isDirty = false;
  }
}
