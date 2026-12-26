import * as THREE from 'three';
import type { LoadedTextures } from './TextureLoader';
import type { MoldId, PropId, ToolId } from '../types';
import type { SandField } from './SandField';
import { RAKE_RADIUS, RAKE_SCALE, TINE_COUNT, TINE_PITCH } from './Rake';

/**
 * AAA Sculpted 3D Interactive Beach Tool Cursors:
 * - Every tool is proportioned consistently to beach diorama scale & angled naturally for use
 * - Every ferrule, rivet, handle, tine, spout, brace, and grip physically interlocks
 * - Ground brush rings dynamically conform vertex-by-vertex to the live 3D SandField surface!
 */
export class ToolCursors {
  public readonly root: THREE.Group;

  private readonly sandField: SandField;
  private readonly shovelPivot: THREE.Group;
  private readonly waterCanPivot: THREE.Group;
  private readonly waterSpoutTip: THREE.Object3D;
  private readonly rakePivot: THREE.Group;
  private readonly scoopPivot: THREE.Group;
  private readonly floatPivot: THREE.Group;

  private readonly groundRingMesh: THREE.Mesh;
  private readonly groundRingMat: THREE.MeshBasicMaterial;
  private readonly waterStreamMesh: THREE.Mesh;
  private readonly waterStreamUniforms = { uTime: { value: 0 } };
  private readonly tmpSpoutPos = new THREE.Vector3();
  private ringInnerR = 0.88;
  private ringOuterR = 0.98;
  private readonly ringSegs = 84;

  private currentTool: ToolId = 'pour';
  private active = false;
  private tiltAmount = 0;
  private worldX = 0;
  private worldZ = 0;

  constructor(scene: THREE.Scene, textures: LoadedTextures, sandField: SandField) {
    this.sandField = sandField;
    this.root = new THREE.Group();
    this.root.visible = false;
    scene.add(this.root);

    const woodAlbedo = textures.driftwood.albedo.clone();
    woodAlbedo.repeat.set(1.5, 2.8);
    woodAlbedo.needsUpdate = true;
    const woodNorm = textures.driftwood.normal.clone();
    woodNorm.repeat.set(1.5, 2.8);
    woodNorm.needsUpdate = true;

    const hardwoodMat = new THREE.MeshStandardMaterial({
      map: woodAlbedo,
      normalMap: woodNorm,
      normalScale: new THREE.Vector2(1.1, 1.1),
      color: new THREE.Color('#cfa87c'),
      roughness: 0.62,
      metalness: 0.0,
    });

    const brushedSteelMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#c8cfd6'),
      roughness: 0.34,
      metalness: 0.85,
    });

    const brassMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#d9ae57'),
      roughness: 0.28,
      metalness: 0.86,
    });

    const sandPileMat = new THREE.MeshStandardMaterial({
      map: textures.sandDry.albedo,
      normalMap: textures.sandDry.normal,
      normalScale: new THREE.Vector2(1.3, 1.3),
      color: new THREE.Color('#dec092'),
      roughness: 0.92,
      metalness: 0.0,
    });

    // Terrain-conforming world-space ribbon ring with proper depthTest (NEVER draws over 3D tools or lanterns!)
    const ringGeo = this.createConformableRingGeometry(this.ringSegs);
    this.groundRingMat = new THREE.MeshBasicMaterial({
      color: '#fff4d2',
      transparent: true,
      opacity: 0.66,
      side: THREE.DoubleSide,
      depthWrite: false,
      depthTest: true,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    });
    this.groundRingMesh = new THREE.Mesh(ringGeo, this.groundRingMat);
    this.groundRingMesh.renderOrder = 4;
    this.groundRingMesh.frustumCulled = false;
    scene.add(this.groundRingMesh);
    this.groundRingMesh.visible = false;

    // 1. Unified sculpted beach shovel (Dig tool)
    this.shovelPivot = this.buildBeachShovel(hardwoodMat, brushedSteelMat, brassMat);
    this.root.add(this.shovelPivot);

    // 2. Unified vintage enamel & brass watering can (Water tool)
    const builtCan = this.buildWateringCan(brassMat);
    this.waterCanPivot = builtCan.pivot;
    this.waterSpoutTip = builtCan.spoutTip;
    this.root.add(this.waterCanPivot);

    // 3. Unified hardwood 7-tine beach rake (Rake tool)
    this.rakePivot = this.buildWoodenRake(hardwoodMat, brassMat);
    this.root.add(this.rakePivot);

    // 4. Unified 3/4-angled wooden sand scoop with organic sand pile (Pour tool)
    this.scoopPivot = this.buildSandScoop(hardwoodMat, brassMat, sandPileMat);
    this.root.add(this.scoopPivot);

    // 5. Unified beveled hardwood sand-smoothing float (Smooth tool)
    this.floatPivot = this.buildSmoothingFloat(hardwoodMat, brassMat);
    this.root.add(this.floatPivot);

    // 6. Continuous translucent shimmering 3D parabolic water stream from watering can spout!
    const streamGeo = new THREE.PlaneGeometry(1, 1, 1, 16);
    const streamMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: this.waterStreamUniforms,
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        varying vec2 vUv;
        void main() {
          // Bright glistening multi-thread water stream pouring from the brass rose sprinkler!
          float edge = sin(vUv.x * 3.14159265);
          float streams = 0.58 + 0.42 * sin(vUv.x * 34.0 + sin(vUv.y * 10.0 - uTime * 18.0) * 0.9);
          float droplets = 0.72 + 0.28 * sin(vUv.y * 28.0 - uTime * 24.0 + vUv.x * 7.0);
          float core = pow(max(0.0, edge), 0.55);
          float alpha = core * streams * droplets * smoothstep(0.0, 0.06, vUv.y) * smoothstep(1.0, 0.86, vUv.y) * 0.92;
          vec3 col = mix(vec3(0.45, 0.88, 0.98), vec3(0.98, 1.0, 1.0), pow(streams * droplets, 0.8));
          gl_FragColor = vec4(col, alpha);
        }
      `,
    });
    this.waterStreamMesh = new THREE.Mesh(streamGeo, streamMat);
    this.waterStreamMesh.frustumCulled = false;
    this.waterStreamMesh.renderOrder = 8;
    this.waterStreamMesh.visible = false;
    scene.add(this.waterStreamMesh);
  }

  private createConformableRingGeometry(segs: number): THREE.BufferGeometry {
    const pos = new Float32Array((segs + 1) * 2 * 3);
    const idx: number[] = [];
    for (let i = 0; i < segs; i++) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      idx.push(a, b, c, b, d, c);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setIndex(idx);
    return geo;
  }

  private updateConformingRing(wx: number, wz: number, pulse = 1.0): void {
    const posAttr = this.groundRingMesh.geometry.attributes.position as THREE.BufferAttribute;
    const arr = posAttr.array as Float32Array;
    const rIn = this.ringInnerR * pulse;
    const rOut = this.ringOuterR * pulse;

    const sampleY = (x: number, z: number) => {
      const hC = Math.max(this.sandField.getHeightAt(x, z), this.sandField.getWaterSurfaceAt(x, z));
      const h1 = Math.max(this.sandField.getHeightAt(x + 0.08, z), this.sandField.getWaterSurfaceAt(x + 0.08, z));
      const h2 = Math.max(this.sandField.getHeightAt(x - 0.08, z), this.sandField.getWaterSurfaceAt(x - 0.08, z));
      const h3 = Math.max(this.sandField.getHeightAt(x, z + 0.08), this.sandField.getWaterSurfaceAt(x, z + 0.08));
      const h4 = Math.max(this.sandField.getHeightAt(x, z - 0.08), this.sandField.getWaterSurfaceAt(x, z - 0.08));
      return Math.max(hC, (hC + h1 + h2 + h3 + h4) * 0.2) + 0.065;
    };

    for (let i = 0; i <= this.ringSegs; i++) {
      const ang = (i / this.ringSegs) * Math.PI * 2;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);

      const ix = wx + ca * rIn;
      const iz = wz + sa * rIn;
      const iy = sampleY(ix, iz);

      const ox = wx + ca * rOut;
      const oz = wz + sa * rOut;
      const oy = sampleY(ox, oz);

      const base = i * 6;
      arr[base] = ix;
      arr[base + 1] = iy;
      arr[base + 2] = iz;
      arr[base + 3] = ox;
      arr[base + 4] = oy;
      arr[base + 5] = oz;
    }
    posAttr.needsUpdate = true;
  }

  /**
   * Builds a thick, sturdy sculpted beach shovel tilted naturally at ~36° ready to dig!
   */
  private buildBeachShovel(
    woodMat: THREE.Material,
    steelMat: THREE.Material,
    brassMat: THREE.Material
  ): THREE.Group {
    const outerPivot = new THREE.Group();
    const assembly = new THREE.Group();

    const enamelRedMat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color('#c94836'),
      roughness: 0.28,
      metalness: 0.26,
      clearcoat: 0.62,
      clearcoatRoughness: 0.18,
    });

    // Solid double-walled curved steel spade blade (front + back surfaces + edge rim for true 3D thickness!)
    const bSegsX = 16;
    const bSegsY = 18;
    const thickness = 0.024;
    const bPos: number[] = [];
    const bIdx: number[] = [];

    const evalBladePt = (u: number, v: number, zOff: number): [number, number, number] => {
      const y = v * 0.72;
      const halfW =
        v < 0.28
          ? 0.34 * Math.sqrt(Math.max(0.015, v / 0.28))
          : v < 0.82
          ? 0.34 - (v - 0.28) * 0.07
          : THREE.MathUtils.lerp(0.30, 0.075, (v - 0.82) / 0.18);
      const cupDepth = 0.115 * Math.sin(v * Math.PI * 0.92);
      const x = u * halfW;
      const z = -(1 - u * u) * cupDepth + (1 - v) * 0.04 + zOff;
      return [x, y, z];
    };

    const stride = (bSegsX + 1) * (bSegsY + 1);
    for (const side of [0, 1]) {
      const zOff = side === 0 ? thickness * 0.5 : -thickness * 0.5;
      for (let iy = 0; iy <= bSegsY; iy++) {
        const v = iy / bSegsY;
        for (let ix = 0; ix <= bSegsX; ix++) {
          const u = (ix / bSegsX) * 2 - 1;
          const [x, y, z] = evalBladePt(u, v, zOff);
          bPos.push(x, y, z);
        }
      }
    }

    for (let iy = 0; iy < bSegsY; iy++) {
      for (let ix = 0; ix < bSegsX; ix++) {
        const a = iy * (bSegsX + 1) + ix;
        const b = a + (bSegsX + 1);
        // Front face
        bIdx.push(a, a + 1, b, b, a + 1, b + 1);
        // Back face (reversed winding)
        const ba = stride + a;
        const bb = stride + b;
        bIdx.push(ba, bb, ba + 1, bb, bb + 1, ba + 1);
      }
    }
    // Stitch outer perimeter rim cleanly so blade has real solid steel thickness
    for (let iy = 0; iy < bSegsY; iy++) {
      const l0 = iy * (bSegsX + 1);
      const l1 = l0 + (bSegsX + 1);
      bIdx.push(l0, l1, stride + l0, l1, stride + l1, stride + l0);
      const r0 = l0 + bSegsX;
      const r1 = l1 + bSegsX;
      bIdx.push(r0, stride + r0, r1, r1, stride + r0, stride + r1);
    }

    const bladeGeo = new THREE.BufferGeometry();
    bladeGeo.setAttribute('position', new THREE.Float32BufferAttribute(bPos, 3));
    bladeGeo.setIndex(bIdx);
    bladeGeo.computeVertexNormals();
    const blade = new THREE.Mesh(bladeGeo, enamelRedMat);
    blade.castShadow = true;
    blade.receiveShadow = true;
    assembly.add(blade);

    // Rolled foot-step shoulder ridge cleanly joining blade to ferrule
    const shoulder = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.042, 0.08), enamelRedMat);
    shoulder.position.set(0, 0.6, -0.025);
    shoulder.castShadow = true;
    assembly.add(shoulder);

    // Tapered steel socket ferrule (bottom-to-top LatheGeometry for outward normals!)
    const ferrulePts = [
      new THREE.Vector2(0.058, 0.56),
      new THREE.Vector2(0.078, 0.63),
      new THREE.Vector2(0.072, 0.88),
      new THREE.Vector2(0.064, 0.9),
    ];
    const ferrule = new THREE.Mesh(new THREE.LatheGeometry(ferrulePts, 20), enamelRedMat);
    ferrule.castShadow = true;
    assembly.add(ferrule);

    // Two brass rivets pinning shaft inside ferrule
    for (const ry of [0.7, 0.81]) {
      const rivet = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.155, 8), brassMat);
      rivet.rotation.x = Math.PI / 2;
      rivet.position.set(0, ry, 0);
      assembly.add(rivet);
    }

    // Turned hardwood handle shaft (bottom-to-top)
    const shaftPts = [
      new THREE.Vector2(0.058, 0.65),
      new THREE.Vector2(0.06, 0.9),
      new THREE.Vector2(0.052, 1.32),
      new THREE.Vector2(0.058, 1.66),
    ];
    const shaft = new THREE.Mesh(new THREE.LatheGeometry(shaftPts, 18), woodMat);
    shaft.castShadow = true;
    shaft.receiveShadow = true;
    assembly.add(shaft);

    // Sturdy brushed-steel collar + wide, unmistakably closed chunky D-grip!
    const topCollar = new THREE.Mesh(new THREE.CylinderGeometry(0.072, 0.068, 0.13, 18), steelMat);
    topCollar.position.set(0, 1.66, 0);
    topCollar.castShadow = true;
    assembly.add(topCollar);

    // Closed symmetrical D-handle frame rotated cleanly so BOTH arms & cross-grip are unmistakable!
    const dGrip = new THREE.Group();
    dGrip.position.set(0, 1.68, 0);
    dGrip.rotation.y = 0.48;
    for (const side of [-1, 1]) {
      const armCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(0, 0, 0),
        new THREE.Vector3(side * 0.16, 0.08, 0),
        new THREE.Vector3(side * 0.21, 0.28, 0),
        new THREE.Vector3(side * 0.18, 0.34, 0),
      ]);
      const arm = new THREE.Mesh(new THREE.TubeGeometry(armCurve, 14, 0.036, 12, false), enamelRedMat);
      arm.castShadow = true;
      dGrip.add(arm);

      const cap = new THREE.Mesh(new THREE.SphereGeometry(0.044, 10, 8), enamelRedMat);
      cap.position.set(side * 0.18, 0.34, 0);
      dGrip.add(cap);
    }

    const gripBar = new THREE.Mesh(new THREE.CylinderGeometry(0.044, 0.044, 0.36, 14), woodMat);
    gripBar.rotation.z = Math.PI / 2;
    gripBar.position.set(0, 0.34, 0);
    gripBar.castShadow = true;
    dGrip.add(gripBar);
    assembly.add(dGrip);

    // Natural 30° ergonomic digging pose hovering cleanly above sand so blade & closed D-grip NEVER clip!
    assembly.scale.setScalar(0.84);
    assembly.rotation.set(-0.42, -0.18, 0.16);
    assembly.position.set(0, 0.38, 0);
    outerPivot.add(assembly);
    return outerPivot;
  }

  /**
   * Builds a proportionately scaled vintage enamel & brass coastal watering can
   * with clean straight spout brace, riveted handle mounts, and natural pouring tilt!
   */
  private buildWateringCan(brassMat: THREE.Material): {
    pivot: THREE.Group;
    spoutTip: THREE.Object3D;
  } {
    const outerPivot = new THREE.Group();
    const can = new THREE.Group();

    const enamelTealMat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color('#248b9c'),
      roughness: 0.28,
      metalness: 0.3,
      clearcoat: 0.62,
      clearcoatRoughness: 0.2,
    });

    const waterInsideMat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color('#4cb6ca'),
      roughness: 0.08,
      clearcoat: 0.75,
      transparent: true,
      opacity: 0.62,
    });

    const roseFaceMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#5a4320'),
      roughness: 0.6,
      metalness: 0.65,
    });

    // Strict bottom-to-top LatheGeometry for solid outward normals
    const bodyPts = [
      new THREE.Vector2(0.0, 0.0),
      new THREE.Vector2(0.39, 0.0),
      new THREE.Vector2(0.41, 0.03),
      new THREE.Vector2(0.395, 0.06),
      new THREE.Vector2(0.365, 0.36),
      new THREE.Vector2(0.376, 0.39),
      new THREE.Vector2(0.358, 0.42),
      new THREE.Vector2(0.335, 0.72),
      new THREE.Vector2(0.356, 0.76),
      new THREE.Vector2(0.332, 0.78),
      new THREE.Vector2(0.308, 0.74),
    ];
    const body = new THREE.Mesh(new THREE.LatheGeometry(bodyPts, 32), enamelTealMat);
    body.castShadow = true;
    body.receiveShadow = true;
    can.add(body);

    const waterDisk = new THREE.Mesh(new THREE.CircleGeometry(0.312, 24), waterInsideMat);
    waterDisk.rotation.x = -Math.PI / 2;
    waterDisk.position.y = 0.66;
    can.add(waterDisk);

    const guardGeo = new THREE.CircleGeometry(0.338, 22, Math.PI * 0.5, Math.PI);
    guardGeo.rotateX(-Math.PI / 2);
    const guard = new THREE.Mesh(guardGeo, enamelTealMat);
    guard.position.y = 0.765;
    can.add(guard);

    // Tapered spout welded cleanly into lower front wall
    const spoutCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.26, 0.14, 0),
      new THREE.Vector3(-0.56, 0.28, 0),
      new THREE.Vector3(-0.82, 0.54, 0),
      new THREE.Vector3(-0.98, 0.74, 0),
    ]);
    const spoutGeo = new THREE.TubeGeometry(spoutCurve, 22, 0.088, 16, false);
    const sPos = spoutGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < sPos.count; i++) {
      const ring = Math.floor(i / 17);
      const u = ring / 22;
      const center = spoutCurve.getPoint(Math.min(1, u));
      const scale = THREE.MathUtils.lerp(1.24, 0.56, u);
      sPos.setXYZ(
        i,
        center.x + (sPos.getX(i) - center.x) * scale,
        center.y + (sPos.getY(i) - center.y) * scale,
        center.z + (sPos.getZ(i) - center.z) * scale
      );
    }
    spoutGeo.computeVertexNormals();
    const spout = new THREE.Mesh(spoutGeo, enamelTealMat);
    spout.castShadow = true;
    can.add(spout);

    // Brass sprinkler rose head seated cleanly on exact spout tangent
    const tipPt = spoutCurve.getPoint(1);
    const tipTan = spoutCurve.getTangent(1).normalize();
    const roseGroup = new THREE.Group();
    roseGroup.position.copy(tipPt);
    roseGroup.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), tipTan);

    const rosePts = [
      new THREE.Vector2(0.048, -0.02),
      new THREE.Vector2(0.056, 0.02),
      new THREE.Vector2(0.158, 0.11),
      new THREE.Vector2(0.168, 0.14),
      new THREE.Vector2(0.15, 0.15),
    ];
    const roseHead = new THREE.Mesh(new THREE.LatheGeometry(rosePts, 24), brassMat);
    roseHead.castShadow = true;
    roseGroup.add(roseHead);

    const roseFace = new THREE.Mesh(new THREE.CircleGeometry(0.15, 20), roseFaceMat);
    roseFace.rotation.x = -Math.PI / 2;
    roseFace.position.y = 0.148;
    roseGroup.add(roseFace);

    const spoutTip = new THREE.Object3D();
    spoutTip.position.set(0, 0.17, 0);
    roseGroup.add(spoutTip);
    can.add(roseGroup);

    // Clean straight riveted brass diagonal strut between can collar and spout!
    const strutA = new THREE.Vector3(-0.33, 0.68, 0);
    const strutB = new THREE.Vector3(-0.74, 0.49, 0);
    const strutLen = strutA.distanceTo(strutB);
    const strutMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, strutLen, 10), brassMat);
    strutMesh.position.copy(strutA).add(strutB).multiplyScalar(0.5);
    strutMesh.quaternion.setFromUnitVectors(
      new THREE.Vector3(0, 1, 0),
      strutB.clone().sub(strutA).normalize()
    );
    can.add(strutMesh);

    // Continuous curved brass carrying handle with brass mounting brackets at both ends
    const handleCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.14, 0.76, 0),
      new THREE.Vector3(0.1, 1.04, 0),
      new THREE.Vector3(0.42, 0.96, 0),
      new THREE.Vector3(0.62, 0.62, 0),
      new THREE.Vector3(0.56, 0.28, 0),
      new THREE.Vector3(0.36, 0.18, 0),
    ]);
    const handle = new THREE.Mesh(new THREE.TubeGeometry(handleCurve, 28, 0.034, 12, false), brassMat);
    handle.castShadow = true;
    can.add(handle);

    // Riveted brass mounting bosses where handle meets can
    for (const mp of [new THREE.Vector3(-0.14, 0.76, 0), new THREE.Vector3(0.37, 0.18, 0)]) {
      const boss = new THREE.Mesh(new THREE.SphereGeometry(0.052, 10, 8), brassMat);
      boss.position.copy(mp);
      can.add(boss);
    }

    // Properly scaled (~0.62x) to match shovel & beach diorama proportions, slightly tilted ready to pour!
    can.scale.setScalar(0.64);
    can.rotation.set(0.08, -0.25, 0.18);
    can.position.set(0.58, 0.68, 0);
    outerPivot.add(can);
    return { pivot: outerPivot, spoutTip };
  }

  /**
   * Builds a sturdy crafted hardwood beach rake with beveled crossbar, chunky rounded wooden tines,
   * thick brass ferrule collar & twin straight Y-braces, hovering cleanly above slopes!
   */
  private buildWoodenRake(woodMat: THREE.Material, brassMat: THREE.Material): THREE.Group {
    const outerPivot = new THREE.Group();
    const assembly = new THREE.Group();

    // Beveled hardwood rake head bar (not a bare cylinder!)
    const crossbar = new THREE.Mesh(new THREE.BoxGeometry(1.42, 0.12, 0.12), woodMat);
    crossbar.position.set(0, 0.26, 0);
    crossbar.castShadow = true;
    crossbar.receiveShadow = true;
    assembly.add(crossbar);

    for (const sx of [-0.71, 0.71]) {
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.062, 0.062, 0.122, 12), brassMat);
      cap.rotation.x = Math.PI / 2;
      cap.position.set(sx, 0.26, 0);
      assembly.add(cap);
    }

    // 7 sturdy rounded wooden beach-rake teeth cleanly seated through crossbar
    const tinePts = [
      new THREE.Vector2(0.0, 0.0),
      new THREE.Vector2(0.026, 0.018),
      new THREE.Vector2(0.036, 0.06),
      new THREE.Vector2(0.044, 0.27),
      new THREE.Vector2(0.038, 0.31),
    ];
    const tineGeo = new THREE.LatheGeometry(tinePts, 12);
    for (let i = 0; i < TINE_COUNT; i++) {
      const tine = new THREE.Mesh(tineGeo, woodMat);
      tine.position.set((i - (TINE_COUNT - 1) / 2) * TINE_PITCH, 0, 0);
      tine.castShadow = true;
      assembly.add(tine);
    }

    // Brass center mounting socket & angled hardwood shaft
    const handleGroup = new THREE.Group();
    handleGroup.position.set(0, 0.26, 0);
    handleGroup.rotation.x = -0.68;

    const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.082, 0.22, 16), brassMat);
    collar.position.set(0, 0.09, 0);
    collar.castShadow = true;
    handleGroup.add(collar);

    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.054, 1.48, 16), woodMat);
    pole.position.set(0, 0.84, 0);
    pole.castShadow = true;
    pole.receiveShadow = true;
    handleGroup.add(pole);

    const endCap = new THREE.Mesh(new THREE.SphereGeometry(0.052, 12, 10), brassMat);
    endCap.position.set(0, 1.58, 0);
    handleGroup.add(endCap);
    assembly.add(handleGroup);

    // Sturdy twin straight brass Y-braces welding crossbar sides to shaft collar
    const shaftAttach = new THREE.Vector3(0, 0.26 + Math.cos(0.68) * 0.48, -Math.sin(0.68) * 0.48);
    for (const side of [-1, 1]) {
      const pA = new THREE.Vector3(side * 0.44, 0.26, 0);
      const len = pA.distanceTo(shaftAttach);
      const brace = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, len, 10), brassMat);
      brace.position.copy(pA).add(shaftAttach).multiplyScalar(0.5);
      brace.quaternion.setFromUnitVectors(
        new THREE.Vector3(0, 1, 0),
        shaftAttach.clone().sub(pA).normalize()
      );
      brace.castShadow = true;
      assembly.add(brace);
    }

    assembly.scale.setScalar(RAKE_SCALE);
    assembly.position.set(0, 0.18, 0);
    outerPivot.add(assembly);
    return outerPivot;
  }

  /**
   * Builds a clear 3/4-angled wooden beach sand scoop filled with an organic sculpted sand mound
   * so handle, brass band, curved scoop walls, and sand pile all read unmistakably!
   */
  private buildSandScoop(
    woodMat: THREE.Material,
    brassMat: THREE.Material,
    sandMat: THREE.Material
  ): THREE.Group {
    const outerPivot = new THREE.Group();
    const scoop = new THREE.Group();

    // Solid bottom-to-top LatheGeometry scoop barrel with rounded rim & hollow interior
    const cupPts = [
      new THREE.Vector2(0.0, 0.0),
      new THREE.Vector2(0.24, 0.0),
      new THREE.Vector2(0.3, 0.06),
      new THREE.Vector2(0.34, 0.52),
      new THREE.Vector2(0.31, 0.56),
      new THREE.Vector2(0.285, 0.52),
      new THREE.Vector2(0.265, 0.08),
      new THREE.Vector2(0.0, 0.07),
    ];
    const cup = new THREE.Mesh(new THREE.LatheGeometry(cupPts, 28), woodMat);
    cup.castShadow = true;
    cup.receiveShadow = true;
    scoop.add(cup);

    // Brass hoop collar & handle ferrule
    const band = new THREE.Mesh(new THREE.TorusGeometry(0.328, 0.018, 10, 28), brassMat);
    band.rotation.x = Math.PI / 2;
    band.position.y = 0.25;
    scoop.add(band);

    const ferrule = new THREE.Mesh(new THREE.CylinderGeometry(0.062, 0.072, 0.14, 16), brassMat);
    ferrule.position.y = -0.05;
    scoop.add(ferrule);

    // Organic noise-sculpted mound of golden sand heaped over the scoop lip!
    const moundGeo = new THREE.IcosahedronGeometry(0.29, 3);
    const mp = moundGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < mp.count; i++) {
      const x = mp.getX(i);
      const y = mp.getY(i);
      const z = mp.getZ(i);
      const n = Math.sin(x * 16 + z * 14) * 0.025 + Math.cos(y * 18 - x * 12) * 0.018;
      mp.setXYZ(i, x + n, y * 0.72 + n, z + n);
    }
    moundGeo.computeVertexNormals();
    const mound = new THREE.Mesh(moundGeo, sandMat);
    mound.position.y = 0.44;
    mound.castShadow = true;
    scoop.add(mound);

    // Turned wooden handle extending cleanly behind the bottom of the scoop (bottom-to-top Lathe!)
    const handlePts = [
      new THREE.Vector2(0.0, -0.72),
      new THREE.Vector2(0.058, -0.67),
      new THREE.Vector2(0.048, -0.45),
      new THREE.Vector2(0.062, -0.2),
      new THREE.Vector2(0.052, -0.04),
    ];
    const handle = new THREE.Mesh(new THREE.LatheGeometry(handlePts, 16), woodMat);
    handle.castShadow = true;
    scoop.add(handle);

    // Clear 3/4 isometric pouring pose so handle, barrel, brass ring & sand mound are ALL clearly visible!
    scoop.scale.setScalar(0.88);
    scoop.rotation.set(0.32, 0.65, 0.78);
    scoop.position.set(0.28, 1.05, 0);
    outerPivot.add(scoop);
    return outerPivot;
  }

  /**
   * Builds a crafted two-tier beveled hardwood sand-smoothing float with solid handle cleats & bolts!
   */
  private buildSmoothingFloat(woodMat: THREE.Material, brassMat: THREE.Material): THREE.Group {
    const outerPivot = new THREE.Group();
    const fl = new THREE.Group();

    // Chamfered two-tier hardwood float plate (looks crafted, not a bare cube!)
    const basePlate = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.048, 0.46), woodMat);
    basePlate.position.set(0, 0.024, 0);
    basePlate.castShadow = true;
    basePlate.receiveShadow = true;
    fl.add(basePlate);

    const topBevel = new THREE.Mesh(new THREE.BoxGeometry(0.84, 0.036, 0.39), woodMat);
    topBevel.position.set(0, 0.064, 0);
    topBevel.castShadow = true;
    topBevel.receiveShadow = true;
    fl.add(topBevel);

    // Two sculpted hardwood mounting cleats with brass carriage bolts
    for (const sx of [-0.26, 0.26]) {
      const cleat = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.075, 0.12), woodMat);
      cleat.position.set(sx, 0.11, 0);
      cleat.castShadow = true;
      fl.add(cleat);

      const bolt = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.035, 10), brassMat);
      bolt.position.set(sx, 0.152, 0);
      fl.add(bolt);
    }

    // Thick contoured wooden bridge handle spanning cleanly between cleats
    const gripCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.26, 0.12, 0),
      new THREE.Vector3(-0.22, 0.27, 0),
      new THREE.Vector3(0, 0.31, 0),
      new THREE.Vector3(0.22, 0.27, 0),
      new THREE.Vector3(0.26, 0.12, 0),
    ]);
    const grip = new THREE.Mesh(new THREE.TubeGeometry(gripCurve, 20, 0.042, 12, false), woodMat);
    grip.castShadow = true;
    fl.add(grip);

    // Broadside 3/4 isometric angle & generous scale so beveled plate, brass bolts & arched bridge handle read unmistakably!
    fl.scale.setScalar(1.16);
    fl.rotation.set(0.24, 0.58, 0.12);
    fl.position.set(0, 0.24, 0);
    outerPivot.add(fl);
    return outerPivot;
  }

  public setTool(tool: ToolId, moldId: MoldId, _propId: PropId): void {
    this.currentTool = tool;
    this.shovelPivot.visible = tool === 'dig';
    this.waterCanPivot.visible = tool === 'water';
    this.rakePivot.visible = tool === 'rake';
    this.scoopPivot.visible = tool === 'pour';
    this.floatPivot.visible = tool === 'smooth';

    if (tool === 'mold') {
      const r = moldId === 'keep' || moldId === 'pyramid' ? 1.65 : moldId === 'wall' ? 1.6 : 1.3;
      this.ringInnerR = r - 0.12;
      this.ringOuterR = r;
      this.groundRingMat.color.set('#ffe082');
      this.groundRingMat.opacity = 0.72;
    } else if (tool === 'prop') {
      this.ringInnerR = 0.36;
      this.ringOuterR = 0.46;
      this.groundRingMat.color.set('#7dd3fc');
      this.groundRingMat.opacity = 0.78;
    } else {
      this.ringOuterR = tool === 'rake' ? RAKE_RADIUS : 0.98;
      this.ringInnerR = this.ringOuterR - 0.10;
      this.groundRingMat.color.set('#fff4d2');
      this.groundRingMat.opacity = 0.56;
    }
  }

  public setPosition(wx: number, wy: number, wz: number, isActive: boolean, heading = 0): void {
    this.root.visible = true;
    this.groundRingMesh.visible = true;
    this.worldX = wx;
    this.worldZ = wz;

    // Sample a 5-point footprint across sand AND live water surface so the watering can & tools
    // NEVER clip underwater or slice into steep sandcastle walls!
    let clearanceY = Math.max(wy, this.sandField.getWaterSurfaceAt(wx, wz));
    const sampleR = this.currentTool === 'water' ? 0.65 : 0.42;
    for (const [ox, oz] of [
      [sampleR, 0],
      [-sampleR, 0],
      [0, sampleR],
      [0, -sampleR],
    ]) {
      const sh = this.sandField.getHeightAt(wx + ox, wz + oz);
      const wh = this.sandField.getWaterSurfaceAt(wx + ox, wz + oz);
      clearanceY = Math.max(clearanceY, sh, wh);
    }
    const n = this.sandField.getNormalAt(wx, wz);
    const slopeLift = (1.0 - Math.max(0.35, n.y)) * 0.48;
    const toolClearance = this.currentTool === 'water' ? 0.28 : 0.06;
    this.root.position.set(wx, clearanceY + slopeLift + toolClearance, wz);
    this.active = isActive;

    if (this.currentTool === 'rake' || this.currentTool === 'mold' || this.currentTool === 'smooth') {
      this.root.rotation.y = heading;
    } else {
      this.root.rotation.y = 0;
    }
    this.updateConformingRing(wx, wz, 1.0);
  }

  public hide(): void {
    this.root.visible = false;
    this.groundRingMesh.visible = false;
    this.waterStreamMesh.visible = false;
    this.active = false;
  }

  public getWaterSpoutWorldPos(out: THREE.Vector3): THREE.Vector3 {
    this.waterSpoutTip.getWorldPosition(out);
    return out;
  }

  public update(elapsed: number, dt: number): void {
    if (!this.root.visible) return;
    const targetTilt = this.active ? 1 : 0;
    this.tiltAmount = THREE.MathUtils.lerp(this.tiltAmount, targetTilt, Math.min(1, dt * 12));

    const bob = Math.sin(elapsed * 3.2) * 0.025 * (1 - this.tiltAmount);

    this.shovelPivot.rotation.x = this.tiltAmount * (0.28 + Math.sin(elapsed * 14) * 0.12);
    this.shovelPivot.position.y = bob - this.tiltAmount * 0.14;

    this.waterCanPivot.rotation.z = this.tiltAmount * 0.45;
    this.waterCanPivot.position.y = bob - this.tiltAmount * 0.12;

    this.rakePivot.position.y = bob - this.tiltAmount * 0.12;

    this.scoopPivot.rotation.z = this.tiltAmount * 0.48;
    this.scoopPivot.position.y = bob - this.tiltAmount * 0.1;

    this.floatPivot.position.y = bob - this.tiltAmount * 0.14;
    this.floatPivot.rotation.z = this.tiltAmount * Math.sin(elapsed * 10) * 0.06;

    const pulse = 1 + Math.sin(elapsed * 4.6) * 0.035;
    this.updateConformingRing(this.worldX, this.worldZ, pulse);

    // Update live 3D parabolic water stream arc whenever actively pouring with the watering can!
    this.waterStreamUniforms.uTime.value = elapsed;
    if (this.currentTool === 'water' && this.active && this.tiltAmount > 0.25) {
      this.waterStreamMesh.visible = true;
      this.root.updateMatrixWorld(true);
      this.waterSpoutTip.getWorldPosition(this.tmpSpoutPos);
      const sx = this.tmpSpoutPos.x;
      const sy = this.tmpSpoutPos.y;
      const sz = this.tmpSpoutPos.z;
      const tx = this.worldX;
      const tz = this.worldZ;
      const ty = Math.max(this.sandField.getHeightAt(tx, tz), this.sandField.getWaterSurfaceAt(tx, tz)) + 0.02;

      const posAttr = this.waterStreamMesh.geometry.attributes.position as THREE.BufferAttribute;
      const segs = 16;
      for (let i = 0; i <= segs; i++) {
        const u = i / segs; // 0 = spout, 1 = ground/water impact
        const px = THREE.MathUtils.lerp(sx, tx, u);
        const pz = THREE.MathUtils.lerp(sz, tz, u);
        // Natural parabolic gravity arc
        const py = THREE.MathUtils.lerp(sy, ty, u * u) + Math.sin(u * Math.PI) * 0.09;
        const halfW = THREE.MathUtils.lerp(0.095, 0.29, u);
        const idx = i * 2;
        posAttr.setXYZ(idx, px - halfW * 0.7, py, pz + halfW * 0.7);
        posAttr.setXYZ(idx + 1, px + halfW * 0.7, py, pz - halfW * 0.7);
      }
      posAttr.needsUpdate = true;
    } else {
      this.waterStreamMesh.visible = false;
    }
  }
}
