import * as THREE from 'three';
import type { TimeOfDay } from '../types';

interface SkyPreset {
  sunElevationDeg: number;
  sunAzimuthDeg: number;
  zenithColor: THREE.Color;
  horizonColor: THREE.Color;
  sunGlowColor: THREE.Color;
  sunLightColor: THREE.Color;
  sunIntensity: number;
  hemiSkyColor: THREE.Color;
  hemiGroundColor: THREE.Color;
  hemiIntensity: number;
  fogColor: THREE.Color;
  fogDensity: number;
  cloudTint: THREE.Color;
  cloudOpacity: number;
  starIntensity: number;
  biolumIntensity: number;
  lanternIntensity: number;
  exposure: number;
}

const PRESETS: Record<TimeOfDay, SkyPreset> = {
  morning: {
    sunElevationDeg: 26,
    sunAzimuthDeg: 38,
    zenithColor: new THREE.Color('#2d86d6'),
    horizonColor: new THREE.Color('#fde8cf'),
    sunGlowColor: new THREE.Color('#fff2cc'),
    sunLightColor: new THREE.Color('#fff1d6'),
    sunIntensity: 2.25,
    hemiSkyColor: new THREE.Color('#9cd3ff'),
    hemiGroundColor: new THREE.Color('#c89c64'),
    hemiIntensity: 0.78,
    fogColor: new THREE.Color('#f4e2ce'),
    fogDensity: 0.0068,
    cloudTint: new THREE.Color('#fff6ea'),
    cloudOpacity: 0.58,
    starIntensity: 0.0,
    biolumIntensity: 0.0,
    lanternIntensity: 0.0,
    exposure: 1.06,
  },
  noon: {
    sunElevationDeg: 52,
    sunAzimuthDeg: -24,
    zenithColor: new THREE.Color('#1374d4'),
    horizonColor: new THREE.Color('#c8ecff'),
    sunGlowColor: new THREE.Color('#fffbe6'),
    sunLightColor: new THREE.Color('#fffaf0'),
    sunIntensity: 2.45,
    hemiSkyColor: new THREE.Color('#9ed4ff'),
    hemiGroundColor: new THREE.Color('#cca168'),
    hemiIntensity: 0.82,
    fogColor: new THREE.Color('#cfeaf8'),
    fogDensity: 0.0052,
    cloudTint: new THREE.Color('#ffffff'),
    cloudOpacity: 0.5,
    starIntensity: 0.0,
    biolumIntensity: 0.0,
    lanternIntensity: 0.0,
    exposure: 1.05,
  },
  sunset: {
    sunElevationDeg: 11,
    sunAzimuthDeg: -145,
    zenithColor: new THREE.Color('#273b7a'),
    horizonColor: new THREE.Color('#ff8e4d'),
    sunGlowColor: new THREE.Color('#ffd37a'),
    sunLightColor: new THREE.Color('#ff9d54'),
    sunIntensity: 2.55,
    hemiSkyColor: new THREE.Color('#ff9d76'),
    hemiGroundColor: new THREE.Color('#8f5a38'),
    hemiIntensity: 0.74,
    fogColor: new THREE.Color('#f49a6a'),
    fogDensity: 0.0085,
    cloudTint: new THREE.Color('#ffba87'),
    cloudOpacity: 0.65,
    starIntensity: 0.12,
    biolumIntensity: 0.18,
    lanternIntensity: 1.15,
    exposure: 1.08,
  },
  twilight: {
    sunElevationDeg: 22,
    sunAzimuthDeg: -118,
    zenithColor: new THREE.Color('#060d24'),
    horizonColor: new THREE.Color('#1b335c'),
    sunGlowColor: new THREE.Color('#a4d4ff'),
    sunLightColor: new THREE.Color('#8bb8f8'),
    sunIntensity: 1.15,
    hemiSkyColor: new THREE.Color('#244378'),
    hemiGroundColor: new THREE.Color('#1c263b'),
    hemiIntensity: 0.65,
    fogColor: new THREE.Color('#122342'),
    fogDensity: 0.0095,
    cloudTint: new THREE.Color('#324d7a'),
    cloudOpacity: 0.42,
    starIntensity: 1.0,
    biolumIntensity: 1.0,
    lanternIntensity: 2.4,
    exposure: 1.18,
  },
};

export class SkySystem {
  public readonly sunLight: THREE.DirectionalLight;
  public readonly hemiLight: THREE.HemisphereLight;
  public readonly fillLight: THREE.DirectionalLight;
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

  constructor(scene: THREE.Scene, renderer: THREE.WebGLRenderer) {
    this.scene = scene;
    this.renderer = renderer;

    this.uniforms = {
      uTime: { value: 0 },
      uSunDir: { value: new THREE.Vector3(0.4, 0.7, -0.5).normalize() },
      uZenithColor: { value: PRESETS.noon.zenithColor.clone() },
      uHorizonColor: { value: PRESETS.noon.horizonColor.clone() },
      uSunGlowColor: { value: PRESETS.noon.sunGlowColor.clone() },
      uCloudTint: { value: PRESETS.noon.cloudTint.clone() },
      uCloudOpacity: { value: PRESETS.noon.cloudOpacity },
      uStarIntensity: { value: 0 },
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
        uniform vec3 uSunDir;
        uniform vec3 uZenithColor;
        uniform vec3 uHorizonColor;
        uniform vec3 uSunGlowColor;
        uniform vec3 uCloudTint;
        uniform float uCloudOpacity;
        uniform float uStarIntensity;
        varying vec3 vWorldDir;

        float hash21(vec2 p) {
          p = fract(p * vec2(234.34, 435.345));
          p += dot(p, p + 34.23);
          return fract(p.x * p.y);
        }

        float noise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          float a = hash21(i);
          float b = hash21(i + vec2(1.0, 0.0));
          float c = hash21(i + vec2(0.0, 1.0));
          float d = hash21(i + vec2(1.0, 1.0));
          return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
        }

        float fbm(vec2 p) {
          float v = 0.0;
          float a = 0.5;
          mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
          for (int i = 0; i < 5; i++) {
            v += a * noise(p);
            p = rot * p * 2.04 + vec2(17.1, 31.7);
            a *= 0.5;
          }
          return v;
        }

        void main() {
          vec3 dir = normalize(vWorldDir);
          float h = clamp(dir.y, 0.0, 1.0);

          // Rayleigh-inspired vertical sky gradient
          float horizonBand = pow(1.0 - h, 2.8);
          vec3 sky = mix(uZenithColor, uHorizonColor, horizonBand);

          // Subtle lower hemisphere water bounce below horizon
          if (dir.y < 0.0) {
            sky = mix(uHorizonColor, uZenithColor * 0.45, clamp(-dir.y * 3.5, 0.0, 1.0));
          }

          // Mie sun/moon atmospheric scatter + crisp celestial disk
          float sunDot = max(dot(dir, normalize(uSunDir)), 0.0);
          float mieWide = pow(sunDot, 5.0) * 0.42;
          float mieTight = pow(sunDot, 64.0) * 0.85;
          float disk = smoothstep(0.9985, 0.9994, sunDot) * 2.6;
          sky += uSunGlowColor * (mieWide + mieTight + disk);

          // Soft coastal cumulus clouds above horizon
          if (dir.y > 0.02) {
            vec2 cloudUV = dir.xz / (dir.y + 0.22) * 1.15;
            cloudUV += vec2(uTime * 0.0085, uTime * 0.0032);
            float c1 = fbm(cloudUV * 1.35);
            float c2 = fbm(cloudUV * 2.8 - vec2(uTime * 0.005, 0.0));
            float cloudShape = smoothstep(0.46, 0.78, c1 * 0.72 + c2 * 0.28);
            float horizonFade = smoothstep(0.02, 0.19, dir.y);
            // Warm silver-lining toward sun
            vec3 cloudCol = uCloudTint + uSunGlowColor * pow(sunDot, 6.0) * 0.45;
            sky = mix(sky, cloudCol, cloudShape * horizonFade * uCloudOpacity);
          }

          // Twinkling night stars at twilight
          if (uStarIntensity > 0.01 && dir.y > 0.04) {
            vec2 starCell = floor((dir.xz / (dir.y + 0.5)) * 180.0);
            float rnd = hash21(starCell);
            if (rnd > 0.991) {
              float twinkle = 0.6 + 0.4 * sin(uTime * (2.5 + rnd * 10.0) + rnd * 90.0);
              float starVis = smoothstep(0.05, 0.35, dir.y) * uStarIntensity;
              sky += vec3(0.95, 0.97, 1.0) * twinkle * starVis * 1.6;
            }
          }

          gl_FragColor = vec4(sky, 1.0);
        }
      `,
    });

    this.skyMesh = new THREE.Mesh(skyGeo, this.skyMaterial);
    this.skyMesh.renderOrder = -100;
    this.scene.add(this.skyMesh);

    // Offscreen sky-only scene for fast PMREM IBL reflections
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

    // Primary Sun / Moon directional light with ultra-crisp soft shadows
    this.sunLight = new THREE.DirectionalLight('#fffaf0', 3.0);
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
    this.sunLight.shadow.bias = -0.00035;
    this.sunLight.shadow.normalBias = 0.032;
    this.sunLight.shadow.radius = 2.5;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    // Sky + warm golden sand bounce hemisphere light
    this.hemiLight = new THREE.HemisphereLight('#a6ddff', '#e0b77c', 1.0);
    this.scene.add(this.hemiLight);

    // Soft ocean-side bounce fill light (non-shadowing)
    this.fillLight = new THREE.DirectionalLight('#8ce0ff', 0.45);
    this.fillLight.position.set(0, 6, 18);
    this.scene.add(this.fillLight);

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
    const idx = order.indexOf(this.currentTimeOfDay);
    const next = order[(idx + 1) % order.length];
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
      zenithColor: a.zenithColor.clone().lerp(b.zenithColor, s),
      horizonColor: a.horizonColor.clone().lerp(b.horizonColor, s),
      sunGlowColor: a.sunGlowColor.clone().lerp(b.sunGlowColor, s),
      sunLightColor: a.sunLightColor.clone().lerp(b.sunLightColor, s),
      sunIntensity: THREE.MathUtils.lerp(a.sunIntensity, b.sunIntensity, s),
      hemiSkyColor: a.hemiSkyColor.clone().lerp(b.hemiSkyColor, s),
      hemiGroundColor: a.hemiGroundColor.clone().lerp(b.hemiGroundColor, s),
      hemiIntensity: THREE.MathUtils.lerp(a.hemiIntensity, b.hemiIntensity, s),
      fogColor: a.fogColor.clone().lerp(b.fogColor, s),
      fogDensity: THREE.MathUtils.lerp(a.fogDensity, b.fogDensity, s),
      cloudTint: a.cloudTint.clone().lerp(b.cloudTint, s),
      cloudOpacity: THREE.MathUtils.lerp(a.cloudOpacity, b.cloudOpacity, s),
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

    (this.uniforms.uSunDir.value as THREE.Vector3).copy(this.sunDirection);
    (this.uniforms.uZenithColor.value as THREE.Color).copy(a.zenithColor).lerp(b.zenithColor, s);
    (this.uniforms.uHorizonColor.value as THREE.Color).copy(a.horizonColor).lerp(b.horizonColor, s);
    (this.uniforms.uSunGlowColor.value as THREE.Color).copy(a.sunGlowColor).lerp(b.sunGlowColor, s);
    (this.uniforms.uCloudTint.value as THREE.Color).copy(a.cloudTint).lerp(b.cloudTint, s);
    this.uniforms.uCloudOpacity.value = THREE.MathUtils.lerp(a.cloudOpacity, b.cloudOpacity, s);
    this.uniforms.uStarIntensity.value = THREE.MathUtils.lerp(a.starIntensity, b.starIntensity, s);

    this.sunLight.position.copy(this.sunDirection).multiplyScalar(30);
    this.sunLight.color.copy(a.sunLightColor).lerp(b.sunLightColor, s);
    this.sunLight.intensity = THREE.MathUtils.lerp(a.sunIntensity, b.sunIntensity, s);

    this.hemiLight.color.copy(a.hemiSkyColor).lerp(b.hemiSkyColor, s);
    this.hemiLight.groundColor.copy(a.hemiGroundColor).lerp(b.hemiGroundColor, s);
    this.hemiLight.intensity = THREE.MathUtils.lerp(a.hemiIntensity, b.hemiIntensity, s);

    this.fillLight.color.copy(this.uniforms.uHorizonColor.value as THREE.Color);
    this.fillLight.intensity = THREE.MathUtils.lerp(0.5, 0.25, this.uniforms.uStarIntensity.value as number);

    if (this.scene.fog instanceof THREE.FogExp2) {
      this.scene.fog.color.copy(a.fogColor).lerp(b.fogColor, s);
      this.scene.fog.density = THREE.MathUtils.lerp(a.fogDensity, b.fogDensity, s);
    }

    this.biolumIntensity = THREE.MathUtils.lerp(a.biolumIntensity, b.biolumIntensity, s);
    this.lanternIntensity = THREE.MathUtils.lerp(a.lanternIntensity, b.lanternIntensity, s);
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
    fogColor: THREE.Color;
    fogDensity: number;
  } {
    const fog = this.scene.fog instanceof THREE.FogExp2 ? this.scene.fog : null;
    return {
      zenith: this.uniforms.uZenithColor.value as THREE.Color,
      horizon: this.uniforms.uHorizonColor.value as THREE.Color,
      fogColor: fog ? fog.color : (this.uniforms.uHorizonColor.value as THREE.Color),
      fogDensity: fog ? fog.density : 0.006,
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
