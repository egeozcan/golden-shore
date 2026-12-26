import * as THREE from 'three';
import type { TimeOfDay } from '../types';
import type { LoadedTextures } from './TextureLoader';

interface SkyPreset {
  sunElevationDeg: number;
  sunAzimuthDeg: number;
  sunsetMix: number;
  skyTint: THREE.Color;
  skyBrightness: number;
  zenithColor: THREE.Color;
  horizonColor: THREE.Color;
  waterShallow: THREE.Color;
  waterDeep: THREE.Color;
  sunLightColor: THREE.Color;
  sunIntensity: number;
  hemiSkyColor: THREE.Color;
  hemiGroundColor: THREE.Color;
  hemiIntensity: number;
  fogColor: THREE.Color;
  fogDensity: number;
  starIntensity: number;
  biolumIntensity: number;
  lanternIntensity: number;
  exposure: number;
}

const PRESETS: Record<TimeOfDay, SkyPreset> = {
  morning: {
    sunElevationDeg: 28,
    sunAzimuthDeg: 42,
    sunsetMix: 0.25,
    skyTint: new THREE.Color('#fff5e8'),
    skyBrightness: 1.02,
    zenithColor: new THREE.Color('#4a95d6'),
    horizonColor: new THREE.Color('#f6e2cb'),
    waterShallow: new THREE.Color('#34c4ba'),
    waterDeep: new THREE.Color('#0f6b88'),
    sunLightColor: new THREE.Color('#ffeed4'),
    sunIntensity: 2.2,
    hemiSkyColor: new THREE.Color('#a8d6f5'),
    hemiGroundColor: new THREE.Color('#c99f6c'),
    hemiIntensity: 0.70,
    fogColor: new THREE.Color('#e8decb'),
    fogDensity: 0.0058,
    starIntensity: 0.0,
    biolumIntensity: 0.0,
    lanternIntensity: 0.0,
    exposure: 0.99,
  },
  noon: {
    sunElevationDeg: 46,
    sunAzimuthDeg: -34,
    sunsetMix: 0.0,
    skyTint: new THREE.Color('#ffffff'),
    skyBrightness: 1.05,
    zenithColor: new THREE.Color('#2d7ec8'),
    horizonColor: new THREE.Color('#d4e7f0'),
    waterShallow: new THREE.Color('#32c6be'),
    waterDeep: new THREE.Color('#0e6e8e'),
    sunLightColor: new THREE.Color('#fff7e8'),
    sunIntensity: 2.22,
    hemiSkyColor: new THREE.Color('#a6d4f2'),
    hemiGroundColor: new THREE.Color('#c29864'),
    hemiIntensity: 0.68,
    fogColor: new THREE.Color('#cfe1ea'),
    fogDensity: 0.0046,
    starIntensity: 0.0,
    biolumIntensity: 0.0,
    lanternIntensity: 0.0,
    exposure: 0.98,
  },
  sunset: {
    sunElevationDeg: 14,
    sunAzimuthDeg: -140,
    sunsetMix: 1.0,
    skyTint: new THREE.Color('#ffdfb8'),
    skyBrightness: 1.08,
    zenithColor: new THREE.Color('#c44d38'),
    horizonColor: new THREE.Color('#ff9d38'),
    // Deep cool coastal marine indigo-teal depths contrasting with molten golden-amber sky Fresnel reflections!
    waterShallow: new THREE.Color('#1b5268'),
    waterDeep: new THREE.Color('#091e3a'),
    sunLightColor: new THREE.Color('#ffab4e'),
    sunIntensity: 2.38,
    hemiSkyColor: new THREE.Color('#f0a274'),
    hemiGroundColor: new THREE.Color('#784e34'),
    hemiIntensity: 0.68,
    fogColor: new THREE.Color('#e29a68'),
    fogDensity: 0.0062,
    starIntensity: 0.1,
    biolumIntensity: 0.04,
    lanternIntensity: 1.3,
    exposure: 1.02,
  },
  twilight: {
    sunElevationDeg: 28,
    sunAzimuthDeg: -38,
    sunsetMix: 0.45,
    skyTint: new THREE.Color('#2c4d8a'),
    skyBrightness: 0.48,
    zenithColor: new THREE.Color('#132447'),
    horizonColor: new THREE.Color('#2c4b7d'),
    waterShallow: new THREE.Color('#183f59'),
    waterDeep: new THREE.Color('#081a33'),
    sunLightColor: new THREE.Color('#b8d6ff'),
    sunIntensity: 1.55,
    hemiSkyColor: new THREE.Color('#5379bd'),
    hemiGroundColor: new THREE.Color('#5c5150'),
    hemiIntensity: 1.12,
    fogColor: new THREE.Color('#1b3158'),
    fogDensity: 0.0072,
    starIntensity: 1.0,
    biolumIntensity: 0.85,
    lanternIntensity: 2.8,
    exposure: 1.15,
  },
};

/**
 * Photorealistic Panoramic Coastal Sky & Dynamic PMREM IBL Lighting Rig.
 * Uses real equirectangular Mediterranean day & sunset panoramas so water,
 * wet sand, sea glass, seashells, and pebbles reflect real sunlit clouds & sea horizon!
 */
export class SkySystem {
  public readonly sunLight: THREE.DirectionalLight;
  public readonly hemiLight: THREE.HemisphereLight;
  public readonly fillLight: THREE.DirectionalLight;
  public readonly castleGlowLight: THREE.PointLight;
  public readonly sunDirection = new THREE.Vector3();

  public currentTimeOfDay: TimeOfDay = 'noon';
  public biolumIntensity = 0;
  public lanternIntensity = 0;

  private readonly scene: THREE.Scene;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly skyMesh: THREE.Mesh;
  private readonly skyMaterial: THREE.ShaderMaterial;
  private readonly pmremGenerator: THREE.PMREMGenerator;
  private readonly envScene: THREE.Scene;
  private readonly envSkyMesh: THREE.Mesh;
  private readonly cubeRenderTarget: THREE.WebGLCubeRenderTarget;
  private readonly cubeCamera: THREE.CubeCamera;
  private currentEnvRT: THREE.WebGLRenderTarget | null = null;

  private readonly uniforms: Record<string, THREE.IUniform>;
  private fromPreset: SkyPreset = PRESETS.noon;
  private toPreset: SkyPreset = PRESETS.noon;
  private transitionT = 1;
  private envNeedsUpdate = true;
  private envUpdateCooldown = 0;

  constructor(scene: THREE.Scene, renderer: THREE.WebGLRenderer, textures: LoadedTextures) {
    this.scene = scene;
    this.renderer = renderer;

    this.uniforms = {
      uTime: { value: 0 },
      uSkyDay: { value: textures.skyDay },
      uSkySunset: { value: textures.skySunset },
      uSunsetMix: { value: 0 },
      uSkyTint: { value: PRESETS.noon.skyTint.clone() },
      uSkyBrightness: { value: 1.05 },
      uStarIntensity: { value: 0 },
      uZenithColor: { value: PRESETS.noon.zenithColor.clone() },
      uHorizonColor: { value: PRESETS.noon.horizonColor.clone() },
      uWaterShallow: { value: PRESETS.noon.waterShallow.clone() },
      uWaterDeep: { value: PRESETS.noon.waterDeep.clone() },
    };

    const skyGeo = new THREE.SphereGeometry(220, 48, 32);
    this.skyMaterial = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: this.uniforms,
      vertexShader: /* glsl */ `
        varying vec3 vWorldDir;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldDir = normalize(position);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform sampler2D uSkyDay;
        uniform sampler2D uSkySunset;
        uniform float uSunsetMix;
        uniform vec3 uSkyTint;
        uniform float uSkyBrightness;
        uniform float uStarIntensity;
        varying vec3 vWorldDir;

        float hash21(vec2 p) {
          p = fract(p * vec2(234.34, 435.345));
          p += dot(p, p + 34.23);
          return fract(p.x * p.y);
        }

        void main() {
          vec3 dir = normalize(vWorldDir);
          float u = atan(dir.x, dir.z) / 6.2831853 + 0.5 + uTime * 0.0012;
          // Slightly lower horizon band so sky fills cleanly behind the coastal headland
          float v = asin(clamp(dir.y, -1.0, 1.0)) / 3.14159265 + 0.55;
          vec2 uv = vec2(fract(u), clamp(v, 0.002, 0.998));

          vec3 dayCol = texture2D(uSkyDay, uv).rgb;
          vec3 sunCol = texture2D(uSkySunset, uv).rgb;
          vec3 sky = mix(dayCol, sunCol, uSunsetMix) * uSkyTint * uSkyBrightness;

          // Twinkling coastal night stars during twilight
          if (uStarIntensity > 0.02 && dir.y > 0.04) {
            vec2 starCell = floor((dir.xz / (dir.y + 0.5)) * 185.0);
            float rnd = hash21(starCell);
            if (rnd > 0.9915) {
              float twinkle = 0.55 + 0.45 * sin(uTime * (2.2 + rnd * 9.0) + rnd * 80.0);
              float vis = smoothstep(0.05, 0.35, dir.y) * uStarIntensity;
              sky += vec3(0.95, 0.97, 1.0) * twinkle * vis * 1.65;
            }
          }

          gl_FragColor = vec4(sky, 1.0);
        }
      `,
    });

    this.skyMesh = new THREE.Mesh(skyGeo, this.skyMaterial);
    this.skyMesh.renderOrder = -100;
    this.scene.add(this.skyMesh);

    // Offscreen sky-only scene for crisp PMREM IBL reflections
    this.envScene = new THREE.Scene();
    this.envSkyMesh = new THREE.Mesh(new THREE.SphereGeometry(50, 24, 16), this.skyMaterial);
    this.envScene.add(this.envSkyMesh);

    this.pmremGenerator = new THREE.PMREMGenerator(this.renderer);
    this.pmremGenerator.compileCubemapShader();
    this.cubeRenderTarget = new THREE.WebGLCubeRenderTarget(128, {
      type: THREE.HalfFloatType,
      generateMipmaps: true,
      minFilter: THREE.LinearMipmapLinearFilter,
    });
    this.cubeCamera = new THREE.CubeCamera(0.1, 100, this.cubeRenderTarget);

    // Primary Sun / Moon directional light with ultra-crisp 2048x2048 PCFSoft shadows
    this.sunLight = new THREE.DirectionalLight('#fff9ed', 2.65);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.width = 2048;
    this.sunLight.shadow.mapSize.height = 2048;
    this.sunLight.shadow.camera.near = 2;
    this.sunLight.shadow.camera.far = 65;
    const d = 14.5;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0003;
    this.sunLight.shadow.normalBias = 0.028;
    this.sunLight.shadow.radius = 2.6;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    this.hemiLight = new THREE.HemisphereLight('#a6d4f2', '#c79f6b', 0.74);
    this.scene.add(this.hemiLight);

    // Soft ocean-side bounce fill light
    this.fillLight = new THREE.DirectionalLight('#9ad9ee', 0.35);
    this.fillLight.position.set(0, 5, 18);
    this.scene.add(this.fillLight);

    // Warm architectural twilight/sunset bounce light illuminating the hero sandcastle centerpiece!
    this.castleGlowLight = new THREE.PointLight('#ffbe70', 0, 14, 1.5);
    this.castleGlowLight.position.set(0, 2.7, 1.1);
    this.scene.add(this.castleGlowLight);

    this.scene.fog = new THREE.FogExp2(PRESETS.noon.fogColor.getHex(), PRESETS.noon.fogDensity);
    this.applyPresetInstant('noon');
  }

  public setTimeOfDay(tod: TimeOfDay, instant = false): void {
    if (instant) {
      this.applyPresetInstant(tod);
      return;
    }
    if (this.currentTimeOfDay === tod && this.transitionT >= 1) return;
    this.fromPreset = this.sampleCurrentPreset();
    this.toPreset = PRESETS[tod];
    this.currentTimeOfDay = tod;
    this.transitionT = 0;
    this.envNeedsUpdate = true;
  }

  public cycleTimeOfDay(): TimeOfDay {
    const order: TimeOfDay[] = ['morning', 'noon', 'sunset', 'twilight'];
    const next = order[(order.indexOf(this.currentTimeOfDay) + 1) % order.length];
    this.setTimeOfDay(next);
    return next;
  }

  private applyPresetInstant(tod: TimeOfDay): void {
    this.currentTimeOfDay = tod;
    this.fromPreset = PRESETS[tod];
    this.toPreset = PRESETS[tod];
    this.transitionT = 1;
    this.applyInterpolated(1);
    this.rebuildEnvironmentMap();
  }

  private sampleCurrentPreset(): SkyPreset {
    const t = Math.min(1, this.transitionT);
    const s = t * t * (3 - 2 * t);
    const a = this.fromPreset;
    const b = this.toPreset;
    return {
      sunElevationDeg: THREE.MathUtils.lerp(a.sunElevationDeg, b.sunElevationDeg, s),
      sunAzimuthDeg: THREE.MathUtils.lerp(a.sunAzimuthDeg, b.sunAzimuthDeg, s),
      sunsetMix: THREE.MathUtils.lerp(a.sunsetMix, b.sunsetMix, s),
      skyTint: a.skyTint.clone().lerp(b.skyTint, s),
      skyBrightness: THREE.MathUtils.lerp(a.skyBrightness, b.skyBrightness, s),
      zenithColor: a.zenithColor.clone().lerp(b.zenithColor, s),
      horizonColor: a.horizonColor.clone().lerp(b.horizonColor, s),
      waterShallow: a.waterShallow.clone().lerp(b.waterShallow, s),
      waterDeep: a.waterDeep.clone().lerp(b.waterDeep, s),
      sunLightColor: a.sunLightColor.clone().lerp(b.sunLightColor, s),
      sunIntensity: THREE.MathUtils.lerp(a.sunIntensity, b.sunIntensity, s),
      hemiSkyColor: a.hemiSkyColor.clone().lerp(b.hemiSkyColor, s),
      hemiGroundColor: a.hemiGroundColor.clone().lerp(b.hemiGroundColor, s),
      hemiIntensity: THREE.MathUtils.lerp(a.hemiIntensity, b.hemiIntensity, s),
      fogColor: a.fogColor.clone().lerp(b.fogColor, s),
      fogDensity: THREE.MathUtils.lerp(a.fogDensity, b.fogDensity, s),
      starIntensity: THREE.MathUtils.lerp(a.starIntensity, b.starIntensity, s),
      biolumIntensity: THREE.MathUtils.lerp(a.biolumIntensity, b.biolumIntensity, s),
      lanternIntensity: THREE.MathUtils.lerp(a.lanternIntensity, b.lanternIntensity, s),
      exposure: THREE.MathUtils.lerp(a.exposure, b.exposure, s),
    };
  }

  private applyInterpolated(t: number): void {
    const s = t * t * (3 - 2 * t);
    const a = this.fromPreset;
    const b = this.toPreset;

    const elev = THREE.MathUtils.degToRad(THREE.MathUtils.lerp(a.sunElevationDeg, b.sunElevationDeg, s));
    const azim = THREE.MathUtils.degToRad(THREE.MathUtils.lerp(a.sunAzimuthDeg, b.sunAzimuthDeg, s));

    this.sunDirection.set(
      Math.cos(elev) * Math.sin(azim),
      Math.sin(elev),
      Math.cos(elev) * Math.cos(azim)
    ).normalize();

    this.uniforms.uSunsetMix.value = THREE.MathUtils.lerp(a.sunsetMix, b.sunsetMix, s);
    (this.uniforms.uSkyTint.value as THREE.Color).copy(a.skyTint).lerp(b.skyTint, s);
    this.uniforms.uSkyBrightness.value = THREE.MathUtils.lerp(a.skyBrightness, b.skyBrightness, s);
    this.uniforms.uStarIntensity.value = THREE.MathUtils.lerp(a.starIntensity, b.starIntensity, s);
    (this.uniforms.uZenithColor.value as THREE.Color).copy(a.zenithColor).lerp(b.zenithColor, s);
    (this.uniforms.uHorizonColor.value as THREE.Color).copy(a.horizonColor).lerp(b.horizonColor, s);
    (this.uniforms.uWaterShallow.value as THREE.Color).copy(a.waterShallow).lerp(b.waterShallow, s);
    (this.uniforms.uWaterDeep.value as THREE.Color).copy(a.waterDeep).lerp(b.waterDeep, s);

    this.sunLight.position.copy(this.sunDirection).multiplyScalar(30);
    this.sunLight.color.copy(a.sunLightColor).lerp(b.sunLightColor, s);
    this.sunLight.intensity = THREE.MathUtils.lerp(a.sunIntensity, b.sunIntensity, s);

    this.hemiLight.color.copy(a.hemiSkyColor).lerp(b.hemiSkyColor, s);
    this.hemiLight.groundColor.copy(a.hemiGroundColor).lerp(b.hemiGroundColor, s);
    this.hemiLight.intensity = THREE.MathUtils.lerp(a.hemiIntensity, b.hemiIntensity, s);

    this.fillLight.color.copy(this.uniforms.uHorizonColor.value as THREE.Color);
    this.fillLight.intensity = THREE.MathUtils.lerp(0.38, 0.52, this.uniforms.uStarIntensity.value as number);

    if (this.scene.fog instanceof THREE.FogExp2) {
      this.scene.fog.color.copy(a.fogColor).lerp(b.fogColor, s);
      this.scene.fog.density = THREE.MathUtils.lerp(a.fogDensity, b.fogDensity, s);
    }

    this.biolumIntensity = THREE.MathUtils.lerp(a.biolumIntensity, b.biolumIntensity, s);
    this.lanternIntensity = THREE.MathUtils.lerp(a.lanternIntensity, b.lanternIntensity, s);
    this.castleGlowLight.intensity = this.lanternIntensity * 1.45;
    this.renderer.toneMappingExposure = THREE.MathUtils.lerp(a.exposure, b.exposure, s);
  }

  private rebuildEnvironmentMap(): void {
    this.cubeCamera.update(this.renderer, this.envScene);
    const nextEnv = this.pmremGenerator.fromCubemap(this.cubeRenderTarget.texture);
    this.scene.environment = nextEnv.texture;
    if (this.currentEnvRT) {
      this.currentEnvRT.dispose();
    }
    this.currentEnvRT = nextEnv;
    this.envNeedsUpdate = false;
  }

  public getAtmosphere(): {
    zenith: THREE.Color;
    horizon: THREE.Color;
    waterShallow: THREE.Color;
    waterDeep: THREE.Color;
    fogColor: THREE.Color;
    fogDensity: number;
    sunsetMix: number;
    skyTint: THREE.Color;
    skyBrightness: number;
  } {
    const fog = this.scene.fog instanceof THREE.FogExp2 ? this.scene.fog : null;
    return {
      zenith: this.uniforms.uZenithColor.value as THREE.Color,
      horizon: this.uniforms.uHorizonColor.value as THREE.Color,
      waterShallow: this.uniforms.uWaterShallow.value as THREE.Color,
      waterDeep: this.uniforms.uWaterDeep.value as THREE.Color,
      fogColor: fog ? fog.color : (this.uniforms.uHorizonColor.value as THREE.Color),
      fogDensity: fog ? fog.density : 0.005,
      sunsetMix: this.uniforms.uSunsetMix.value as number,
      skyTint: this.uniforms.uSkyTint.value as THREE.Color,
      skyBrightness: this.uniforms.uSkyBrightness.value as number,
    };
  }

  public update(elapsed: number, dt: number, cameraPos: THREE.Vector3): void {
    this.uniforms.uTime.value = elapsed;
    this.skyMesh.position.copy(cameraPos);

    if (this.transitionT < 1) {
      this.transitionT = Math.min(1, this.transitionT + dt * 1.45);
      this.applyInterpolated(this.transitionT);
      this.envUpdateCooldown -= dt;
      if (this.envUpdateCooldown <= 0 || this.transitionT >= 1) {
        this.rebuildEnvironmentMap();
        this.envUpdateCooldown = 0.14;
      }
    } else if (this.envNeedsUpdate) {
      this.rebuildEnvironmentMap();
    }
  }
}
