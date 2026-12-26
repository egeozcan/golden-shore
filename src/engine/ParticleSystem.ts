import * as THREE from 'three';
import type { LoadedTextures } from './TextureLoader';
import type { SandField } from './SandField';

interface Particle {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  life: number;
  size: number;
  gravity: number;
  r: number;
  g: number;
  b: number;
  kind: 'sand' | 'water' | 'sparkle' | 'bubble';
}

/**
 * High-performance pooled particle system for cascading sand grains,
 * shovel clumps, shimmering water droplets, mold dust puffs, celebratory
 * rainbow bubbles, sparkles, and ambient twilight fireflies / daytime butterflies.
 */
export class ParticleSystem {
  private readonly maxParticles = 900;
  private readonly sand: SandField;
  private readonly particles: Particle[] = [];
  private cursor = 0;

  private readonly pixelRatio = { value: 1 };
  private readonly softPos: Float32Array;
  private readonly softCol: Float32Array;
  private readonly softSize: Float32Array;
  private readonly softPoints: THREE.Points;

  private readonly sparkPos: Float32Array;
  private readonly sparkCol: Float32Array;
  private readonly sparkSize: Float32Array;
  private readonly sparkPoints: THREE.Points;

  // Ambient coastal fireflies (twilight) / sun motes
  private readonly fireflyCount = 44;
  private readonly fireflyGeo: THREE.BufferGeometry;
  private readonly fireflySeeds: Float32Array;
  private readonly fireflyPoints: THREE.Points;
  private readonly fireflyMat: THREE.PointsMaterial;

  constructor(scene: THREE.Scene, textures: LoadedTextures, sand: SandField) {
    this.sand = sand;
    for (let i = 0; i < this.maxParticles; i++) {
      this.particles.push({
        active: false,
        x: 0,
        y: -999,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        age: 0,
        life: 1,
        size: 0.1,
        gravity: 9.8,
        r: 1,
        g: 1,
        b: 1,
        kind: 'sand',
      });
    }

    const createPointCloud = (tex: THREE.Texture, additive: boolean) => {
      const geo = new THREE.BufferGeometry();
      const pos = new Float32Array(this.maxParticles * 3);
      const col = new Float32Array(this.maxParticles * 3);
      const sz = new Float32Array(this.maxParticles);
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
      geo.setAttribute('color', new THREE.BufferAttribute(col, 3).setUsage(THREE.DynamicDrawUsage));
      geo.setAttribute('aSize', new THREE.BufferAttribute(sz, 1).setUsage(THREE.DynamicDrawUsage));

      const mat = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
        uniforms: {
          uMap: { value: tex },
          uPixelRatio: this.pixelRatio,
        },
        vertexShader: /* glsl */ `
          attribute float aSize;
          attribute vec3 color;
          varying vec3 vColor;
          uniform float uPixelRatio;
          void main() {
            vColor = color;
            vec4 mv = modelViewMatrix * vec4(position, 1.0);
            gl_PointSize = aSize * uPixelRatio * (260.0 / max(1.0, -mv.z));
            gl_Position = projectionMatrix * mv;
          }
        `,
        fragmentShader: /* glsl */ `
          uniform sampler2D uMap;
          varying vec3 vColor;
          void main() {
            vec4 tex = texture2D(uMap, gl_PointCoord);
            if (tex.a < 0.04) discard;
            gl_FragColor = vec4(vColor * tex.rgb, tex.a * 0.92);
          }
        `,
      });

      const points = new THREE.Points(geo, mat);
      points.frustumCulled = false;
      points.renderOrder = 10;
      scene.add(points);
      return { pos, col, sz, points };
    };

    const soft = createPointCloud(textures.softCircle, false);
    this.softPos = soft.pos;
    this.softCol = soft.col;
    this.softSize = soft.sz;
    this.softPoints = soft.points;

    const spark = createPointCloud(textures.sparkle, true);
    this.sparkPos = spark.pos;
    this.sparkCol = spark.col;
    this.sparkSize = spark.sz;
    this.sparkPoints = spark.points;

    // Ambient twilight fireflies over dunes & rocks
    this.fireflyGeo = new THREE.BufferGeometry();
    const fPos = new Float32Array(this.fireflyCount * 3);
    this.fireflySeeds = new Float32Array(this.fireflyCount * 4);
    for (let i = 0; i < this.fireflyCount; i++) {
      this.fireflySeeds[i * 4] = (Math.random() - 0.5) * 20;
      this.fireflySeeds[i * 4 + 1] = -9.5 + Math.random() * 14.5;
      this.fireflySeeds[i * 4 + 2] = 0.9 + Math.random() * 2.2;
      this.fireflySeeds[i * 4 + 3] = Math.random() * Math.PI * 2;
      fPos[i * 3] = this.fireflySeeds[i * 4];
      fPos[i * 3 + 1] = this.fireflySeeds[i * 4 + 2];
      fPos[i * 3 + 2] = this.fireflySeeds[i * 4 + 1];
    }
    this.fireflyGeo.setAttribute('position', new THREE.BufferAttribute(fPos, 3));
    this.fireflyMat = new THREE.PointsMaterial({
      map: textures.softCircle,
      color: new THREE.Color('#ffd87a'),
      size: 0.19,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.fireflyPoints = new THREE.Points(this.fireflyGeo, this.fireflyMat);
    this.fireflyPoints.renderOrder = 12;
    scene.add(this.fireflyPoints);
  }

  public setPixelRatio(ratio: number): void {
    this.pixelRatio.value = ratio;
  }

  private spawn(p: Partial<Particle>): void {
    const slot = this.particles[this.cursor];
    this.cursor = (this.cursor + 1) % this.maxParticles;
    slot.active = true;
    slot.x = p.x ?? 0;
    slot.y = p.y ?? 0;
    slot.z = p.z ?? 0;
    slot.vx = p.vx ?? 0;
    slot.vy = p.vy ?? 0;
    slot.vz = p.vz ?? 0;
    slot.age = 0;
    slot.life = p.life ?? 0.7;
    slot.size = p.size ?? 0.12;
    slot.gravity = p.gravity ?? 9.5;
    slot.r = p.r ?? 0.94;
    slot.g = p.g ?? 0.81;
    slot.b = p.b ?? 0.56;
    slot.kind = p.kind ?? 'sand';
  }

  public emitSandPour(wx: number, wy: number, wz: number, count = 7): void {
    for (let i = 0; i < count; i++) {
      const shade = 0.86 + Math.random() * 0.2;
      this.spawn({
        x: wx + (Math.random() - 0.5) * 0.24,
        y: wy + 1.15 + Math.random() * 0.45,
        z: wz + (Math.random() - 0.5) * 0.24,
        vx: (Math.random() - 0.5) * 0.7,
        vy: -1.4 - Math.random() * 1.2,
        vz: (Math.random() - 0.5) * 0.7,
        life: 0.45 + Math.random() * 0.28,
        size: 0.08 + Math.random() * 0.08,
        gravity: 9.8,
        r: 0.95 * shade,
        g: 0.82 * shade,
        b: 0.58 * shade,
        kind: 'sand',
      });
    }
  }

  public emitDigSplash(wx: number, wy: number, wz: number, count = 8): void {
    for (let i = 0; i < count; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = 1.2 + Math.random() * 2.1;
      const shade = 0.75 + Math.random() * 0.25;
      this.spawn({
        x: wx + Math.cos(ang) * 0.25,
        y: wy + 0.08,
        z: wz + Math.sin(ang) * 0.25,
        vx: Math.cos(ang) * spd,
        vy: 1.8 + Math.random() * 1.9,
        vz: Math.sin(ang) * spd,
        life: 0.5 + Math.random() * 0.3,
        size: 0.1 + Math.random() * 0.11,
        gravity: 11.5,
        r: 0.88 * shade,
        g: 0.73 * shade,
        b: 0.5 * shade,
        kind: 'sand',
      });
    }
  }

  public emitWaterStream(fromX: number, fromY: number, fromZ: number, toX: number, toZ: number, count = 8): void {
    for (let i = 0; i < count; i++) {
      const dx = (toX - fromX) * 1.8 + (Math.random() - 0.5) * 0.85;
      const dz = (toZ - fromZ) * 1.8 + (Math.random() - 0.5) * 0.85;
      this.spawn({
        x: fromX + (Math.random() - 0.5) * 0.16,
        y: fromY + (Math.random() - 0.5) * 0.1,
        z: fromZ + (Math.random() - 0.5) * 0.16,
        vx: dx,
        vy: -0.6 - Math.random() * 0.9,
        vz: dz,
        life: 0.42 + Math.random() * 0.22,
        size: 0.09 + Math.random() * 0.08,
        gravity: 10.5,
        r: 0.62 + Math.random() * 0.3,
        g: 0.9 + Math.random() * 0.1,
        b: 1.0,
        kind: 'water',
      });
    }
  }

  public emitMoldPuff(wx: number, wy: number, wz: number, radius = 1.2): void {
    for (let i = 0; i < 36; i++) {
      const ang = (i / 36) * Math.PI * 2 + Math.random() * 0.2;
      const r = radius * (0.75 + Math.random() * 0.35);
      const spd = 0.8 + Math.random() * 1.4;
      this.spawn({
        x: wx + Math.cos(ang) * r,
        y: wy + 0.08,
        z: wz + Math.sin(ang) * r,
        vx: Math.cos(ang) * spd,
        vy: 0.9 + Math.random() * 1.1,
        vz: Math.sin(ang) * spd,
        life: 0.55 + Math.random() * 0.35,
        size: 0.12 + Math.random() * 0.12,
        gravity: 7.5,
        r: 0.92,
        g: 0.78,
        b: 0.54,
        kind: 'sand',
      });
    }
    this.emitSparkleBurst(wx, wy + 0.85, wz, 14);
  }

  public emitSparkleBurst(wx: number, wy: number, wz: number, count = 24): void {
    const palette: [number, number, number][] = [
      [1.0, 0.92, 0.45],
      [1.0, 0.65, 0.78],
      [0.45, 0.95, 1.0],
      [0.72, 1.0, 0.62],
    ];
    for (let i = 0; i < count; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = 0.9 + Math.random() * 2.4;
      const col = palette[i % palette.length];
      this.spawn({
        x: wx + (Math.random() - 0.5) * 0.4,
        y: wy + Math.random() * 0.35,
        z: wz + (Math.random() - 0.5) * 0.4,
        vx: Math.cos(ang) * spd,
        vy: 1.6 + Math.random() * 2.4,
        vz: Math.sin(ang) * spd,
        life: 0.75 + Math.random() * 0.65,
        size: 0.24 + Math.random() * 0.22,
        gravity: 2.2,
        r: col[0],
        g: col[1],
        b: col[2],
        kind: 'sparkle',
      });
    }
  }

  public emitCelebrationBubbles(wx: number, wy: number, wz: number, count = 32): void {
    const colors: [number, number, number][] = [
      [0.75, 0.95, 1.0],
      [1.0, 0.82, 0.94],
      [1.0, 0.96, 0.72],
      [0.78, 1.0, 0.88],
    ];
    for (let i = 0; i < count; i++) {
      const ang = Math.random() * Math.PI * 2;
      const col = colors[i % colors.length];
      this.spawn({
        x: wx + Math.cos(ang) * (0.4 + Math.random() * 1.4),
        y: wy + 0.3 + Math.random() * 0.8,
        z: wz + Math.sin(ang) * (0.4 + Math.random() * 1.4),
        vx: Math.cos(ang) * (0.4 + Math.random() * 0.8),
        vy: 1.4 + Math.random() * 1.8,
        vz: Math.sin(ang) * (0.4 + Math.random() * 0.8),
        life: 1.6 + Math.random() * 1.2,
        size: 0.24 + Math.random() * 0.2,
        gravity: -0.65,
        r: col[0],
        g: col[1],
        b: col[2],
        kind: 'bubble',
      });
    }
    this.emitSparkleBurst(wx, wy + 0.8, wz, 28);
  }

  private drawLive(points: THREE.Points, count: number): void {
    points.visible = count > 0;
    if (!count) return;
    const geo = points.geometry;
    geo.setDrawRange(0, count);
    for (const name in geo.attributes) {
      const attr = geo.attributes[name] as THREE.BufferAttribute;
      attr.clearUpdateRanges();
      attr.addUpdateRange(0, count * attr.itemSize);
      attr.needsUpdate = true;
    }
  }

  public update(elapsed: number, dt: number, twilightFactor: number): void {
    let sparks = 0, soft = 0;
    for (let i = 0; i < this.maxParticles; i++) {
      const p = this.particles[i];
      if (!p.active) continue;

      p.age += dt;
      if (p.age >= p.life) {
        p.active = false;
        continue;
      }

      p.vy -= p.gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      if (p.vy < 0 && (p.kind === 'water' || p.kind === 'sand')) {
        const ground = this.sand.getHeightAt(p.x, p.z);
        const water = this.sand.waterSim;
        const level = water.getWaterSurfaceAt(p.x, p.z);
        if (p.y <= Math.max(ground, level)) {
          p.active = false;
          if (level > ground && water.getWaterDepthAt(p.x, p.z) > 0.003) {
            // The tool already supplied the volume. Droplets and shovel
            // clumps only contribute momentum when they actually land.
            water.disturbSurface(p.x, p.z, 0.14, Math.min(0.13, -p.vy * p.size * 0.2));
          }
          continue;
        }
      }
      if (p.kind === 'bubble') {
        p.x += Math.sin(elapsed * 3.5 + i) * 0.45 * dt;
        p.z += Math.cos(elapsed * 2.9 + i) * 0.45 * dt;
      }

      const fade = 1 - p.age / p.life;
      if (p.kind === 'sparkle') {
        const i3 = sparks * 3;
        this.sparkPos[i3] = p.x;
        this.sparkPos[i3 + 1] = p.y;
        this.sparkPos[i3 + 2] = p.z;
        this.sparkCol[i3] = p.r * fade;
        this.sparkCol[i3 + 1] = p.g * fade;
        this.sparkCol[i3 + 2] = p.b * fade;
        this.sparkSize[sparks++] = p.size * (0.45 + fade * 0.85);
      } else {
        const i3 = soft * 3;
        this.softPos[i3] = p.x;
        this.softPos[i3 + 1] = p.y;
        this.softPos[i3 + 2] = p.z;
        this.softCol[i3] = p.r;
        this.softCol[i3 + 1] = p.g;
        this.softCol[i3 + 2] = p.b;
        this.softSize[soft++] = p.size * (p.kind === 'bubble' ? Math.sin(fade * Math.PI) * 1.15 : fade);
      }
    }

    this.drawLive(this.softPoints, soft);
    this.drawLive(this.sparkPoints, sparks);

    // Update soft warm twilight firefly bokeh orbs
    this.fireflyMat.opacity = Math.max(0, twilightFactor * 0.72);
    this.fireflyPoints.visible = twilightFactor > 0.02;
    if (this.fireflyPoints.visible) {
      const posArr = this.fireflyGeo.attributes.position.array as Float32Array;
      for (let i = 0; i < this.fireflyCount; i++) {
        const bx = this.fireflySeeds[i * 4];
        const bz = this.fireflySeeds[i * 4 + 1];
        const by = this.fireflySeeds[i * 4 + 2];
        const ph = this.fireflySeeds[i * 4 + 3];
        posArr[i * 3] = bx + Math.sin(elapsed * 0.75 + ph) * 1.1;
        posArr[i * 3 + 1] = by + Math.sin(elapsed * 1.4 + ph * 1.7) * 0.42;
        posArr[i * 3 + 2] = bz + Math.cos(elapsed * 0.65 + ph * 1.3) * 1.1;
      }
      this.fireflyGeo.attributes.position.needsUpdate = true;
    }
  }
}
