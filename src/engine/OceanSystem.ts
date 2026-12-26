import * as THREE from 'three';
import type { LoadedTextures } from './TextureLoader';
import type { SandField } from './SandField';
import type { WaterSimulation } from './WaterSimulation';

/**
 * AAA Unified Photorealistic Refractive Water Renderer:
 * - ONE continuous simulated water domain over the entire 20m x 20m beach cove (181x181 live shallow-water mesh)
 *   stitched seamlessly into the infinite offshore Mediterranean Sea (ZERO moat-vs-ocean cutoff seam!)
 * - Pixel-accurate water depth from 361x361 HalfFloat terrain heightfield (sub-centimeter smooth shorelines!)
 * - True equirectangular panoramic sky & cloud Fresnel reflections
 * - Dual-phase flow-map advected capillary ripples that visibly STREAM downhill & through canals along (vx, vz)!
 * - Physical Beer-Lambert optical clarity: crystal-clear over shallow golden sand -> jade -> deep sapphire!
 * - Dynamic velocity/wave-front cellular lacy seafoam & twilight bioluminescence
 */
export class OceanSystem {
  public readonly coveWaterMesh: THREE.Mesh;
  public readonly coveWaterGeo: THREE.PlaneGeometry;
  public readonly offshoreMesh: THREE.Mesh;

  private readonly coveUniforms: Record<string, THREE.IUniform>;
  private readonly offshoreUniforms: Record<string, THREE.IUniform>;
  private readonly sandField: SandField;
  private readonly waterSim: WaterSimulation;

  public get currentSwashZ(): number {
    return this.waterSim.currentSwashZ;
  }

  public get swashIntensity(): number {
    return this.waterSim.swashIntensity;
  }

  constructor(scene: THREE.Scene, textures: LoadedTextures, sandField: SandField, waterSim: WaterSimulation) {
    this.sandField = sandField;
    this.waterSim = waterSim;

    // Deep submerged seabed beneath the infinite offshore ocean so horizons never show void
    const seabedGeo = new THREE.PlaneGeometry(260, 190, 1, 1);
    seabedGeo.rotateX(-Math.PI / 2);
    seabedGeo.translate(0, -1.55, 86);
    const seabedMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#244a5c'),
      roughness: 0.95,
      metalness: 0.0,
    });
    const seabed = new THREE.Mesh(seabedGeo, seabedMat);
    seabed.receiveShadow = true;
    scene.add(seabed);

    const makeUniforms = () => ({
      uTime: { value: 0 },
      uSunDir: { value: new THREE.Vector3(0.4, 0.7, -0.5).normalize() },
      uSunColor: { value: new THREE.Color('#fff5db') },
      uSkyDay: { value: textures.skyDay },
      uSkySunset: { value: textures.skySunset },
      uSunsetMix: { value: 0 },
      uSkyTint: { value: new THREE.Color('#ffffff') },
      uSkyBrightness: { value: 1.05 },
      uSkyZenith: { value: new THREE.Color('#2d7ec8') },
      uSkyHorizon: { value: new THREE.Color('#d4e7f0') },
      uWaterShallow: { value: new THREE.Color('#269698') },
      uWaterDeep: { value: new THREE.Color('#094261') },
      uFogColor: { value: new THREE.Color('#cfe1ea') },
      uFogDensity: { value: 0.0046 },
      uWaveSurge: { value: 0 },
      uBiolum: { value: 0 },
      uTerrainTex: { value: sandField.terrainTexture },
      uFluidTex: { value: waterSim.fluidTexture },
      uFoamTex: { value: waterSim.foamTexture },
    });

    this.coveUniforms = makeUniforms();

    // 1. Live Simulated Playable Cove Water Mesh (181x181 over 20m x 20m — exact 1:1 with WaterSimulation!)
    const FN = waterSim.gridSize;
    this.coveWaterGeo = new THREE.PlaneGeometry(waterSim.worldSize, waterSim.worldSize, FN - 1, FN - 1);
    this.coveWaterGeo.rotateX(-Math.PI / 2);

    const coveWaterMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      depthTest: true,
      uniforms: this.coveUniforms,
      vertexShader: /* glsl */ `
        varying vec3 vWorldPos;
        varying vec2 vFieldUv;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          vFieldUv = (wp.xz + 10.0) / 20.0;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform sampler2D uSkyDay;
        uniform sampler2D uSkySunset;
        uniform float uSunsetMix;
        uniform vec3 uSkyTint;
        uniform float uSkyBrightness;
        uniform vec3 uSkyZenith;
        uniform vec3 uSkyHorizon;
        uniform vec3 uWaterShallow;
        uniform vec3 uWaterDeep;
        uniform vec3 uFogColor;
        uniform float uFogDensity;
        uniform float uBiolum;
        uniform sampler2D uTerrainTex;
        uniform sampler2D uFluidTex;
        uniform sampler2D uFoamTex;

        varying vec3 vWorldPos;
        varying vec2 vFieldUv;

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
            p = p * 2.04 + vec2(11.3, 7.1);
            a *= 0.5;
          }
          return v;
        }

        // High-frequency directional streaky whitewater spray (ZERO coarse cow-print camo blotches!)
        float frothNoise(vec3 wp, vec2 vel, float t) {
          vec2 flowDir = length(vel) > 0.05 ? normalize(vel) : vec2(0.0, 1.0);
          vec2 perpDir = vec2(-flowDir.y, flowDir.x);
          float along = dot(wp.xz, flowDir) - wp.y * 1.9;
          float across = dot(wp.xz, perpDir);
          // Fine wispy vertical/flow-aligned water threads + micro-mist bubbles
          float s1 = vnoise(vec2(across * 16.5, along * 3.2 - t * 4.2));
          float s2 = vnoise(vec2(across * 31.0 + 4.3, along * 6.5 - t * 6.0));
          float mist = vnoise(wp.xz * 22.0 + vec2(wp.y * 18.0, -t * 3.8));
          return s1 * 0.44 + s2 * 0.34 + mist * 0.22;
        }

        // Sample true equirectangular Mediterranean sky panorama for realistic water mirror reflections!
        vec3 sampleSkyRefl(vec3 R) {
          vec3 dir = normalize(vec3(R.x, max(0.02, R.y), R.z));
          float u = atan(dir.x, dir.z) / 6.2831853 + 0.5 + uTime * 0.0012;
          float v = asin(clamp(dir.y, -1.0, 1.0)) / 3.14159265 + 0.55;
          vec2 uv = vec2(fract(u), clamp(v, 0.004, 0.996));
          vec3 dayCol = texture2D(uSkyDay, uv).rgb;
          vec3 sunCol = texture2D(uSkySunset, uv).rgb;
          vec3 sky = mix(dayCol, sunCol, uSunsetMix) * uSkyTint * uSkyBrightness;
          return sky;
        }

        // Fast dual-phase flow-map advected micro-ripples so ripples visibly FLOW downhill along (vx, vz)!
        float rippleHeight(vec2 uv, float t) {
          return vnoise(uv) * 0.62 + vnoise(uv * 2.35 + vec2(t * 0.42, -t * 0.34)) * 0.38;
        }

        vec3 flowAdvectedNormal(vec2 wp, vec2 vel, float t) {
          float speed = length(vel);
          vec2 flow = vel * 0.58 + vec2(0.05, 0.08);
          float p0 = fract(t * 0.52);
          float p1 = fract(t * 0.52 + 0.5);
          float blend = abs(2.0 * p0 - 1.0);

          vec2 uv0 = wp * 2.3 - flow * p0 * 1.45;
          vec2 uv1 = wp * 2.3 - flow * p1 * 1.45 + vec2(5.7, 3.3);

          float eps = 0.085;
          float h0C = rippleHeight(uv0, t);
          float h0X = rippleHeight(uv0 + vec2(eps, 0.0), t);
          float h0Z = rippleHeight(uv0 + vec2(0.0, eps), t);

          float h1C = rippleHeight(uv1, -t);
          float h1X = rippleHeight(uv1 + vec2(eps, 0.0), -t);
          float h1Z = rippleHeight(uv1 + vec2(0.0, eps), -t);

          float dx = mix(h0C - h0X, h1C - h1X, blend);
          float dz = mix(h0C - h0Z, h1C - h1Z, blend);
          float amp = 1.15 + min(1.8, speed * 1.2);
          return normalize(vec3(dx * amp, 1.0, dz * amp));
        }

        void main() {
          vec2 uv = clamp(vFieldUv, 0.002, 0.998);
          vec4 fluid = texture2D(uFluidTex, uv);
          vec4 foamSample = texture2D(uFoamTex, uv);
          float terrainH = texture2D(uTerrainTex, uv).r;

          float wetMask = foamSample.b;
          // Sub-centimeter pixel-accurate water depth against the 361x361 sand heightfield!
          // Using pixelDepth (not coarse 181x181 simDepth threshold!) eliminates ALL shoreline sawtooth zig-zags!
          float pixelDepth = vWorldPos.y - terrainH;

          if (wetMask < 0.05 || pixelDepth < 0.001) {
            discard;
          }

          vec2 vel = fluid.ba;
          float speed = length(vel);

          // Real physical wave slope normal from simulated water surface H = bed + depth!
          float du = 1.0 / 180.0;
          float hL = texture2D(uFluidTex, clamp(uv - vec2(du, 0.0), 0.002, 0.998)).r;
          float hR = texture2D(uFluidTex, clamp(uv + vec2(du, 0.0), 0.002, 0.998)).r;
          float hT = texture2D(uFluidTex, clamp(uv - vec2(0.0, du), 0.002, 0.998)).r;
          float hB = texture2D(uFluidTex, clamp(uv + vec2(0.0, du), 0.002, 0.998)).r;
          float dL = texture2D(uFluidTex, clamp(uv - vec2(du, 0.0), 0.002, 0.998)).g;
          float dR = texture2D(uFluidTex, clamp(uv + vec2(du, 0.0), 0.002, 0.998)).g;
          float dT = texture2D(uFluidTex, clamp(uv - vec2(0.0, du), 0.002, 0.998)).g;
          float dB = texture2D(uFluidTex, clamp(uv + vec2(0.0, du), 0.002, 0.998)).g;
          // Only take slope across actually wet neighbors so shoreline edges stay silky smooth!
          float sx = (dL > 0.003 && dR > 0.003) ? (hR - hL) / (2.0 * 0.1111) : 0.0;
          float sz = (dT > 0.003 && dB > 0.003) ? (hB - hT) / (2.0 * 0.1111) : 0.0;
          vec3 waveSlopeN = normalize(vec3(-clamp(sx, -1.2, 1.2) * 0.95, 1.0, -clamp(sz, -1.2, 1.2) * 0.95));

          // Combine physical wave normal with flow-advected micro-capillary ripples!
          vec3 microN = flowAdvectedNormal(vWorldPos.xz, vel, uTime);
          vec3 N = normalize(vec3(waveSlopeN.x + microN.x * 0.24, 1.0, waveSlopeN.z + microN.z * 0.24));

          vec3 V = normalize(cameraPosition - vWorldPos);
          vec3 L = normalize(uSunDir);

          // Schlick Fresnel for real water (IOR = 1.333 -> F0 = 0.02)
          float ndv = max(dot(N, V), 0.0);
          float fresnel = 0.02 + 0.98 * pow(1.0 - ndv, 4.6);

          // Physical Beer-Lambert optical color absorption:
          // Luminous sunlit Mediterranean turquoise in shallow 0.1-0.6m moats -> rich marine depth offshore!
          float optDepth = clamp(pixelDepth, 0.0, 1.8);
          float deepMix = 1.0 - exp(-optDepth * 1.28);
          vec3 waterBody = mix(uWaterShallow, uWaterDeep, deepMix);

          // Sunlit turquoise subsurface scattering + aerated bright aqua glow on rushing waterfalls/streams!
          float steepFlow = clamp(abs(sx) + abs(sz), 0.0, 1.5);
          float aeration = smoothstep(0.32, 1.25, speed + steepFlow * 0.55);
          waterBody = mix(waterBody, mix(uWaterShallow, vec3(0.68, 0.94, 0.98), 0.45), aeration * 0.52);
          float waveCrest = clamp(speed * 0.7 + steepFlow * 0.6, 0.0, 1.0);
          float sss = pow(max(dot(V, -L + N * 0.45), 0.0), 2.8) * (0.30 + 0.70 * waveCrest);
          waterBody += (uWaterShallow * 1.05 + uSunColor * 0.25) * sss * smoothstep(0.02, 0.26, L.y) * 0.52;

          // Real panoramic sky & cloud Fresnel reflection!
          vec3 R = reflect(-V, N);
          vec3 skyRefl = sampleSkyRefl(R);
          vec3 color = mix(waterBody, skyRefl, clamp(fresnel * 0.85 + 0.04, 0.06, 0.88));

          // Crisp sunlit specular sparkle & shimmer on ripples!
          vec3 H = normalize(L + V);
          float specBroad = pow(max(dot(N, H), 0.0), 100.0) * 0.42;
          float specGlint = pow(max(dot(N, H), 0.0), 500.0) * 3.4;
          color += uSunColor * (specBroad + specGlint) * smoothstep(0.0, 0.14, L.y);

          // Dynamic silky fine whitewater streaks & delicate ocean surf spray (ZERO dark/grey camo blobs!)
          float simFoam = foamSample.r;
          float isOceanZone = smoothstep(4.2, 6.6, vWorldPos.z);
          float foam = 0.0;
          if (simFoam > 0.08 || speed > 0.26 || isOceanZone > 0.05 || steepFlow > 0.35) {
            float froth = frothNoise(vWorldPos, vel, uTime);
            float surfEdge = smoothstep(0.10, 0.014, optDepth) * smoothstep(0.002, 0.024, optDepth) * isOceanZone;
            float surfFoam = surfEdge * smoothstep(0.32, 0.74, froth + 0.14) * 0.62;

            // Bright feathery streaks flowing smoothly down waterfalls & fast canals
            float fastStream = smoothstep(0.35, 1.35, speed + steepFlow * 0.55) * smoothstep(0.42, 0.80, froth) * 0.56;
            float splashFoam = smoothstep(0.24, 0.85, simFoam) * smoothstep(0.40, 0.82, froth) * 0.48;

            foam = clamp(max(surfFoam, max(fastStream, splashFoam)), 0.0, 0.68);
          }

          vec3 foamCol = mix(vec3(0.97, 0.99, 1.0), mix(uSkyHorizon, uSunColor, 0.35), 0.22);
          color = mix(color, foamCol, foam * 0.76);

          // Magical twilight bioluminescence strictly along moving / foaming water!
          if (uBiolum > 0.01) {
            float bioMask = clamp(foam * 0.95 + smoothstep(0.18, 0.85, speed) * 0.65, 0.0, 1.0);
            float pulse = 0.72 + 0.28 * sin(uTime * 3.0 + vWorldPos.x * 0.9 + vWorldPos.z * 0.7);
            color += vec3(0.05, 0.80, 0.98) * bioMask * pulse * uBiolum * 0.68;
          }

          // CRYSTAL-CLEAR luminous optical translucency!
          // Shallow 0.45m sunlit moats stay translucent (~58-68% alpha) so golden sand & caustics glow through!
          float edgeFeather = smoothstep(0.001, 0.026, optDepth) * smoothstep(0.05, 0.34, wetMask);
          float depthAlpha = 1.0 - exp(-optDepth * 1.48);
          float alpha = edgeFeather * clamp(depthAlpha * 0.68 + fresnel * 0.46 + foam * 0.58 + aeration * 0.22, 0.0, 0.94);

          float dist = length(cameraPosition - vWorldPos);
          float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
          color = mix(color, uFogColor, clamp(fogFactor, 0.0, 1.0));

          gl_FragColor = vec4(color, alpha);
        }
      `,
    });

    this.coveWaterMesh = new THREE.Mesh(this.coveWaterGeo, coveWaterMat);
    this.coveWaterMesh.renderOrder = 3;
    scene.add(this.coveWaterMesh);

    // 2. Infinite Offshore Mediterranean Sea Extension (seamlessly joins coveWaterMesh at z = +9.95m!)
    this.offshoreUniforms = makeUniforms();
    const offshoreGeo = new THREE.PlaneGeometry(260, 165, 140, 100);
    offshoreGeo.rotateX(-Math.PI / 2);
    // Starts cleanly at z = +9.92m so it stitches seamlessly to the playable cove's z = +10.0m ocean edge
    offshoreGeo.translate(0, 0, 92.42);

    const offshoreMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: this.offshoreUniforms,
      vertexShader: /* glsl */ `
        uniform float uTime;
        uniform float uWaveSurge;
        varying vec3 vWorldPos;
        varying float vWaveCrest;

        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          float distOut = max(0.0, wp.z - 9.95);
          float farBlend = smoothstep(0.0, 4.5, distOut);

          // Exact seam height match with WaterSimulation.getOceanBoundaryHeight at z = 10.0m!
          float boundaryY = 0.04 + 0.08
                          + sin(uTime * 1.15 + sin(wp.x * 0.22) * 0.85) * 0.11
                          + sin(uTime * 1.92 - wp.x * 0.36) * 0.032
                          + uWaveSurge * 0.56 * (1.0 - smoothstep(4.0, 26.0, distOut));

          float w1 = sin(wp.z * 0.52 + uTime * 1.48 + sin(wp.x * 0.15) * 1.2) * 0.105;
          float w2 = sin(wp.x * 0.29 - wp.z * 0.36 + uTime * 1.08) * 0.06;
          float w3 = cos((wp.x * 0.68 + wp.z * 0.62) + uTime * 1.95) * 0.025;

          wp.y = boundaryY + (w1 + w2 + w3) * farBlend;
          vWorldPos = wp.xyz;
          vWaveCrest = clamp((w1 + w2) * 4.0 + uWaveSurge * 0.75, 0.0, 1.0);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform sampler2D uSkyDay;
        uniform sampler2D uSkySunset;
        uniform float uSunsetMix;
        uniform vec3 uSkyTint;
        uniform float uSkyBrightness;
        uniform vec3 uSkyHorizon;
        uniform vec3 uWaterShallow;
        uniform vec3 uWaterDeep;
        uniform vec3 uFogColor;
        uniform float uFogDensity;
        uniform float uBiolum;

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
            p = p * 2.05 + vec2(13.1, 7.7);
            a *= 0.5;
          }
          return v;
        }
        vec3 sampleSkyRefl(vec3 R) {
          vec3 dir = normalize(vec3(R.x, max(0.02, R.y), R.z));
          float u = atan(dir.x, dir.z) / 6.2831853 + 0.5 + uTime * 0.0012;
          float v = asin(clamp(dir.y, -1.0, 1.0)) / 3.14159265 + 0.55;
          vec2 uv = vec2(fract(u), clamp(v, 0.004, 0.996));
          return mix(texture2D(uSkyDay, uv).rgb, texture2D(uSkySunset, uv).rgb, uSunsetMix) * uSkyTint * uSkyBrightness;
        }

        void main() {
          float eps = 0.09;
          vec2 p1 = vWorldPos.xz * 0.58 + vec2(uTime * 0.14, uTime * 0.28);
          vec2 p2 = vWorldPos.xz * 1.55 + vec2(-uTime * 0.2, uTime * 0.24);
          float hC = fbm(p1) * 0.6 + fbm(p2) * 0.4;
          float hX = fbm(p1 + vec2(eps, 0.0)) * 0.6 + fbm(p2 + vec2(eps, 0.0)) * 0.4;
          float hZ = fbm(p1 + vec2(0.0, eps)) * 0.6 + fbm(p2 + vec2(0.0, eps)) * 0.4;
          vec3 N = normalize(vec3((hC - hX) * 2.1, 1.0, (hC - hZ) * 2.1));

          vec3 V = normalize(cameraPosition - vWorldPos);
          vec3 L = normalize(uSunDir);
          float fresnel = 0.02 + 0.98 * pow(1.0 - max(dot(N, V), 0.0), 4.6);

          float deepMix = smoothstep(9.0, 24.0, vWorldPos.z);
          vec3 waterBody = mix(mix(uWaterShallow, uWaterDeep, 0.68), uWaterDeep, deepMix);

          float sss = pow(max(dot(V, -L + N * 0.4), 0.0), 3.2) * (0.2 + 0.8 * vWaveCrest);
          waterBody += (uWaterShallow * 0.8 + uSunColor * 0.2) * sss * smoothstep(0.02, 0.26, L.y) * 0.42;

          vec3 skyRefl = sampleSkyRefl(reflect(-V, N));
          vec3 color = mix(waterBody, skyRefl, clamp(fresnel * 0.92 + 0.05, 0.12, 0.94));

          vec3 H = normalize(L + V);
          float spec = pow(max(dot(N, H), 0.0), 100.0) * 0.4 + pow(max(dot(N, H), 0.0), 520.0) * 3.4;
          color += uSunColor * spec * smoothstep(0.0, 0.14, L.y);

          float foamNoise = fbm(vWorldPos.xz * 1.8 + vec2(0.0, uTime * 0.36));
          float crestFoam = smoothstep(0.74, 0.96, vWaveCrest * 0.58 + foamNoise * 0.54) * 0.34;
          vec3 foamCol = mix(vec3(0.94, 0.96, 0.98), uSkyHorizon, 0.45);
          color = mix(color, foamCol, crestFoam);

          if (uBiolum > 0.01) {
            color += vec3(0.05, 0.78, 0.96) * crestFoam * uBiolum * 0.65;
          }

          float dist = length(cameraPosition - vWorldPos);
          float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
          color = mix(color, uFogColor, clamp(fogFactor, 0.0, 1.0));

          gl_FragColor = vec4(color, 0.97);
        }
      `,
    });

    this.offshoreMesh = new THREE.Mesh(offshoreGeo, offshoreMat);
    this.offshoreMesh.renderOrder = 2;
    scene.add(this.offshoreMesh);
  }

  public triggerBigWave(): void {
    this.waterSim.triggerBigWave();
  }

  public isBigWaveActive(): boolean {
    return this.waterSim.isBigWaveActive();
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
    biolum: number,
    sunsetMix: number,
    skyTint: THREE.Color,
    skyBrightness: number
  ): void {
    // Advance real shallow-water fluid physics + coupled hydraulic sand erosion & wetting!
    const simResult = this.waterSim.step(
      elapsed,
      dt,
      this.sandField.height,
      this.sandField.wetness,
      this.sandField.compaction,
      this.sandField.gridSize
    );

    if (simResult.sandDirty && simResult.maxSX >= simResult.minSX) {
      this.sandField.markDirty(simResult.minSX, simResult.maxSX, simResult.minSZ, simResult.maxSZ);
    }

    // Sync the 181x181 live water mesh vertices directly to the extrapolated physical water surface!
    const posAttr = this.coveWaterGeo.attributes.position as THREE.BufferAttribute;
    const pos = posAttr.array as Float32Array;
    const surf = this.waterSim.surfaceH;
    const count = surf.length;
    for (let i = 0; i < count; i++) {
      pos[i * 3 + 1] = surf[i];
    }
    posAttr.needsUpdate = true;

    for (const u of [this.coveUniforms, this.offshoreUniforms]) {
      u.uTime.value = elapsed;
      (u.uSunDir.value as THREE.Vector3).copy(sunDir);
      (u.uSunColor.value as THREE.Color).copy(sunColor);
      (u.uSkyZenith.value as THREE.Color).copy(skyZenith);
      (u.uSkyHorizon.value as THREE.Color).copy(skyHorizon);
      (u.uWaterShallow.value as THREE.Color).copy(waterShallow);
      (u.uWaterDeep.value as THREE.Color).copy(waterDeep);
      (u.uFogColor.value as THREE.Color).copy(fogColor);
      u.uFogDensity.value = fogDensity;
      u.uWaveSurge.value = simResult.surge;
      u.uBiolum.value = biolum;
      u.uSunsetMix.value = sunsetMix;
      (u.uSkyTint.value as THREE.Color).copy(skyTint);
      u.uSkyBrightness.value = skyBrightness;
    }
  }
}
