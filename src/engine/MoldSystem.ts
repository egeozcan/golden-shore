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

interface DynamicPebbleEye {
  mesh: THREE.Mesh;
  wx: number;
  wz: number;
  initialY: number;
}

const BUCKET_COLORS: Record<MoldId, number> = {
  tower: 0xd96452,
  keep: 0x3b86a8,
  wall: 0xe3a84b,
  pyramid: 0x4ca696,
  turtle: 0x6f9e54,
};

/**
 * 100% Modifiable Real-Sand Bucket Mold System:
 * - Solid double-walled ribbed LatheGeometry beach buckets with pat-pat-PLOP reveal animation
 * - ZERO static unmodifiable castle meshes! Every single tower, royal keep, wall, pyramid, and
 *   sea turtle is sculpted DIRECTLY into the 361x361 deformable SandField so kids can dig right
 *   through towers, slice walls in half, pour sand over castles, rake them, smooth them, or erode them!
 * - For the Sea Turtle mold, places 2 tiny glossy beach-pebble eyes that dynamically follow the live
 *   sand height (and tumble/vanish naturally if you dig away the turtle's head!).
 */
export class MoldSystem {
  public readonly crownGroup = new THREE.Group();

  private readonly scene: THREE.Scene;
  private readonly sandField: SandField;
  private readonly particles: ParticleSystem;
  private readonly pebbleEyeMat: THREE.MeshPhysicalMaterial;

  private activeAnim: ActiveBucketAnim | null = null;
  private readonly turtleEyes: DynamicPebbleEye[] = [];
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
      color: new THREE.Color('#1e2228'),
      roughness: 0.14,
      metalness: 0.05,
      clearcoat: 0.85,
      clearcoatRoughness: 0.12,
    });
  }

  public isStamping(): boolean {
    return this.activeAnim !== null;
  }

  public clearAllDetails(): void {
    this.finishActiveBucketImmediate();
    for (const e of this.turtleEyes) {
      this.crownGroup.remove(e.mesh);
    }
    this.turtleEyes.length = 0;
  }

  private finishActiveBucketImmediate(): void {
    if (!this.activeAnim) return;
    if (!this.activeAnim.stamped) {
      this.activeAnim.stamped = true;
      this.finalizeStamp(
        this.activeAnim.wx,
        this.activeAnim.wz,
        this.activeAnim.moldId,
        this.activeAnim.rotationY,
        false
      );
    }
    this.scene.remove(this.activeAnim.bucket);
    this.activeAnim = null;
  }

  /** Everything is real SandField geometry now, so no separate fake crown height override is needed! */
  public getCrownSurfaceAt(_wx: number, _wz: number): number {
    return -999;
  }

  public triggerMoldStamp(
    wx: number,
    wz: number,
    moldId: MoldId,
    rotationY: number,
    instant = false
  ): boolean {
    if (!instant) {
      const now = performance.now();
      if (now - this.lastStampTime < 340) return false;
      this.lastStampTime = now;
      this.finishActiveBucketImmediate();
    }

    let highestRim = this.sandField.getHeightAt(wx, wz);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      highestRim = Math.max(
        highestRim,
        this.sandField.getHeightAt(wx + Math.cos(a) * 0.92, wz + Math.sin(a) * 0.92)
      );
    }
    const baseY = Math.max(0.24, Math.min(this.sandField.getBaseHeightAt(wx, wz) + 0.45, highestRim));

    if (instant) {
      this.finalizeStamp(wx, wz, moldId, rotationY, false);
      return true;
    }

    const bucket = this.createSolidRibbedBucketMesh(moldId);
    bucket.position.set(wx, baseY + 1.9, wz);
    bucket.rotation.y = rotationY;
    this.scene.add(bucket);

    this.activeAnim = {
      bucket,
      wx,
      wz,
      baseY,
      moldId,
      rotationY,
      elapsed: 0,
      stamped: false,
    };
    return true;
  }

  private finalizeStamp(
    wx: number,
    wz: number,
    moldId: MoldId,
    rotationY: number,
    emitFX: boolean
  ): void {
    // Remove any previous turtle pebble eyes within overlapping mold radius
    for (let i = this.turtleEyes.length - 1; i >= 0; i--) {
      const e = this.turtleEyes[i];
      if (Math.hypot(e.wx - wx, e.wz - wz) < 2.2) {
        this.crownGroup.remove(e.mesh);
        this.turtleEyes.splice(i, 1);
      }
    }

    const { baseY } = this.sandField.stampMold(wx, wz, moldId, rotationY);

    // Optional cute tiny real beach-pebble eyes placed symmetrically right onto the sculpted sand turtle's head!
    if (moldId === 'turtle') {
      const cosR = Math.cos(rotationY);
      const sinR = Math.sin(rotationY);
      for (const sx of [-0.145, 0.145]) {
        const lx = sx;
        const lz = 1.44;
        // Exact inverse of SandField's rotation (-rotationY) so both eyes sit symmetrically on the head!
        const ex = wx + lx * cosR - lz * sinR;
        const ez = wz + lx * sinR + lz * cosR;
        const ey = this.sandField.getHeightAt(ex, ez) + 0.022;
        const eye = new THREE.Mesh(new THREE.SphereGeometry(0.052, 14, 12), this.pebbleEyeMat);
        eye.scale.set(1.0, 0.78, 1.0);
        eye.position.set(ex, ey, ez);
        eye.castShadow = true;
        this.crownGroup.add(eye);
        this.turtleEyes.push({ mesh: eye, wx: ex, wz: ez, initialY: ey });
      }
    }

    if (emitFX) {
      this.particles.emitMoldPuff(wx, baseY + 0.08, wz, moldId === 'keep' ? 1.55 : 1.15);
    }
  }

  /**
   * Solid double-walled ribbed beach-castle bucket with strictly outward-facing normals.
   */
  private createSolidRibbedBucketMesh(moldId: MoldId): THREE.Group {
    const group = new THREE.Group();
    const plasticMat = new THREE.MeshPhysicalMaterial({
      color: BUCKET_COLORS[moldId],
      roughness: 0.44,
      metalness: 0.0,
      clearcoat: 0.22,
      clearcoatRoughness: 0.38,
      envMapIntensity: 0.72,
    });
    const handleMat = new THREE.MeshStandardMaterial({
      color: 0xf4eee3,
      roughness: 0.48,
      metalness: 0.05,
    });

    const rScale = moldId === 'keep' ? 1.15 : moldId === 'pyramid' ? 1.12 : 0.9;
    const hScale = moldId === 'turtle' ? 0.66 : moldId === 'wall' ? 0.76 : 1.0;

    const pts = [
      new THREE.Vector2(0.0, 1.08 * hScale),
      new THREE.Vector2(0.6 * rScale, 1.06 * hScale),
      new THREE.Vector2(0.96 * rScale, 0.05),
      new THREE.Vector2(1.04 * rScale, 0.0),
      new THREE.Vector2(1.13 * rScale, 0.03),
      new THREE.Vector2(1.13 * rScale, 0.1),
      new THREE.Vector2(1.04 * rScale, 0.16 * hScale),
      new THREE.Vector2(0.88 * rScale, 0.68 * hScale),
      new THREE.Vector2(0.75 * rScale, 1.06 * hScale),
      new THREE.Vector2(0.64 * rScale, 1.14 * hScale),
      new THREE.Vector2(0.36 * rScale, 1.17 * hScale),
      new THREE.Vector2(0.0, 1.18 * hScale),
    ];

    const latheGeo = new THREE.LatheGeometry(pts, 64);
    const pos = latheGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const r = Math.hypot(x, z);
      if (r > 0.35 && y > 0.14 && y < 1.05 * hScale) {
        const ang = Math.atan2(z, x);
        const flute = Math.sin(ang * 14) * 0.038 * rScale;
        const factor = (r + flute) / r;
        pos.setX(i, x * factor);
        pos.setZ(i, z * factor);
      }
    }
    latheGeo.computeVertexNormals();

    const body = new THREE.Mesh(latheGeo, plasticMat);
    if (moldId === 'wall') body.scale.set(1.32, 1.0, 0.68);
    body.castShadow = true;
    body.receiveShadow = true;
    group.add(body);

    const lugX = (moldId === 'wall' ? 1.32 : 1.0) * 1.14 * rScale;
    for (const side of [-1, 1]) {
      const lug = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.08, 12), plasticMat);
      lug.rotation.z = Math.PI / 2;
      lug.position.set(side * lugX, 0.14, 0);
      group.add(lug);
    }

    const handleRadius = lugX + 0.08;
    const handle = new THREE.Mesh(new THREE.TorusGeometry(handleRadius, 0.028, 12, 36, Math.PI), handleMat);
    handle.position.y = 0.14;
    handle.rotation.x = 1.35;
    handle.castShadow = true;
    group.add(handle);

    return group;
  }

  public update(dt: number): void {
    if (this.activeAnim) {
      const a = this.activeAnim;
      a.elapsed += dt;
      const t = a.elapsed;

      if (t < 0.16) {
        const u = t / 0.16;
        const ease = 1 - Math.pow(1 - u, 3);
        a.bucket.position.y = THREE.MathUtils.lerp(a.baseY + 1.9, a.baseY, ease);
      } else if (t < 0.34) {
        const pat = Math.abs(Math.sin(((t - 0.16) / 0.18) * Math.PI * 2));
        a.bucket.position.y = a.baseY;
        a.bucket.scale.set(1 + pat * 0.045, 1 - pat * 0.065, 1 + pat * 0.045);
      } else {
        if (!a.stamped) {
          a.stamped = true;
          this.finalizeStamp(a.wx, a.wz, a.moldId, a.rotationY, true);
        }
        const u = (t - 0.34) / 0.32;
        a.bucket.scale.set(1, 1, 1);
        a.bucket.position.y = a.baseY + Math.pow(u, 1.5) * 3.4;
        a.bucket.rotation.z = Math.sin(u * Math.PI) * 0.08;
        if (u >= 1) {
          this.scene.remove(a.bucket);
          this.activeAnim = null;
        }
      }
    }

    // Dynamic beach-pebble turtle eyes follow live sand height (and disappear if you dig away the turtle!)
    for (let i = this.turtleEyes.length - 1; i >= 0; i--) {
      const e = this.turtleEyes[i];
      const liveY = this.sandField.getHeightAt(e.wx, e.wz);
      if (liveY < e.initialY - 0.25) {
        this.crownGroup.remove(e.mesh);
        this.turtleEyes.splice(i, 1);
      } else {
        e.mesh.position.y = THREE.MathUtils.lerp(e.mesh.position.y, liveY + 0.024, Math.min(1, dt * 12));
      }
    }
  }
}
