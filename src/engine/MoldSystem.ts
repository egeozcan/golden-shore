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

interface PlacedMoldDetail {
  mesh: THREE.Group;
  moldId: MoldId;
  wx: number;
  wz: number;
  initialBaseY: number;
  spawnScale: number;
}

const BUCKET_COLORS: Record<MoldId, number> = {
  tower: 0xe64a3b, // classic sunny coral-red beach bucket
  keep: 0x2b82d9, // coastal cobalt blue fortress bucket
  wall: 0xf4a623, // warm marigold wall mold
  pyramid: 0x2ca98e, // sea-glass teal pyramid mold
  turtle: 0x7cb838, // sea-turtle meadow green mold
};

/**
 * Tactile Beach Bucket Mold System:
 * - Drops a glossy 3D beach bucket onto the sand, does a playful pat-pat-PLOP animation,
 *   stamps the deformable SandField heightfield, AND spawns razor-sharp wet-sand
 *   architectural details (battlements, doorways, turtle pebble eyes & shell relief)
 *   rendered with matching Nano Banana wet-sand PBR maps!
 */
export class MoldSystem {
  private readonly scene: THREE.Scene;
  private readonly sandField: SandField;
  private readonly particles: ParticleSystem;
  private readonly wetSandMat: THREE.MeshStandardMaterial;
  private readonly darkRecessMat: THREE.MeshStandardMaterial;
  private readonly pebbleEyeMat: THREE.MeshStandardMaterial;

  public readonly crownGroup = new THREE.Group();
  private readonly activeAnims: ActiveBucketAnim[] = [];
  private readonly placedDetails: PlacedMoldDetail[] = [];

  constructor(
    scene: THREE.Scene,
    textures: LoadedTextures,
    sandField: SandField,
    particles: ParticleSystem
  ) {
    this.scene = scene;
    this.sandField = sandField;
    this.particles = particles;
    this.scene.add(this.crownGroup);

    // Cloned wet-sand PBR material matched to freshly packed damp sandcastles
    const wetAlbedo = textures.sandWet.albedo.clone();
    wetAlbedo.needsUpdate = true;
    wetAlbedo.repeat.set(1.8, 1.8);
    const wetNormal = textures.sandWet.normal.clone();
    wetNormal.needsUpdate = true;
    wetNormal.repeat.set(1.8, 1.8);
    const wetRough = textures.sandWet.roughness.clone();
    wetRough.needsUpdate = true;
    wetRough.repeat.set(1.8, 1.8);

    this.wetSandMat = new THREE.MeshStandardMaterial({
      map: wetAlbedo,
      normalMap: wetNormal,
      normalScale: new THREE.Vector2(1.35, 1.35),
      roughnessMap: wetRough,
      color: new THREE.Color('#f2d8b4'),
      roughness: 0.78,
      metalness: 0.0,
      envMapIntensity: 0.82,
    });

    this.darkRecessMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#664a2c'),
      roughness: 0.94,
      metalness: 0.0,
    });

    this.pebbleEyeMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#1f2429'),
      roughness: 0.16,
      metalness: 0.05,
    });
  }

  public clearAllDetails(): void {
    for (const d of this.placedDetails) {
      this.crownGroup.remove(d.mesh);
    }
    this.placedDetails.length = 0;
  }

  /** Returns the architectural roof/surface elevation if (wx, wz) sits atop a placed castle mold */
  public getCrownSurfaceAt(wx: number, wz: number): number {
    let topY = -999;
    for (const d of this.placedDetails) {
      const dist = Math.hypot(wx - d.wx, wz - d.wz);
      if (d.moldId === 'keep' && dist < 1.38) {
        topY = Math.max(topY, d.initialBaseY + (dist < 0.62 ? 2.22 : 1.46));
      } else if (d.moldId === 'tower' && dist < 0.98) {
        topY = Math.max(topY, d.initialBaseY + 1.36);
      } else if (d.moldId === 'wall' && dist < 1.55) {
        topY = Math.max(topY, d.initialBaseY + 0.8);
      } else if (d.moldId === 'pyramid' && dist < 1.55) {
        const tier = dist < 0.45 ? 1.44 : dist < 0.85 ? 1.08 : dist < 1.25 ? 0.72 : 0.36;
        topY = Math.max(topY, d.initialBaseY + tier);
      }
    }
    return topY;
  }

  public triggerMoldStamp(wx: number, wz: number, moldId: MoldId, rotationY: number): void {
    const baseY = Math.max(0.24, this.sandField.getHeightAt(wx, wz));
    const bucket = this.createGlossyBucketMesh(moldId);
    bucket.position.set(wx, baseY + 2.8, wz);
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
  }

  private createGlossyBucketMesh(moldId: MoldId): THREE.Group {
    const group = new THREE.Group();
    const plasticMat = new THREE.MeshPhysicalMaterial({
      color: BUCKET_COLORS[moldId],
      roughness: 0.18,
      metalness: 0.0,
      clearcoat: 0.85,
      clearcoatRoughness: 0.12,
      envMapIntensity: 1.2,
    });
    const rimMat = new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      roughness: 0.25,
      clearcoat: 0.6,
    });

    // Upside-down beach bucket mold ready to stamp!
    if (moldId === 'wall') {
      const body = new THREE.Mesh(new THREE.BoxGeometry(3.4, 1.05, 1.15), plasticMat);
      body.position.y = 0.52;
      body.castShadow = true;
      group.add(body);
      const lip = new THREE.Mesh(new THREE.BoxGeometry(3.6, 0.12, 1.32), rimMat);
      lip.position.y = 0.06;
      group.add(lip);
    } else if (moldId === 'turtle') {
      const shell = new THREE.Mesh(new THREE.SphereGeometry(1.35, 24, 16, 0, Math.PI * 2, 0, Math.PI * 0.5), plasticMat);
      shell.scale.set(0.95, 0.65, 1.25);
      shell.castShadow = true;
      group.add(shell);
      const lip = new THREE.Mesh(new THREE.TorusGeometry(1.22, 0.08, 10, 28), rimMat);
      lip.rotation.x = Math.PI / 2;
      lip.scale.set(0.95, 1.25, 1);
      lip.position.y = 0.05;
      group.add(lip);
    } else {
      const isSquare = moldId === 'keep' || moldId === 'pyramid';
      const segs = isSquare ? 4 : 28;
      const topR = moldId === 'keep' ? 1.55 : moldId === 'pyramid' ? 0.55 : 0.92;
      const botR = moldId === 'keep' ? 1.95 : moldId === 'pyramid' ? 2.05 : 1.32;
      const h = moldId === 'keep' ? 1.55 : 1.38;
      const body = new THREE.Mesh(new THREE.CylinderGeometry(topR, botR, h, segs), plasticMat);
      if (isSquare) body.rotation.y = Math.PI / 4;
      body.position.y = h * 0.5;
      body.castShadow = true;
      group.add(body);

      // Glossy rim ring at bottom
      const rim = new THREE.Mesh(new THREE.TorusGeometry(botR * 0.96, 0.075, 12, isSquare ? 4 : 28), rimMat);
      rim.rotation.x = Math.PI / 2;
      if (isSquare) rim.rotation.z = Math.PI / 4;
      rim.position.y = 0.06;
      group.add(rim);

      // Cute white curved carry handle resting on side
      const handle = new THREE.Mesh(new THREE.TorusGeometry(botR * 0.82, 0.045, 8, 24, Math.PI), rimMat);
      handle.position.y = 0.25;
      handle.rotation.x = 0.72;
      group.add(handle);
    }

    return group;
  }

  /** Creates crisp architectural wet-sand crown details matching the heightfield stamp */
  private createArchitecturalCrown(moldId: MoldId): THREE.Group {
    const g = new THREE.Group();

    if (moldId === 'tower') {
      // Crisp cylindrical sandcastle tower rising cleanly from the damp sand skirt!
      const turret = new THREE.Mesh(new THREE.CylinderGeometry(0.92, 1.18, 1.38, 28), this.wetSandMat);
      turret.position.y = 0.69;
      turret.castShadow = true;
      turret.receiveShadow = true;
      g.add(turret);

      const collar = new THREE.Mesh(new THREE.TorusGeometry(0.94, 0.075, 10, 28), this.wetSandMat);
      collar.rotation.x = Math.PI / 2;
      collar.position.y = 1.3;
      collar.castShadow = true;
      g.add(collar);

      for (let i = 0; i < 8; i++) {
        const ang = (i / 8) * Math.PI * 2;
        const merlon = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.25, 0.22), this.wetSandMat);
        merlon.position.set(Math.cos(ang) * 0.84, 1.46, Math.sin(ang) * 0.84);
        merlon.rotation.y = -ang;
        merlon.castShadow = true;
        merlon.receiveShadow = true;
        g.add(merlon);
      }

      // Arched doorway carved into front
      const door = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.44, 0.14), this.darkRecessMat);
      door.position.set(0, 0.5, 1.04);
      g.add(door);
      const arch = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.14, 14), this.darkRecessMat);
      arch.rotation.x = Math.PI / 2;
      arch.position.set(0, 0.72, 1.04);
      g.add(arch);
    } else if (moldId === 'keep') {
      // Grand central fortress keep with 4 crenellated corner turrets & grand arched gate!
      const core = new THREE.Mesh(new THREE.BoxGeometry(2.65, 1.48, 2.65), this.wetSandMat);
      core.position.y = 0.74;
      core.castShadow = true;
      core.receiveShadow = true;
      g.add(core);

      const offsets = [
        [-1.22, -1.22],
        [1.22, -1.22],
        [-1.22, 1.22],
        [1.22, 1.22],
      ];
      for (const [ox, oz] of offsets) {
        const ct = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.54, 1.88, 18), this.wetSandMat);
        ct.position.set(ox, 0.94, oz);
        ct.castShadow = true;
        ct.receiveShadow = true;
        g.add(ct);
        for (let m = 0; m < 6; m++) {
          const a = (m / 6) * Math.PI * 2;
          const b = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.18, 0.14), this.wetSandMat);
          b.position.set(ox + Math.cos(a) * 0.36, 1.94, oz + Math.sin(a) * 0.36);
          b.rotation.y = -a;
          b.castShadow = true;
          g.add(b);
        }
      }

      // Central royal cupola turret + battlement crown
      const spire = new THREE.Mesh(new THREE.CylinderGeometry(0.58, 0.72, 0.82, 22), this.wetSandMat);
      spire.position.y = 1.82;
      spire.castShadow = true;
      spire.receiveShadow = true;
      g.add(spire);
      for (let m = 0; m < 8; m++) {
        const a = (m / 8) * Math.PI * 2;
        const b = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.18, 0.15), this.wetSandMat);
        b.position.set(Math.cos(a) * 0.54, 2.28, Math.sin(a) * 0.54);
        b.rotation.y = -a;
        b.castShadow = true;
        g.add(b);
      }

      // Grand recessed gateway
      const gate = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.68, 0.18), this.darkRecessMat);
      gate.position.set(0, 0.56, 1.29);
      g.add(gate);
      const gateArch = new THREE.Mesh(new THREE.CylinderGeometry(0.31, 0.31, 0.18, 16), this.darkRecessMat);
      gateArch.rotation.x = Math.PI / 2;
      gateArch.position.set(0, 0.9, 1.29);
      g.add(gateArch);
    } else if (moldId === 'wall') {
      const wall = new THREE.Mesh(new THREE.BoxGeometry(3.35, 0.82, 0.82), this.wetSandMat);
      wall.position.y = 0.4;
      wall.castShadow = true;
      wall.receiveShadow = true;
      g.add(wall);

      for (let i = -3; i <= 3; i++) {
        for (const zOff of [-0.32, 0.32]) {
          const merlon = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.2, 0.18), this.wetSandMat);
          merlon.position.set(i * 0.48, 0.89, zOff);
          merlon.castShadow = true;
          g.add(merlon);
        }
      }
    } else if (moldId === 'pyramid') {
      const tiers = [
        { w: 3.2, h: 0.38, y: 0.18 },
        { w: 2.4, h: 0.38, y: 0.55 },
        { w: 1.62, h: 0.38, y: 0.92 },
        { w: 0.92, h: 0.36, y: 1.28 },
      ];
      for (const t of tiers) {
        const box = new THREE.Mesh(new THREE.BoxGeometry(t.w, t.h, t.w), this.wetSandMat);
        box.position.y = t.y;
        box.castShadow = true;
        box.receiveShadow = true;
        g.add(box);
      }
      // Mini stepped front stairway
      const stairs = new THREE.Mesh(new THREE.BoxGeometry(0.54, 1.15, 0.95), this.wetSandMat);
      stairs.position.set(0, 0.56, 1.05);
      stairs.rotation.x = 0.62;
      stairs.castShadow = true;
      g.add(stairs);
    } else if (moldId === 'turtle') {
      // Cute dark shiny coastal pebble eyes + sculpted sand shell hex ridge bosses!
      for (const sx of [-0.14, 0.14]) {
        const eye = new THREE.Mesh(new THREE.SphereGeometry(0.065, 12, 10), this.pebbleEyeMat);
        eye.position.set(sx, 0.27, 1.56);
        eye.castShadow = true;
        g.add(eye);
      }
      // Subtle sculpted sand shell scutes sitting cleanly on the turtle dome
      const scutePositions = [
        [0, 0.64, 0.0, 0.36],
        [0, 0.56, 0.58, 0.28],
        [0, 0.56, -0.58, 0.28],
        [-0.5, 0.48, 0.22, 0.25],
        [0.5, 0.48, 0.22, 0.25],
        [-0.48, 0.46, -0.35, 0.24],
        [0.48, 0.46, -0.35, 0.24],
      ];
      for (const [sx, sy, sz, sr] of scutePositions) {
        const plate = new THREE.Mesh(new THREE.CylinderGeometry(sr * 0.72, sr, 0.09, 6), this.wetSandMat);
        plate.position.set(sx, sy, sz);
        plate.castShadow = true;
        plate.receiveShadow = true;
        g.add(plate);
      }
    }

    return g;
  }

  public update(dt: number): void {
    // Animate active bucket pat-pat-PLOP stamps
    for (let i = this.activeAnims.length - 1; i >= 0; i--) {
      const a = this.activeAnims[i];
      a.elapsed += dt;
      const t = a.elapsed;

      if (t < 0.18) {
        // Drop smoothly onto sand
        const u = t / 0.18;
        const ease = 1 - Math.pow(1 - u, 3);
        a.bucket.position.y = THREE.MathUtils.lerp(a.baseY + 2.4, a.baseY, ease);
      } else if (t < 0.38) {
        // Playful pat-pat squash on top of the bucket!
        const pat = Math.abs(Math.sin(((t - 0.18) / 0.2) * Math.PI * 2));
        a.bucket.position.y = a.baseY;
        a.bucket.scale.set(1 + pat * 0.055, 1 - pat * 0.08, 1 + pat * 0.055);
      } else {
        if (!a.stamped) {
          a.stamped = true;
          const { baseY } = this.sandField.stampMold(a.wx, a.wz, a.moldId, a.rotationY);
          const crown = this.createArchitecturalCrown(a.moldId);
          crown.position.set(a.wx, baseY - 0.04, a.wz);
          crown.rotation.y = a.rotationY;
          crown.scale.set(1, 0.85, 1);
          this.crownGroup.add(crown);
          this.placedDetails.push({
            mesh: crown,
            moldId: a.moldId,
            wx: a.wx,
            wz: a.wz,
            initialBaseY: baseY,
            spawnScale: 0.85,
          });
          this.particles.emitMoldPuff(a.wx, baseY + 0.06, a.wz, a.moldId === 'keep' ? 1.6 : 1.15);
        }

        // Lift bucket straight up and pop out!
        const u = (t - 0.38) / 0.36;
        a.bucket.scale.set(1, 1, 1);
        a.bucket.position.y = a.baseY + Math.pow(u, 1.5) * 3.8;
        a.bucket.rotation.z = Math.sin(u * Math.PI) * 0.12;
        if (u >= 1) {
          this.scene.remove(a.bucket);
          this.activeAnims.splice(i, 1);
        }
      }
    }

    // Spring-settle newly stamped crowns & remove crowns if kid digs a deep hole beneath them!
    for (let i = this.placedDetails.length - 1; i >= 0; i--) {
      const d = this.placedDetails[i];
      if (d.spawnScale < 1) {
        d.spawnScale = Math.min(1, d.spawnScale + dt * 4.5);
        d.mesh.scale.set(1, d.spawnScale, 1);
      }
      const liveH = this.sandField.getHeightAt(d.wx, d.wz);
      if (liveH < d.initialBaseY - 0.28) {
        // Sand beneath was dug away — crumble detail cleanly!
        this.particles.emitDigSplash(d.wx, liveH + 0.2, d.wz, 12);
        this.crownGroup.remove(d.mesh);
        this.placedDetails.splice(i, 1);
      }
    }
  }
}
