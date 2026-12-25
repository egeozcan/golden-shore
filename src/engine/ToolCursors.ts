import * as THREE from 'three';
import type { LoadedTextures } from './TextureLoader';
import type { MoldId, PropId, ToolId } from '../types';

/**
 * Tactile 3D Interactive Beach Tool Cursors:
 * Displays a realistic 3D wooden shovel, brass/teal watering can, wooden sand rake,
 * golden pour scoop, patting ring, or translucent mold/prop footprint right on the beach!
 */
export class ToolCursors {
  public readonly root: THREE.Group;

  private readonly shovelGroup: THREE.Group;
  private readonly waterCanGroup: THREE.Group;
  private readonly rakeGroup: THREE.Group;
  private readonly pourRing: THREE.Mesh;
  private readonly moldGhost: THREE.Mesh;
  private readonly propGhost: THREE.Mesh;

  private currentTool: ToolId = 'pour';
  private active = false;
  private tiltAmount = 0;

  constructor(scene: THREE.Scene, textures: LoadedTextures) {
    this.root = new THREE.Group();
    this.root.visible = false;
    scene.add(this.root);

    const woodMat = new THREE.MeshStandardMaterial({
      map: textures.driftwood.albedo,
      normalMap: textures.driftwood.normal,
      roughness: 0.72,
    });

    // 1. Soft sunlit brush ring (for Pour & Smooth)
    const ringGeo = new THREE.RingGeometry(0.95, 1.12, 40);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: '#fff4cf',
      transparent: true,
      opacity: 0.75,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.pourRing = new THREE.Mesh(ringGeo, ringMat);
    this.pourRing.position.y = 0.06;
    this.root.add(this.pourRing);

    // 2. Real 3D Beach Shovel (Dig tool)
    this.shovelGroup = new THREE.Group();
    const bladeMat = new THREE.MeshPhysicalMaterial({
      color: '#e55039',
      roughness: 0.24,
      metalness: 0.35,
      clearcoat: 0.7,
    });
    const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.06, 1.35, 10), woodMat);
    handle.position.set(0, 1.05, -0.35);
    handle.rotation.x = 0.55;
    handle.castShadow = true;
    this.shovelGroup.add(handle);

    const grip = new THREE.Mesh(new THREE.TorusGeometry(0.14, 0.04, 8, 16), bladeMat);
    grip.position.set(0, 1.68, -0.76);
    grip.rotation.x = 0.55;
    this.shovelGroup.add(grip);

    const blade = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.26, 0.62, 12, 1, false, -Math.PI * 0.38, Math.PI * 0.76), bladeMat);
    blade.position.set(0, 0.36, 0.08);
    blade.rotation.x = 0.72;
    blade.castShadow = true;
    this.shovelGroup.add(blade);
    this.root.add(this.shovelGroup);

    // 3. Vintage Teal/Brass Beach Watering Can (Water tool)
    this.waterCanGroup = new THREE.Group();
    const tinMat = new THREE.MeshPhysicalMaterial({
      color: '#18a4bc',
      roughness: 0.22,
      metalness: 0.42,
      clearcoat: 0.65,
    });
    const brassMat = new THREE.MeshStandardMaterial({
      color: '#e6b85c',
      roughness: 0.25,
      metalness: 0.85,
    });

    const canBody = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.44, 0.78, 20), tinMat);
    canBody.position.set(0.65, 1.45, 0);
    canBody.castShadow = true;
    this.waterCanGroup.add(canBody);

    const spout = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.11, 0.88, 12), tinMat);
    spout.position.set(0.18, 1.48, 0);
    spout.rotation.z = 0.82;
    spout.castShadow = true;
    this.waterCanGroup.add(spout);

    const rose = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.06, 0.14, 16), brassMat);
    rose.position.set(-0.14, 1.78, 0);
    rose.rotation.z = 0.82;
    this.waterCanGroup.add(rose);

    const canHandle = new THREE.Mesh(new THREE.TorusGeometry(0.32, 0.045, 8, 18, Math.PI * 1.15), brassMat);
    canHandle.position.set(0.95, 1.56, 0);
    canHandle.rotation.z = -0.3;
    this.waterCanGroup.add(canHandle);
    this.root.add(this.waterCanGroup);

    // 4. Wooden 5-Tine Beach Rake (Rake tool)
    this.rakeGroup = new THREE.Group();
    const rakePole = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.05, 1.5, 10), woodMat);
    rakePole.position.set(0, 0.92, -0.52);
    rakePole.rotation.x = 0.68;
    rakePole.castShadow = true;
    this.rakeGroup.add(rakePole);

    const crossbar = new THREE.Mesh(new THREE.BoxGeometry(1.55, 0.1, 0.12), woodMat);
    crossbar.position.set(0, 0.34, 0);
    crossbar.castShadow = true;
    this.rakeGroup.add(crossbar);

    for (let i = -2; i <= 2; i++) {
      const tine = new THREE.Mesh(new THREE.ConeGeometry(0.045, 0.32, 8), woodMat);
      tine.rotation.x = Math.PI;
      tine.position.set(i * 0.34, 0.16, 0);
      tine.castShadow = true;
      this.rakeGroup.add(tine);
    }
    this.root.add(this.rakeGroup);

    // 5. Mold footprint ghost ring
    const moldGeo = new THREE.RingGeometry(1.3, 1.48, 36);
    moldGeo.rotateX(-Math.PI / 2);
    this.moldGhost = new THREE.Mesh(
      moldGeo,
      new THREE.MeshBasicMaterial({
        color: '#ffe082',
        transparent: true,
        opacity: 0.85,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    this.moldGhost.position.y = 0.08;
    this.root.add(this.moldGhost);

    // 6. Prop placement marker ring
    const propGeo = new THREE.RingGeometry(0.36, 0.48, 28);
    propGeo.rotateX(-Math.PI / 2);
    this.propGhost = new THREE.Mesh(
      propGeo,
      new THREE.MeshBasicMaterial({
        color: '#7dd3fc',
        transparent: true,
        opacity: 0.88,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    this.propGhost.position.y = 0.08;
    this.root.add(this.propGhost);
  }

  public setTool(tool: ToolId, moldId: MoldId, _propId: PropId): void {
    this.currentTool = tool;
    this.pourRing.visible = tool === 'pour' || tool === 'smooth' || tool === 'water';
    this.shovelGroup.visible = tool === 'dig';
    this.waterCanGroup.visible = tool === 'water';
    this.rakeGroup.visible = tool === 'rake';
    this.moldGhost.visible = tool === 'mold';
    this.propGhost.visible = tool === 'prop';

    const moldScale = moldId === 'keep' || moldId === 'pyramid' ? 1.32 : moldId === 'wall' ? 1.35 : 1.0;
    this.moldGhost.scale.setScalar(moldScale);
  }

  public setPosition(wx: number, wy: number, wz: number, isActive: boolean, heading = 0): void {
    this.root.visible = true;
    this.root.position.set(wx, wy, wz);
    this.active = isActive;
    if (this.currentTool === 'rake' || this.currentTool === 'mold') {
      this.root.rotation.y = heading;
    } else {
      this.root.rotation.y = 0;
    }
  }

  public hide(): void {
    this.root.visible = false;
    this.active = false;
  }

  /** World position of the watering can's pouring rose spout for droplet particles */
  public getWaterSpoutWorldPos(out: THREE.Vector3): THREE.Vector3 {
    out.set(-0.22, 1.25, 0);
    return this.waterCanGroup.localToWorld(out);
  }

  public update(elapsed: number, dt: number): void {
    if (!this.root.visible) return;
    const targetTilt = this.active ? 1 : 0;
    this.tiltAmount = THREE.MathUtils.lerp(this.tiltAmount, targetTilt, Math.min(1, dt * 12));

    // Animate lively 3D tools when touching/sculpting
    this.waterCanGroup.rotation.z = this.tiltAmount * 0.58;
    this.waterCanGroup.position.y = -this.tiltAmount * 0.16;

    this.shovelGroup.rotation.x = this.tiltAmount * (0.28 + Math.sin(elapsed * 16) * 0.1);
    this.shovelGroup.position.y = -this.tiltAmount * 0.14;

    this.rakeGroup.position.y = -this.tiltAmount * 0.08;

    const pulse = 1 + Math.sin(elapsed * 5.2) * 0.05;
    this.pourRing.scale.setScalar(pulse);
    this.propGhost.scale.setScalar(pulse);
  }
}
