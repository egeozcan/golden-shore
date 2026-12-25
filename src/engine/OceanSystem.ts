import * as THREE from 'three';
import type { SandField } from './SandField';

/**
 * AAA Photorealistic Mediterranean Coastal Ocean & Moat Water System:
 * - Feathered translucent shoreline swash (ZERO hard polygon cutoff!)
 * - Organic Voronoi cellular bubbly seafoam lace along wave edges
 * - Natural Mediterranean shallow-sand -> jade-aqua -> deep marine blue absorption
 * - Continuous submerged sandy seabed extending offshore so zero dark voids appear
 * - Interactive "Make a Wave!" high-tide surge & twilight bioluminescent wave crests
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

    // Continuous submerged sandy seabed beneath the offshore ocean so corners never show dark void
    const seabedGeo = new THREE.PlaneGeometry(260, 190, 1, 1);
    seabedGeo.rotateX(-Math.PI / 2);
    seabedGeo.translate(0, -1.35, 84);
    const seabedMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#274c5e'),
      roughness: 0.95,
      metalness: 0.0,
    });
    const seabed = new THREE.Mesh(seabedGeo, seabedMat);
    seabed.receiveShadow = true;
    scene.add(seabed);

    const sharedUniforms = () => ({
      uTime: { value: 0 },
      uSunDir: { value: new THREE.Vector3(0.4, 0.7, -0.5).normalize() },
      uSunColor: { value: new THREE.Color('#fff5db') },
      uSkyZenith: { value: new THREE.Color('#2d7ec8') },
      uSkyHorizon: { value: new THREE.Color('#d4e7f0') },
      uWaterShallow: { value: new THREE.Color('#227c80') },
      uWaterDeep: { value: new THREE.Color('#093c58') },
      uFogColor: { value: new THREE.Color('#cfe1ea') },
      uFogDensity: { value: 0.0046 },
      uWaveSurge: { value: 0 },
      uBiolum: { value: 0 },
      uSandStateTex: { value: sandField.stateTexture },
    });

    this.oceanUniforms = sharedUniforms();

    const oceanGeo = new THREE.PlaneGeometry(260, 175, 180, 130);
    oceanGeo.rotateX(-Math.PI / 2);
    oceanGeo.translate(0, 0, 81.5);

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
          float shoreDamp = smoothstep(0.0, 5.2, distFromShore);

          float w1 = sin(wp.z * 0.56 + uTime * 1.55 + sin(wp.x * 0.16) * 1.3) * 0.095;
          float w2 = sin(wp.x * 0.31 - wp.z * 0.38 + uTime * 1.1) * 0.055;
          float w3 = cos((wp.x * 0.72 + wp.z * 0.68) + uTime * 2.05) * 0.025;

          float swashCycle = sin(uTime * 0.85) * 0.5 + 0.5;
          float surgeLift = (swashCycle * 0.09 + uWaveSurge * 0.32) * (1.0 - smoothstep(9.0, 32.0, distFromShore));

          wp.y += (w1 + w2 + w3) * shoreDamp + surgeLift;
          vWorldPos = wp.xyz;
          vWaveCrest = clamp((w1 + w2) * 4.2 + uWaveSurge * 0.85, 0.0, 1.0);

          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform vec3 uSkyZenith;
        uniform vec3 uSkyHorizon;
        uniform vec3 uWaterShallow;
        uniform vec3 uWaterDeep;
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

        // Organic cellular lacy seafoam pattern
        float cellularFoam(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          float d1 = 1.0;
          float d2 = 1.0;
          for (int y = -1; y <= 1; y++) {
            for (int x = -1; x <= 1; x++) {
              vec2 nb = vec2(float(x), float(y));
              vec2 pt = nb + vec2(hash(i + nb), hash(i + nb + vec2(43.2, 17.8))) - f;
              float d = length(pt);
              if (d < d1) { d2 = d1; d1 = d; }
              else if (d < d2) { d2 = d; }
            }
          }
          return smoothstep(0.02, 0.24, d2 - d1);
        }

        vec3 waterNormal(vec2 xz, float t) {
          float eps = 0.075;
          vec2 p1 = xz * 0.62 + vec2(t * 0.14, t * 0.31);
          vec2 p2 = xz * 1.65 + vec2(-t * 0.22, t * 0.26);
          vec2 p3 = xz * 3.4 + vec2(t * 0.28, -t * 0.18);
          float hC = fbm(p1) * 0.55 + fbm(p2) * 0.30 + vnoise(p3) * 0.15;
          float hX = fbm(p1 + vec2(eps, 0.0)) * 0.55 + fbm(p2 + vec2(eps, 0.0)) * 0.30 + vnoise(p3 + vec2(eps, 0.0)) * 0.15;
          float hZ = fbm(p1 + vec2(0.0, eps)) * 0.55 + fbm(p2 + vec2(0.0, eps)) * 0.30 + vnoise(p3 + vec2(0.0, eps)) * 0.15;
          return normalize(vec3((hC - hX) * 2.4, 1.0, (hC - hZ) * 2.4));
        }

        void main() {
          vec3 N = waterNormal(vWorldPos.xz, uTime);
          vec3 V = normalize(cameraPosition - vWorldPos);
          vec3 L = normalize(uSunDir);

          vec2 fuv = (vWorldPos.xz + 12.0) / 24.0;
          float insideBeach = step(0.002, fuv.x) * step(fuv.x, 0.998) * step(0.002, fuv.y) * step(fuv.y, 0.998);
          float fieldSubDepth = texture2D(uSandStateTex, clamp(fuv, 0.002, 0.998)).b;
          float offshoreDepth = smoothstep(5.0, 20.0, vWorldPos.z);
          float depth = mix(max(0.28, offshoreDepth), fieldSubDepth, insideBeach);

          // Soft feathered shoreline edge — no harsh polygon cutoff!
          if (insideBeach > 0.5 && fieldSubDepth < 0.002) {
            discard;
          }

          float ndv = max(dot(N, V), 0.0);
          float fresnel = 0.03 + 0.97 * pow(1.0 - ndv, 4.4);

          // Time-of-day responsive Mediterranean water absorption (warm bronze-teal at sunset, turquoise at noon!)
          vec3 waterBody = mix(uWaterShallow, uWaterDeep, smoothstep(0.05, 0.78, depth));

          // Sunlit subsurface scatter through translucent wave crests
          float sss = pow(max(dot(V, -L + N * 0.4), 0.0), 3.2) * (0.22 + 0.78 * vWaveCrest);
          waterBody += (uWaterShallow * 0.8 + uSunColor * 0.25) * sss * smoothstep(0.02, 0.28, L.y) * 0.45;

          vec3 R = reflect(-V, N);
          vec3 skyRefl = mix(uSkyHorizon, uSkyZenith, pow(clamp(R.y, 0.0, 1.0), 0.72));
          vec3 color = mix(waterBody, skyRefl, clamp(fresnel * 0.9, 0.14, 0.92));

          // Realistic sunlit ocean sparkle path
          vec3 H = normalize(L + V);
          float specBroad = pow(max(dot(N, H), 0.0), 90.0) * 0.45;
          float specGlint = pow(max(dot(N, H), 0.0), 520.0) * 3.6;
          color += uSunColor * (specBroad + specGlint) * smoothstep(0.0, 0.16, L.y);

          // Delicate frothy cellular seafoam lace along the gentle swash line!
          float foamFbm = fbm(vWorldPos.xz * 1.9 + vec2(0.0, uTime * 0.42));
          float foamWeb = 1.0 - cellularFoam(vWorldPos.xz * 4.8 + vec2(sin(uTime * 0.3) * 0.4, uTime * 0.55));
          float leadEdge = smoothstep(0.13, 0.015, depth) * smoothstep(0.002, 0.032, depth) * insideBeach;
          float foamRim = smoothstep(0.28, 0.72, leadEdge * (0.75 + foamFbm * 0.75));
          float foamLace = smoothstep(0.24, 0.03, depth) * insideBeach * foamWeb * smoothstep(0.32, 0.68, foamFbm) * 0.65;
          float crestFoam = smoothstep(0.72, 0.96, vWaveCrest * 0.6 + foamFbm * 0.55) * 0.38;
          float foam = clamp(foamRim * 0.85 + foamLace + crestFoam, 0.0, 0.92);

          vec3 foamCol = mix(vec3(0.92, 0.94, 0.96), uSkyHorizon, 0.58);
          color = mix(color, foamCol, foam * 0.72);

          // Magical twilight bioluminescence along breaking foam & swash (soft, never blown-out white!)
          if (uBiolum > 0.01) {
            float bioMask = clamp(foamRim * 0.95 + foamLace * 0.75 + vWaveCrest * 0.35, 0.0, 1.0);
            float pulse = 0.72 + 0.28 * sin(uTime * 3.0 + vWorldPos.x * 0.85);
            color += vec3(0.05, 0.76, 0.95) * bioMask * pulse * uBiolum * 0.62;
          }

          // Crystal-clear smooth glass edge over shallow sand!
          float shallowAlpha = smoothstep(0.002, 0.14, depth) * 0.86 + foam * 0.62 + fresnel * 0.15;
          float alpha = mix(0.97, clamp(shallowAlpha, 0.0, 0.96), insideBeach);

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

    // Local Moat & Puddle Water Mesh — flat/rippled water surface clipped cleanly by hardware Z-buffer!
    this.moatUniforms = sharedUniforms();
    this.moatGeo = new THREE.PlaneGeometry(sandField.worldSize, sandField.worldSize, 96, 96);
    this.moatGeo.rotateX(-Math.PI / 2);

    const moatMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      depthTest: true,
      uniforms: this.moatUniforms,
      vertexShader: /* glsl */ `
        uniform float uTime;
        varying vec3 vWorldPos;
        varying vec2 vFieldUv;

        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          float ripple = sin(wp.x * 5.2 + uTime * 2.6) * cos(wp.z * 5.2 - uTime * 2.1) * 0.004;
          wp.y += ripple;
          vWorldPos = wp.xyz;
          vFieldUv = (wp.xz + 12.0) / 24.0;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform vec3 uSkyZenith;
        uniform vec3 uSkyHorizon;
        uniform vec3 uWaterShallow;
        uniform vec3 uWaterDeep;
        uniform float uBiolum;
        uniform sampler2D uSandStateTex;
        varying vec3 vWorldPos;
        varying vec2 vFieldUv;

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
          if (vWorldPos.z > 6.35) discard;
          float vDepth = texture2D(uSandStateTex, clamp(vFieldUv, 0.002, 0.998)).b;
          if (vDepth < 0.004) discard;

          vec2 p = vWorldPos.xz * 2.6;
          float n1 = vnoise(p + vec2(uTime * 0.42, -uTime * 0.28));
          float n2 = vnoise(p * 2.3 + vec2(-uTime * 0.34, uTime * 0.38));
          vec3 N = normalize(vec3((n1 - 0.5) * 0.22, 1.0, (n2 - 0.5) * 0.22));
          vec3 V = normalize(cameraPosition - vWorldPos);
          vec3 L = normalize(uSunDir);

          float fresnel = 0.24 + 0.76 * pow(1.0 - max(dot(N, V), 0.0), 2.4);
          vec3 R = reflect(-V, N);
          // Rich saturated sky reflection on calm inland moat water (molten peach-gold at sunset, never milky white!)
          vec3 skyRefl = mix(uSkyHorizon, uSkyZenith, pow(clamp(R.y, 0.0, 1.0), 1.1));

          vec3 poolCol = mix(uWaterShallow, uWaterDeep, smoothstep(0.03, 0.44, vDepth));
          float rippleSheen = smoothstep(0.32, 0.86, n1 * 0.6 + n2 * 0.4);
          vec3 color = mix(poolCol, skyRefl, clamp(fresnel * 0.68, 0.28, 0.74));
          color += mix(uSkyHorizon, uSunColor, 0.5) * rippleSheen * 0.14 * smoothstep(0.02, 0.25, L.y);

          // Clamped golden sun shimmer (never blows out into milky white glare!)
          vec3 H = normalize(L + V);
          float spec = min(0.65, pow(max(dot(N, H), 0.0), 110.0) * 1.1);
          color += uSunColor * spec * smoothstep(0.0, 0.14, L.y);

          // Subtle warm-harmonized shoreline meniscus
          float rimNoise = vnoise(vWorldPos.xz * 4.5 + vec2(uTime * 0.22, -uTime * 0.18));
          float rim = smoothstep(0.10, 0.015, vDepth) * smoothstep(0.005, 0.032, vDepth) * rimNoise;
          color = mix(color, mix(uSkyHorizon, vec3(0.96, 0.94, 0.90), 0.22), rim * 0.2);

          if (uBiolum > 0.02) {
            float bioRip = vnoise(vWorldPos.xz * 7.5 + vec2(-uTime * 0.4, uTime * 0.35));
            color += vec3(0.08, 0.72, 0.92) * smoothstep(0.24, 0.02, vDepth) * bioRip * bioRip * uBiolum * 0.55;
          }

          float alpha = clamp(smoothstep(0.004, 0.14, vDepth) * 0.84 + fresnel * 0.12, 0.0, 0.92);
          gl_FragColor = vec4(color, alpha);
        }
      `,
    });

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
    waterShallow: THREE.Color,
    waterDeep: THREE.Color,
    fogColor: THREE.Color,
    fogDensity: number,
    biolum: number
  ): void {
    let surge = 0;
    if (this.bigWaveTimer > 0) {
      this.bigWaveTimer = Math.max(0, this.bigWaveTimer - dt);
      const u = 1 - this.bigWaveTimer / this.bigWaveDuration;
      surge = Math.sin(Math.pow(u, 0.78) * Math.PI);
    }

    const naturalSwash = Math.sin(elapsed * 0.85) * 0.5 + 0.5;
    this.swashIntensity = Math.min(1, naturalSwash * 0.65 + surge * 0.9);
    this.currentSwashWaterY = this.sandField.seaLevel + naturalSwash * 0.13 + surge * 0.44;
    this.currentSwashZ = 6.9 - naturalSwash * 1.15 - surge * 3.4;

    this.sandField.applyOceanSwash(this.currentSwashWaterY, surge > 0.25, dt);

    for (const u of [this.oceanUniforms, this.moatUniforms]) {
      u.uTime.value = elapsed;
      (u.uSunDir.value as THREE.Vector3).copy(sunDir);
      (u.uSunColor.value as THREE.Color).copy(sunColor);
      (u.uSkyZenith.value as THREE.Color).copy(skyZenith);
      (u.uSkyHorizon.value as THREE.Color).copy(skyHorizon);
      (u.uWaterShallow.value as THREE.Color).copy(waterShallow);
      (u.uWaterDeep.value as THREE.Color).copy(waterDeep);
      (u.uFogColor.value as THREE.Color).copy(fogColor);
      u.uFogDensity.value = fogDensity;
      u.uWaveSurge.value = surge;
      u.uBiolum.value = biolum;
    }

    this.syncMoatMesh();
  }

  private syncMoatMesh(): void {
    const posAttr = this.moatGeo.attributes.position as THREE.BufferAttribute;
    const pos = posAttr.array as Float32Array;
    const count = posAttr.count;

    // Keep moat water surface smoothly level at local water table — hardware Z-buffer clips cleanly against 240x240 sand!
    for (let i = 0; i < count; i++) {
      const wx = pos[i * 3];
      const wz = pos[i * 3 + 2];
      pos[i * 3 + 1] = this.sandField.getWaterSurfaceAt(wx, wz);
    }

    posAttr.needsUpdate = true;
  }
}
