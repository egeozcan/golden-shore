import * as THREE from 'three';
import type { LoadedTextures } from './TextureLoader';
import type { PropId, PropInstance, TreasureKind } from '../types';
import type { SandField } from './SandField';
import type { ParticleSystem } from './ParticleSystem';

interface HermitCrab {
  group: THREE.Group;
  legs: THREE.Object3D[];
  claws: THREE.Object3D[];
  x: number;
  z: number;
  targetX: number;
  targetZ: number;
  heading: number;
  pauseTimer: number;
  waveTimer: number;
  walkPhase: number;
}

interface BuriedTreasure {
  kind: TreasureKind;
  x: number;
  z: number;
  buriedY: number;
  found: boolean;
  popProgress: number;
  mesh: THREE.Group;
}

interface FlagClothUniform {
  uTime: { value: number };
}

/**
 * Photorealistic Coastal Cove Environment + Sculpted Organic 3D Beach Props +
 * Living Wildlife (Hermit Crabs, Swooping Seagull) + Buried Hidden Treasures!
 * Zero primitive sphere-chains or rigid cones — true parametric spiral shells,
 * lofted organic starfish, curved spline driftwood, sand-dusted triplanar boulders,
 * and scattered natural tidepool pebbles!
 */
export class PropsAndWildlife {
  public readonly placedProps: PropInstance[] = [];
  public readonly totalTreasures = 6;
  public foundTreasures = 0;

  private readonly scene: THREE.Scene;
  private readonly textures: LoadedTextures;
  private readonly sandField: SandField;
  private readonly particles: ParticleSystem;

  private readonly rockMat: THREE.MeshStandardMaterial;
  private readonly driftwoodMat: THREE.MeshStandardMaterial;
  private readonly shellMat: THREE.MeshPhysicalMaterial;
  private readonly coveLanternLights: THREE.PointLight[] = [];
  private readonly coveLanternFlames: THREE.MeshStandardMaterial[] = [];
  private readonly flagUniforms: FlagClothUniform[] = [];

  private readonly grassMesh: THREE.InstancedMesh;
  private readonly grassUniform = { uTime: { value: 0 } };

  private readonly crabs: HermitCrab[] = [];
  private readonly seagullGroup: THREE.Group;
  private readonly gullLeftWing: THREE.Object3D;
  private readonly gullRightWing: THREE.Object3D;

  private readonly treasures: BuriedTreasure[] = [];
  private propCounter = 0;

  constructor(
    scene: THREE.Scene,
    textures: LoadedTextures,
    sandField: SandField,
    particles: ParticleSystem
  ) {
    this.scene = scene;
    this.textures = textures;
    this.sandField = sandField;
    this.particles = particles;

    // AAA Unreal-style Triplanar Sandstone/Granite Coastal Rock Material:
    // - World-space triplanar mapping (zero UV seams)
    // - Warm beach sand naturally dusted on upward-facing rock ledges!
    // - Dark glossy wet tidal band near sea level!
    this.rockMat = new THREE.MeshStandardMaterial({
      map: textures.rockGranite.albedo,
      normalMap: textures.rockGranite.normal,
      normalScale: new THREE.Vector2(1.4, 1.4),
      roughnessMap: textures.rockGranite.roughness,
      color: new THREE.Color('#c9b59d'),
      roughness: 0.88,
      metalness: 0.02,
      envMapIntensity: 0.72,
    });
    this.rockMat.onBeforeCompile = (shader) => {
      shader.uniforms.uSandDry = { value: textures.sandDry.albedo };
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vRockWP;\nvarying vec3 vRockWN;')
        .replace(
          '#include <worldpos_vertex>',
          /* glsl */ `
          #include <worldpos_vertex>
          vRockWP = (modelMatrix * vec4(transformed, 1.0)).xyz;
          vRockWN = normalize(mat3(modelMatrix) * objectNormal);
          `
        );
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform sampler2D uSandDry;\nvarying vec3 vRockWP;\nvarying vec3 vRockWN;')
        .replace(
          '#include <map_fragment>',
          /* glsl */ `
          vec3 rn = normalize(vRockWN);
          vec3 rb = pow(abs(rn), vec3(4.0));
          rb /= max(0.0001, rb.x + rb.y + rb.z);
          float sc = 0.28;
          vec3 rCol = texture2D(map, vRockWP.zy * sc).rgb * rb.x
                    + texture2D(map, vRockWP.xz * sc).rgb * rb.y
                    + texture2D(map, vRockWP.xy * sc).rgb * rb.z;
          // Stratified coastal limestone bands
          float band = sin(vRockWP.y * 5.4 + sin(vRockWP.x * 0.9) * 1.3) * 0.07;
          rCol *= vec3(0.84, 0.78, 0.69) + band;

          // Warm golden beach sand dusted onto upward-facing rock ledges!
          vec3 sandDust = texture2D(uSandDry, vRockWP.xz * 0.8).rgb * vec3(0.95, 0.84, 0.67);
          float dustMask = smoothstep(0.62, 0.90, rn.y) * smoothstep(0.35, 1.5, vRockWP.y);
          rCol = mix(rCol, sandDust, dustMask * 0.68);

          // Dark wet coastal tideline near water level!
          float tideWet = smoothstep(0.55, -0.05, vRockWP.y);
          rCol *= mix(1.0, 0.52, tideWet);

          diffuseColor.rgb = rCol;
          `
        )
        .replace(
          '#include <roughnessmap_fragment>',
          /* glsl */ `
          float roughnessFactor = roughness;
          float tideWetR = smoothstep(0.55, -0.05, vRockWP.y);
          roughnessFactor = mix(0.88, 0.20, tideWetR);
          `
        );
    };

    // Photorealistic Sun-Bleached Driftwood Material
    const woodAlb = textures.driftwood.albedo.clone();
    woodAlb.repeat.set(2.0, 2.0);
    woodAlb.needsUpdate = true;
    const woodNorm = textures.driftwood.normal.clone();
    woodNorm.repeat.set(2.0, 2.0);
    woodNorm.needsUpdate = true;
    const woodRough = textures.driftwood.roughness.clone();
    woodRough.repeat.set(2.0, 2.0);
    woodRough.needsUpdate = true;

    this.driftwoodMat = new THREE.MeshStandardMaterial({
      map: woodAlb,
      normalMap: woodNorm,
      normalScale: new THREE.Vector2(1.3, 1.3),
      roughnessMap: woodRough,
      color: new THREE.Color('#c7ad8d'),
      roughness: 0.86,
      metalness: 0.0,
    });

    // Photorealistic Pearlescent Seashell Material
    this.shellMat = new THREE.MeshPhysicalMaterial({
      map: textures.shellNacre.albedo,
      normalMap: textures.shellNacre.normal,
      normalScale: new THREE.Vector2(1.15, 1.15),
      roughnessMap: textures.shellNacre.roughness,
      color: new THREE.Color('#f7e8dc'),
      roughness: 0.24,
      clearcoat: 0.65,
      clearcoatRoughness: 0.16,
      iridescence: 0.42,
      iridescenceIOR: 1.35,
    });

    this.buildCoastalCoveRocks();
    this.buildShorelinePebbles();
    this.grassMesh = this.buildCoastalDuneGrass();
    this.buildCoveLanternsAndDriftwood();
    this.spawnHermitCrabs();

    const gull = this.buildSeagull();
    this.seagullGroup = gull.group;
    this.gullLeftWing = gull.leftWing;
    this.gullRightWing = gull.rightWing;
    this.scene.add(this.seagullGroup);

    this.spawnBuriedTreasures();
  }

  /** Sculpted stratified coastal sandstone/granite cove outcrops */
  private buildCoastalCoveRocks(): void {
    const rockSpecs = [
      { x: -12.6, z: -9.6, sx: 4.5, sy: 2.9, sz: 3.8, ry: 0.5 },
      { x: -13.2, z: -4.2, sx: 3.8, sy: 2.2, sz: 3.9, ry: 1.2 },
      { x: -12.9, z: 1.5, sx: 3.5, sy: 1.65, sz: 3.3, ry: 2.1 },
      { x: -12.3, z: 6.4, sx: 3.2, sy: 1.15, sz: 3.0, ry: 0.8 },
      { x: -15.0, z: 10.6, sx: 4.8, sy: 1.7, sz: 4.4, ry: 1.7 },
      { x: 12.8, z: -9.4, sx: 4.6, sy: 3.1, sz: 4.0, ry: 2.5 },
      { x: 13.3, z: -3.6, sx: 3.9, sy: 2.1, sz: 3.6, ry: 0.9 },
      { x: 12.8, z: 2.2, sx: 3.3, sy: 1.6, sz: 3.2, ry: 1.4 },
      { x: 12.5, z: 6.9, sx: 3.2, sy: 1.1, sz: 2.9, ry: 2.8 },
      { x: 15.4, z: 11.4, sx: 4.9, sy: 1.65, sz: 4.6, ry: 0.3 },
      { x: -7.5, z: -12.5, sx: 4.0, sy: 2.0, sz: 3.0, ry: 0.4 },
      { x: -1.8, z: -13.2, sx: 4.7, sy: 2.2, sz: 3.2, ry: 1.1 },
      { x: 4.6, z: -12.9, sx: 4.2, sy: 2.15, sz: 3.3, ry: 2.2 },
      { x: 9.2, z: -11.7, sx: 3.7, sy: 2.4, sz: 3.0, ry: 0.7 },
      { x: -9.6, z: 5.3, sx: 1.2, sy: 0.52, sz: 1.0, ry: 1.6 },
      { x: 9.8, z: 4.9, sx: 1.3, sy: 0.58, sz: 1.08, ry: 0.4 },
      { x: -8.9, z: -8.6, sx: 1.45, sy: 0.72, sz: 1.2, ry: 2.3 },
      { x: 8.7, z: -8.2, sx: 1.55, sy: 0.78, sz: 1.3, ry: 0.9 },
    ];

    rockSpecs.forEach((spec, idx) => {
      const geo = new THREE.IcosahedronGeometry(1.0, 4);
      const pos = geo.attributes.position as THREE.BufferAttribute;
      const v = new THREE.Vector3();
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i);
        // Stratified coastal limestone terraces + natural angular rock facets
        const n1 = Math.sin(v.x * 2.8 + idx * 1.7) * Math.cos(v.y * 2.5 - idx) * Math.sin(v.z * 3.1 + idx * 0.8);
        const n2 = Math.sin(v.x * 6.8 - v.z * 6.1 + idx) * 0.06;
        const shelf = Math.sin(v.y * 7.5 + n1 * 1.6) * 0.065;
        v.multiplyScalar(1.0 + n1 * 0.2 + n2 + shelf);
        if (v.y < -0.2) v.y *= 0.6;
        pos.setXYZ(i, v.x, v.y, v.z);
      }
      geo.computeVertexNormals();

      const mesh = new THREE.Mesh(geo, this.rockMat);
      const sandY = this.sandField.getHeightAt(
        THREE.MathUtils.clamp(spec.x, -11.5, 11.5),
        THREE.MathUtils.clamp(spec.z, -11.5, 11.5)
      );
      mesh.position.set(spec.x, sandY + spec.sy * 0.2 - 0.36, spec.z);
      mesh.scale.set(spec.sx, spec.sy, spec.sz);
      mesh.rotation.y = spec.ry;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.scene.add(mesh);
    });
  }

  /** Scattered smooth water-worn coastal pebbles along the wet tideline & rock bases */
  private buildShorelinePebbles(): void {
    const pebbleGeo = new THREE.IcosahedronGeometry(0.11, 2);
    pebbleGeo.scale(1.35, 0.52, 1.0);
    const pebbleMat = new THREE.MeshPhysicalMaterial({
      color: '#ffffff',
      roughness: 0.28,
      metalness: 0.02,
      clearcoat: 0.45,
      clearcoatRoughness: 0.22,
    });
    const count = 95;
    const mesh = new THREE.InstancedMesh(pebbleGeo, pebbleMat, count);
    const dummy = new THREE.Object3D();
    const palette = [
      new THREE.Color('#7a7772'),
      new THREE.Color('#b5a38d'),
      new THREE.Color('#525861'),
      new THREE.Color('#d6cab7'),
      new THREE.Color('#9e7c62'),
      new THREE.Color('#697173'),
    ];

    for (let i = 0; i < count; i++) {
      // Cluster near rocks and gentle shoreline edges
      let wx: number;
      let wz: number;
      if (i < 55) {
        wx = (Math.random() - 0.5) * 19.5;
        wz = 4.2 + Math.random() * 2.4 - 0.015 * wx * wx;
      } else {
        const side = i % 2 === 0 ? -1 : 1;
        wx = side * (7.5 + Math.random() * 3.2);
        wz = -8.5 + Math.random() * 13.0;
      }
      const wy = this.sandField.getHeightAt(wx, wz) + 0.012;
      const s = 0.55 + Math.random() * 1.15;
      dummy.position.set(wx, wy, wz);
      dummy.rotation.set((Math.random() - 0.5) * 0.25, Math.random() * Math.PI * 2, (Math.random() - 0.5) * 0.25);
      dummy.scale.set(s * (0.85 + Math.random() * 0.4), s, s * (0.8 + Math.random() * 0.4));
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      mesh.setColorAt(i, palette[i % palette.length]);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.scene.add(mesh);
  }

  /** Lush wind-swaying coastal sea-oats & marram grass tufts */
  private buildCoastalDuneGrass(): THREE.InstancedMesh {
    const bladeGeo = new THREE.PlaneGeometry(0.065, 0.92, 1, 6);
    bladeGeo.translate(0, 0.46, 0);
    const pos = bladeGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      const t = y / 0.92;
      pos.setX(i, pos.getX(i) * (1.0 - t * 0.92));
      pos.setZ(i, t * t * 0.34);
    }
    bladeGeo.computeVertexNormals();

    const grassMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#7a8e4b'),
      roughness: 0.78,
      metalness: 0.0,
      side: THREE.DoubleSide,
    });
    grassMat.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = this.grassUniform.uTime;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nuniform float uTime;\nvarying float vBladeH;')
        .replace(
          '#include <begin_vertex>',
          /* glsl */ `
          #include <begin_vertex>
          vBladeH = clamp(position.y / 0.92, 0.0, 1.0);
          vec4 instWP = instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
          float breeze = sin(uTime * 1.85 + instWP.x * 0.6 + instWP.z * 0.45) * 0.17;
          float gust = cos(uTime * 3.1 + instWP.x * 1.3) * 0.05;
          transformed.x += (breeze + gust) * vBladeH * vBladeH;
          transformed.z += breeze * 0.35 * vBladeH * vBladeH;
          `
        );
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying float vBladeH;')
        .replace(
          '#include <color_fragment>',
          /* glsl */ `
          #include <color_fragment>
          vec3 rootCol = vec3(0.22, 0.32, 0.15);
          vec3 midCol = vec3(0.46, 0.56, 0.26);
          vec3 tipCol = vec3(0.84, 0.78, 0.48);
          vec3 grad = mix(rootCol, midCol, smoothstep(0.0, 0.45, vBladeH));
          grad = mix(grad, tipCol, smoothstep(0.5, 1.0, vBladeH));
          diffuseColor.rgb = grad;
          `
        );
    };

    const count = 420;
    const mesh = new THREE.InstancedMesh(bladeGeo, grassMat, count);
    const dummy = new THREE.Object3D();
    const clumpCenters = [
      [-9.4, -9.0], [-7.2, -10.2], [-4.5, -10.8], [-1.5, -11.0], [1.9, -10.9],
      [5.2, -10.4], [8.4, -9.3], [-10.4, -6.2], [10.4, -6.0], [-10.1, -2.5], [10.2, -2.2],
      [-8.5, -7.8], [8.3, -7.5], [-3.2, -9.8], [3.6, -9.9], [-6.0, -9.5], [6.2, -9.5],
    ];

    for (let i = 0; i < count; i++) {
      const clump = clumpCenters[i % clumpCenters.length];
      const ang = Math.random() * Math.PI * 2;
      const rad = Math.pow(Math.random(), 0.7) * 0.95;
      const wx = clump[0] + Math.cos(ang) * rad;
      const wz = clump[1] + Math.sin(ang) * rad;
      const wy = this.sandField.getHeightAt(wx, wz) - 0.08;

      dummy.position.set(wx, wy, wz);
      dummy.rotation.set((Math.random() - 0.5) * 0.38, Math.random() * Math.PI * 2, (Math.random() - 0.5) * 0.32);
      const s = 0.65 + Math.random() * 0.85;
      dummy.scale.set(s, s * (0.8 + Math.random() * 0.55), s);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.scene.add(mesh);
    return mesh;
  }

  /** Twisted organic spline driftwood branches & warm coastal lanterns */
  private buildCoveLanternsAndDriftwood(): void {
    const makeDriftBranch = (pts: THREE.Vector3[], rBase: number) => {
      const curve = new THREE.CatmullRomCurve3(pts);
      const geo = new THREE.TubeGeometry(curve, 24, rBase, 10, false);
      // Organic knotty taper along branch
      const pos = geo.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) {
        const ring = Math.floor(i / 11);
        const u = ring / 24;
        const center = curve.getPoint(Math.min(1, u));
        const taper = 1.0 - Math.pow(u, 1.4) * 0.68 + Math.sin(u * 14) * 0.08;
        pos.setXYZ(
          i,
          center.x + (pos.getX(i) - center.x) * taper,
          center.y + (pos.getY(i) - center.y) * taper,
          center.z + (pos.getZ(i) - center.z) * taper
        );
      }
      geo.computeVertexNormals();
      const m = new THREE.Mesh(geo, this.driftwoodMat);
      m.castShadow = true;
      m.receiveShadow = true;
      return m;
    };

    const log1 = makeDriftBranch(
      [
        new THREE.Vector3(-9.8, 0.9, -7.2),
        new THREE.Vector3(-8.8, 0.84, -6.9),
        new THREE.Vector3(-7.7, 0.78, -7.15),
        new THREE.Vector3(-6.8, 0.82, -6.65),
      ],
      0.16
    );
    const log2 = makeDriftBranch(
      [
        new THREE.Vector3(7.4, 0.78, -6.2),
        new THREE.Vector3(8.5, 0.84, -5.6),
        new THREE.Vector3(9.5, 0.92, -5.85),
        new THREE.Vector3(10.3, 1.02, -5.2),
      ],
      0.14
    );
    this.scene.add(log1, log2);

    const lanternSpots = [
      { x: -8.9, z: -2.4 },
      { x: 8.9, z: -2.6 },
      { x: 0.4, z: -9.4 },
    ];
    for (const sp of lanternSpots) {
      const { group, light, flameMat } = this.createLanternMesh(true);
      const y = this.sandField.getHeightAt(sp.x, sp.z);
      group.position.set(sp.x, y - 0.06, sp.z);
      this.scene.add(group);
      this.coveLanternLights.push(light);
      this.coveLanternFlames.push(flameMat);
    }
  }

  private createLanternMesh(tallPost: boolean): {
    group: THREE.Group;
    light: THREE.PointLight;
    flameMat: THREE.MeshStandardMaterial;
  } {
    const group = new THREE.Group();
    const h = tallPost ? 1.52 : 0.42;

    if (tallPost) {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.068, h, 10), this.driftwoodMat);
      post.position.y = h * 0.5;
      post.castShadow = true;
      group.add(post);

      const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.036, 0.42, 8), this.driftwoodMat);
      arm.rotation.z = Math.PI / 2;
      arm.position.set(0.18, h - 0.08, 0);
      group.add(arm);
    }

    const lanternHead = new THREE.Group();
    lanternHead.position.set(tallPost ? 0.34 : 0, tallPost ? h - 0.32 : 0.24, 0);

    const frameMat = new THREE.MeshStandardMaterial({
      color: '#46372a',
      roughness: 0.55,
      metalness: 0.45,
    });
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.18, 0.055, 8), frameMat);
    base.position.y = -0.17;
    lanternHead.add(base);

    const cap = new THREE.Mesh(new THREE.ConeGeometry(0.21, 0.13, 8), frameMat);
    cap.position.y = 0.21;
    cap.castShadow = true;
    lanternHead.add(cap);

    const glassMat = new THREE.MeshPhysicalMaterial({
      color: '#fff6de',
      roughness: 0.15,
      transmission: 0.72,
      thickness: 0.18,
      transparent: true,
      opacity: 0.8,
    });
    const glass = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.12, 0.31, 8), glassMat);
    lanternHead.add(glass);

    const flameMat = new THREE.MeshStandardMaterial({
      color: '#ffe599',
      emissive: new THREE.Color('#ffaa33'),
      emissiveIntensity: 0.35,
      roughness: 0.2,
    });
    const flame = new THREE.Mesh(new THREE.SphereGeometry(0.06, 10, 10), flameMat);
    lanternHead.add(flame);

    const light = new THREE.PointLight('#ffab4c', 0, tallPost ? 11.5 : 7.8, 1.8);
    lanternHead.add(light);

    group.add(lanternHead);
    return { group, light, flameMat };
  }

  /** Realistic sculpted beach hermit crabs using true parametric spiral shells! */
  private spawnHermitCrabs(): void {
    const startPositions = [
      { x: -5.4, z: 3.1 },
      { x: 5.5, z: 2.7 },
      { x: 1.6, z: -5.4 },
    ];
    const crabShellMat = new THREE.MeshPhysicalMaterial({
      color: '#c95c3a',
      roughness: 0.32,
      metalness: 0.04,
      clearcoat: 0.45,
    });
    const eyeMat = new THREE.MeshStandardMaterial({ color: '#111214', roughness: 0.08 });

    for (const sp of startPositions) {
      const group = new THREE.Group();

      // Real parametric spiral shell home!
      const shell = this.createSpiralConchMesh(0.46);
      shell.position.set(0, 0.17, -0.1);
      shell.rotation.set(0.28, Math.PI * 0.9, 0.22);
      group.add(shell);

      const body = new THREE.Mesh(new THREE.SphereGeometry(0.125, 14, 12), crabShellMat);
      body.scale.set(1.05, 0.65, 1.15);
      body.position.set(0, 0.1, 0.1);
      body.castShadow = true;
      group.add(body);

      for (const sx of [-0.055, 0.055]) {
        const stalk = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.014, 0.085, 6), crabShellMat);
        stalk.position.set(sx, 0.17, 0.18);
        stalk.rotation.x = 0.28;
        group.add(stalk);
        const eye = new THREE.Mesh(new THREE.SphereGeometry(0.02, 8, 8), eyeMat);
        eye.position.set(sx, 0.215, 0.2);
        group.add(eye);
      }

      const legs: THREE.Object3D[] = [];
      for (const side of [-1, 1]) {
        for (let l = 0; l < 3; l++) {
          const pivot = new THREE.Group();
          pivot.position.set(side * 0.095, 0.09, 0.12 - l * 0.065);
          const legCurve = new THREE.CatmullRomCurve3([
            new THREE.Vector3(0, 0, 0),
            new THREE.Vector3(side * 0.08, 0.03, 0),
            new THREE.Vector3(side * 0.15, -0.075, 0),
          ]);
          const legMesh = new THREE.Mesh(new THREE.TubeGeometry(legCurve, 8, 0.015, 6, false), crabShellMat);
          legMesh.castShadow = true;
          pivot.add(legMesh);
          group.add(pivot);
          legs.push(pivot);
        }
      }

      const claws: THREE.Object3D[] = [];
      for (const side of [-1, 1]) {
        const pivot = new THREE.Group();
        pivot.position.set(side * 0.1, 0.1, 0.18);
        const pincer = new THREE.Mesh(new THREE.SphereGeometry(0.048, 12, 10), crabShellMat);
        pincer.scale.set(0.8, 0.62, 1.35);
        pincer.position.set(side * 0.04, 0, 0.07);
        pivot.add(pincer);
        group.add(pivot);
        claws.push(pivot);
      }

      const y = this.sandField.getHeightAt(sp.x, sp.z);
      group.position.set(sp.x, y, sp.z);
      this.scene.add(group);

      this.crabs.push({
        group,
        legs,
        claws,
        x: sp.x,
        z: sp.z,
        targetX: sp.x + (Math.random() - 0.5) * 4,
        targetZ: sp.z + (Math.random() - 0.5) * 3,
        heading: Math.random() * Math.PI * 2,
        pauseTimer: 1 + Math.random() * 2,
        waveTimer: 0,
        walkPhase: Math.random() * 10,
      });
    }
  }

  private buildSeagull(): { group: THREE.Group; leftWing: THREE.Object3D; rightWing: THREE.Object3D } {
    const group = new THREE.Group();
    const whiteMat = new THREE.MeshStandardMaterial({ color: '#f8fafc', roughness: 0.65 });
    const wingTipMat = new THREE.MeshStandardMaterial({ color: '#64748b', roughness: 0.7 });
    const beakMat = new THREE.MeshStandardMaterial({ color: '#e59a24', roughness: 0.45 });

    const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.1, 0.34, 6, 10), whiteMat);
    body.rotation.x = Math.PI / 2;
    body.castShadow = true;
    group.add(body);

    const beak = new THREE.Mesh(new THREE.ConeGeometry(0.032, 0.15, 6), beakMat);
    beak.rotation.x = Math.PI / 2;
    beak.position.set(0, 0.01, 0.3);
    group.add(beak);

    const makeWing = (side: number) => {
      const pivot = new THREE.Group();
      pivot.position.set(side * 0.08, 0.03, 0.02);
      const inner = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.025, 0.19), whiteMat);
      inner.position.set(side * 0.27, 0, 0);
      inner.castShadow = true;
      pivot.add(inner);
      const outer = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.02, 0.13), wingTipMat);
      outer.position.set(side * 0.72, -0.02, -0.05);
      outer.rotation.y = side * -0.18;
      outer.castShadow = true;
      pivot.add(outer);
      return pivot;
    };

    const leftWing = makeWing(-1);
    const rightWing = makeWing(1);
    group.add(leftWing, rightWing);
    group.position.set(0, 9.5, 0);
    return { group, leftWing, rightWing };
  }

  public spawnBuriedTreasures(): void {
    for (const t of this.treasures) {
      this.scene.remove(t.mesh);
    }
    this.treasures.length = 0;
    this.foundTreasures = 0;

    const specs: { kind: TreasureKind; x: number; z: number }[] = [
      { kind: 'pearl', x: -4.2, z: 1.8 },
      { kind: 'doubloon', x: 4.5, z: 0.9 },
      { kind: 'ammonite', x: -2.4, z: -3.4 },
      { kind: 'sapphire', x: 2.8, z: -3.2 },
      { kind: 'chest', x: 0.0, z: 2.8 },
      { kind: 'doubloon', x: -6.1, z: -1.6 },
    ];

    for (const s of specs) {
      const surfaceY = this.sandField.getHeightAt(s.x, s.z);
      const buriedY = surfaceY - 0.24;
      const mesh = this.createTreasureMesh(s.kind);
      mesh.position.set(s.x, buriedY, s.z);
      this.scene.add(mesh);
      this.treasures.push({
        kind: s.kind,
        x: s.x,
        z: s.z,
        buriedY,
        found: false,
        popProgress: 0,
        mesh,
      });
    }
  }

  private createTreasureMesh(kind: TreasureKind): THREE.Group {
    const g = new THREE.Group();
    if (kind === 'pearl') {
      const shellBot = this.createScallopMesh(0.45);
      shellBot.rotation.x = 0.15;
      g.add(shellBot);
      const shellTop = this.createScallopMesh(0.45);
      shellTop.position.set(0, 0.16, -0.14);
      shellTop.rotation.x = -0.95;
      g.add(shellTop);
      const pearl = new THREE.Mesh(
        new THREE.SphereGeometry(0.14, 20, 16),
        new THREE.MeshPhysicalMaterial({
          color: '#fff8f0',
          roughness: 0.06,
          metalness: 0.1,
          clearcoat: 1.0,
          iridescence: 0.95,
        })
      );
      pearl.position.set(0, 0.14, 0.02);
      pearl.castShadow = true;
      g.add(pearl);
    } else if (kind === 'doubloon') {
      const goldMat = new THREE.MeshStandardMaterial({
        color: '#ebc04b',
        roughness: 0.22,
        metalness: 0.92,
      });
      for (let i = 0; i < 3; i++) {
        const coin = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 0.042, 24), goldMat);
        coin.position.set((i - 1) * 0.16, 0.04 + i * 0.03, (i % 2) * 0.12);
        coin.rotation.z = (i - 1) * 0.18;
        coin.castShadow = true;
        g.add(coin);
      }
    } else if (kind === 'ammonite') {
      g.add(this.createSpiralConchMesh(0.75));
    } else if (kind === 'sapphire') {
      const gemMat = new THREE.MeshPhysicalMaterial({
        color: '#1fb6ff',
        emissive: new THREE.Color('#0a4d7a'),
        emissiveIntensity: 0.32,
        roughness: 0.08,
        metalness: 0.05,
        transmission: 0.76,
        thickness: 0.6,
        ior: 1.77,
        clearcoat: 1.0,
      });
      const gem = new THREE.Mesh(new THREE.OctahedronGeometry(0.26, 0), gemMat);
      gem.scale.set(1.0, 1.35, 1.0);
      gem.position.y = 0.22;
      gem.castShadow = true;
      g.add(gem);
    } else {
      const wood = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.3, 0.36), this.driftwoodMat);
      wood.position.y = 0.15;
      wood.castShadow = true;
      g.add(wood);
      const lid = new THREE.Mesh(
        new THREE.CylinderGeometry(0.18, 0.18, 0.54, 14, 1, false, 0, Math.PI),
        this.driftwoodMat
      );
      lid.rotation.z = Math.PI / 2;
      lid.position.y = 0.3;
      lid.castShadow = true;
      g.add(lid);
      const goldTrim = new THREE.MeshStandardMaterial({ color: '#f0be4a', roughness: 0.22, metalness: 0.9 });
      const lock = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.12, 0.05), goldTrim);
      lock.position.set(0, 0.26, 0.19);
      g.add(lock);
    }
    return g;
  }

  public checkBuriedTreasures(onFound: (found: number, total: number, kind: TreasureKind) => void): void {
    for (const t of this.treasures) {
      if (t.found) continue;
      const surfaceY = this.sandField.getHeightAt(t.x, t.z);
      if (surfaceY <= t.buriedY + 0.09) {
        t.found = true;
        t.popProgress = 0.001;
        this.foundTreasures++;
        this.particles.emitCelebrationBubbles(t.x, surfaceY + 0.25, t.z, 26);
        onFound(this.foundTreasures, this.totalTreasures, t.kind);
      }
    }
  }

  public interactNearCrabs(wx: number, wz: number): boolean {
    let waved = false;
    for (const c of this.crabs) {
      if (Math.hypot(c.x - wx, c.z - wz) < 1.35) {
        c.waveTimer = 1.8;
        c.pauseTimer = 1.8;
        this.particles.emitSparkleBurst(c.x, this.sandField.getHeightAt(c.x, c.z) + 0.35, c.z, 8);
        waved = true;
      }
    }
    return waved;
  }

  public clearPlacedProps(): void {
    for (const p of this.placedProps) {
      this.scene.remove(p.mesh);
    }
    this.placedProps.length = 0;
  }

  public placeProp(kind: PropId, wx: number, wz: number, rotationY: number): PropInstance {
    const sandY = this.sandField.getHeightAt(wx, wz);
    const waterY = this.sandField.getWaterSurfaceAt(wx, wz);
    const floats = kind === 'boat';
    const y = floats ? Math.max(sandY, waterY) : sandY;

    let mesh: THREE.Object3D;
    let light: THREE.PointLight | undefined;

    if (kind === 'flag_red' || kind === 'flag_blue' || kind === 'flag_gold') {
      const hex = kind === 'flag_red' ? '#d4483b' : kind === 'flag_blue' ? '#2c6ec4' : '#e6a832';
      mesh = this.createClothFlagMesh(hex);
    } else if (kind === 'conch') {
      mesh = this.createSpiralConchMesh(0.88);
    } else if (kind === 'scallop') {
      mesh = this.createScallopMesh(0.82);
    } else if (kind === 'starfish') {
      mesh = this.createStarfishMesh();
    } else if (kind === 'seaglass') {
      mesh = this.createSeaGlassClusterMesh();
    } else if (kind === 'bridge') {
      mesh = this.createDriftwoodBridgeMesh();
    } else if (kind === 'boat') {
      mesh = this.createWoodenSailboatMesh();
    } else {
      const lan = this.createLanternMesh(false);
      mesh = lan.group;
      light = lan.light;
      this.coveLanternLights.push(lan.light);
      this.coveLanternFlames.push(lan.flameMat);
    }

    mesh.position.set(wx, y, wz);
    mesh.rotation.y = rotationY;
    mesh.scale.setScalar(0.01);
    this.scene.add(mesh);

    const inst: PropInstance = {
      id: `prop-${++this.propCounter}`,
      kind,
      x: wx,
      z: wz,
      baseY: y,
      rotationY,
      scale: 0.01,
      floats,
      mesh,
      light,
      phase: Math.random() * Math.PI * 2,
    };
    this.placedProps.push(inst);
    this.particles.emitSparkleBurst(wx, y + 0.35, wz, 8);
    return inst;
  }

  private createClothFlagMesh(colorHex: string): THREE.Group {
    const g = new THREE.Group();
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.028, 1.25, 10), this.driftwoodMat);
    pole.position.y = 0.58;
    pole.castShadow = true;
    g.add(pole);

    const finial = new THREE.Mesh(
      new THREE.SphereGeometry(0.046, 12, 10),
      new THREE.MeshStandardMaterial({ color: '#e6b85c', metalness: 0.78, roughness: 0.25 })
    );
    finial.position.y = 1.22;
    g.add(finial);

    const clothGeo = new THREE.PlaneGeometry(0.72, 0.34, 14, 4);
    clothGeo.translate(0.36, 0, 0);
    const pos = clothGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const u = x / 0.72;
      pos.setY(i, pos.getY(i) * (1.0 - u * 0.85));
    }
    clothGeo.computeVertexNormals();

    const uTime = { value: 0 };
    this.flagUniforms.push({ uTime });

    const clothMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(colorHex),
      roughness: 0.78,
      metalness: 0.0,
      side: THREE.DoubleSide,
    });
    clothMat.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = uTime;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nuniform float uTime;')
        .replace(
          '#include <begin_vertex>',
          /* glsl */ `
          #include <begin_vertex>
          float flutter = clamp(position.x / 0.72, 0.0, 1.0);
          transformed.z += sin(uTime * 5.4 - position.x * 7.5) * 0.075 * flutter;
          transformed.y += cos(uTime * 4.0 - position.x * 5.0) * 0.022 * flutter;
          `
        );
    };

    const cloth = new THREE.Mesh(clothGeo, clothMat);
    cloth.position.set(0.015, 0.99, 0);
    cloth.castShadow = true;
    g.add(cloth);
    return g;
  }

  /** True continuous parametric logarithmic spiral conch shell with calcareous growth ribs! */
  public createSpiralConchMesh(scale = 1.0): THREE.Group {
    const g = new THREE.Group();
    const uSegs = 68;
    const vSegs = 16;
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    for (let iu = 0; iu <= uSegs; iu++) {
      const u = iu / uSegs;
      const theta = u * Math.PI * 5.2; // 2.6 tight whorls
      const tubeR = (0.012 + Math.pow(u, 1.65) * 0.22) * scale;
      const spiralR = (0.008 + Math.pow(u, 1.45) * 0.16) * scale;
      const zAxis = (u - 0.52) * 0.72 * scale;
      const cx = Math.cos(theta) * spiralR;
      const cy = Math.sin(theta) * spiralR;

      // Radial growth rib ridges along the shell horn
      const rib = 1.0 + Math.sin(theta * 7.0) * 0.09 * u;

      for (let iv = 0; iv <= vSegs; iv++) {
        const v = iv / vSegs;
        const phi = v * Math.PI * 2;
        const localR = tubeR * rib * (1.0 + Math.cos(phi * 5.0) * 0.045);
        const rx = Math.cos(theta) * Math.cos(phi) * localR;
        const ry = Math.sin(theta) * Math.cos(phi) * localR;
        const rz = Math.sin(phi) * localR;

        positions.push(cx + rx, cy + ry + 0.16 * scale, zAxis + rz);
        uvs.push(u * 2.5, v);
      }
    }

    for (let iu = 0; iu < uSegs; iu++) {
      for (let iv = 0; iv < vSegs; iv++) {
        const a = iu * (vSegs + 1) + iv;
        const b = a + (vSegs + 1);
        indices.push(a, b, a + 1, b, b + 1, a + 1);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();

    const mesh = new THREE.Mesh(geo, this.shellMat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    g.add(mesh);
    return g;
  }

  /** Fluted pearlescent fan scallop shell with hinge ears */
  public createScallopMesh(scale = 1.0): THREE.Group {
    const g = new THREE.Group();
    const geo = new THREE.SphereGeometry(0.42 * scale, 28, 16, 0, Math.PI, 0, Math.PI * 0.56);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const ang = Math.atan2(x, z);
      const rib = Math.sin(ang * 15) * 0.026 * scale;
      pos.setXYZ(i, x, y * 0.38 + rib, z);
    }
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, this.shellMat);
    mesh.position.y = 0.03 * scale;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    g.add(mesh);
    return g;
  }

  /** True continuous sculpted organic 5-arm starfish mesh with calcified dorsal tubercles! */
  private createStarfishMesh(): THREE.Group {
    const g = new THREE.Group();
    const rSegs = 22;
    const aSegs = 65;
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    for (let ir = 0; ir <= rSegs; ir++) {
      const u = ir / rSegs; // 0 = center, 1 = arm tip
      for (let ia = 0; ia <= aSegs; ia++) {
        const v = ia / aSegs;
        const theta = v * Math.PI * 2;
        // Organic 5-pointed star contour with natural gentle wave & rounded arm tips
        const starLobe = Math.pow(0.5 + 0.5 * Math.cos(theta * 5.0), 1.65);
        const maxR = 0.16 + 0.36 * starLobe;
        const r = u * maxR;
        // Raised central disc & tapered rounded dorsal ridge along each arm
        const dome = Math.sqrt(Math.max(0, 1.0 - u * u)) * (0.095 + 0.035 * starLobe);
        // Tiny organic calcified starfish tubercles!
        const bump = (Math.sin(r * 45.0) * Math.cos(theta * 25.0) * 0.5 + 0.5) * 0.012 * (1 - u * 0.7);
        const curlTip = Math.pow(u, 3.0) * 0.022;
        const y = dome + bump + curlTip;

        positions.push(Math.cos(theta) * r, y, Math.sin(theta) * r);
        uvs.push(Math.cos(theta) * u * 0.5 + 0.5, Math.sin(theta) * u * 0.5 + 0.5);
      }
    }

    for (let ir = 0; ir < rSegs; ir++) {
      for (let ia = 0; ia < aSegs; ia++) {
        const a = ir * (aSegs + 1) + ia;
        const b = a + (aSegs + 1);
        indices.push(a, a + 1, b, b, a + 1, b + 1);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();

    const mat = new THREE.MeshStandardMaterial({
      color: '#d96941',
      roughness: 0.74,
      metalness: 0.02,
      bumpMap: this.textures.sandDry.roughness,
      bumpScale: 0.03,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    g.add(mesh);
    return g;
  }

  /** Frosted translucent sea glass pebbles */
  private createSeaGlassClusterMesh(): THREE.Group {
    const g = new THREE.Group();
    const glassColors = ['#4db6ac', '#58a6c9', '#73c6a6', '#e3f2f0'];
    for (let i = 0; i < 4; i++) {
      const mat = new THREE.MeshPhysicalMaterial({
        color: glassColors[i % glassColors.length],
        roughness: 0.28,
        metalness: 0.0,
        transmission: 0.72,
        thickness: 0.4,
        ior: 1.52,
        clearcoat: 0.55,
      });
      const piece = new THREE.Mesh(new THREE.IcosahedronGeometry(0.11 + (i % 2) * 0.035, 2), mat);
      const a = (i / 4) * Math.PI * 2 + 0.4;
      piece.position.set(Math.cos(a) * 0.18, 0.048, Math.sin(a) * 0.18);
      piece.scale.set(1.25, 0.42, 0.95);
      piece.rotation.y = a * 1.7;
      piece.castShadow = true;
      g.add(piece);
    }
    return g;
  }

  /** Curved weathered driftwood plank arch bridge */
  private createDriftwoodBridgeMesh(): THREE.Group {
    const g = new THREE.Group();
    const plankCount = 9;
    for (let i = 0; i < plankCount; i++) {
      const u = i / (plankCount - 1) - 0.5;
      const x = u * 2.25;
      const archY = Math.cos(u * Math.PI) * 0.36 + 0.16;
      const plank = new THREE.Mesh(new THREE.BoxGeometry(0.23, 0.072, 0.92), this.driftwoodMat);
      plank.position.set(x, archY, 0);
      plank.rotation.z = -Math.sin(u * Math.PI) * 0.32;
      plank.castShadow = true;
      plank.receiveShadow = true;
      g.add(plank);
    }
    for (const sz of [-0.42, 0.42]) {
      const posts = [
        { x: -1.02, y: 0.18 },
        { x: 0, y: 0.5 },
        { x: 1.02, y: 0.18 },
      ];
      for (const pt of posts) {
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.034, 0.04, 0.44, 8), this.driftwoodMat);
        post.position.set(pt.x, pt.y + 0.19, sz);
        post.castShadow = true;
        g.add(post);
      }
      for (const side of [-1, 1]) {
        const beam = new THREE.Mesh(new THREE.BoxGeometry(1.08, 0.05, 0.05), this.driftwoodMat);
        beam.position.set(side * 0.51, 0.54, sz);
        beam.rotation.z = -side * 0.3;
        beam.castShadow = true;
        g.add(beam);
      }
    }
    return g;
  }

  /** Handcrafted wooden toy sailboat — genuinely floats & bobs in water moats! */
  private createWoodenSailboatMesh(): THREE.Group {
    const g = new THREE.Group();
    const hullMat = new THREE.MeshStandardMaterial({ color: '#b54534', roughness: 0.38, metalness: 0.04 });
    const deckMat = this.driftwoodMat;
    const sailMat = new THREE.MeshStandardMaterial({
      color: '#faf4e6',
      roughness: 0.8,
      side: THREE.DoubleSide,
    });

    const hull = new THREE.Mesh(
      new THREE.SphereGeometry(0.36, 18, 12, 0, Math.PI * 2, Math.PI * 0.48, Math.PI * 0.52),
      hullMat
    );
    hull.scale.set(0.75, 0.56, 1.55);
    hull.position.y = 0.19;
    hull.castShadow = true;
    g.add(hull);

    const deck = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.25, 0.03, 18), deckMat);
    deck.scale.set(0.95, 1, 1.9);
    deck.position.y = 0.18;
    g.add(deck);

    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.017, 0.021, 0.84, 8), deckMat);
    mast.position.set(0, 0.59, 0.02);
    mast.castShadow = true;
    g.add(mast);

    const sailShape = new THREE.Shape();
    sailShape.moveTo(0, 0);
    sailShape.lineTo(0, 0.68);
    sailShape.quadraticCurveTo(0.3, 0.36, 0.44, 0.02);
    sailShape.closePath();
    const sail = new THREE.Mesh(new THREE.ShapeGeometry(sailShape), sailMat);
    sail.position.set(0, 0.26, 0.04);
    sail.rotation.y = Math.PI / 2;
    sail.castShadow = true;
    g.add(sail);

    return g;
  }

  public update(elapsed: number, dt: number, lanternIntensity: number): void {
    this.grassUniform.uTime.value = elapsed;
    this.grassMesh.visible = true;

    for (const f of this.flagUniforms) {
      f.uTime.value = elapsed;
    }

    const flicker = 0.92 + Math.sin(elapsed * 9.5) * 0.05 + Math.cos(elapsed * 14.2) * 0.03;
    for (let i = 0; i < this.coveLanternLights.length; i++) {
      this.coveLanternLights[i].intensity = lanternIntensity * 2.2 * flicker;
      if (this.coveLanternFlames[i]) {
        this.coveLanternFlames[i].emissiveIntensity = 0.25 + lanternIntensity * 1.45 * flicker;
      }
    }

    for (const p of this.placedProps) {
      if (p.scale < 1) {
        p.scale = Math.min(1, p.scale + dt * 5.2);
        const overshoot = p.scale < 0.85 ? p.scale * 1.12 : 1 + (1 - p.scale) * 0.5;
        p.mesh.scale.setScalar(Math.min(1.1, overshoot));
        if (p.scale >= 1) p.mesh.scale.setScalar(1);
      }

      const sandY = this.sandField.getHeightAt(p.x, p.z);
      if (p.floats) {
        const waterY = this.sandField.getWaterSurfaceAt(p.x, p.z);
        if (waterY > sandY + 0.04) {
          const bob = Math.sin(elapsed * 2.8 + p.phase) * 0.03;
          p.mesh.position.y = THREE.MathUtils.lerp(p.mesh.position.y, waterY - 0.05 + bob, Math.min(1, dt * 8));
          p.mesh.rotation.z = Math.sin(elapsed * 2.2 + p.phase) * 0.07;
          p.mesh.rotation.x = Math.cos(elapsed * 1.7 + p.phase) * 0.05;
          p.mesh.rotation.y += Math.sin(elapsed * 0.6 + p.phase) * 0.14 * dt;
        } else {
          p.mesh.position.y = THREE.MathUtils.lerp(p.mesh.position.y, sandY - 0.02, Math.min(1, dt * 8));
          p.mesh.rotation.z = THREE.MathUtils.lerp(p.mesh.rotation.z, 0.14, Math.min(1, dt * 4));
          p.mesh.rotation.x = THREE.MathUtils.lerp(p.mesh.rotation.x, 0, Math.min(1, dt * 4));
        }
      } else if (p.kind === 'bridge') {
        const waterY = this.sandField.getWaterSurfaceAt(p.x, p.z);
        const bridgeY = Math.max(sandY, waterY - 0.08);
        p.mesh.position.y = THREE.MathUtils.lerp(p.mesh.position.y, bridgeY, Math.min(1, dt * 10));
      } else {
        // Settle seamlessly right onto the sculpted sand castle or beach!
        p.mesh.position.y = THREE.MathUtils.lerp(p.mesh.position.y, sandY - 0.02, Math.min(1, dt * 10));
      }
    }

    for (const t of this.treasures) {
      if (t.found && t.popProgress < 1) {
        t.popProgress = Math.min(1, t.popProgress + dt * 2.2);
        const surfaceY = this.sandField.getHeightAt(t.x, t.z);
        const hop = Math.sin(t.popProgress * Math.PI) * 0.55;
        t.mesh.position.y = THREE.MathUtils.lerp(t.buriedY, surfaceY + 0.02, t.popProgress) + hop;
        t.mesh.rotation.y += dt * 4.5;
      } else if (t.found) {
        const surfaceY = this.sandField.getHeightAt(t.x, t.z);
        t.mesh.position.y = THREE.MathUtils.lerp(t.mesh.position.y, surfaceY + 0.02, Math.min(1, dt * 6));
      }
    }

    for (const c of this.crabs) {
      if (c.waveTimer > 0) {
        c.waveTimer = Math.max(0, c.waveTimer - dt);
        const wave = Math.sin(elapsed * 14) * 0.45;
        c.claws[0].rotation.x = -0.75 + wave;
        c.claws[1].rotation.x = -0.75 - wave;
      } else {
        c.claws[0].rotation.x = THREE.MathUtils.lerp(c.claws[0].rotation.x, 0, dt * 6);
        c.claws[1].rotation.x = THREE.MathUtils.lerp(c.claws[1].rotation.x, 0, dt * 6);
      }

      if (c.pauseTimer > 0) {
        c.pauseTimer -= dt;
      } else {
        const dx = c.targetX - c.x;
        const dz = c.targetZ - c.z;
        const dist = Math.hypot(dx, dz);
        if (dist < 0.25) {
          c.pauseTimer = 1.6 + Math.random() * 3.2;
          c.targetX = THREE.MathUtils.clamp(c.x + (Math.random() - 0.5) * 6.5, -8.5, 8.5);
          c.targetZ = THREE.MathUtils.clamp(c.z + (Math.random() - 0.5) * 5.0, -7.2, 4.4);
        } else {
          const speed = 0.68;
          const nx = c.x + (dx / dist) * speed * dt;
          const nz = c.z + (dz / dist) * speed * dt;
          if (!this.sandField.isUnderwaterAt(nx, nz)) {
            c.x = nx;
            c.z = nz;
            c.heading = Math.atan2(dx, dz);
            c.walkPhase += dt * 16;
            c.legs.forEach((leg, idx) => {
              leg.rotation.y = Math.sin(c.walkPhase + idx * 1.4) * 0.35;
            });
          } else {
            c.targetZ = -2.0;
          }
        }
      }

      const groundY = this.sandField.getHeightAt(c.x, c.z);
      c.group.position.set(c.x, groundY + 0.01, c.z);
      c.group.rotation.y = c.heading;
    }

    const gullT = elapsed * 0.25;
    const gx = Math.sin(gullT) * 12.5;
    const gz = Math.sin(gullT * 2.0) * 6.5 - 0.5;
    const gy = 8.4 + Math.sin(gullT * 1.7) * 1.3;
    const nextGx = Math.sin(gullT + 0.05) * 12.5;
    const nextGz = Math.sin((gullT + 0.05) * 2.0) * 6.5 - 0.5;
    this.seagullGroup.position.set(gx, gy, gz);
    this.seagullGroup.rotation.y = Math.atan2(nextGx - gx, nextGz - gz);
    this.seagullGroup.rotation.z = Math.cos(gullT) * 0.24;

    const flap = Math.sin(elapsed * 4.8) * 0.36;
    this.gullLeftWing.rotation.z = flap;
    this.gullRightWing.rotation.z = -flap;
  }
}
