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
 * High-resolution deformable granular sand terrain with:
 * - Real angle-of-repose slumping (dry sand slumps softly, wet sand holds steep castle walls)
 * - Dynamic moisture / wetness & evaporation + wave swash wetting
 * - Local water pooling in dug moats & depressions
 * - Custom PBR GLSL shader with multi-scale anti-tiling Nano Banana textures,
 *   wet specular Fresnel sheen, slope-aware packed sand strata, micro-quartz sun glints,
 *   and underwater sunlight caustics.
 */
export class SandField {
  public readonly gridSize = 224;
  public readonly worldSize = 24.0;
  public readonly halfSize = 12.0;
  public readonly cellSize: number;

  public readonly height: Float32Array;
  public readonly wetness: Float32Array;
  public readonly detail: Float32Array; // -1 (carved groove) .. 0 .. +1 (packed crest)
  public readonly poolWater: Float32Array; // pooled water surface height above sea level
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

  // Dirty bounding box for ultra-fast partial GPU updates
  private dirtyMinX = 0;
  private dirtyMaxX = 0;
  private dirtyMinZ = 0;
  private dirtyMaxZ = 0;
  private isDirty = false;

  // Active slumping region (granular avalanche relaxation)
  private slumpMinX = 0;
  private slumpMaxX = -1;
  private slumpMinZ = 0;
  private slumpMaxZ = -1;
  private slumpTimer = 0;

  // Undo stack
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

    // Build PlaneGeometry rotated flat on XZ plane
    this.geometry = new THREE.PlaneGeometry(this.worldSize, this.worldSize, N - 1, N - 1);
    this.geometry.rotateX(-Math.PI / 2);

    this.resetBeach(false);

    // AAA Photorealistic Sand Material built on MeshStandardMaterial + custom GLSL injection
    const mat = new THREE.MeshStandardMaterial({
      map: textures.sandDry.albedo,
      normalMap: textures.sandDry.normal,
      normalScale: new THREE.Vector2(1.4, 1.4),
      roughnessMap: textures.sandDry.roughness,
      roughness: 0.94,
      metalness: 0.0,
      envMapIntensity: 0.62,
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

          // Anti-tiling dual-scale rotated texture lookup
          vec3 sampleSandTex(sampler2D tex, vec2 worldXZ) {
            vec2 uvA = worldXZ * 0.42;
            vec2 uvB = (mat2(0.80, -0.60, 0.60, 0.80) * worldXZ) * 0.165 + vec2(3.17, 1.91);
            vec2 uvC = worldXZ * 1.15 + vec2(0.41, 0.73);
            vec3 a = texture2D(tex, uvA).rgb;
            vec3 b = texture2D(tex, uvB).rgb;
            vec3 c = texture2D(tex, uvC).rgb;
            return a * 0.48 + b * 0.32 + c * 0.20;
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
            return pow(clamp(minDist, 0.0, 1.0), 2.4);
          }
          `
        )
        .replace(
          '#include <map_fragment>',
          /* glsl */ `
          vec4 sandState = texture2D(uSandStateTex, clamp(vFieldUv, 0.001, 0.999));
          float wetness = clamp(sandState.r, 0.0, 1.0);
          float detailCh = (sandState.g - 0.5) * 2.0; // -1..+1
          float subDepth = sandState.b; // 0..1 depth under water

          vec3 dryCol = sampleSandTex(map, vSandWorldPos.xz);
          vec3 wetCol = sampleSandTex(uSandWetAlbedo, vSandWorldPos.xz);

          // Organic scalloped moisture edge variation
          float wetEdgeNoise = (sin(vSandWorldPos.x * 1.9 + vSandWorldPos.z * 2.7) * 0.5 +
                                cos(vSandWorldPos.x * 4.3 - vSandWorldPos.z * 3.1) * 0.5) * 0.07;
          float wetMix = smoothstep(0.06, 0.86, clamp(wetness + wetEdgeNoise, 0.0, 1.0));

          // Sun-baked warm Mediterranean golden quartz sand (rich contrast, never blown out!)
          vec3 warmDry = dryCol * vec3(0.84, 0.72, 0.54);
          // Physically inspired wet sand internal-reflection darkening
          vec3 richWet = wetCol * vec3(0.68, 0.58, 0.45);

          vec3 baseSand = mix(warmDry, richWet, wetMix);

          // Steep carved walls show subtle horizontal compacted sand strata!
          float steepness = clamp(1.0 - vSandWorldNorm.y, 0.0, 1.0);
          float strata = sin(vSandWorldPos.y * 36.0 + sin(vSandWorldPos.x * 3.5 + vSandWorldPos.z * 3.1) * 1.5) * 0.5 + 0.5;
          baseSand *= mix(1.0, 0.90 + 0.16 * strata, smoothstep(0.18, 0.65, steepness));

          // Rake groove / carved detail micro-AO and ridge highlight
          baseSand *= (1.0 + detailCh * 0.22);

          // Subtle macro beach tone variation (dunes slightly warmer honey-ivory)
          float duneFactor = smoothstep(0.75, 1.4, vSandWorldPos.y);
          baseSand = mix(baseSand, baseSand * vec3(1.05, 1.01, 0.94), duneFactor * 0.4);

          // Submerged sand absorbs warm red light & picks up animated turquoise sunlight caustics
          if (subDepth > 0.005) {
            float d = clamp(subDepth * 2.4, 0.0, 1.0);
            vec3 aquaTint = mix(vec3(0.95, 0.98, 0.96), vec3(0.28, 0.68, 0.76), d);
            baseSand *= aquaTint;
            float caust = causticsPattern(vSandWorldPos.xz * 1.75 + vec2(uTime * 0.12, -uTime * 0.08), uTime);
            float sunUp = smoothstep(0.02, 0.25, uSunDir.y);
            baseSand += vec3(0.55, 0.88, 0.92) * caust * (1.0 - d * 0.45) * 0.55 * sunUp * smoothstep(0.005, 0.08, subDepth);
          }

          diffuseColor.rgb = baseSand;
          `
        )
        .replace(
          '#include <roughnessmap_fragment>',
          /* glsl */ `
          float roughnessFactor = roughness;
          vec4 texelRoughness = texture2D(roughnessMap, vSandWorldPos.xz * 0.45);
          roughnessFactor *= texelRoughness.g;
          // Wet sand becomes smooth, glassy & mirror-reflective!
          float wState = texture2D(uSandStateTex, clamp(vFieldUv, 0.001, 0.999)).r;
          roughnessFactor = mix(clamp(roughnessFactor, 0.76, 0.96), 0.13, smoothstep(0.15, 0.92, wState));
          `
        )
        .replace(
          '#include <normal_fragment_maps>',
          /* glsl */ `
          vec3 nDry = texture2D(normalMap, vSandWorldPos.xz * 0.55).xyz * 2.0 - 1.0;
          vec3 nDry2 = texture2D(normalMap, (mat2(0.8, -0.6, 0.6, 0.8) * vSandWorldPos.xz) * 1.35).xyz * 2.0 - 1.0;
          vec3 nWet = texture2D(uSandWetNormal, vSandWorldPos.xz * 0.52).xyz * 2.0 - 1.0;
          float wN = texture2D(uSandStateTex, clamp(vFieldUv, 0.001, 0.999)).r;
          vec3 mapN = mix(normalize(nDry * 0.65 + nDry2 * 0.35), nWet, smoothstep(0.1, 0.85, wN));
          float nScale = mix(1.55, 0.52, smoothstep(0.15, 0.9, wN));
          mapN.xy *= nScale;
          vec3 nW = normalize(vSandWorldNorm);
          vec3 tW = normalize(cross(nW, vec3(0.0, 0.0, 1.0)));
          vec3 bW = normalize(cross(nW, tW));
          vec3 pertW = normalize(tW * mapN.x + bW * mapN.y + nW * max(0.1, mapN.z));
          normal = normalize((viewMatrix * vec4(pertW, 0.0)).xyz);
          `
        )
        .replace(
          '#include <dithering_fragment>',
          /* glsl */ `
          // Delicate micro-quartz crystal sun glint on sunlit dry sand grains!
          vec3 viewDirW = normalize(cameraPosition - vSandWorldPos);
          vec3 halfVec = normalize(normalize(uSunDir) + viewDirW);
          vec4 stEnd = texture2D(uSandStateTex, clamp(vFieldUv, 0.001, 0.999));
          float dryMask = 1.0 - smoothstep(0.12, 0.60, stEnd.r);
          vec2 grainCell = floor(vSandWorldPos.xz * 56.0);
          float gRnd1 = hashSparkle(grainCell);
          float gRnd2 = hashSparkle(grainCell + vec2(59.2, 13.7));
          vec3 microNorm = normalize(vSandWorldNorm + vec3((gRnd1 - 0.5) * 0.95, 0.0, (gRnd2 - 0.5) * 0.95));
          float glint = pow(max(dot(microNorm, halfVec), 0.0), 260.0) * step(0.72, gRnd1);
          float sunVis = smoothstep(0.05, 0.25, uSunDir.y) * max(dot(vSandWorldNorm, normalize(uSunDir)), 0.0);
          gl_FragColor.rgb += vec3(1.0, 0.95, 0.78) * glint * dryMask * sunVis * 0.55;

          // Magical bioluminescent wet-sand sparkle during twilight!
          if (uBiolum > 0.02) {
            float shoreBand = smoothstep(0.25, 0.95, stEnd.r) * (1.0 - smoothstep(0.15, 0.55, stEnd.b));
            float bioPulse = 0.55 + 0.45 * sin(uTime * 2.4 + vSandWorldPos.x * 1.3 + vSandWorldPos.z * 2.1);
            float bioGrain = smoothstep(0.84, 0.99, gRnd1);
            gl_FragColor.rgb += vec3(0.08, 0.78, 1.0) * shoreBand * (0.14 + 0.55 * bioGrain) * bioPulse * uBiolum;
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

        // Curved crescent Mediterranean cove beach profile
        const coveCurve = 0.0145 * wx * wx;
        const zRel = wz + coveCurve;

        let h: number;
        if (zRel < -5.2) {
          // Gentle sunlit back dune rising softly toward the rocky cove rim
          const d = (-5.2 - zRel) / 6.8;
          h = 0.72 + d * d * 0.95 + Math.sin(wx * 0.45) * 0.09 * d + Math.cos(wx * 0.95 + wz * 0.6) * 0.04;
        } else if (zRel < 3.6) {
          // Broad comfortable golden sandcastle-building plateau!
          const t = (zRel + 5.2) / 8.8;
          h = 0.72 - t * 0.28 + Math.sin(wx * 0.55 + wz * 0.4) * 0.022;
        } else {
          // Smooth wet beach foreshore sloping gently beneath the turquoise ocean
          const t = (zRel - 3.6) / 8.4;
          h = 0.44 - t * 1.55 + Math.sin(wx * 0.65) * 0.025;
        }

        // Gentle raised cove shoulders at far left/right edges
        const edgeX = Math.max(0, Math.abs(wx) - 8.6) / 3.4;
        h += edgeX * edgeX * 0.62;

        // Tiny natural wind ripples on upper dry beach
        const windRipple = Math.sin(wx * 2.1 + wz * 4.5) * 0.005 * Math.max(0, Math.min(1, (h - 0.35) * 2));
        h += windRipple;

        this.height[idx] = h;
        this.baseHeight[idx] = h;
        this.detail[idx] = 0;
        this.poolWater[idx] = -10;
        // Natural coastal moisture band near shoreline
        this.wetness[idx] = THREE.MathUtils.clamp(1.0 - (h - 0.06) / 0.38, 0, 1);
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
    const pad = 4;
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
    const rCells = Math.ceil(radius / this.cellSize) + 1;
    return {
      minX: Math.max(1, Math.floor(cx - rCells)),
      maxX: Math.min(N - 2, Math.ceil(cx + rCells)),
      minZ: Math.max(1, Math.floor(cz - rCells)),
      maxZ: Math.min(N - 2, Math.ceil(cz + rCells)),
    };
  }

  /** Pour cascading golden sand mounds */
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
        this.height[idx] = Math.min(4.2, this.height[idx] + strength * falloff * micro * dt);
        // Freshly poured sand is softly dry/fluffy on top
        this.wetness[idx] = Math.max(0, this.wetness[idx] - falloff * dt * 0.55);
        this.detail[idx] = THREE.MathUtils.lerp(this.detail[idx], 0.12, falloff * 0.25);
      }
    }

    this.markDirty(minX, maxX, minZ, maxZ);
    this.markSlumpRegion(minX, maxX, minZ, maxZ);
  }

  /** Dig trenches, moats, and treasure holes with subtle realistic displaced sand rim */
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
          this.height[idx] = Math.max(-1.1, this.height[idx] - strength * falloff * dt);
          // Digging exposes damp cooler sand deeper down!
          if (this.height[idx] < 0.35) {
            this.wetness[idx] = Math.min(1, this.wetness[idx] + falloff * dt * 0.85);
          }
          this.detail[idx] = THREE.MathUtils.lerp(this.detail[idx], -0.45, falloff * 0.35);
        } else {
          // Gentle displaced sand rim around shovel hole
          const rimU = (d - radius) / (outerRadius - radius);
          const rim = Math.sin(rimU * Math.PI) * 0.22;
          this.height[idx] = Math.min(4.2, this.height[idx] + strength * rim * dt);
        }
      }
    }

    this.markDirty(minX, maxX, minZ, maxZ);
    this.markSlumpRegion(minX, maxX, minZ, maxZ);
  }

  /** Pour shimmering water from the watering can — darkens sand to wet sculptable clay & fills moats! */
  public pourWater(wx: number, wz: number, radius: number, dt: number): void {
    const { minX, maxX, minZ, maxZ } = this.getBrushBounds(wx, wz, radius);
    const N = this.gridSize;
    const invR = 1 / radius;

    // Sample center depression height to fill local bowls/moats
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
        this.wetness[idx] = Math.min(1.0, this.wetness[idx] + falloff * dt * 2.8);

        // If pouring into a dug depression (below surrounding plateau), pool crystal-clear water!
        const localH = this.height[idx];
        if (localH < 0.42) {
          const targetPool = Math.min(0.36, Math.max(this.seaLevel + 0.04, centerH + 0.28));
          const currentPool = Math.max(localH - 0.01, this.poolWater[idx]);
          this.poolWater[idx] = Math.min(targetPool, currentPool + falloff * dt * 0.35);
        }
      }
    }

    this.markDirty(minX, maxX, minZ, maxZ);
  }

  /** Wooden beach rake: draws crisp parallel grooves perpendicular to finger drag direction */
  public rakeSand(
    wx: number,
    wz: number,
    dirX: number,
    dirZ: number,
    radius: number,
    dt: number
  ): void {
    const { minX, maxX, minZ, maxZ } = this.getBrushBounds(wx, wz, radius);
    const N = this.gridSize;
    const invR = 1 / radius;

    // Perpendicular vector across the rake teeth
    const perpX = -dirZ;
    const perpZ = dirX;
    const teethFreq = (Math.PI * 2 * 4.2) / (radius * 2);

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

        // Smoothly average slightly before imprinting crisp comb ridges
        const avg =
          (this.height[idx - 1] +
            this.height[idx + 1] +
            this.height[idx - N] +
            this.height[idx + N]) *
          0.25;
        const target = THREE.MathUtils.lerp(this.height[idx], avg, 0.25) + wave * 0.075 * falloff;
        this.height[idx] = THREE.MathUtils.lerp(this.height[idx], target, Math.min(1, dt * 14));
        this.detail[idx] = THREE.MathUtils.lerp(this.detail[idx], wave * 0.85, falloff * Math.min(1, dt * 16));
      }
    }

    this.markDirty(minX, maxX, minZ, maxZ);
  }

  /** Soft patting hand: smooths & levels sand into tidy courtyards and ramps */
  public smoothSand(wx: number, wz: number, radius: number, dt: number): void {
    const { minX, maxX, minZ, maxZ } = this.getBrushBounds(wx, wz, radius);
    const N = this.gridSize;
    const invR = 1 / radius;
    const copy = new Float32Array((maxX - minX + 1) * (maxZ - minZ + 1));
    const w = maxX - minX + 1;

    for (let iz = minZ; iz <= maxZ; iz++) {
      for (let ix = minX; ix <= maxX; ix++) {
        const idx = iz * N + ix;
        const avg =
          (this.height[idx] * 2 +
            this.height[idx - 1] +
            this.height[idx + 1] +
            this.height[idx - N] +
            this.height[idx + N]) /
          6;
        copy[(iz - minZ) * w + (ix - minX)] = avg;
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

  /** Stamps crisp wet-sand architectural castle molds directly into the deformable heightfield */
  public stampMold(wx: number, wz: number, moldId: MoldId, rotationY: number): { baseY: number; topY: number } {
    const baseY = Math.max(0.24, this.getHeightAt(wx, wz));
    const cosR = Math.cos(-rotationY);
    const sinR = Math.sin(-rotationY);

    let radius = 1.65;
    let peakHeight = 1.25;
    if (moldId === 'keep') {
      radius = 2.15;
      peakHeight = 1.55;
    } else if (moldId === 'wall') {
      radius = 2.25;
      peakHeight = 0.92;
    } else if (moldId === 'pyramid') {
      radius = 2.15;
      peakHeight = 1.48;
    } else if (moldId === 'turtle') {
      radius = 2.05;
      peakHeight = 0.72;
    }

    const { minX, maxX, minZ, maxZ } = this.getBrushBounds(wx, wz, radius + 0.35);
    const N = this.gridSize;

    for (let iz = minZ; iz <= maxZ; iz++) {
      const z = this.indexToWorld(iz);
      const dz = z - wz;
      for (let ix = minX; ix <= maxX; ix++) {
        const x = this.indexToWorld(ix);
        const dx = x - wx;
        // Rotate into local mold space
        const lx = dx * cosR - dz * sinR;
        const lz = dx * sinR + dz * cosR;

        let shapeH = -1;
        let det = 0;

        if (moldId === 'tower') {
          const r = Math.hypot(lx, lz);
          if (r < 1.48) {
            // Smooth damp sand foundation skirt transitioning cleanly into the crisp tower crown!
            shapeH = THREE.MathUtils.smoothstep(1.48, 0.92, r) * 0.42;
            det = 0.25;
          }
        } else if (moldId === 'keep') {
          const box = Math.max(Math.abs(lx), Math.abs(lz));
          if (box < 1.85) {
            shapeH = THREE.MathUtils.smoothstep(1.85, 1.25, box) * 0.46;
            det = 0.3;
          }
        } else if (moldId === 'wall') {
          const ax = Math.abs(lx);
          const az = Math.abs(lz);
          if (ax < 2.1 && az < 0.95) {
            shapeH = THREE.MathUtils.smoothstep(2.1, 1.55, ax) * THREE.MathUtils.smoothstep(0.95, 0.42, az) * 0.32;
            det = 0.25;
          }
        } else if (moldId === 'pyramid') {
          const box = Math.max(Math.abs(lx), Math.abs(lz));
          if (box < 2.05) {
            shapeH = THREE.MathUtils.smoothstep(2.05, 1.45, box) * 0.34;
            det = 0.25;
          }
        } else if (moldId === 'turtle') {
          // Adorable sand sea turtle: domed oval shell + 4 flippers + head + tail!
          const shellR = Math.hypot(lx / 1.05, lz / 1.25);
          let h = 0;
          if (shellR < 1.0) {
            // Domed hex-patterned shell
            const dome = Math.sqrt(Math.max(0, 1 - shellR * shellR)) * 0.68;
            const hex = (Math.sin(lx * 7.5) * Math.cos(lz * 7.5)) * 0.045 * (1 - shellR);
            h = Math.max(h, dome + hex);
            det = 0.45;
          }
          // Head (+Z)
          const headR = Math.hypot(lx / 0.38, (lz - 1.38) / 0.44);
          if (headR < 1.0) {
            h = Math.max(h, Math.sqrt(1 - headR * headR) * 0.34);
          }
          // Front flippers
          const fFlipR = Math.hypot((Math.abs(lx) - 1.18) / 0.68, (lz - 0.52) / 0.32);
          if (fFlipR < 1.0) {
            h = Math.max(h, Math.sqrt(1 - fFlipR * fFlipR) * 0.18);
          }
          // Back flippers
          const bFlipR = Math.hypot((Math.abs(lx) - 0.92) / 0.46, (lz + 0.95) / 0.28);
          if (bFlipR < 1.0) {
            h = Math.max(h, Math.sqrt(1 - bFlipR * bFlipR) * 0.15);
          }
          if (h > 0.005) shapeH = h;
        }

        if (shapeH > 0.005) {
          const idx = iz * N + ix;
          const targetY = baseY + shapeH;
          if (targetY > this.height[idx] - 0.02) {
            this.height[idx] = Math.min(4.2, Math.max(this.height[idx] * 0.15 + targetY * 0.85, targetY));
            // Molded sand is freshly packed damp castle sand!
            this.wetness[idx] = Math.max(this.wetness[idx], 0.72);
            this.detail[idx] = det;
          }
        }
      }
    }

    this.markDirty(minX, maxX, minZ, maxZ);
    return { baseY, topY: baseY + peakHeight };
  }

  /** Wave swash wets shoreline sand & big waves playfully soften dry edges they reach */
  public applyOceanSwash(swashWaterY: number, isBigWave: boolean, dt: number): void {
    const N = this.gridSize;
    let changed = false;
    let minZ = N;
    let maxZ = 0;

    // Only scan shoreline band (z > 0) for speed
    const startZ = Math.floor(N * 0.42);
    for (let iz = startZ; iz < N; iz++) {
      for (let ix = 0; ix < N; ix++) {
        const idx = iz * N + ix;
        const h = this.height[idx];
        if (h < swashWaterY + 0.09) {
          const prevW = this.wetness[idx];
          const nextW = Math.min(1.0, prevW + dt * 3.5);
          if (nextW - prevW > 0.004) {
            this.wetness[idx] = nextW;
            changed = true;
            if (iz < minZ) minZ = iz;
            if (iz > maxZ) maxZ = iz;
          }
          // Big wave gently fills low moats it touches & softly smooths steep dry mounds
          if (isBigWave && ix > 1 && ix < N - 2 && iz < N - 2) {
            if (h < swashWaterY - 0.04) {
              this.poolWater[idx] = Math.max(this.poolWater[idx], swashWaterY - 0.06);
            }
            const avg =
              (this.height[idx - 1] +
                this.height[idx + 1] +
                this.height[idx - N] +
                this.height[idx + N]) *
              0.25;
            const erodeRate = (1.0 - prevW * 0.65) * dt * 1.15;
            this.height[idx] = THREE.MathUtils.lerp(h, avg, Math.min(0.25, erodeRate));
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

  /** Runs granular angle-of-repose relaxation + gentle evaporation + GPU sync */
  public update(elapsed: number, dt: number, sunDir: THREE.Vector3, swashZ: number, biolum: number): void {
    this.shaderUniforms.uTime.value = elapsed;
    this.shaderUniforms.uSunDir.value.copy(sunDir);
    this.shaderUniforms.uWaterLevel.value = this.seaLevel;
    this.shaderUniforms.uSwashZ.value = swashZ;
    this.shaderUniforms.uBiolum.value = biolum;

    // 1. Granular angle-of-repose slumping on recently sculpted areas
    if (this.slumpTimer > 0 && this.slumpMaxX >= this.slumpMinX) {
      this.slumpTimer -= dt;
      const N = this.gridSize;
      // Dry sand max slope ~ 0.075m/cell (~35 deg); wet sand max slope ~ 0.24m/cell (~66 deg!)
      const dryMaxDiff = this.cellSize * 0.68;
      const wetMaxDiff = this.cellSize * 2.35;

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

    // 2. Very slow natural sunlit evaporation on upper beach so wet spots glisten then gradually dry
    const N = this.gridSize;
    const stride = 7;
    const phase = Math.floor(elapsed * 60) % stride;
    let evapChanged = false;
    for (let iz = phase; iz < N; iz += stride) {
      for (let ix = 0; ix < N; ix++) {
        const idx = iz * N + ix;
        const h = this.height[idx];
        const waterY = Math.max(this.seaLevel, this.poolWater[idx]);
        if (h > waterY + 0.12 && this.wetness[idx] > 0.002) {
          this.wetness[idx] = Math.max(0, this.wetness[idx] - dt * 0.022 * stride);
          evapChanged = true;
        }
        // Very slow seepage of artificial pools above sea level
        if (this.poolWater[idx] > this.seaLevel + 0.02) {
          this.poolWater[idx] -= dt * 0.004 * stride;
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

    const x0 = fullNormals ? 0 : Math.max(0, this.dirtyMinX - 1);
    const x1 = fullNormals ? N - 1 : Math.min(N - 1, this.dirtyMaxX + 1);
    const z0 = fullNormals ? 0 : Math.max(0, this.dirtyMinZ - 1);
    const z1 = fullNormals ? N - 1 : Math.min(N - 1, this.dirtyMaxZ + 1);

    // Update vertex Y positions & state texture bytes
    for (let iz = z0; iz <= z1; iz++) {
      for (let ix = x0; ix <= x1; ix++) {
        const idx = iz * N + ix;
        const h = this.height[idx];
        posArr[idx * 3 + 1] = h;

        const waterY = Math.max(this.seaLevel, this.poolWater[idx]);
        const subDepth = Math.max(0, Math.min(1, (waterY - h) / 0.85));

        const p = idx * 4;
        this.stateData[p] = Math.round(THREE.MathUtils.clamp(this.wetness[idx], 0, 1) * 255);
        this.stateData[p + 1] = Math.round(THREE.MathUtils.clamp(this.detail[idx] * 0.5 + 0.5, 0, 1) * 255);
        this.stateData[p + 2] = Math.round(subDepth * 255);
        this.stateData[p + 3] = 255;
      }
    }

    // Fast central-difference analytical normals (far faster & cleaner than computeVertexNormals)
    const inv2Cell = 1.0 / (2.0 * this.cellSize);
    for (let iz = z0; iz <= z1; iz++) {
      const zm = Math.max(0, iz - 1);
      const zp = Math.min(N - 1, iz + 1);
      for (let ix = x0; ix <= x1; ix++) {
        const xm = Math.max(0, ix - 1);
        const xp = Math.min(N - 1, ix + 1);

        const dhdx = (this.height[iz * N + xp] - this.height[iz * N + xm]) * inv2Cell;
        const dhdz = (this.height[zp * N + ix] - this.height[zm * N + ix]) * inv2Cell;
        const invLen = 1.0 / Math.sqrt(dhdx * dhdx + 1.0 + dhdz * dhdz);

        const idx3 = (iz * N + ix) * 3;
        normArr[idx3] = -dhdx * invLen;
        normArr[idx3 + 1] = invLen;
        normArr[idx3 + 2] = -dhdz * invLen;
      }
    }

    posAttr.needsUpdate = true;
    normAttr.needsUpdate = true;
    this.stateTexture.needsUpdate = true;
    this.geometry.computeBoundingSphere();
    this.isDirty = false;
  }
}
