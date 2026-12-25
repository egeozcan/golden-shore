import * as THREE from 'three';
import type {
  BlueprintId,
  CameraPreset,
  GameCallbacks,
  MoldId,
  PropId,
  TimeOfDay,
  ToolId,
} from '../types';
import { loadAllTextures, type LoadedTextures } from './TextureLoader';
import { SkySystem } from './SkySystem';
import { SandField } from './SandField';
import { OceanSystem } from './OceanSystem';
import { ParticleSystem } from './ParticleSystem';
import { MoldSystem } from './MoldSystem';
import { PropsAndWildlife } from './PropsAndWildlife';
import { ToolCursors } from './ToolCursors';
import { BlueprintSystem } from './BlueprintSystem';
import { SoundEngine } from '../audio/SoundEngine';

interface ActivePointer {
  id: number;
  x: number;
  y: number;
}

/**
 * Main Golden Shore 3D Sandbox Game Engine.
 * Orchestrates AAA WebGL2 rendering, touch-first single/multi-finger gestures,
 * deformable sand physics, ocean swash, castle molds, 3D props, wildlife, and foley audio.
 */
export class GameEngine {
  public readonly sound = new SoundEngine();

  private readonly canvas: HTMLCanvasElement;
  private readonly callbacks: GameCallbacks;
  private renderer!: THREE.WebGLRenderer;
  private scene!: THREE.Scene;
  private camera!: THREE.PerspectiveCamera;

  private textures!: LoadedTextures;
  private sky!: SkySystem;
  private sandField!: SandField;
  private ocean!: OceanSystem;
  private particles!: ParticleSystem;
  private molds!: MoldSystem;
  private world!: PropsAndWildlife;
  private cursors!: ToolCursors;
  private blueprints!: BlueprintSystem;

  // Tool state
  public activeTool: ToolId = 'mold';
  public activeMold: MoldId = 'tower';
  public activeProp: PropId = 'flag_red';
  public cameraPreset: CameraPreset = 'play';
  public started = false;

  // Smooth orbital camera controller (forgiving preschool bounds)
  private camTarget = new THREE.Vector3(0, 0.55, 0.2);
  private camTargetGoal = new THREE.Vector3(0, 0.55, 0.2);
  private camAzimuth = 0.0;
  private camAzimuthGoal = 0.0;
  private camPolar = 0.86; // radians from +Y
  private camPolarGoal = 0.86;
  private camDist = 16.5;
  private camDistGoal = 16.5;

  // Touch & pointer gesture state
  private readonly pointers = new Map<number, ActivePointer>();
  private isSculpting = false;
  private isOrbitingMouse = false;
  private prevPinchDist = 0;
  private prevMidX = 0;
  private prevMidY = 0;
  private prevMouseX = 0;
  private prevMouseY = 0;

  private lastHitPoint = new THREE.Vector3();
  private prevSculptPoint = new THREE.Vector3();
  private hasLastHit = false;
  private strokeHeading = 0;
  private moldRotateAngle = 0;

  private readonly raycaster = new THREE.Raycaster();
  private readonly ndc = new THREE.Vector2();
  private readonly tmpVec = new THREE.Vector3();

  private clock = new THREE.Clock();
  private rafId = 0;
  private disposed = false;

  constructor(canvas: HTMLCanvasElement, callbacks: GameCallbacks) {
    this.canvas = canvas;
    this.callbacks = callbacks;
  }

  public async init(): Promise<void> {
    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: true,
      powerPreference: 'high-performance',
      alpha: false,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(44, window.innerWidth / window.innerHeight, 0.2, 320);

    // Load photorealistic Nano Banana PBR textures
    this.textures = await loadAllTextures(this.renderer);

    // Build all AAA world systems
    this.sky = new SkySystem(this.scene, this.renderer);
    this.sandField = new SandField(this.textures);
    this.scene.add(this.sandField.mesh);

    this.ocean = new OceanSystem(this.scene, this.sandField);
    this.particles = new ParticleSystem(this.scene, this.textures);
    this.molds = new MoldSystem(this.scene, this.textures, this.sandField, this.particles);
    this.world = new PropsAndWildlife(this.scene, this.textures, this.sandField, this.particles);
    this.cursors = new ToolCursors(this.scene, this.textures);
    this.blueprints = new BlueprintSystem(this.scene, this.sandField, this.particles);

    this.cursors.setTool(this.activeTool, this.activeMold, this.activeProp);

    // Sculpt a delightful welcoming starter sandcastle diorama by the cove!
    this.buildWelcomeDiorama();

    // Start in golden-lit cinematic intro orbit until the child taps PLAY
    this.camAzimuth = 0.26;
    this.camAzimuthGoal = 0.26;
    this.camPolar = 0.96;
    this.camPolarGoal = 0.96;
    this.camDist = 15.2;
    this.camDistGoal = 15.2;
    this.updateCameraTransform(1);

    this.bindEvents();
    this.clock.start();
    this.loop();
  }

  /** Builds a charming sunlit starter sandcastle + moat + shells so the beach feels alive immediately! */
  private buildWelcomeDiorama(): void {
    // Gentle welcoming crescent water moat in front of the castle plateau!
    for (let i = -9; i <= 9; i++) {
      const a = (i / 9) * 1.12;
      const mx = Math.sin(a) * 4.15;
      const mz = -1.1 + Math.cos(a) * 3.85;
      this.sandField.digSand(mx, mz, 0.98, 0.9, 0.55);
      this.sandField.pourWater(mx, mz, 0.98, 0.72);
    }

    // Stamp the starter royal keep & flanking towers cleanly once via MoldSystem!
    this.molds.triggerMoldStamp(0.0, -1.65, 'keep', 0.08);
    this.molds.triggerMoldStamp(-2.85, -0.75, 'tower', 0);
    this.molds.triggerMoldStamp(2.85, -0.75, 'tower', 0);
    // Fast-forward starter bucket animations so castle is already built at frame 1
    for (let step = 0; step < 30; step++) {
      this.molds.update(0.05);
    }

    // Starter props: fluttering castle flags atop keep & towers, driftwood bridge over moat, bobbing boat, starfish & conch!
    this.world.placeProp('flag_red', 0.0, -1.65, 0.2);
    this.world.placeProp('flag_gold', -2.85, -0.75, 0.4);
    this.world.placeProp('flag_blue', 2.85, -0.75, -0.3);
    this.world.placeProp('bridge', 0.0, 2.75, Math.PI / 2);
    this.world.placeProp('boat', 2.25, 2.2, -0.4);
    this.world.placeProp('starfish', -4.8, 1.3, 0.6);
    this.world.placeProp('conch', 4.8, 1.1, -0.8);
    this.world.placeProp('lantern', -4.2, -2.2, 0.2);
    this.world.placeProp('lantern', 4.2, -2.2, -0.2);
    // Snap initial prop positions onto castle roofs & water cleanly
    this.world.update(0, 1.0, 0, (x, z) => this.molds.getCrownSurfaceAt(x, z));
  }

  public startGame(): void {
    if (this.started) return;
    this.started = true;
    this.sound.unlock();
    this.sound.playTreasureFanfare();
    this.setCameraPreset('play');
  }

  public setTool(tool: ToolId): void {
    this.activeTool = tool;
    this.cursors.setTool(this.activeTool, this.activeMold, this.activeProp);
    this.sound.playUiPop(1.05);
  }

  public setMold(mold: MoldId): void {
    this.activeMold = mold;
    this.activeTool = 'mold';
    this.cursors.setTool(this.activeTool, this.activeMold, this.activeProp);
    this.sound.playUiPop(1.2);
  }

  public setProp(prop: PropId): void {
    this.activeProp = prop;
    this.activeTool = 'prop';
    this.cursors.setTool(this.activeTool, this.activeMold, this.activeProp);
    this.sound.playUiPop(1.15);
  }

  public cycleTimeOfDay(): TimeOfDay {
    const next = this.sky.cycleTimeOfDay();
    this.sound.playMarimbaNote(next === 'twilight' ? 659.25 : next === 'sunset' ? 587.33 : 783.99);
    return next;
  }

  public setTimeOfDay(tod: TimeOfDay, instant = false): void {
    this.sky.setTimeOfDay(tod, instant);
  }

  public setCameraPreset(preset: CameraPreset): void {
    this.cameraPreset = preset;
    if (preset === 'play') {
      this.camAzimuthGoal = 0.0;
      this.camPolarGoal = 0.84;
      this.camDistGoal = 16.4;
      this.camTargetGoal.set(0, 0.55, 0.25);
    } else if (preset === 'hero') {
      this.camAzimuthGoal = 0.36;
      this.camPolarGoal = 1.24;
      this.camDistGoal = 11.4;
      this.camTargetGoal.set(0, 0.92, -0.35);
    } else {
      // Bird's-eye top-down sandbox view!
      this.camAzimuthGoal = 0.0;
      this.camPolarGoal = 0.26;
      this.camDistGoal = 18.8;
      this.camTargetGoal.set(0, 0.4, -0.2);
    }
    this.sound.playUiPop(0.95);
  }

  public cycleCameraPreset(): CameraPreset {
    const order: CameraPreset[] = ['play', 'hero', 'top'];
    const next = order[(order.indexOf(this.cameraPreset) + 1) % order.length];
    this.setCameraPreset(next);
    return next;
  }

  public triggerBigWave(): void {
    this.sandField.pushUndo();
    this.callbacks.onUndoDepthChange(this.sandField.getUndoDepth());
    this.ocean.triggerBigWave();
    this.sound.playWaveWhoosh();
  }

  public undo(): void {
    if (this.sandField.undo()) {
      this.sound.playUiPop(0.85);
      this.callbacks.onUndoDepthChange(this.sandField.getUndoDepth());
    }
  }

  public resetFreshBeach(): void {
    this.ocean.triggerBigWave();
    this.sound.playWaveWhoosh();
    this.sandField.resetBeach(true);
    this.molds.clearAllDetails();
    this.world.clearPlacedProps();
    this.world.spawnBuriedTreasures();
    this.callbacks.onUndoDepthChange(this.sandField.getUndoDepth());
    this.callbacks.onTreasureFound(0, this.world.totalTreasures, 'pearl');
  }

  public cycleBlueprint(): BlueprintId {
    const next = this.blueprints.cycleBlueprint();
    const prog = this.blueprints.getProgress();
    this.callbacks.onBlueprintProgress(prog.done, prog.total, false);
    this.sound.playMarimbaNote(next === 'none' ? 523.25 : 880);
    return next;
  }

  public toggleMute(): boolean {
    const next = !this.sound.isMuted();
    this.sound.setMuted(next);
    if (!next) this.sound.playUiPop(1.1);
    return next;
  }

  /** Renders a crisp high-res postcard snapshot dataURL of the beach creation! */
  public capturePostcard(): string {
    this.cursors.hide();
    this.renderer.render(this.scene, this.camera);
    this.sound.playShutter();
    return this.canvas.toDataURL('image/png');
  }

  private bindEvents(): void {
    window.addEventListener('resize', this.onResize);
    this.canvas.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    window.addEventListener('pointercancel', this.onPointerUp);
    this.canvas.addEventListener('wheel', this.onWheel, { passive: false });
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  private onResize = (): void => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  };

  private raycastSand(clientX: number, clientY: number, out: THREE.Vector3): boolean {
    const rect = this.canvas.getBoundingClientRect();
    this.ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.ndc, this.camera);
    const targets: THREE.Object3D[] =
      this.activeTool === 'prop' ? [this.molds.crownGroup, this.sandField.mesh] : [this.sandField.mesh];
    const hits = this.raycaster.intersectObjects(targets, true);
    if (hits.length > 0) {
      out.copy(hits[0].point);
      return true;
    }
    return false;
  }

  private onPointerDown = (e: PointerEvent): void => {
    if (!this.started) return;
    this.sound.unlock();
    this.canvas.setPointerCapture(e.pointerId);
    this.pointers.set(e.pointerId, { id: e.pointerId, x: e.clientX, y: e.clientY });

    // Right-click or middle-click orbits camera on desktop
    if (e.button === 2 || e.button === 1) {
      this.isOrbitingMouse = true;
      this.prevMouseX = e.clientX;
      this.prevMouseY = e.clientY;
      this.isSculpting = false;
      this.sound.stopToolLoop();
      return;
    }

    // Two-finger pinch/orbit on touch devices!
    if (this.pointers.size >= 2) {
      this.isSculpting = false;
      this.sound.stopToolLoop();
      this.cursors.hide();
      const [p1, p2] = Array.from(this.pointers.values());
      this.prevPinchDist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      this.prevMidX = (p1.x + p2.x) * 0.5;
      this.prevMidY = (p1.y + p2.y) * 0.5;
      return;
    }

    // Single finger / left-click sculpt or stamp!
    if (this.raycastSand(e.clientX, e.clientY, this.lastHitPoint)) {
      this.hasLastHit = true;
      this.prevSculptPoint.copy(this.lastHitPoint);

      // Cute hermit crab tickle check!
      if (this.world.interactNearCrabs(this.lastHitPoint.x, this.lastHitPoint.z)) {
        this.sound.playCrabChirp();
      }

      if (this.activeTool === 'mold') {
        this.sandField.pushUndo();
        this.callbacks.onUndoDepthChange(this.sandField.getUndoDepth());
        const rot = this.activeMold === 'wall' ? this.moldRotateAngle : (Math.random() - 0.5) * 0.4;
        this.moldRotateAngle = (this.moldRotateAngle + Math.PI / 4) % Math.PI;
        this.molds.triggerMoldStamp(this.lastHitPoint.x, this.lastHitPoint.z, this.activeMold, rot);
        this.sound.playMoldStamp();
        this.checkBlueprint('mold', this.lastHitPoint.x, this.lastHitPoint.z);
        this.cursors.setPosition(this.lastHitPoint.x, this.lastHitPoint.y, this.lastHitPoint.z, true, rot);
      } else if (this.activeTool === 'prop') {
        const rot = this.activeProp === 'bridge' ? this.moldRotateAngle : Math.random() * Math.PI * 2;
        this.moldRotateAngle = (this.moldRotateAngle + Math.PI / 4) % Math.PI;
        this.world.placeProp(this.activeProp, this.lastHitPoint.x, this.lastHitPoint.z, rot);
        this.sound.playMarimbaNote();
        this.checkBlueprint('prop', this.lastHitPoint.x, this.lastHitPoint.z);
        this.cursors.setPosition(this.lastHitPoint.x, this.lastHitPoint.y, this.lastHitPoint.z, true, rot);
      } else {
        // Continuous sculpt tool (pour, dig, water, rake, smooth)
        this.sandField.pushUndo();
        this.callbacks.onUndoDepthChange(this.sandField.getUndoDepth());
        this.isSculpting = true;
        this.sound.startToolLoop(this.activeTool);
        this.cursors.setPosition(this.lastHitPoint.x, this.lastHitPoint.y, this.lastHitPoint.z, true, this.strokeHeading);
      }
    }
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (!this.started) return;

    if (this.pointers.has(e.pointerId)) {
      this.pointers.set(e.pointerId, { id: e.pointerId, x: e.clientX, y: e.clientY });
    }

    if (this.isOrbitingMouse) {
      const dx = e.clientX - this.prevMouseX;
      const dy = e.clientY - this.prevMouseY;
      this.prevMouseX = e.clientX;
      this.prevMouseY = e.clientY;
      this.camAzimuthGoal = THREE.MathUtils.clamp(this.camAzimuthGoal - dx * 0.0055, -1.25, 1.25);
      this.camPolarGoal = THREE.MathUtils.clamp(this.camPolarGoal - dy * 0.0045, 0.24, 1.32);
      return;
    }

    // Two-finger smooth orbit + pinch zoom
    if (this.pointers.size >= 2) {
      const [p1, p2] = Array.from(this.pointers.values());
      const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      const midX = (p1.x + p2.x) * 0.5;
      const midY = (p1.y + p2.y) * 0.5;

      const dDist = dist - this.prevPinchDist;
      const dX = midX - this.prevMidX;
      const dY = midY - this.prevMidY;

      this.prevPinchDist = dist;
      this.prevMidX = midX;
      this.prevMidY = midY;

      this.camDistGoal = THREE.MathUtils.clamp(this.camDistGoal - dDist * 0.035, 8.0, 23.0);
      this.camAzimuthGoal = THREE.MathUtils.clamp(this.camAzimuthGoal - dX * 0.0055, -1.25, 1.25);
      this.camPolarGoal = THREE.MathUtils.clamp(this.camPolarGoal - dY * 0.0045, 0.24, 1.32);
      return;
    }

    // Hover preview / sculpting raycast
    if (this.raycastSand(e.clientX, e.clientY, this.lastHitPoint)) {
      this.hasLastHit = true;
      const dx = this.lastHitPoint.x - this.prevSculptPoint.x;
      const dz = this.lastHitPoint.z - this.prevSculptPoint.z;
      if (Math.hypot(dx, dz) > 0.08) {
        this.strokeHeading = Math.atan2(dx, dz);
      }
      this.cursors.setPosition(
        this.lastHitPoint.x,
        this.lastHitPoint.y,
        this.lastHitPoint.z,
        this.isSculpting,
        this.strokeHeading
      );
    } else if (!this.isSculpting) {
      this.cursors.hide();
    }
  };

  private onPointerUp = (e: PointerEvent): void => {
    this.pointers.delete(e.pointerId);
    if (this.pointers.size === 0) {
      this.isSculpting = false;
      this.isOrbitingMouse = false;
      this.sound.stopToolLoop();
      if (e.pointerType === 'touch') {
        this.cursors.hide();
      }
    }
  };

  private onWheel = (e: WheelEvent): void => {
    if (!this.started) return;
    e.preventDefault();
    this.camDistGoal = THREE.MathUtils.clamp(this.camDistGoal + e.deltaY * 0.012, 8.0, 23.0);
  };

  private checkBlueprint(tool: ToolId, wx: number, wz: number): void {
    const res = this.blueprints.notifyAction(tool, wx, wz);
    if (res.progressed) {
      if (res.completed) {
        this.sound.playTreasureFanfare();
      } else {
        this.sound.playMarimbaNote(1046.5);
      }
      this.callbacks.onBlueprintProgress(res.done, res.total, res.completed);
    }
  }

  private applyContinuousSculpt(dt: number): void {
    if (!this.isSculpting || !this.hasLastHit) return;

    const wx = this.lastHitPoint.x;
    const wz = this.lastHitPoint.z;
    const wy = this.sandField.getHeightAt(wx, wz);

    const dx = wx - this.prevSculptPoint.x;
    const dz = wz - this.prevSculptPoint.z;
    const moveDist = Math.hypot(dx, dz);
    const speed = moveDist / Math.max(dt, 0.016);

    if (this.activeTool === 'pour') {
      this.sandField.pourSand(wx, wz, 1.35, 1.45, dt);
      this.particles.emitSandPour(wx, wy, wz, 7);
      this.sound.modulateToolLoop(0.6 + speed * 0.2, false);
      this.checkBlueprint('pour', wx, wz);
    } else if (this.activeTool === 'dig') {
      this.sandField.digSand(wx, wz, 1.15, 1.55, dt);
      this.particles.emitDigSplash(wx, wy, wz, moveDist > 0.03 ? 7 : 3);
      this.sound.modulateToolLoop(0.45 + speed * 0.25, false);
      this.world.checkBuriedTreasures((found, total, kind) => {
        this.sound.playTreasureFanfare();
        this.callbacks.onTreasureFound(found, total, kind);
      });
      this.checkBlueprint('dig', wx, wz);
    } else if (this.activeTool === 'water') {
      this.sandField.pourWater(wx, wz, 1.55, dt);
      const spoutPos = this.cursors.getWaterSpoutWorldPos(this.tmpVec);
      this.particles.emitWaterStream(spoutPos.x, spoutPos.y, spoutPos.z, wx, wz, 8);
      this.sound.modulateToolLoop(0.8, this.sandField.isUnderwaterAt(wx, wz));
      this.checkBlueprint('water', wx, wz);
    } else if (this.activeTool === 'rake') {
      if (moveDist > 0.035) {
        const inv = 1 / moveDist;
        this.sandField.rakeSand(wx, wz, dx * inv, dz * inv, 1.15, dt);
        this.sound.modulateToolLoop(0.5 + speed * 0.22, false);
      } else {
        this.sound.modulateToolLoop(0.15, false);
      }
    } else if (this.activeTool === 'smooth') {
      this.sandField.smoothSand(wx, wz, 1.55, dt);
      this.sound.modulateToolLoop(0.4 + speed * 0.2, false);
    }

    this.prevSculptPoint.set(wx, wy, wz);
  }

  private updateCameraTransform(dt: number): void {
    // Before start, gently drift camera around the sunlit cove
    if (!this.started) {
      const t = this.clock.getElapsedTime();
      this.camAzimuthGoal = Math.sin(t * 0.22) * 0.42;
      this.camPolarGoal = 0.94 + Math.sin(t * 0.35) * 0.05;
    }

    const damp = 1 - Math.exp(-dt * 6.5);
    this.camAzimuth = THREE.MathUtils.lerp(this.camAzimuth, this.camAzimuthGoal, damp);
    this.camPolar = THREE.MathUtils.lerp(this.camPolar, this.camPolarGoal, damp);
    this.camDist = THREE.MathUtils.lerp(this.camDist, this.camDistGoal, damp);
    this.camTarget.lerp(this.camTargetGoal, damp);

    const sinP = Math.sin(this.camPolar);
    const cosP = Math.cos(this.camPolar);
    this.camera.position.set(
      this.camTarget.x + this.camDist * sinP * Math.sin(this.camAzimuth),
      this.camTarget.y + this.camDist * cosP,
      this.camTarget.z + this.camDist * sinP * Math.cos(this.camAzimuth)
    );
    this.camera.lookAt(this.camTarget);
  }

  private loop = (): void => {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.loop);

    const dt = Math.min(0.05, this.clock.getDelta());
    const elapsed = this.clock.elapsedTime;

    this.updateCameraTransform(dt);
    this.applyContinuousSculpt(dt);

    // Update sky, lighting & IBL
    this.sky.update(elapsed, dt, this.camera.position);
    const atm = this.sky.getAtmosphere();

    // Update ocean & swash waves (syncs with SandField moisture & audio surf!)
    this.ocean.update(
      elapsed,
      dt,
      this.sky.sunDirection,
      this.sky.sunLight.color,
      atm.zenith,
      atm.horizon,
      atm.fogColor,
      atm.fogDensity,
      this.sky.biolumIntensity
    );
    this.sound.updateOceanSwash(this.ocean.swashIntensity, this.sky.currentTimeOfDay === 'twilight');

    // Update sand physics, molds, props, wildlife, particles, cursors & blueprints
    this.sandField.update(elapsed, dt, this.sky.sunDirection, this.ocean.currentSwashZ, this.sky.biolumIntensity);
    this.molds.update(dt);
    this.world.update(elapsed, dt, this.sky.lanternIntensity, (x, z) => this.molds.getCrownSurfaceAt(x, z));
    this.particles.update(elapsed, dt, this.sky.biolumIntensity);
    this.cursors.update(elapsed, dt);
    this.blueprints.update(elapsed);

    this.renderer.render(this.scene, this.camera);
  };

  public dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    window.removeEventListener('resize', this.onResize);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    window.removeEventListener('pointercancel', this.onPointerUp);
    this.renderer.dispose();
  }
}
