import * as THREE from 'three';
import type { LoadedTextures } from './TextureLoader';
import type { MoldId } from '../types';
import type { SandField } from './SandField';
import type { ParticleSystem } from './ParticleSystem';

interface ActiveBucketAnim {
  bucket: THREE.Group;
  wx: number;
  wz: number;
  baseY: number;
  moldId: MoldId;
  rotationY: number;
  elapsed: number;
  stamped: boolean;
}

interface MoldAccent {
  mesh: THREE.Group;
  wx: number;
  wz: number;
  initialBaseY: number;
}

// Warm sun-washed realistic coastal beach-toy HDPE plastic palette (never garish neon!)
const BUCKET_COLORS: Record<MoldId, number> = {
  tower: 0xd96452, // terracotta coral bucket
  keep: 0x3b86a8, // faded coastal harbor blue
  wall: 0xe3a84b, // sunlit ochre yellow
  pyramid: 0x4ca696, // sea-glass sage teal
  turtle: 0x6f9e54, // coastal olive green
};

/**
 * Photorealistic Ribbed Beach-Toy Bucket Mold System:
 * - Smooth LatheGeometry ribbed plastic buckets with rolled rim lip & curved handle
 * - Anti-spam overlap guard so rapid taps never stack giant buckets inside each other!
 * - Sculpted sandcastles live 100% seamlessly in the 300x300 continuous triplanar SandField
 *   (ZERO plastic brown Lego cylinders or cube battlements!).
 * - Adds only authentic tiny beach-pebble accents (e.g. glossy beach-pebble turtle eyes!).
 */
export class MoldSystem {
  public readonly crownGroup = new THREE.Group();

  private readonly scene: THREE.Scene;
  private readonly sandField: SandField;
  private readonly particles: ParticleSystem;
  private readonly pebbleEyeMat: THREE.MeshPhysicalMaterial;

  private readonly activeAnims: ActiveBucketAnim[] = [];
  private readonly accents: MoldAccent[] = [];
  private lastStampTime = 0;

  constructor(
    scene: THREE.Scene,
    _textures: LoadedTextures,
    sandField: SandField,
    particles: ParticleSystem
  ) {
    this.scene = scene;
    this.sandField = sandField;
    this.particles = particles;
    this.scene.add(this.crownGroup);

    this.pebbleEyeMat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color('#23272c'),
      roughness: 0.14,
      metalness: 0.04,
      clearcoat: 0.85,
      clearcoatRoughness: 0.12,
    });
  }

  public clearAllDetails(): void {
    for (const a of this.accents) {
      this.crownGroup.remove(a.mesh);
    }
    this.accents.length = 0;
  }

  /** Returns false if throttled or overlapping an active bucket animation */
  public triggerMoldStamp(
    wx: number,
    wz: number,
    moldId: MoldId,
    rotationY: number,
    instant = false
  ): boolean {
    if (!instant) {
      const now = performance.now();
      if (now - this.lastStampTime < 380) return false;
      // Prevent dropping a second bucket right on top of one currently stamping!
      for (const anim of this.activeAnims) {
        if (Math.hypot(anim.wx - wx, anim.wz - wz) < 2.2) return false;
      }
      this.lastStampTime = now;
    }

    const baseY = Math.max(0.28, Math.min(this.sandField.getBaseHeightAt(wx, wz) + 0.32, this.sandField.getHeightAt(wx, wz)));

    if (instant) {
      this.finalizeStamp(wx, wz, moldId, rotationY);
      return true;
    }

    const bucket = this.createRealisticBucketMesh(moldId);
    bucket.position.set(wx, baseY + 2.2, wz);
    bucket.rotation.y = rotationY;
    this.scene.add(bucket);

    this.activeAnims.push({
      bucket,
      wx,
      wz,
      baseY,
      moldId,
      rotationY,
      elapsed: 0,
      stamped: false,
    });
    return true;
  }

  private finalizeStamp(wx: number, wz: number, moldId: MoldId, rotationY: number): void {
    const { baseY } = this.sandField.stampMold(wx, wz, moldId, rotationY);
    this.particles.emitMoldPuff(wx, baseY + 0.08, wz, moldId === 'keep' ? 1.55 : 1.15);

    // Add realistic small glossy coastal pebble eyes to the sculpted sand Sea Turtle!
    if (moldId === 'turtle') {
      const g = new THREE.Group();
      for (const sx of [-0.15, 0.15]) {
        const eye = new THREE.Mesh(new THREE.SphereGeometry(0.068, 16, 12), this.pebbleEyeMat);
        eye.scale.set(1.1, 0.72, 1.1);
        eye.position.set(sx, 0.28, 1.56);
        eye.castShadow = true;
        g.add(eye);
      }
      g.position.set(wx, baseY, wz);
      g.rotation.y = rotationY;
      this.crownGroup.add(g);
      this.accents.push({ mesh: g, wx, wz, initialBaseY: baseY });
    }
  }

  /** Realistic smooth LatheGeometry beach-toy bucket with vertical castle ribs & rolled rim! */
  private createRealisticBucketMesh(moldId: MoldId): THREE.Group {
    const group = new THREE.Group();
    const plasticMat = new THREE.MeshPhysicalMaterial({
      color: BUCKET_COLORS[moldId],
      roughness: 0.28,
      metalness: 0.0,
      clearcoat: 0.55,
      clearcoatRoughness: 0.22,
      envMapIntensity: 0.95,
    });
    const handleMat = new THREE.MeshPhysicalMaterial({
      color: 0xf7f2e8,
      roughness: 0.34,
      clearcoat: 0.4,
    });

    // Smooth Lathe profile of an inverted beach-castle bucket (narrow domed bottom up top, rolled lip at sand)
    const rScale = moldId === 'keep' ? 1.25 : moldId === 'pyramid' ? 1.2 : 0.92;
    const hScale = moldId === 'turtle' ? 0.55 : moldId === 'wall' ? 0.75 : 1.05;
    const pts = [
      new THREE.Vector2(0.0, 1.18 * hScale),
      new THREE.Vector2(0.68 * rScale, 1.18 * hScale),
      new THREE.Vector2(0.76 * rScale, 1.12 * hScale),
      new THREE.Vector2(0.88 * rScale, 0.72 * hScale),
      new THREE.Vector2(1.06 * rScale, 0.14 * hScale),
      new THREE.Vector2(1.14 * rScale, 0.09 * hScale),
      new THREE.Vector2(1.14 * rScale, 0.02),
      new THREE.Vector2(1.04 * rScale, 0.0),
    ];

    const latheGeo = new THREE.LatheGeometry(pts, 36);
    // Add subtle molded castle-fluting vertical ribs to the bucket wall!
    const pos = latheGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const r = Math.hypot(x, z);
      if (r > 0.25 && y > 0.12 && y < 1.1 * hScale) {
        const ang = Math.atan2(z, x);
        const flute = Math.sin(ang * 12) * 0.022 * rScale;
        const factor = (r + flute) / r;
        pos.setX(i, x * factor);
        pos.setZ(i, z * factor);
      }
    }
    latheGeo.computeVertexNormals();

    const body = new THREE.Mesh(latheGeo, plasticMat);
    if (moldId === 'wall') body.scale.set(1.45, 1.0, 0.62);
    if (moldId === 'turtle') body.scale.set(0.95, 1.0, 1.22);
    body.castShadow = true;
    body.receiveShadow = true;
    group.add(body);

    // Smooth curved carry handle resting gracefully around the side
    const handle = new THREE.Mesh(new THREE.TorusGeometry(0.98 * rScale, 0.032, 10, 28, Math.PI), handleMat);
    handle.position.y = 0.22;
    handle.rotation.x = 0.78;
    group.add(handle);

    return group;
  }

  public update(dt: number): void {
    for (let i = this.activeAnims.length - 1; i >= 0; i--) {
      const a = this.activeAnims[i];
      a.elapsed += dt;
      const t = a.elapsed;

      if (t < 0.16) {
        const u = t / 0.16;
        const ease = 1 - Math.pow(1 - u, 3);
        a.bucket.position.y = THREE.MathUtils.lerp(a.baseY + 2.0, a.baseY, ease);
      } else if (t < 0.34) {
        const pat = Math.abs(Math.sin(((t - 0.16) / 0.18) * Math.PI * 2));
        a.bucket.position.y = a.baseY;
        a.bucket.scale.set(1 + pat * 0.045, 1 - pat * 0.065, 1 + pat * 0.045);
      } else {
        if (!a.stamped) {
          a.stamped = true;
          this.finalizeStamp(a.wx, a.wz, a.moldId, a.rotationY);
        }
        const u = (t - 0.34) / 0.32;
        a.bucket.scale.set(1, 1, 1);
        a.bucket.position.y = a.baseY + Math.pow(u, 1.5) * 3.4;
        a.bucket.rotation.z = Math.sin(u * Math.PI) * 0.08;
        if (u >= 1) {
          this.scene.remove(a.bucket);
          this.activeAnims.splice(i, 1);
        }
      }
    }

    // Remove turtle pebble eyes if kid digs away the sand beneath them
    for (let i = this.accents.length - 1; i >= 0; i--) {
      const a = this.accents[i];
      const liveH = this.sandField.getHeightAt(a.wx, a.wz);
      if (liveH < a.initialBaseY - 0.15) {
        this.crownGroup.remove(a.mesh);
        this.accents.splice(i, 1);
      }
    }
  }
}
