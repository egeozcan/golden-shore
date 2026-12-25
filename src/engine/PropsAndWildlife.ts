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
 * Photorealistic Coastal Cove Environment + Placeable 3D Beach Props +
 * Living Wildlife (Scuttling Hermit Crabs, Swooping Seagull) + Buried Hidden Treasures!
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

    // Photorealistic Granite Rock Material
    const rockAlb = textures.rockGranite.albedo.clone();
    rockAlb.repeat.set(2, 2);
    rockAlb.needsUpdate = true;
    const rockNorm = textures.rockGranite.normal.clone();
    rockNorm.repeat.set(2, 2);
    rockNorm.needsUpdate = true;
    const rockRough = textures.rockGranite.roughness.clone();
    rockRough.repeat.set(2, 2);
    rockRough.needsUpdate = true;

    this.rockMat = new THREE.MeshStandardMaterial({
      map: rockAlb,
      normalMap: rockNorm,
      normalScale: new THREE.Vector2(1.4, 1.4),
      roughnessMap: rockRough,
      color: new THREE.Color('#cfbda6'),
      roughness: 0.88,
      metalness: 0.02,
    });

    // Photorealistic Sun-Bleached Driftwood Material
    const woodAlb = textures.driftwood.albedo.clone();
    woodAlb.repeat.set(1.5, 1.5);
    woodAlb.needsUpdate = true;
    const woodNorm = textures.driftwood.normal.clone();
    woodNorm.repeat.set(1.5, 1.5);
    woodNorm.needsUpdate = true;
    const woodRough = textures.driftwood.roughness.clone();
    woodRough.repeat.set(1.5, 1.5);
    woodRough.needsUpdate = true;

    this.driftwoodMat = new THREE.MeshStandardMaterial({
      map: woodAlb,
      normalMap: woodNorm,
      normalScale: new THREE.Vector2(1.2, 1.2),
      roughnessMap: woodRough,
      color: new THREE.Color('#c8ae8d'),
      roughness: 0.86,
      metalness: 0.0,
    });

    // Photorealistic Pearlescent Seashell Material
    this.shellMat = new THREE.MeshPhysicalMaterial({
      map: textures.shellNacre.albedo,
      normalMap: textures.shellNacre.normal,
      normalScale: new THREE.Vector2(1.1, 1.1),
      roughnessMap: textures.shellNacre.roughness,
      roughness: 0.28,
      clearcoat: 0.55,
      clearcoatRoughness: 0.2,
      iridescence: 0.35,
      iridescenceIOR: 1.35,
    });

    this.buildCoastalCoveRocks();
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

  /** Sculpted granite boulders framing the cove left, right, and rear dune so no flat edge shows */
  private buildCoastalCoveRocks(): void {
    const rockSpecs = [
      // Left headland outcrop
      { x: -12.4, z: -9.5, sx: 4.2, sy: 3.1, sz: 3.6, ry: 0.5 },
      { x: -13.1, z: -4.2, sx: 3.6, sy: 2.4, sz: 3.8, ry: 1.2 },
      { x: -12.8, z: 1.4, sx: 3.4, sy: 1.85, sz: 3.2, ry: 2.1 },
      { x: -12.2, z: 6.2, sx: 3.0, sy: 1.35, sz: 2.9, ry: 0.8 },
      { x: -14.8, z: 10.4, sx: 4.5, sy: 1.9, sz: 4.2, ry: 1.7 },
      // Right headland outcrop
      { x: 12.6, z: -9.2, sx: 4.4, sy: 3.4, sz: 3.8, ry: 2.5 },
      { x: 13.2, z: -3.6, sx: 3.8, sy: 2.3, sz: 3.5, ry: 0.9 },
      { x: 12.7, z: 2.1, sx: 3.2, sy: 1.75, sz: 3.1, ry: 1.4 },
      { x: 12.4, z: 6.8, sx: 3.1, sy: 1.25, sz: 2.8, ry: 2.8 },
      { x: 15.2, z: 11.2, sx: 4.6, sy: 1.8, sz: 4.4, ry: 0.3 },
      // Rear sandy cove ridge boulders
      { x: -7.5, z: -12.4, sx: 3.8, sy: 2.2, sz: 2.8, ry: 0.4 },
      { x: -1.8, z: -13.1, sx: 4.5, sy: 2.5, sz: 3.0, ry: 1.1 },
      { x: 4.6, z: -12.8, sx: 4.0, sy: 2.4, sz: 3.1, ry: 2.2 },
      { x: 9.2, z: -11.6, sx: 3.5, sy: 2.6, sz: 2.9, ry: 0.7 },
      // Smaller shoreline tidal stones
      { x: -9.6, z: 5.2, sx: 1.1, sy: 0.55, sz: 0.95, ry: 1.6 },
      { x: 9.8, z: 4.9, sx: 1.25, sy: 0.62, sz: 1.05, ry: 0.4 },
      { x: -8.9, z: -8.6, sx: 1.4, sy: 0.78, sz: 1.15, ry: 2.3 },
      { x: 8.7, z: -8.2, sx: 1.5, sy: 0.82, sz: 1.25, ry: 0.9 },
    ];

    rockSpecs.forEach((spec, idx) => {
      const geo = new THREE.IcosahedronGeometry(1.0, 3);
      const pos = geo.attributes.position as THREE.BufferAttribute;
      const v = new THREE.Vector3();
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i);
        // Deterministic multi-frequency craggy coastal rock displacement
        const n1 = Math.sin(v.x * 3.1 + idx * 1.7) * Math.cos(v.y * 2.7 - idx) * Math.sin(v.z * 3.3 + idx * 0.8);
        const n2 = Math.sin(v.x * 7.2 - v.z * 6.5 + idx) * 0.08;
        const strata = Math.sin(v.y * 9.5) * 0.045;
        const disp = 1.0 + n1 * 0.22 + n2 + strata;
        v.multiplyScalar(disp);
        // Flatten underside slightly to sit naturally in sand
        if (v.y < -0.25) v.y *= 0.65;
        pos.setXYZ(i, v.x, v.y, v.z);
      }
      geo.computeVertexNormals();

      const mesh = new THREE.Mesh(geo, this.rockMat);
      const sandY = this.sandField.getHeightAt(
        THREE.MathUtils.clamp(spec.x, -11.5, 11.5),
        THREE.MathUtils.clamp(spec.z, -11.5, 11.5)
      );
      mesh.position.set(spec.x, sandY + spec.sy * 0.22 - 0.35, spec.z);
      mesh.scale.set(spec.sx, spec.sy, spec.sz);
      mesh.rotation.y = spec.ry;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.scene.add(mesh);
    });
  }

  /** Wind-swaying coastal sea-oats & dune grass tufts along the upper sandy dune */
  private buildCoastalDuneGrass(): THREE.InstancedMesh {
    // Tapered curved grass blade geometry
    const bladeGeo = new THREE.PlaneGeometry(0.08, 0.95, 1, 5);
    bladeGeo.translate(0, 0.475, 0);
    const pos = bladeGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      const t = y / 0.95;
      // Taper width to sharp tip & gentle coastal droop
      pos.setX(i, pos.getX(i) * (1.0 - t * 0.88));
      pos.setZ(i, t * t * 0.26);
    }
    bladeGeo.computeVertexNormals();

    const grassMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#6c8f46'),
      roughness: 0.72,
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
          vBladeH = clamp(position.y / 0.95, 0.0, 1.0);
          vec4 instWP = instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
          float breeze = sin(uTime * 1.9 + instWP.x * 0.65 + instWP.z * 0.45) * 0.16;
          float gust = cos(uTime * 3.3 + instWP.x * 1.4) * 0.05;
          transformed.x += (breeze + gust) * vBladeH * vBladeH;
          transformed.z += breeze * 0.4 * vBladeH * vBladeH;
          `
        );
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying float vBladeH;')
        .replace(
          '#include <color_fragment>',
          /* glsl */ `
          #include <color_fragment>
          // Sun-bleached golden-olive tips on sea grass
          vec3 baseCol = vec3(0.32, 0.47, 0.20);
          vec3 tipCol = vec3(0.76, 0.74, 0.41);
          diffuseColor.rgb *= mix(baseCol, tipCol, smoothstep(0.25, 1.0, vBladeH)) * 1.55;
          `
        );
    };

    // Place 280 grass blades in natural clusters along upper dune & around boulders
    const count = 280;
    const mesh = new THREE.InstancedMesh(bladeGeo, grassMat, count);
    const dummy = new THREE.Object3D();
    const clumpCenters = [
      [-9.2, -9.2], [-6.8, -10.3], [-4.2, -10.8], [-1.2, -10.9], [2.1, -10.8],
      [5.4, -10.4], [8.5, -9.4], [-10.4, -6.2], [10.4, -6.0], [-10.2, -2.5], [10.3, -2.2],
      [-8.5, -7.8], [8.3, -7.5], [-3.0, -9.8], [3.8, -9.9],
    ];

    for (let i = 0; i < count; i++) {
      const clump = clumpCenters[i % clumpCenters.length];
      const ang = Math.random() * Math.PI * 2;
      const rad = Math.random() * 1.25;
      const wx = clump[0] + Math.cos(ang) * rad;
      const wz = clump[1] + Math.sin(ang) * rad;
      const wy = this.sandField.getHeightAt(wx, wz) - 0.06;

      dummy.position.set(wx, wy, wz);
      dummy.rotation.set((Math.random() - 0.5) * 0.3, Math.random() * Math.PI * 2, (Math.random() - 0.5) * 0.25);
      const s = 0.65 + Math.random() * 0.85;
      dummy.scale.set(s, s * (0.85 + Math.random() * 0.5), s);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.scene.add(mesh);
    return mesh;
  }

  /** Natural cove driftwood logs & warm sunset/twilight bamboo beach lanterns */
  private buildCoveLanternsAndDriftwood(): void {
    // 2 natural sun-bleached driftwood logs resting along upper cove dunes
    const logs = [
      { x: -8.6, z: -6.8, ry: 0.45, len: 2.8, r: 0.16 },
      { x: 8.8, z: -5.6, ry: -0.62, len: 2.4, r: 0.14 },
    ];
    for (const l of logs) {
      const geo = new THREE.CylinderGeometry(l.r * 0.82, l.r, l.len, 12);
      geo.rotateZ(Math.PI / 2);
      const log = new THREE.Mesh(geo, this.driftwoodMat);
      log.position.set(l.x, this.sandField.getHeightAt(l.x, l.z) + l.r * 0.4, l.z);
      log.rotation.y = l.ry;
      log.castShadow = true;
      log.receiveShadow = true;
      this.scene.add(log);
    }

    // 3 coastal post lanterns framing the beach cove (auto-glow at Sunset & Twilight!)
    const lanternSpots = [
      { x: -9.0, z: -2.4 },
      { x: 9.0, z: -2.6 },
      { x: 0.4, z: -9.4 },
    ];
    for (const sp of lanternSpots) {
      const { group, light, flameMat } = this.createLanternMesh(true);
      const y = this.sandField.getHeightAt(sp.x, sp.z);
      group.position.set(sp.x, y - 0.05, sp.z);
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
    const h = tallPost ? 1.55 : 0.42;

    if (tallPost) {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.075, h, 10), this.driftwoodMat);
      post.position.y = h * 0.5;
      post.castShadow = true;
      group.add(post);

      const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.04, 0.42, 8), this.driftwoodMat);
      arm.rotation.z = Math.PI / 2;
      arm.position.set(0.18, h - 0.08, 0);
      group.add(arm);
    }

    const lanternHead = new THREE.Group();
    lanternHead.position.set(tallPost ? 0.34 : 0, tallPost ? h - 0.32 : 0.24, 0);

    const frameMat = new THREE.MeshStandardMaterial({
      color: '#4e3b2b',
      roughness: 0.65,
      metalness: 0.25,
    });
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.19, 0.06, 8), frameMat);
    base.position.y = -0.18;
    lanternHead.add(base);

    const cap = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.14, 8), frameMat);
    cap.position.y = 0.22;
    cap.castShadow = true;
    lanternHead.add(cap);

    const glassMat = new THREE.MeshPhysicalMaterial({
      color: '#fff6de',
      roughness: 0.18,
      transmission: 0.68,
      thickness: 0.2,
      transparent: true,
      opacity: 0.82,
    });
    const glass = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.13, 0.32, 8), glassMat);
    lanternHead.add(glass);

    const flameMat = new THREE.MeshStandardMaterial({
      color: '#ffe599',
      emissive: new THREE.Color('#ffaa33'),
      emissiveIntensity: 0.35,
      roughness: 0.2,
    });
    const flame = new THREE.Mesh(new THREE.SphereGeometry(0.065, 10, 10), flameMat);
    lanternHead.add(flame);

    const light = new THREE.PointLight('#ffab4c', 0, tallPost ? 11 : 7.5, 1.8);
    light.position.set(0, 0, 0);
    lanternHead.add(light);

    group.add(lanternHead);
    return { group, light, flameMat };
  }

  /** Spawns 3 adorable realistic hermit crabs that scuttle across the beach! */
  private spawnHermitCrabs(): void {
    const startPositions = [
      { x: -5.2, z: 3.4 },
      { x: 5.6, z: 2.8 },
      { x: 1.5, z: -5.2 },
    ];
    const crabBodyMat = new THREE.MeshStandardMaterial({
      color: '#e05a36',
      roughness: 0.38,
      metalness: 0.04,
    });
    const eyeMat = new THREE.MeshStandardMaterial({ color: '#111111', roughness: 0.1 });

    for (const sp of startPositions) {
      const group = new THREE.Group();

      // Spiral hermit crab shell home (using our Nano Banana shell PBR!)
      const shell = this.createSpiralConchMesh(0.42);
      shell.position.set(0, 0.2, -0.14);
      shell.rotation.set(0.32, Math.PI, 0.2);
      group.add(shell);

      // Cute coral crab thorax & head peeking out
      const body = new THREE.Mesh(new THREE.SphereGeometry(0.16, 12, 10), crabBodyMat);
      body.scale.set(1.05, 0.72, 1.1);
      body.position.set(0, 0.13, 0.12);
      body.castShadow = true;
      group.add(body);

      // Eye stalks
      for (const sx of [-0.07, 0.07]) {
        const stalk = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.018, 0.11, 6), crabBodyMat);
        stalk.position.set(sx, 0.23, 0.22);
        stalk.rotation.x = 0.25;
        group.add(stalk);
        const eye = new THREE.Mesh(new THREE.SphereGeometry(0.028, 8, 8), eyeMat);
        eye.position.set(sx, 0.285, 0.24);
        group.add(eye);
      }

      // 6 animated scuttling legs
      const legs: THREE.Object3D[] = [];
      for (const side of [-1, 1]) {
        for (let l = 0; l < 3; l++) {
          const pivot = new THREE.Group();
          pivot.position.set(side * 0.12, 0.11, 0.14 - l * 0.08);
          const seg = new THREE.Mesh(new THREE.CapsuleGeometry(0.022, 0.14, 4, 6), crabBodyMat);
          seg.position.set(side * 0.09, -0.04, 0);
          seg.rotation.z = side * 1.05;
          pivot.add(seg);
          group.add(pivot);
          legs.push(pivot);
        }
      }

      // 2 cute front pincer claws that wave when tapped!
      const claws: THREE.Object3D[] = [];
      for (const side of [-1, 1]) {
        const pivot = new THREE.Group();
        pivot.position.set(side * 0.13, 0.13, 0.22);
        const pincer = new THREE.Mesh(new THREE.SphereGeometry(0.062, 10, 8), crabBodyMat);
        pincer.scale.set(0.85, 0.7, 1.35);
        pincer.position.set(side * 0.05, 0, 0.09);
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

  /** Swooping coastal seagull with articulated wings casting a shadow over the sand */
  private buildSeagull(): { group: THREE.Group; leftWing: THREE.Object3D; rightWing: THREE.Object3D } {
    const group = new THREE.Group();
    const whiteMat = new THREE.MeshStandardMaterial({ color: '#f8fafc', roughness: 0.65 });
    const wingTipMat = new THREE.MeshStandardMaterial({ color: '#64748b', roughness: 0.7 });
    const beakMat = new THREE.MeshStandardMaterial({ color: '#f59e0b', roughness: 0.45 });

    const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.11, 0.34, 6, 10), whiteMat);
    body.rotation.x = Math.PI / 2;
    body.castShadow = true;
    group.add(body);

    const beak = new THREE.Mesh(new THREE.ConeGeometry(0.038, 0.16, 6), beakMat);
    beak.rotation.x = Math.PI / 2;
    beak.position.set(0, 0.01, 0.32);
    group.add(beak);

    const makeWing = (side: number) => {
      const pivot = new THREE.Group();
      pivot.position.set(side * 0.08, 0.03, 0.02);
      const inner = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.03, 0.2), whiteMat);
      inner.position.set(side * 0.27, 0, 0);
      inner.castShadow = true;
      pivot.add(inner);

      const outer = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.024, 0.14), wingTipMat);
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

  /** Spawns 6 buried hidden treasures under the sand for kids to discover with the shovel! */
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
        new THREE.SphereGeometry(0.14, 18, 16),
        new THREE.MeshPhysicalMaterial({
          color: '#fff8f0',
          roughness: 0.08,
          metalness: 0.1,
          clearcoat: 1.0,
          iridescence: 0.9,
        })
      );
      pearl.position.set(0, 0.14, 0.02);
      pearl.castShadow = true;
      g.add(pearl);
    } else if (kind === 'doubloon') {
      const goldMat = new THREE.MeshStandardMaterial({
        color: '#f8c33c',
        roughness: 0.2,
        metalness: 0.92,
      });
      for (let i = 0; i < 3; i++) {
        const coin = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 0.045, 20), goldMat);
        coin.position.set((i - 1) * 0.16, 0.04 + i * 0.03, (i % 2) * 0.12);
        coin.rotation.z = (i - 1) * 0.18;
        coin.castShadow = true;
        g.add(coin);
      }
    } else if (kind === 'ammonite') {
      const mat = new THREE.MeshStandardMaterial({
        color: '#c9a679',
        roughness: 0.55,
        metalness: 0.08,
      });
      for (let i = 0; i < 18; i++) {
        const t = i / 17;
        const ang = t * Math.PI * 3.4;
        const rad = 0.06 + t * 0.26;
        const seg = new THREE.Mesh(new THREE.SphereGeometry(0.04 + t * 0.08, 10, 8), mat);
        seg.position.set(Math.cos(ang) * rad, 0.1, Math.sin(ang) * rad);
        seg.castShadow = true;
        g.add(seg);
      }
    } else if (kind === 'sapphire') {
      const gemMat = new THREE.MeshPhysicalMaterial({
        color: '#1fb6ff',
        emissive: new THREE.Color('#0a4d7a'),
        emissiveIntensity: 0.35,
        roughness: 0.08,
        metalness: 0.05,
        transmission: 0.72,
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
      // Mini sunken wooden treasure chest with gold trim!
      const wood = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.3, 0.36), this.driftwoodMat);
      wood.position.y = 0.15;
      wood.castShadow = true;
      g.add(wood);
      const lid = new THREE.Mesh(
        new THREE.CylinderGeometry(0.18, 0.18, 0.54, 12, 1, false, 0, Math.PI),
        this.driftwoodMat
      );
      lid.rotation.z = Math.PI / 2;
      lid.position.y = 0.3;
      lid.castShadow = true;
      g.add(lid);
      const goldTrim = new THREE.MeshStandardMaterial({ color: '#f7c548', roughness: 0.22, metalness: 0.9 });
      const lock = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.12, 0.05), goldTrim);
      lock.position.set(0, 0.26, 0.19);
      g.add(lock);
    }
    return g;
  }

  /** Checks if digging uncovered a buried treasure, or if a tap tickled a hermit crab! */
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

  /** Returns true if a hermit crab was nearby and waved cheerfully! */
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
      const hex = kind === 'flag_red' ? '#e8413a' : kind === 'flag_blue' ? '#257ae8' : '#f7b529';
      mesh = this.createClothFlagMesh(hex);
    } else if (kind === 'conch') {
      mesh = this.createSpiralConchMesh(0.85);
    } else if (kind === 'scallop') {
      mesh = this.createScallopMesh(0.78);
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
    mesh.scale.setScalar(0.01); // smooth bouncy pop-in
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
    this.particles.emitSparkleBurst(wx, y + 0.35, wz, 10);
    return inst;
  }

  /** Cloth castle flag with real GLSL wind-flutter vertex animation! */
  private createClothFlagMesh(colorHex: string): THREE.Group {
    const g = new THREE.Group();
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.032, 1.35, 8), this.driftwoodMat);
    pole.position.y = 0.62;
    pole.castShadow = true;
    g.add(pole);

    const finial = new THREE.Mesh(
      new THREE.SphereGeometry(0.055, 10, 10),
      new THREE.MeshStandardMaterial({ color: '#f7c548', metalness: 0.75, roughness: 0.28 })
    );
    finial.position.y = 1.31;
    g.add(finial);

    // Triangular pennant cloth geometry subdivided along X for silky wind wave
    const clothGeo = new THREE.PlaneGeometry(0.76, 0.36, 12, 4);
    clothGeo.translate(0.38, 0, 0);
    const pos = clothGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const u = x / 0.76;
      // Taper to a swallowtail/pennant tip
      pos.setY(i, pos.getY(i) * (1.0 - u * 0.85));
    }
    clothGeo.computeVertexNormals();

    const uTime = { value: 0 };
    this.flagUniforms.push({ uTime });

    const clothMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(colorHex),
      roughness: 0.62,
      metalness: 0.02,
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
          float flutter = clamp(position.x / 0.76, 0.0, 1.0);
          transformed.z += sin(uTime * 5.6 - position.x * 7.5) * 0.085 * flutter;
          transformed.y += cos(uTime * 4.2 - position.x * 5.0) * 0.025 * flutter;
          `
        );
    };

    const cloth = new THREE.Mesh(clothGeo, clothMat);
    cloth.position.set(0.015, 1.06, 0);
    cloth.castShadow = true;
    g.add(cloth);
    return g;
  }

  /** Procedural parametric spiral conch seashell with pearlescent PBR */
  public createSpiralConchMesh(scale = 1.0): THREE.Group {
    const g = new THREE.Group();
    const whorls = 18;
    for (let i = 0; i < whorls; i++) {
      const t = i / (whorls - 1);
      const ang = t * Math.PI * 3.2;
      const r = (0.04 + Math.pow(t, 1.35) * 0.28) * scale;
      const orbR = (0.035 + Math.pow(t, 1.15) * 0.22) * scale;
      const seg = new THREE.Mesh(new THREE.SphereGeometry(orbR, 12, 10), this.shellMat);
      seg.scale.set(1.15, 0.86, 1.0);
      seg.position.set(Math.cos(ang) * r * 0.55, orbR * 0.72, (t - 0.5) * 0.65 * scale + Math.sin(ang) * r * 0.35);
      seg.castShadow = true;
      seg.receiveShadow = true;
      g.add(seg);
    }
    return g;
  }

  /** Ribbed fluted scallop shell */
  public createScallopMesh(scale = 1.0): THREE.Group {
    const g = new THREE.Group();
    const geo = new THREE.SphereGeometry(0.42 * scale, 22, 14, 0, Math.PI, 0, Math.PI * 0.55);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const ang = Math.atan2(x, z);
      const rib = Math.sin(ang * 13) * 0.028 * scale;
      pos.setXYZ(i, x, y * 0.42 + rib, z);
    }
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, this.shellMat);
    mesh.position.y = 0.04 * scale;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    g.add(mesh);
    return g;
  }

  /** Organic 5-arm bumpy coral-orange sea star */
  private createStarfishMesh(): THREE.Group {
    const g = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial({
      color: '#eb6c3c',
      roughness: 0.66,
      metalness: 0.02,
      bumpMap: this.textures.sandDry.roughness,
      bumpScale: 0.025,
    });
    const center = new THREE.Mesh(new THREE.SphereGeometry(0.16, 12, 10), mat);
    center.scale.set(1, 0.48, 1);
    center.position.y = 0.06;
    center.castShadow = true;
    g.add(center);

    for (let i = 0; i < 5; i++) {
      const ang = (i / 5) * Math.PI * 2;
      const arm = new THREE.Mesh(new THREE.ConeGeometry(0.13, 0.52, 10), mat);
      arm.scale.set(1.0, 1.0, 0.42);
      arm.rotation.x = Math.PI / 2;
      arm.rotation.z = -ang;
      arm.position.set(Math.sin(ang) * 0.25, 0.055, Math.cos(ang) * 0.25);
      arm.castShadow = true;
      arm.receiveShadow = true;
      g.add(arm);
    }
    return g;
  }

  /** Translucent frosted coastal sea glass jewels & smooth wet river pebbles */
  private createSeaGlassClusterMesh(): THREE.Group {
    const g = new THREE.Group();
    const glassColors = ['#2dd4bf', '#38bdf8', '#34d399', '#e0f2fe'];
    for (let i = 0; i < 4; i++) {
      const mat = new THREE.MeshPhysicalMaterial({
        color: glassColors[i % glassColors.length],
        roughness: 0.22,
        metalness: 0.0,
        transmission: 0.76,
        thickness: 0.4,
        ior: 1.52,
        clearcoat: 0.65,
      });
      const piece = new THREE.Mesh(new THREE.DodecahedronGeometry(0.11 + (i % 2) * 0.04, 1), mat);
      const a = (i / 4) * Math.PI * 2 + 0.4;
      piece.position.set(Math.cos(a) * 0.18, 0.055, Math.sin(a) * 0.18);
      piece.scale.set(1.25, 0.48, 0.95);
      piece.rotation.y = a * 1.7;
      piece.castShadow = true;
      g.add(piece);
    }
    return g;
  }

  /** Curved driftwood plank bridge — arches cleanly over dug sand moats! */
  private createDriftwoodBridgeMesh(): THREE.Group {
    const g = new THREE.Group();
    const plankCount = 9;
    for (let i = 0; i < plankCount; i++) {
      const u = i / (plankCount - 1) - 0.5;
      const x = u * 2.25;
      const archY = Math.cos(u * Math.PI) * 0.38 + 0.16;
      const plank = new THREE.Mesh(new THREE.BoxGeometry(0.23, 0.075, 0.92), this.driftwoodMat);
      plank.position.set(x, archY, 0);
      plank.rotation.z = -Math.sin(u * Math.PI) * 0.34;
      plank.castShadow = true;
      plank.receiveShadow = true;
      g.add(plank);
    }
    // Crisp timber side posts & angled wooden handrail beams
    for (const sz of [-0.42, 0.42]) {
      const posts = [
        { x: -1.02, y: 0.18 },
        { x: 0, y: 0.52 },
        { x: 1.02, y: 0.18 },
      ];
      for (const pt of posts) {
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.042, 0.46, 8), this.driftwoodMat);
        post.position.set(pt.x, pt.y + 0.2, sz);
        post.castShadow = true;
        g.add(post);
      }
      // Left & right sloped handrail beams
      for (const side of [-1, 1]) {
        const beam = new THREE.Mesh(new THREE.BoxGeometry(1.08, 0.055, 0.055), this.driftwoodMat);
        beam.position.set(side * 0.51, 0.56, sz);
        beam.rotation.z = -side * 0.31;
        beam.castShadow = true;
        g.add(beam);
      }
    }
    return g;
  }

  /** Handcrafted wooden toy sailboat — genuinely FLOATS & bobs in water moats! */
  private createWoodenSailboatMesh(): THREE.Group {
    const g = new THREE.Group();
    const hullMat = new THREE.MeshStandardMaterial({ color: '#c84b31', roughness: 0.35, metalness: 0.04 });
    const deckMat = this.driftwoodMat;
    const sailMat = new THREE.MeshStandardMaterial({
      color: '#fffaf0',
      roughness: 0.72,
      side: THREE.DoubleSide,
    });

    const hull = new THREE.Mesh(new THREE.SphereGeometry(0.38, 16, 10, 0, Math.PI * 2, Math.PI * 0.48, Math.PI * 0.52), hullMat);
    hull.scale.set(0.75, 0.58, 1.55);
    hull.position.y = 0.2;
    hull.castShadow = true;
    g.add(hull);

    const deck = new THREE.Mesh(new THREE.CylinderGeometry(0.27, 0.27, 0.03, 16), deckMat);
    deck.scale.set(0.95, 1, 1.9);
    deck.position.y = 0.19;
    g.add(deck);

    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.022, 0.88, 8), deckMat);
    mast.position.set(0, 0.62, 0.02);
    mast.castShadow = true;
    g.add(mast);

    // Curved billowing mainsail
    const sailShape = new THREE.Shape();
    sailShape.moveTo(0, 0);
    sailShape.lineTo(0, 0.72);
    sailShape.quadraticCurveTo(0.32, 0.38, 0.46, 0.02);
    sailShape.closePath();
    const sail = new THREE.Mesh(new THREE.ShapeGeometry(sailShape), sailMat);
    sail.position.set(0, 0.28, 0.04);
    sail.rotation.y = Math.PI / 2;
    sail.castShadow = true;
    g.add(sail);

    return g;
  }

  public update(
    elapsed: number,
    dt: number,
    lanternIntensity: number,
    getCrownHeight?: (wx: number, wz: number) => number
  ): void {
    this.grassUniform.uTime.value = elapsed;
    this.grassMesh.visible = true;

    for (const f of this.flagUniforms) {
      f.uTime.value = elapsed;
    }

    // Update cove & placed lantern glow for Sunset / Twilight
    const flicker = 0.92 + Math.sin(elapsed * 9.5) * 0.05 + Math.cos(elapsed * 14.2) * 0.03;
    for (let i = 0; i < this.coveLanternLights.length; i++) {
      this.coveLanternLights[i].intensity = lanternIntensity * 2.2 * flicker;
      if (this.coveLanternFlames[i]) {
        this.coveLanternFlames[i].emissiveIntensity = 0.25 + lanternIntensity * 1.45 * flicker;
      }
    }

    // Update placed props (bouncy pop-in, terrain conform, floating boats!)
    for (const p of this.placedProps) {
      if (p.scale < 1) {
        p.scale = Math.min(1, p.scale + dt * 5.2);
        const overshoot = p.scale < 0.85 ? p.scale * 1.15 : 1 + (1 - p.scale) * 0.6;
        p.mesh.scale.setScalar(Math.min(1.12, overshoot));
        if (p.scale >= 1) p.mesh.scale.setScalar(1);
      }

      const sandY = this.sandField.getHeightAt(p.x, p.z);
      if (p.floats) {
        const waterY = this.sandField.getWaterSurfaceAt(p.x, p.z);
        if (waterY > sandY + 0.04) {
          // Floating & bobbing gently on water moat or ocean!
          const bob = Math.sin(elapsed * 2.8 + p.phase) * 0.035;
          p.mesh.position.y = THREE.MathUtils.lerp(p.mesh.position.y, waterY - 0.05 + bob, Math.min(1, dt * 8));
          p.mesh.rotation.z = Math.sin(elapsed * 2.2 + p.phase) * 0.08;
          p.mesh.rotation.x = Math.cos(elapsed * 1.7 + p.phase) * 0.06;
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
        // Settle cleanly onto live sand surface OR castle mold turret roof!
        const crownY = getCrownHeight ? getCrownHeight(p.x, p.z) : -999;
        const supportY = Math.max(sandY - 0.025, crownY - 0.02);
        p.mesh.position.y = THREE.MathUtils.lerp(p.mesh.position.y, supportY, Math.min(1, dt * 10));
      }
    }

    // Update popped-up buried treasures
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

    // Update adorable scuttling hermit crabs!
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
          // Pick a pleasant dry-to-damp beach destination
          c.targetX = THREE.MathUtils.clamp(c.x + (Math.random() - 0.5) * 6.5, -8.5, 8.5);
          c.targetZ = THREE.MathUtils.clamp(c.z + (Math.random() - 0.5) * 5.0, -7.2, 4.4);
        } else {
          const speed = 0.72;
          const nx = c.x + (dx / dist) * speed * dt;
          const nz = c.z + (dz / dist) * speed * dt;
          // Avoid walking straight into deep water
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

    // Update swooping coastal seagull overhead
    const gullT = elapsed * 0.26;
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
