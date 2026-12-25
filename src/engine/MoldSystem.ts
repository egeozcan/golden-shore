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

interface PlacedSculpture {
  mesh: THREE.Group;
  moldId: MoldId;
  wx: number;
  wz: number;
  initialBaseY: number;
  spawnScale: number;
}

const BUCKET_COLORS: Record<MoldId, number> = {
  tower: 0xd96452,
  keep: 0x3b86a8,
  wall: 0xe3a84b,
  pyramid: 0x4ca696,
  turtle: 0x6f9e54,
};

/**
 * Applies subtle hand-packed granular sand organic displacement to subdivided geometry.
 */
function organicSandDisplace(geo: THREE.BufferGeometry, amp = 0.014): THREE.BufferGeometry {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const n =
      Math.sin(x * 11.3 + y * 9.7 + z * 8.1) * 0.55 +
      Math.cos(x * 21.1 - y * 17.3 + z * 19.7) * 0.45;
    pos.setXYZ(i, x + n * amp, y + n * amp * 0.55, z + n * amp);
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * AAA Sculpted Wet-Sand Mold System:
 * - Solid double-walled ribbed LatheGeometry beach buckets (strictly outward winding!)
 * - Clean single-active-bucket enforcement so rapid tapping NEVER leaves overlapping/stuck buckets!
 * - Softly beveled, organically displaced damp-sand castle sculptures with clean arched alcoves,
 *   properly inset windows, pillowy rounded sand battlements, and seamless triplanar PBR sand matching!
 */
export class MoldSystem {
  public readonly crownGroup = new THREE.Group();

  private readonly scene: THREE.Scene;
  private readonly sandField: SandField;
  private readonly particles: ParticleSystem;
  private readonly sculptedSandMat: THREE.MeshStandardMaterial;
  private readonly carvedShadowMat: THREE.MeshStandardMaterial;
  private readonly pebbleEyeMat: THREE.MeshPhysicalMaterial;

  private activeAnim: ActiveBucketAnim | null = null;
  private readonly placedSculptures: PlacedSculpture[] = [];
  private lastStampTime = 0;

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

    // World-space TRIPLANAR damp-sand PBR material matched seamlessly with SandField!
    this.sculptedSandMat = new THREE.MeshStandardMaterial({
      map: textures.sandDry.albedo,
      normalMap: textures.sandDry.normal,
      normalScale: new THREE.Vector2(1.35, 1.35),
      roughnessMap: textures.sandDry.roughness,
      roughness: 0.82,
      metalness: 0.0,
      envMapIntensity: 0.65,
    });

    this.sculptedSandMat.onBeforeCompile = (shader) => {
      shader.uniforms.uSandWetAlbedo = { value: textures.sandWet.albedo };
      shader.uniforms.uSandWetNormal = { value: textures.sandWet.normal };
      shader.uniforms.uSandStateTex = { value: this.sandField.stateTexture };

      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vCastleWP;\nvarying vec3 vCastleWN;')
        .replace(
          '#include <worldpos_vertex>',
          /* glsl */ `
          #include <worldpos_vertex>
          vCastleWP = (modelMatrix * vec4(transformed, 1.0)).xyz;
          vCastleWN = normalize(mat3(modelMatrix) * objectNormal);
          `
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          uniform sampler2D uSandWetAlbedo;
          uniform sampler2D uSandWetNormal;
          uniform sampler2D uSandStateTex;
          varying vec3 vCastleWP;
          varying vec3 vCastleWN;

          vec3 castleTriplanar(sampler2D tex, vec3 wp, vec3 wn, float sc) {
            vec3 b = pow(abs(wn), vec3(4.5));
            b /= max(0.0001, b.x + b.y + b.z);
            return texture2D(tex, wp.zy * sc).rgb * b.x
                 + texture2D(tex, wp.xz * sc).rgb * b.y
                 + texture2D(tex, wp.xy * sc).rgb * b.z;
          }

          vec3 castleTriNorm(sampler2D tex, vec3 wp, vec3 wn, float sc) {
            vec3 b = pow(abs(wn), vec3(4.5));
            b /= max(0.0001, b.x + b.y + b.z);
            vec3 nx = texture2D(tex, wp.zy * sc).xyz * 2.0 - 1.0;
            vec3 ny = texture2D(tex, wp.xz * sc).xyz * 2.0 - 1.0;
            vec3 nz = texture2D(tex, wp.xy * sc).xyz * 2.0 - 1.0;
            return normalize(nx * b.x + ny * b.y + nz * b.z);
          }
          `
        )
        .replace(
          '#include <map_fragment>',
          /* glsl */ `
          vec3 wn = normalize(vCastleWN);
          vec3 dryG = pow(max(castleTriplanar(map, vCastleWP, wn, 0.92), vec3(0.001)), vec3(1.14));
          vec3 wetG = pow(max(castleTriplanar(uSandWetAlbedo, vCastleWP, wn, 0.88), vec3(0.001)), vec3(1.06));

          // Sample live underlying beach moisture so tower foundations seamlessly darken into wet moat banks!
          vec2 fuv = clamp((vCastleWP.xz + 12.0) / 24.0, 0.001, 0.999);
          float terrainWet = texture2D(uSandStateTex, fuv).r;
          float lowSkirt = 1.0 - smoothstep(0.25, 0.92, vCastleWP.y);

          float topSunDry = smoothstep(0.55, 0.96, wn.y) * 0.44;
          float wetFactor = clamp(max(0.56 - topSunDry, terrainWet * lowSkirt), 0.16, 0.95);
          vec3 warmDry = dryG * vec3(0.98, 0.87, 0.69);
          vec3 richWet = wetG * vec3(0.78, 0.67, 0.52);
          vec3 col = mix(warmDry, richWet, wetFactor);

          // Very subtle organic hand-packed damp-sand compaction grain
          float steep = clamp(1.0 - wn.y, 0.0, 1.0);
          float strata = sin(vCastleWP.y * 28.0 + sin(vCastleWP.x * 5.2 + vCastleWP.z * 4.7) * 1.9) * 0.5 + 0.5;
          col *= mix(1.0, 0.965 + 0.055 * strata, smoothstep(0.25, 0.8, steep));

          // Soft grounded contact ambient occlusion near the sand base
          float baseAO = smoothstep(0.35, 0.98, vCastleWP.y);
          col *= mix(0.86, 1.0, baseAO);

          diffuseColor.rgb = col;
          `
        )
        .replace(
          '#include <roughnessmap_fragment>',
          /* glsl */ `
          float roughnessFactor = 0.80;
          `
        )
        .replace(
          '#include <normal_fragment_maps>',
          /* glsl */ `
          vec3 nW = normalize(vCastleWN);
          vec3 mapN = castleTriNorm(uSandWetNormal, vCastleWP, nW, 1.05);
          mapN.xy *= 1.1;
          vec3 refAxis = abs(nW.z) < 0.92 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
          vec3 tW = normalize(cross(nW, refAxis));
          vec3 bW = normalize(cross(nW, tW));
          vec3 pertW = normalize(tW * mapN.x + bW * mapN.y + nW * max(0.16, mapN.z));
          normal = normalize((viewMatrix * vec4(pertW, 0.0)).xyz);
          `
        );
    };

    this.carvedShadowMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#664d33'),
      roughness: 0.96,
      metalness: 0.0,
    });

    this.pebbleEyeMat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color('#23272c'),
      roughness: 0.16,
      metalness: 0.04,
      clearcoat: 0.8,
      clearcoatRoughness: 0.14,
    });
  }

  public isStamping(): boolean {
    return this.activeAnim !== null;
  }

  public clearAllDetails(): void {
    this.finishActiveBucketImmediate();
    for (const s of this.placedSculptures) {
      this.crownGroup.remove(s.mesh);
    }
    this.placedSculptures.length = 0;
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

  public getCrownSurfaceAt(wx: number, wz: number): number {
    let topY = -999;
    for (const s of this.placedSculptures) {
      const dist = Math.hypot(wx - s.wx, wz - s.wz);
      if (s.moldId === 'keep' && dist < 1.55) {
        topY = Math.max(topY, s.initialBaseY + (dist < 0.66 ? 2.02 : 1.32));
      } else if (s.moldId === 'tower' && dist < 1.02) {
        topY = Math.max(topY, s.initialBaseY + 1.24);
      } else if (s.moldId === 'wall' && dist < 1.6) {
        topY = Math.max(topY, s.initialBaseY + 0.76);
      } else if (s.moldId === 'pyramid' && dist < 1.6) {
        const tier = dist < 0.45 ? 1.36 : dist < 0.85 ? 1.02 : dist < 1.25 ? 0.68 : 0.34;
        topY = Math.max(topY, s.initialBaseY + tier);
      }
    }
    return topY;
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
      // Cleanly finish & remove any previous bucket so NEVER more than 1 bucket exists on screen!
      this.finishActiveBucketImmediate();
    }

    // Sample rim elevations so the upright bucket rests cleanly atop slopes and NEVER slices into a bank!
    let highestRim = this.sandField.getHeightAt(wx, wz);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      highestRim = Math.max(highestRim, this.sandField.getHeightAt(wx + Math.cos(a) * 0.95, wz + Math.sin(a) * 0.95));
    }
    const baseY = Math.max(
      0.28,
      Math.min(this.sandField.getBaseHeightAt(wx, wz) + 0.25, highestRim)
    );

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
    // Cleanly replace any overlapping sculpture within 1.55m
    for (let i = this.placedSculptures.length - 1; i >= 0; i--) {
      const prev = this.placedSculptures[i];
      if (Math.hypot(prev.wx - wx, prev.wz - wz) < 1.55) {
        this.crownGroup.remove(prev.mesh);
        this.placedSculptures.splice(i, 1);
      }
    }

    const { baseY } = this.sandField.stampMold(wx, wz, moldId, rotationY);
    const sculpture = this.createOrganicSandSculpture(moldId);
    sculpture.position.set(wx, baseY - 0.03, wz);
    sculpture.rotation.y = rotationY;
    sculpture.scale.set(1, emitFX ? 0.88 : 1.0, 1);
    this.crownGroup.add(sculpture);
    this.placedSculptures.push({
      mesh: sculpture,
      moldId,
      wx,
      wz,
      initialBaseY: baseY,
      spawnScale: emitFX ? 0.88 : 1.0,
    });

    if (emitFX) {
      this.particles.emitMoldPuff(wx, baseY + 0.08, wz, moldId === 'keep' ? 1.55 : 1.15);
    }
  }

  /** Creates a softly rounded, organically beveled damp-sand castle sculpture */
  private createOrganicSandSculpture(moldId: MoldId): THREE.Group {
    const g = new THREE.Group();

    // Soft pillowy hand-molded damp-sand battlement merlon (ZERO sharp primitive cube edges!)
    const makeSoftSandMerlon = (w: number, h: number, d: number) => {
      const geo = new THREE.SphereGeometry(0.5, 12, 10);
      const p = geo.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < p.count; i++) {
        // Superquadric soft-box shaping: rounded dome top + gently beveled sides + flat base
        const x = p.getX(i);
        const y = p.getY(i);
        const z = p.getZ(i);
        const sx = Math.sign(x) * Math.pow(Math.abs(x * 2), 0.68) * 0.5;
        const sy = Math.sign(y) * Math.pow(Math.abs(y * 2), 0.65) * 0.5;
        const sz = Math.sign(z) * Math.pow(Math.abs(z * 2), 0.68) * 0.5;
        const taper = y > 0 ? 1.0 - y * 0.34 : 1.06;
        p.setXYZ(i, sx * w * taper, sy * h, sz * d * taper);
      }
      organicSandDisplace(geo, 0.009);
      const m = new THREE.Mesh(geo, this.sculptedSandMat);
      m.castShadow = true;
      m.receiveShadow = true;
      return m;
    };

    const makeTaperedSandTower = (botR: number, topR: number, h: number, merlons: number) => {
      const tg = new THREE.Group();
      // Deep tucked foundation root (botR * 1.04 at y = -0.35) instead of a wide flat overhanging flange ->
      // ZERO pale dry triangles poking out of sloped moat banks!
      const pts = [
        new THREE.Vector2(botR * 1.04, -0.38),
        new THREE.Vector2(botR * 1.08, 0.06),
        new THREE.Vector2(botR * 1.02, h * 0.28),
        new THREE.Vector2(THREE.MathUtils.lerp(botR, topR, 0.55), h * 0.65),
        new THREE.Vector2(topR * 1.03, h * 0.91),
        new THREE.Vector2(topR * 0.96, h),
        new THREE.Vector2(topR * 0.72, h * 0.95),
        new THREE.Vector2(0.0, h * 0.92),
      ];
      const latheGeo = organicSandDisplace(new THREE.LatheGeometry(pts, 36), 0.013);
      const body = new THREE.Mesh(latheGeo, this.sculptedSandMat);
      body.castShadow = true;
      body.receiveShadow = true;
      tg.add(body);

      for (let i = 0; i < merlons; i++) {
        const ang = (i / merlons) * Math.PI * 2;
        const m = makeSoftSandMerlon(topR * 0.36, 0.22, topR * 0.26);
        m.position.set(Math.cos(ang) * topR * 0.84, h + 0.04, Math.sin(ang) * topR * 0.84);
        m.rotation.y = -ang;
        tg.add(m);
      }
      return tg;
    };

    // Clean arched sand portal with sculpted beveled jambs, smooth arch surround & seated threshold step!
    const makeCarvedArchDoor = (w: number, h: number, zPos: number, yBase: number) => {
      const dg = new THREE.Group();

      // Solid recessed dark arch opening using clean ShapeGeometry extruded cleanly
      const archShape = new THREE.Shape();
      const hw = w * 0.5;
      archShape.moveTo(-hw, 0);
      archShape.lineTo(hw, 0);
      archShape.lineTo(hw, h);
      archShape.absarc(0, h, hw, 0, Math.PI, false);
      archShape.closePath();

      const recessGeo = new THREE.ExtrudeGeometry(archShape, { depth: 0.16, bevelEnabled: false });
      const recess = new THREE.Mesh(recessGeo, this.carvedShadowMat);
      recess.position.set(0, yBase, zPos - 0.08);
      dg.add(recess);

      // Soft sculpted damp-sand arch molding & side pilasters wrapping the doorway cleanly
      const archRim = new THREE.Mesh(
        organicSandDisplace(new THREE.TorusGeometry(hw + 0.04, 0.06, 10, 20, Math.PI), 0.006),
        this.sculptedSandMat
      );
      archRim.position.set(0, yBase + h, zPos + 0.085);
      archRim.castShadow = true;
      dg.add(archRim);

      for (const sx of [-hw - 0.04, hw + 0.04]) {
        const jamb = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.066, h + 0.06, 10), this.sculptedSandMat);
        jamb.position.set(sx, yBase + h * 0.5, zPos + 0.085);
        jamb.castShadow = true;
        dg.add(jamb);
      }

      // Grounded sand threshold step seated right onto the terrace!
      const step = new THREE.Mesh(
        organicSandDisplace(new THREE.BoxGeometry(w + 0.26, 0.12, 0.3, 4, 2, 3), 0.008),
        this.sculptedSandMat
      );
      step.position.set(0, yBase + 0.02, zPos + 0.08);
      step.receiveShadow = true;
      dg.add(step);

      return dg;
    };

    // Clean recessed mini Gothic arrow-slit window with zero Z-fighting!
    const makeCarvedWindow = (xPos: number, yPos: number, zPos: number) => {
      const wg = new THREE.Group();
      const niche = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.28, 0.12), this.carvedShadowMat);
      niche.position.set(xPos, yPos, zPos - 0.02);
      wg.add(niche);
      const sill = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.055, 0.14), this.sculptedSandMat);
      sill.position.set(xPos, yPos - 0.15, zPos + 0.02);
      sill.castShadow = true;
      wg.add(sill);
      const lintel = new THREE.Mesh(new THREE.TorusGeometry(0.065, 0.028, 8, 12, Math.PI), this.sculptedSandMat);
      lintel.position.set(xPos, yPos + 0.13, zPos + 0.035);
      wg.add(lintel);
      return wg;
    };

    if (moldId === 'tower') {
      g.add(makeTaperedSandTower(1.06, 0.88, 1.24, 8));
      g.add(makeCarvedArchDoor(0.32, 0.36, 0.96, 0.18));
    } else if (moldId === 'keep') {
      // Softly tapered main keep block with flared base apron
      const keepGeo = organicSandDisplace(new THREE.BoxGeometry(2.74, 1.32, 2.74, 12, 8, 12), 0.016);
      const kp = keepGeo.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < kp.count; i++) {
        const yNorm = (kp.getY(i) + 0.66) / 1.32;
        const batter = THREE.MathUtils.lerp(1.18, 0.93, yNorm);
        kp.setX(i, kp.getX(i) * batter);
        kp.setZ(i, kp.getZ(i) * batter);
      }
      keepGeo.computeVertexNormals();
      const core = new THREE.Mesh(keepGeo, this.sculptedSandMat);
      core.position.y = 0.66;
      core.castShadow = true;
      core.receiveShadow = true;
      g.add(core);

      for (const [ox, oz] of [
        [-1.24, -1.24],
        [1.24, -1.24],
        [-1.24, 1.24],
        [1.24, 1.24],
      ]) {
        const ct = makeTaperedSandTower(0.5, 0.4, 1.66, 6);
        ct.position.set(ox, 0, oz);
        g.add(ct);
      }

      const central = makeTaperedSandTower(0.72, 0.58, 0.92, 8);
      central.position.set(0, 1.16, 0);
      g.add(central);

      // Clean carved arched gateway & two crisp recessed flanking windows!
      g.add(makeCarvedArchDoor(0.56, 0.48, 1.39, 0.22));
      g.add(makeCarvedWindow(-0.62, 0.92, 1.35));
      g.add(makeCarvedWindow(0.62, 0.92, 1.35));
    } else if (moldId === 'wall') {
      const wallGeo = organicSandDisplace(new THREE.BoxGeometry(3.35, 0.78, 0.88, 14, 6, 6), 0.014);
      const wp = wallGeo.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < wp.count; i++) {
        const yNorm = (wp.getY(i) + 0.39) / 0.78;
        const batter = THREE.MathUtils.lerp(1.22, 0.9, yNorm);
        wp.setZ(i, wp.getZ(i) * batter);
      }
      wallGeo.computeVertexNormals();
      const wall = new THREE.Mesh(wallGeo, this.sculptedSandMat);
      wall.position.y = 0.39;
      wall.castShadow = true;
      wall.receiveShadow = true;
      g.add(wall);

      for (let i = -3; i <= 3; i++) {
        for (const zOff of [-0.28, 0.28]) {
          const m = makeSoftSandMerlon(0.3, 0.2, 0.19);
          m.position.set(i * 0.48, 0.8, zOff);
          g.add(m);
        }
      }
    } else if (moldId === 'pyramid') {
      const tiers = [
        { w: 3.15, h: 0.38, y: 0.19 },
        { w: 2.35, h: 0.36, y: 0.54 },
        { w: 1.58, h: 0.36, y: 0.88 },
        { w: 0.88, h: 0.34, y: 1.2 },
      ];
      for (const t of tiers) {
        const tGeo = organicSandDisplace(new THREE.BoxGeometry(t.w, t.h, t.w, 10, 4, 10), 0.014);
        const box = new THREE.Mesh(tGeo, this.sculptedSandMat);
        box.position.y = t.y;
        box.castShadow = true;
        box.receiveShadow = true;
        g.add(box);
      }
      const stairs = new THREE.Mesh(
        organicSandDisplace(new THREE.BoxGeometry(0.56, 1.12, 0.92, 4, 8, 4), 0.011),
        this.sculptedSandMat
      );
      stairs.position.set(0, 0.56, 1.02);
      stairs.rotation.x = 0.62;
      stairs.castShadow = true;
      g.add(stairs);
    } else if (moldId === 'turtle') {
      // Unmistakable, deeply sculpted damp-sand Sea Turtle sitting cleanly above its low flat sand apron!
      const shellGeo = organicSandDisplace(
        new THREE.SphereGeometry(1.0, 32, 20, 0, Math.PI * 2, 0, Math.PI * 0.56),
        0.014
      );
      shellGeo.scale(1.02, 0.74, 1.22);
      const shell = new THREE.Mesh(shellGeo, this.sculptedSandMat);
      shell.position.y = 0.08;
      shell.castShadow = true;
      shell.receiveShadow = true;
      g.add(shell);

      // Rolled sculpted carapace rim collar separating shell dome cleanly from flippers!
      const rimCollar = new THREE.Mesh(
        organicSandDisplace(new THREE.TorusGeometry(1.02, 0.12, 10, 32), 0.01),
        this.sculptedSandMat
      );
      rimCollar.rotation.x = Math.PI / 2;
      rimCollar.scale.set(1.0, 1.2, 0.78);
      rimCollar.position.y = 0.16;
      rimCollar.castShadow = true;
      rimCollar.receiveShadow = true;
      g.add(rimCollar);

      // Bold, deeply beveled hexagonal carapace scute plates with crisp shadow grooves!
      const scutes = [
        [0, 0.78, 0.0, 0.36, 0.15, 0, 0],
        [0, 0.68, 0.56, 0.29, 0.14, 0.28, 0],
        [0, 0.67, -0.56, 0.29, 0.14, -0.28, 0],
        [-0.5, 0.59, 0.28, 0.26, 0.14, 0.15, 0.36],
        [0.5, 0.59, 0.28, 0.26, 0.14, 0.15, -0.36],
        [-0.49, 0.58, -0.34, 0.25, 0.14, -0.15, 0.36],
        [0.49, 0.58, -0.34, 0.25, 0.14, -0.15, -0.36],
      ];
      for (const [sx, sy, sz, sr, sh, rx, rz] of scutes) {
        const plate = new THREE.Mesh(
          organicSandDisplace(new THREE.CylinderGeometry(sr * 0.66, sr, sh, 6), 0.008),
          this.sculptedSandMat
        );
        plate.position.set(sx, sy, sz);
        plate.rotation.set(rx, Math.PI / 6, rz);
        plate.castShadow = true;
        plate.receiveShadow = true;
        g.add(plate);
      }

      // Cute raised sand turtle head extending cleanly forward (+Z)
      const headGeo = organicSandDisplace(new THREE.SphereGeometry(0.35, 20, 14), 0.01);
      headGeo.scale(0.95, 0.78, 1.22);
      const head = new THREE.Mesh(headGeo, this.sculptedSandMat);
      head.position.set(0, 0.3, 1.38);
      head.castShadow = true;
      head.receiveShadow = true;
      g.add(head);

      // Glossy dark beach-pebble eyes seated cleanly on the turtle's head!
      for (const sx of [-0.15, 0.15]) {
        const eye = new THREE.Mesh(new THREE.SphereGeometry(0.068, 14, 12), this.pebbleEyeMat);
        eye.scale.set(1.0, 0.85, 1.0);
        eye.position.set(sx, 0.42, 1.6);
        eye.castShadow = true;
        g.add(eye);
      }

      // 4 prominent, gracefully sculpted swimming flippers emerging clearly beneath the carapace rim!
      for (const side of [-1, 1]) {
        const fFlip = new THREE.Mesh(
          organicSandDisplace(new THREE.SphereGeometry(0.5, 18, 12), 0.012),
          this.sculptedSandMat
        );
        fFlip.scale.set(1.55, 0.38, 0.64);
        fFlip.position.set(side * 1.18, 0.22, 0.56);
        fFlip.rotation.y = side * -0.42;
        fFlip.castShadow = true;
        fFlip.receiveShadow = true;
        g.add(fFlip);

        const bFlip = new THREE.Mesh(
          organicSandDisplace(new THREE.SphereGeometry(0.38, 16, 10), 0.01),
          this.sculptedSandMat
        );
        bFlip.scale.set(1.32, 0.36, 0.62);
        bFlip.position.set(side * 0.92, 0.2, -0.94);
        bFlip.rotation.y = side * 0.52;
        bFlip.castShadow = true;
        bFlip.receiveShadow = true;
        g.add(bFlip);
      }

      // Cute tiny sculpted sand tail at the rear (-Z)
      const tail = new THREE.Mesh(
        organicSandDisplace(new THREE.ConeGeometry(0.14, 0.38, 10), 0.008),
        this.sculptedSandMat
      );
      tail.rotation.x = -Math.PI / 2;
      tail.position.set(0, 0.2, -1.34);
      tail.castShadow = true;
      g.add(tail);
    }

    return g;
  }

  /**
   * Solid double-walled ribbed beach-castle bucket with STRICTLY OUTWARD-FACING normals
   * (profile runs bottom -> top on outside, rounds over lip, then top -> bottom on inside!).
   */
  private createSolidRibbedBucketMesh(moldId: MoldId): THREE.Group {
    const group = new THREE.Group();
    // Soft matte-satin HDPE beach-toy plastic (no blown-out white glare hotspot at sunset!)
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

    const rScale = moldId === 'keep' ? 1.12 : moldId === 'pyramid' ? 1.1 : 0.88;
    const hScale = moldId === 'turtle' ? 0.66 : moldId === 'wall' ? 0.76 : 1.0;

    // Smooth 64-segment solid double-walled bucket with gently domed top & strictly outward winding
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

    // Exterior molded side hinge lugs + oversized bail handle strictly OUTSIDE the lip (ZERO clipping!)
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
    // Rest gracefully outward & forward outside the wide rim lip (never passes inside the conical wall!)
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

    for (let i = this.placedSculptures.length - 1; i >= 0; i--) {
      const s = this.placedSculptures[i];
      if (s.spawnScale < 1) {
        s.spawnScale = Math.min(1, s.spawnScale + dt * 4.2);
        s.mesh.scale.set(1, s.spawnScale, 1);
      }
      const liveH = this.sandField.getHeightAt(s.wx, s.wz);
      if (liveH < s.initialBaseY - 0.26) {
        this.particles.emitDigSplash(s.wx, liveH + 0.2, s.wz, 10);
        this.crownGroup.remove(s.mesh);
        this.placedSculptures.splice(i, 1);
      }
    }
  }
}
