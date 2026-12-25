import * as THREE from 'three';
import type { SandField } from './SandField';

/**
 * AAA Photorealistic Coastal Ocean & Moat Water System:
 * - Animated Gerstner swells + rolling shore swash waves
 * - Physically inspired Fresnel sky reflections + crisp sun glitter path
 * - Depth-aware shallow-to-deep Mediterranean turquoise absorption
 * - Animated lacy shoreline seafoam & receding bubbles
 * - Bioluminescent electric-cyan waves during Twilight!
 * - Interactive "Make a Wave!" high-tide surge that washes up the cove and fills dug moats!
 */
export class OceanSystem {
  public readonly oceanMesh: THREE.Mesh;
  public readonly moatMesh: THREE.Mesh;
  public readonly moatGeo: THREE.PlaneGeometry;

  public currentSwashZ = 6.2;
  public currentSwashWaterY = 0.08;
  public swashIntensity = 0.3;

  private bigWaveTimer = 0;
  private bigWaveDuration = 5.2;

  private readonly oceanUniforms: Record<string, THREE.IUniform>;
  private readonly moatUniforms: Record<string, THREE.IUniform>;
  private readonly sandField: SandField;

  constructor(scene: THREE.Scene, sandField: SandField) {
    this.sandField = sandField;

    const sharedUniforms = () => ({
      uTime: { value: 0 },
      uSunDir: { value: new THREE.Vector3(0.4, 0.7, -0.5).normalize() },
      uSunColor: { value: new THREE.Color('#fff5db') },
      uSkyZenith: { value: new THREE.Color('#1374d4') },
      uSkyHorizon: { value: new THREE.Color('#c8ecff') },
      uFogColor: { value: new THREE.Color('#cfeaf8') },
      uFogDensity: { value: 0.0052 },
      uWaveSurge: { value: 0 },
      uBiolum: { value: 0 },
      uSandStateTex: { value: sandField.stateTexture },
    });

    this.oceanUniforms = sharedUniforms();

    // Expansive ocean plane stretching from the beach shoreline (+Z) out to the horizon
    const oceanGeo = new THREE.PlaneGeometry(260, 175, 160, 120);
    oceanGeo.rotateX(-Math.PI / 2);
    oceanGeo.translate(0, 0, 82);

    const oceanMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: this.oceanUniforms,
      vertexShader: /* glsl */ `
        uniform float uTime;
        uniform float uWaveSurge;
        varying vec3 vWorldPos;
        varying float vWaveCrest;

        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          float distFromShore = max(0.0, wp.z - 4.0);
          float shoreDamp = smoothstep(0.0, 5.5, distFromShore);

          // Multi-directional Gerstner-inspired ocean swell
          float w1 = sin(wp.z * 0.52 + uTime * 1.65 + sin(wp.x * 0.14) * 1.4) * 0.11;
          float w2 = sin(wp.x * 0.28 - wp.z * 0.34 + uTime * 1.15) * 0.065;
          float w3 = cos((wp.x * 0.65 + wp.z * 0.72) + uTime * 2.15) * 0.03;

          // Rolling shore swash surge
          float swashCycle = sin(uTime * 0.85) * 0.5 + 0.5;
          float surgeLift = (swashCycle * 0.095 + uWaveSurge * 0.34) * (1.0 - smoothstep(10.0, 34.0, distFromShore));

          float h = (w1 + w2 + w3) * shoreDamp + surgeLift;
          wp.y += h;
          vWorldPos = wp.xyz;
          vWaveCrest = clamp((w1 + w2) * 3.8 + uWaveSurge * 0.9, 0.0, 1.0);

          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform vec3 uSkyZenith;
        uniform vec3 uSkyHorizon;
        uniform vec3 uFogColor;
        uniform float uFogDensity;
        uniform float uWaveSurge;
        uniform float uBiolum;
        uniform sampler2D uSandStateTex;

        varying vec3 vWorldPos;
        varying float vWaveCrest;

        float hash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
        }

        float vnoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
            mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
            f.y
          );
        }

        float fbm(vec2 p) {
          float v = 0.0;
          float a = 0.5;
          for (int i = 0; i < 4; i++) {
            v += a * vnoise(p);
            p = p * 2.07 + vec2(13.1, 7.7);
            a *= 0.5;
          }
          return v;
        }

        vec3 waterNormal(vec2 xz, float t) {
          float eps = 0.09;
          vec2 p1 = xz * 0.52 + vec2(t * 0.16, t * 0.34);
          vec2 p2 = xz * 1.18 + vec2(-t * 0.24, t * 0.28);
          float hC = fbm(p1) * 0.65 + fbm(p2) * 0.35;
          float hX = fbm(p1 + vec2(eps, 0.0)) * 0.65 + fbm(p2 + vec2(eps, 0.0)) * 0.35;
          float hZ = fbm(p1 + vec2(0.0, eps)) * 0.65 + fbm(p2 + vec2(0.0, eps)) * 0.35;
          return normalize(vec3((hC - hX) * 2.1, 1.0, (hC - hZ) * 2.1));
        }

        void main() {
          vec3 N = waterNormal(vWorldPos.xz, uTime);
          vec3 V = normalize(cameraPosition - vWorldPos);
          vec3 L = normalize(uSunDir);

          // Approximate water depth from sand field state inside cove or distance offshore
          vec2 fuv = (vWorldPos.xz + 12.0) / 24.0;
          float insideBeach = step(0.002, fuv.x) * step(fuv.x, 0.998) * step(0.002, fuv.y) * step(fuv.y, 0.998);
          float fieldSubDepth = texture2D(uSandStateTex, clamp(fuv, 0.002, 0.998)).b;
          float offshoreDepth = smoothstep(5.5, 22.0, vWorldPos.z);
          float depth = mix(max(0.25, offshoreDepth), fieldSubDepth, insideBeach);

          // Discard dry inland pixels cleanly
          if (insideBeach > 0.5 && fieldSubDepth < 0.012) {
            discard;
          }

          // Physically inspired Schlick Fresnel
          float ndv = max(dot(N, V), 0.0);
          float fresnel = 0.04 + 0.96 * pow(1.0 - ndv, 4.2);

          // Mediterranean turquoise shallows -> rich sapphire deep ocean
          vec3 shallowCol = vec3(0.11, 0.72, 0.75);
          vec3 deepCol = vec3(0.02, 0.19, 0.38);
          vec3 waterBody = mix(shallowCol, deepCol, smoothstep(0.06, 0.85, depth));

          // Subsurface sunlit turquoise wave-crest scatter!
          float sss = pow(max(dot(V, -L + N * 0.45), 0.0), 3.0) * (0.28 + 0.72 * vWaveCrest);
          waterBody += vec3(0.08, 0.68, 0.64) * sss * smoothstep(0.02, 0.3, L.y) * 0.65;

          // Reflected sky color
          vec3 R = reflect(-V, N);
          vec3 skyRefl = mix(uSkyHorizon, uSkyZenith, pow(clamp(R.y, 0.0, 1.0), 0.55));
          vec3 color = mix(waterBody, skyRefl, clamp(fresnel * 0.92, 0.05, 0.92));

          // Crisp sunlit specular sparkle path across ripples
          vec3 H = normalize(L + V);
          float specBroad = pow(max(dot(N, H), 0.0), 65.0) * 0.55;
          float specGlint = pow(max(dot(N, H), 0.0), 420.0) * 3.8;
          color += uSunColor * (specBroad + specGlint) * smoothstep(0.0, 0.18, L.y);

          // Lacy animated shoreline seafoam!
          float foamNoise = fbm(vWorldPos.xz * 2.1 + vec2(0.0, uTime * 0.55));
          float shoreLine = smoothstep(0.24, 0.015, depth) * insideBeach;
          float foamEdge = smoothstep(0.32, 0.66, shoreLine + foamNoise * 0.48 - 0.14);
          float waveCrestFoam = smoothstep(0.68, 0.95, vWaveCrest * 0.65 + foamNoise * 0.55) * 0.5;
          float foam = clamp(foamEdge + waveCrestFoam, 0.0, 1.0);
          vec3 foamColor = mix(vec3(0.95, 0.98, 1.0), uSkyHorizon + vec3(0.25), 0.25);
          color = mix(color, foamColor, foam * 0.88);

          // Magical Twilight Bioluminescence along breaking foam & crests!
          if (uBiolum > 0.01) {
            float bioMask = clamp(foamEdge * 1.15 + vWaveCrest * 0.55, 0.0, 1.0);
            float pulse = 0.72 + 0.28 * sin(uTime * 3.0 + vWorldPos.x * 0.85);
            color += vec3(0.05, 0.88, 1.0) * bioMask * pulse * uBiolum * 1.25;
          }

          // Crystal-clear shallow edge alpha
          float alpha = mix(0.96, clamp(smoothstep(0.01, 0.16, depth) * 0.88 + foam * 0.75, 0.0, 0.97), insideBeach);

          // Exponential atmospheric horizon fog blend
          float dist = length(cameraPosition - vWorldPos);
          float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
          color = mix(color, uFogColor, clamp(fogFactor, 0.0, 1.0));

          gl_FragColor = vec4(color, alpha);
        }
      `,
    });

    this.oceanMesh = new THREE.Mesh(oceanGeo, oceanMat);
    this.oceanMesh.position.y = sandField.seaLevel;
    this.oceanMesh.renderOrder = 2;
    scene.add(this.oceanMesh);

    // Local Moat & Puddle Water Mesh (covers the 24x24 cove wherever dug moats/ponds hold water!)
    this.moatUniforms = sharedUniforms();
    this.moatGeo = new THREE.PlaneGeometry(sandField.worldSize, sandField.worldSize, 96, 96);
    this.moatGeo.rotateX(-Math.PI / 2);

    const moatMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: this.moatUniforms,
      vertexShader: /* glsl */ `
        uniform float uTime;
        varying vec3 vWorldPos;
        varying float vDepth;
        attribute float aWaterDepth;

        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          float ripple = sin(wp.x * 4.5 + uTime * 2.8) * cos(wp.z * 4.5 - uTime * 2.2) * 0.006;
          wp.y += ripple * smoothstep(0.0, 0.08, aWaterDepth);
          vWorldPos = wp.xyz;
          vDepth = aWaterDepth;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform vec3 uSkyZenith;
        uniform vec3 uSkyHorizon;
        uniform float uBiolum;
        varying vec3 vWorldPos;
        varying float vDepth;

        float hash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
        }
        float vnoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
            mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
            f.y
          );
        }

        void main() {
          if (vDepth < 0.015) discard;
          // Exclude main open ocean region where oceanMesh already renders
          if (vWorldPos.z > 6.5) discard;

          vec2 p = vWorldPos.xz * 2.4;
          float n1 = vnoise(p + vec2(uTime * 0.45, -uTime * 0.32));
          float n2 = vnoise(p * 2.1 + vec2(-uTime * 0.35, uTime * 0.4));
          vec3 N = normalize(vec3((n1 - 0.5) * 0.25, 1.0, (n2 - 0.5) * 0.25));
          vec3 V = normalize(cameraPosition - vWorldPos);
          vec3 L = normalize(uSunDir);

          float fresnel = 0.06 + 0.94 * pow(1.0 - max(dot(N, V), 0.0), 3.6);
          vec3 R = reflect(-V, N);
          vec3 skyRefl = mix(uSkyHorizon, uSkyZenith, clamp(R.y, 0.0, 1.0));

          vec3 poolCol = mix(vec3(0.24, 0.78, 0.80), vec3(0.08, 0.52, 0.66), smoothstep(0.04, 0.45, vDepth));
          vec3 color = mix(poolCol, skyRefl, clamp(fresnel * 0.75, 0.1, 0.78));

          vec3 H = normalize(L + V);
          float spec = pow(max(dot(N, H), 0.0), 220.0) * 2.4;
          color += uSunColor * spec * smoothstep(0.0, 0.15, L.y);

          // Crisp shallow meniscus sparkle rim
          float rim = smoothstep(0.065, 0.015, vDepth);
          color = mix(color, vec3(0.92, 0.98, 1.0), rim * 0.35);

          if (uBiolum > 0.02) {
            color += vec3(0.08, 0.85, 1.0) * rim * uBiolum * 0.75;
          }

          float alpha = clamp(smoothstep(0.015, 0.09, vDepth) * 0.78 + fresnel * 0.2, 0.0, 0.88);
          gl_FragColor = vec4(color, alpha);
        }
      `,
    });

    const vCount = this.moatGeo.attributes.position.count;
    this.moatGeo.setAttribute('aWaterDepth', new THREE.BufferAttribute(new Float32Array(vCount), 1));
    this.moatMesh = new THREE.Mesh(this.moatGeo, moatMat);
    this.moatMesh.renderOrder = 3;
    scene.add(this.moatMesh);
  }

  public triggerBigWave(): void {
    this.bigWaveTimer = this.bigWaveDuration;
  }

  public isBigWaveActive(): boolean {
    return this.bigWaveTimer > 0;
  }

  public update(
    elapsed: number,
    dt: number,
    sunDir: THREE.Vector3,
    sunColor: THREE.Color,
    skyZenith: THREE.Color,
    skyHorizon: THREE.Color,
    fogColor: THREE.Color,
    fogDensity: number,
    biolum: number
  ): void {
    // Big wave surge envelope
    let surge = 0;
    if (this.bigWaveTimer > 0) {
      this.bigWaveTimer = Math.max(0, this.bigWaveTimer - dt);
      const u = 1 - this.bigWaveTimer / this.bigWaveDuration; // 0 -> 1
      // Smooth bell curve peaking at u = 0.42
      surge = Math.sin(Math.pow(u, 0.78) * Math.PI);
    }

    // Gentle rhythmic ocean swash cycle
    const naturalSwash = Math.sin(elapsed * 0.85) * 0.5 + 0.5;
    this.swashIntensity = Math.min(1, naturalSwash * 0.65 + surge * 0.9);
    this.currentSwashWaterY = this.sandField.seaLevel + naturalSwash * 0.14 + surge * 0.46;
    this.currentSwashZ = 6.9 - naturalSwash * 1.15 - surge * 3.4;

    // Wet shoreline sand where waves reach!
    this.sandField.applyOceanSwash(this.currentSwashWaterY, surge > 0.25, dt);

    // Sync ocean uniforms
    for (const u of [this.oceanUniforms, this.moatUniforms]) {
      u.uTime.value = elapsed;
      (u.uSunDir.value as THREE.Vector3).copy(sunDir);
      (u.uSunColor.value as THREE.Color).copy(sunColor);
      (u.uSkyZenith.value as THREE.Color).copy(skyZenith);
      (u.uSkyHorizon.value as THREE.Color).copy(skyHorizon);
      (u.uFogColor.value as THREE.Color).copy(fogColor);
      u.uFogDensity.value = fogDensity;
      u.uWaveSurge.value = surge;
      u.uBiolum.value = biolum;
    }

    // Update moat / puddle water surface vertices from SandField
    this.syncMoatMesh();
  }

  private syncMoatMesh(): void {
    const posAttr = this.moatGeo.attributes.position as THREE.BufferAttribute;
    const depthAttr = this.moatGeo.attributes.aWaterDepth as THREE.BufferAttribute;
    const pos = posAttr.array as Float32Array;
    const depths = depthAttr.array as Float32Array;
    const count = posAttr.count;

    for (let i = 0; i < count; i++) {
      const wx = pos[i * 3];
      const wz = pos[i * 3 + 2];
      const sandH = this.sandField.getHeightAt(wx, wz);
      const waterY = this.sandField.getWaterSurfaceAt(wx, wz);
      const d = Math.max(0, waterY - sandH);
      pos[i * 3 + 1] = d > 0.005 ? waterY : sandH - 0.06;
      depths[i] = d;
    }

    posAttr.needsUpdate = true;
    depthAttr.needsUpdate = true;
  }
}
