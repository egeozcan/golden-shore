import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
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
import { WaterSimulation } from './WaterSimulation';
import { SandField } from './SandField';
import { OceanSystem } from './OceanSystem';
import { ParticleSystem } from './ParticleSystem';
import { MoldSystem } from './MoldSystem';
import { PropsAndWildlife } from './PropsAndWildlife';
import { ToolCursors } from './ToolCursors';
import { BlueprintSystem } from './BlueprintSystem';
import { FrameBudget } from './FrameBudget';
import { RAKE_RADIUS } from './Rake';
import { SoundEngine } from '../audio/SoundEngine';

interface ActivePointer {
  id: number;
  x: number;
  y: number;
}

/**
 * Coordinates touch input, the coupled beach simulation and rendering.
 * Daylight draws directly to the canvas. Lanterns and bioluminescence
 * use the bloom and output passes.
 */
export class GameEngine {
  public readonly sound = new SoundEngine();

  private readonly canvas: HTMLCanvasElement;
  private readonly callbacks: GameCallbacks;
  private renderer!: THREE.WebGLRenderer;
  private composer!: EffectComposer;
  private bloomPass!: UnrealBloomPass;
  private scene!: THREE.Scene;
  private camera!: THREE.PerspectiveCamera;

  private textures!: LoadedTextures;
  private sky!: SkySystem;
  private waterSim!: WaterSimulation;
  private sandField!: SandField;
  private ocean!: OceanSystem;
  private particles!: ParticleSystem;
  private molds!: MoldSystem;
  private world!: PropsAndWildlife;
  private cursors!: ToolCursors;
  private blueprints!: BlueprintSystem;

  public activeTool: ToolId = 'mold';
  public activeMold: MoldId = 'tower';
  public activeProp: PropId = 'flag_red';
  public cameraPreset: CameraPreset = 'play';
  public started = false;

  private camTarget = new THREE.Vector3(0, 0.55, 0.2);
  private camTargetGoal = new THREE.Vector3(0, 0.55, 0.2);
  private camAzimuth = 0.0;
  private camAzimuthGoal = 0.0;
  private camPolar = 0.88;
  private camPolarGoal = 0.88;
  private camDist = 15.8;
  private camDistGoal = 15.8;

  private readonly pointers = new Map<number, ActivePointer>();
  private pendingTouch: { x: number; y: number; time: number } | null = null;
  private strokeApplied = false;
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

  private elapsed = 0;
  private readonly budget = new FrameBudget();
  private lastFrameTime = 0;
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
    this.renderer.setPixelRatio(this.fullPixelRatio);
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(42, window.innerWidth / window.innerHeight, 0.2, 320);

    // Load photorealistic Nano Banana PBR textures & sky panoramas
    this.textures = await loadAllTextures(this.renderer);

    // Build all AAA world & coupled physics systems
    this.sky = new SkySystem(this.scene, this.renderer, this.textures);
    this.waterSim = new WaterSimulation();
    this.sandField = new SandField(this.textures, this.waterSim);
    this.scene.add(this.sandField.mesh);
    this.scene.add(this.sandField.outerSkirtMesh);

    this.ocean = new OceanSystem(this.scene, this.textures, this.sandField, this.waterSim);
    this.particles = new ParticleSystem(this.scene, this.textures, this.sandField);
    this.particles.setPixelRatio(this.renderer.getPixelRatio());
    this.molds = new MoldSystem(this.scene, this.textures, this.sandField, this.particles);
    this.world = new PropsAndWildlife(this.scene, this.textures, this.sandField, this.particles);
    this.cursors = new ToolCursors(this.scene, this.textures, this.sandField);
    this.blueprints = new BlueprintSystem(this.scene, this.sandField, this.particles);

    // Expose physics engine handles for automated physics & quality verification
    (window as unknown as Record<string, unknown>).__goldenShorePhysics = {
      sandField: this.sandField,
      waterSim: this.waterSim,
      molds: this.molds,
      world: this.world,
      ocean: this.ocean,
    };

    this.cursors.setTool(this.activeTool, this.activeMold, this.activeProp);

    // AAA Post-Processing Pipeline (subtle sunlit glint & twilight lantern/biolum bloom + ACES output!)
    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(window.innerWidth, window.innerHeight),
      0.22, // subtle cinematic bloom strength
      0.55, // soft radius
      0.92 // high threshold so only bright sun glints, lanterns & biolum glow!
    );
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(new OutputPass());

    // Build welcoming photorealistic starter sandcastle diorama!
    this.buildWelcomeDiorama();

    this.camAzimuth = 0.22;
    this.camAzimuthGoal = 0.22;
    this.camPolar = 0.96;
    this.camPolarGoal = 0.96;
    this.camDist = 14.8;
    this.camDistGoal = 14.8;
    this.updateCameraTransform(1);
    await this.prepareScene();

    this.bindEvents();
    this.loop();
  }

  private async prepareScene(): Promise<void> {
    // Include hidden tools in both variants. A tiny first pass also warms
    // the bloom and output shaders without allocating tablet-sized targets.
    this.renderer.compile(this.scene, this.camera);
    this.composer.setSize(64, 64);
    this.world.updateLanterns(0, 1);
    this.sky.castleGlowLight.visible = true;
    this.renderer.setRenderTarget(this.composer.renderTarget1);
    const lighting = this.renderer.compileAsync(this.scene, this.camera);
    this.renderer.setRenderTarget(null);

    // Let the moat settle while the GPU compiles the shaders. End at t=0
    // so the first live frame picks up the same offshore swell.
    for (let f = -34; f <= 0; f++) {
      this.sandField.stepWater(f / 60, 1 / 60, f < 0);
      this.sandField.update(f / 60, 1 / 60, this.sky.sunDirection, 0);
    }
    this.sandField.syncGeometry(true);
    await lighting;
    this.composer.render();
    this.composer.setSize(window.innerWidth, window.innerHeight);
    this.sky.castleGlowLight.visible = false;
    this.world.updateLanterns(0, 0);
  }

  /** Sculpts a breathtaking 100% modifiable starter sandcastle, real water-filled crescent moat, bridge & boat! */
  private buildWelcomeDiorama(): void {
    // Dig a wide, smooth crescent moat in front of the royal keep plateau
    for (let i = -11; i <= 11; i++) {
      const a = (i / 11) * 1.12;
      const mx = Math.sin(a) * 4.35;
      const mz = -1.0 + Math.cos(a) * 3.85;
      this.sandField.digSand(mx, mz, 1.18, 0.92, 0.56);
    }
    // Deepen central bridge & sailboat basin smoothly
    this.sandField.digSand(0.0, 2.85, 1.2, 0.72, 0.52);
    this.sandField.digSand(2.0, 2.45, 1.15, 0.72, 0.52);

    // Relax moat banks naturally BEFORE stamping crisp hand-packed wet-sand castles!
    this.sandField.relaxSlopes(0, 1.2, 6.8, 8);

    // Stamp 100% real modifiable sandcastles directly into the 481x481 SandField!
    this.molds.triggerMoldStamp(0.0, -1.65, 'keep', 0.08, true);
    this.molds.triggerMoldStamp(-3.05, -0.75, 'tower', 0.0, true);
    this.molds.triggerMoldStamp(3.05, -0.75, 'tower', 0.0, true);

    // Fill the carved crescent moat with REAL physical shallow-water fluid up to equilibrium level (0.28m)!
    for (let i = -10; i <= 10; i++) {
      const a = (i / 10) * 1.08;
      const mx = Math.sin(a) * 4.35;
      const mz = -1.0 + Math.cos(a) * 3.85;
      this.waterSim.fillBasinToLevel(mx, mz, 1.25, 0.28);
    }
    this.waterSim.fillBasinToLevel(0.0, 2.85, 1.35, 0.28);
    this.waterSim.fillBasinToLevel(2.0, 2.45, 1.35, 0.28);

    this.waterSim.uploadTextures();

    // Starter props seated right onto the real sculpted sandcastle roofs, beach & live moat water!
    this.world.placeProp('flag_red', 0.0, -1.65, 0.2, true);
    this.world.placeProp('flag_gold', -3.05, -0.75, 0.4, true);
    this.world.placeProp('flag_blue', 3.05, -0.75, -0.3, true);
    this.world.placeProp('bridge', 0.0, 2.85, Math.PI / 2, true);
    this.world.placeProp('boat', 2.0, 2.45, -0.55, true);
    this.world.placeProp('starfish', -5.4, 2.3, 0.55, true);
    this.world.placeProp('conch', 5.5, 2.1, -0.8, true);
    this.world.placeProp('scallop', -4.3, 3.3, 0.35, true);
    this.world.placeProp('lantern', -5.3, -1.75, 0.2, true);
    this.world.placeProp('lantern', 5.3, -1.75, -0.2, true);
    this.world.update(0, 1.0, 0);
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
    this.callbacks.onToolChange?.();
  }

  public setMold(mold: MoldId): void {
    this.activeMold = mold;
    this.activeTool = 'mold';
    this.cursors.setTool(this.activeTool, this.activeMold, this.activeProp);
    this.sound.playUiPop(1.2);
    this.callbacks.onToolChange?.();
  }

  public setProp(prop: PropId): void {
    this.activeProp = prop;
    this.activeTool = 'prop';
    this.cursors.setTool(this.activeTool, this.activeMold, this.activeProp);
    this.sound.playUiPop(1.15);
    this.callbacks.onToolChange?.();
  }

  public cycleTimeOfDay(): TimeOfDay {
    const next = this.sky.cycleTimeOfDay();
    this.sound.playMarimbaNote(next === 'twilight' ? 659.25 : next === 'sunset' ? 587.33 : 783.99);
    this.callbacks.onTimeOfDayChange?.(next);
    return next;
  }

  public setTimeOfDay(tod: TimeOfDay, instant = false): void {
    this.sky.setTimeOfDay(tod, instant);
    this.callbacks.onTimeOfDayChange?.(tod);
  }

  public setCameraPreset(preset: CameraPreset, instant = false): void {
    this.cameraPreset = preset;
    if (preset === 'play') {
      this.camAzimuthGoal = 0.0;
      this.camPolarGoal = 0.86;
      this.camDistGoal = 15.8;
      this.camTargetGoal.set(0, 0.55, 0.2);
    } else if (preset === 'hero') {
      this.camAzimuthGoal = 0.34;
      this.camPolarGoal = 1.24;
      this.camDistGoal = 10.6;
      this.camTargetGoal.set(0, 0.82, -0.35);
    } else {
      this.camAzimuthGoal = 0.0;
      this.camPolarGoal = 0.28;
      this.camDistGoal = 18.2;
      this.camTargetGoal.set(0, 0.4, -0.2);
    }
    if (instant) {
      this.camAzimuth = this.camAzimuthGoal;
      this.camPolar = this.camPolarGoal;
      this.camDist = this.camDistGoal;
      this.camTarget.copy(this.camTargetGoal);
      this.updateCameraTransform(1);
    } else {
      this.sound.playUiPop(0.95);
    }
  }

  public cycleCameraPreset(): CameraPreset {
    const order: CameraPreset[] = ['play', 'hero', 'top'];
    const next = order[(order.indexOf(this.cameraPreset) + 1) % order.length];
    this.setCameraPreset(next);
    return next;
  }

  private saveForUndo(): void {
    this.sandField.pushUndo();
    this.callbacks.onUndoDepthChange(this.sandField.getUndoDepth());
  }

  public triggerBigWave(): void {
    this.saveForUndo();
    this.ocean.triggerBigWave();
    this.sound.playWaveWhoosh();
  }

  public undo(): void {
    if (this.sandField.undo()) {
      this.molds.cancelStamp();
      this.sound.playUiPop(0.85);
      this.callbacks.onUndoDepthChange(this.sandField.getUndoDepth());
    }
  }

  public resetFreshBeach(): void {
    this.sandField.resetBeach(true);
    this.ocean.triggerBigWave();
    this.sound.playWaveWhoosh();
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

  public isBucketStamping(): boolean {
    return this.molds.isStamping();
  }

  /** Projects a world (wx, wz) point to screen pixel coordinates (helper for deterministic touch testing) */
  public worldToScreen(wx: number, wz: number): { x: number; y: number } {
    const wy = this.sandField.getHeightAt(wx, wz);
    const v = new THREE.Vector3(wx, wy, wz).project(this.camera);
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: rect.left + (v.x * 0.5 + 0.5) * rect.width,
      y: rect.top + (-v.y * 0.5 + 0.5) * rect.height,
    };
  }

  public capturePostcard(): string {
    this.cursors.hide();
    // Keep the original postcard resolution even on a slower device.
    const ratio = this.renderer.getPixelRatio();
    try {
      this.setPixelRatio(this.fullPixelRatio);
      this.renderScene();
      this.sound.playShutter();
      return this.canvas.toDataURL('image/png');
    } finally {
      this.setPixelRatio(ratio);
    }
  }

  private get fullPixelRatio(): number {
    return Math.min(window.devicePixelRatio || 1, 2);
  }

  private setPixelRatio(ratio: number): void {
    if (ratio === this.renderer.getPixelRatio()) return;
    this.renderer.setPixelRatio(ratio);
    this.composer.setPixelRatio(ratio);
    this.particles.setPixelRatio(ratio);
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
    this.lastFrameTime = 0;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.setPixelRatio(this.fullPixelRatio * this.budget.scale);
    this.renderer.setSize(w, h);
    this.composer.setSize(w, h);
  };

  private raycastSand(clientX: number, clientY: number, out: THREE.Vector3): boolean {
    const rect = this.canvas.getBoundingClientRect();
    this.ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.ndc, this.camera);
    return this.sandField.intersectRay(this.raycaster.ray, out);
  }

  private onPointerDown = (e: PointerEvent): void => {
    if (!this.started) return;
    this.sound.unlock();
    // Synthetic benchmark touches have no native pointer to capture.
    if (e.isTrusted) this.canvas.setPointerCapture(e.pointerId);
    this.pointers.set(e.pointerId, { id: e.pointerId, x: e.clientX, y: e.clientY });

    if (e.button === 2 || e.button === 1) {
      this.isOrbitingMouse = true;
      this.prevMouseX = e.clientX;
      this.prevMouseY = e.clientY;
      this.isSculpting = false;
      this.sound.stopToolLoop();
      return;
    }

    if (this.pointers.size >= 2) {
      this.pendingTouch = null;
      this.isSculpting = false;
      this.sound.stopToolLoop();
      this.cursors.hide();
      const [p1, p2] = Array.from(this.pointers.values());
      this.prevPinchDist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      this.prevMidX = (p1.x + p2.x) * 0.5;
      this.prevMidY = (p1.y + p2.y) * 0.5;
      return;
    }

    // Let a second finger join before allocating an undo snapshot or
    // pressing a mold. Drags and quick taps commit without waiting.
    if (e.pointerType === 'touch') {
      this.pendingTouch = { x: e.clientX, y: e.clientY, time: performance.now() };
    } else {
      this.beginTool(e.clientX, e.clientY);
    }
  };

  private beginTool(x: number, y: number): void {
    this.pendingTouch = null;
    if (this.molds.isStamping()) {
      this.cursors.hide();
    } else if (this.raycastSand(x, y, this.lastHitPoint)) {
      this.hasLastHit = true;
      this.prevSculptPoint.copy(this.lastHitPoint);

      if (this.world.interactNearCrabs(this.lastHitPoint.x, this.lastHitPoint.z)) {
        this.sound.playCrabChirp();
      }

      if (this.activeTool === 'mold') {
        const rot = this.activeMold === 'wall' ? this.moldRotateAngle : (Math.random() - 0.5) * 0.35;
        if (this.molds.triggerMoldStamp(this.lastHitPoint.x, this.lastHitPoint.z, this.activeMold, rot)) {
          this.saveForUndo();
          this.moldRotateAngle = (this.moldRotateAngle + Math.PI / 4) % Math.PI;
          this.sound.playMoldStamp();
          this.checkBlueprint('mold', this.lastHitPoint.x, this.lastHitPoint.z);
          this.cursors.hide();
        }
      } else if (this.activeTool === 'prop') {
        const rot = this.activeProp === 'bridge' ? this.moldRotateAngle : Math.random() * Math.PI * 2;
        this.moldRotateAngle = (this.moldRotateAngle + Math.PI / 4) % Math.PI;
        this.world.placeProp(this.activeProp, this.lastHitPoint.x, this.lastHitPoint.z, rot);
        this.sound.playMarimbaNote();
        this.checkBlueprint('prop', this.lastHitPoint.x, this.lastHitPoint.z);
        this.cursors.setPosition(this.lastHitPoint.x, this.lastHitPoint.y, this.lastHitPoint.z, true, rot);
      } else {
        this.isSculpting = true;
        this.strokeApplied = false;
        this.sound.startToolLoop(this.activeTool);
        this.cursors.setPosition(this.lastHitPoint.x, this.lastHitPoint.y, this.lastHitPoint.z, true, this.strokeHeading);
      }
    }
  }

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

    const touch = this.pendingTouch;
    if (touch) {
      if (Math.hypot(e.clientX - touch.x, e.clientY - touch.y) < 5) return;
      this.beginTool(touch.x, touch.y);
    }

    if (this.molds.isStamping()) {
      this.cursors.hide();
    } else if (this.raycastSand(e.clientX, e.clientY, this.lastHitPoint)) {
      this.hasLastHit = true;
      const dx = this.lastHitPoint.x - this.prevSculptPoint.x;
      const dz = this.lastHitPoint.z - this.prevSculptPoint.z;
      if (Math.hypot(dx, dz) > (this.activeTool === 'rake' ? 0.008 : 0.08)) {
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
    const pointer = this.pointers.get(e.pointerId);
    if (!pointer) return;
    this.pointers.delete(e.pointerId);
    if (this.pointers.size === 0) {
      if (e.type === 'pointerup') {
        if (this.pendingTouch) this.beginTool(this.pendingTouch.x, this.pendingTouch.y);
        // A tap can begin and end between frames. The rake cuts by distance,
        // so also sweep any final movement since the last frame.
        if (this.isSculpting && this.activeTool === 'rake' &&
            (pointer.x !== e.clientX || pointer.y !== e.clientY)) {
          this.raycastSand(e.clientX, e.clientY, this.lastHitPoint);
        }
        if (this.isSculpting && (!this.strokeApplied || this.activeTool === 'rake')) {
          this.applyContinuousSculpt(1 / 60);
        }
      }
      this.pendingTouch = null;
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
    const prevX = this.prevSculptPoint.x;
    const prevZ = this.prevSculptPoint.z;

    const dx = wx - prevX;
    const dz = wz - prevZ;
    const moveDist = Math.hypot(dx, dz);
    const speed = moveDist / Math.max(dt, 0.016);
    // Keep the previous endpoint until small finger movements add up.
    if (this.activeTool === 'rake' && moveDist < 0.008) {
      this.sound.modulateToolLoop(0.15, false);
      return;
    }
    if (!this.strokeApplied) {
      this.saveForUndo();
      this.strokeApplied = true;
    }

    // Sub-step fast strokes along the drag path so rapid swipes carve silky-smooth canals (never bumpy craters!)
    const steps = Math.max(1, Math.min(8, Math.ceil(moveDist / 0.22)));
    const stepDt = dt / steps;

    for (let s = 1; s <= steps; s++) {
      const u = s / steps;
      const sx = THREE.MathUtils.lerp(prevX, wx, u);
      const sz = THREE.MathUtils.lerp(prevZ, wz, u);

      if (this.activeTool === 'pour') {
        this.sandField.pourSand(sx, sz, 1.32, 1.48, stepDt);
      } else if (this.activeTool === 'dig') {
        this.sandField.digSand(sx, sz, 1.08, 1.62, stepDt);
      } else if (this.activeTool === 'water') {
        this.sandField.pourWater(sx, sz, 1.42, stepDt);
      } else if (this.activeTool === 'rake') {
        const inv = 1 / moveDist;
        this.sandField.rakeSand(sx, sz, dx * inv, dz * inv, RAKE_RADIUS, moveDist / steps);
      } else if (this.activeTool === 'smooth') {
        this.sandField.smoothSand(sx, sz, 1.5, stepDt);
      }
    }

    const wy = this.sandField.getHeightAt(wx, wz);

    // Keep splash momentum independent of display refresh rate.
    const emission = dt * 60;
    if (this.activeTool === 'pour') {
      this.particles.emitSandPour(wx, wy, wz, Math.round(7 * emission));
      this.sound.modulateToolLoop(0.6 + speed * 0.2, false);
      this.checkBlueprint('pour', wx, wz);
    } else if (this.activeTool === 'dig') {
      this.particles.emitDigSplash(wx, wy, wz, Math.round((moveDist > 0.03 ? 7 : 3) * emission));
      this.sound.modulateToolLoop(0.45 + speed * 0.25, false);
      this.world.checkBuriedTreasures((found, total, kind) => {
        this.sound.playTreasureFanfare();
        this.callbacks.onTreasureFound(found, total, kind);
      });
      this.checkBlueprint('dig', wx, wz);
    } else if (this.activeTool === 'water') {
      const spoutPos = this.cursors.getWaterSpoutWorldPos(this.tmpVec);
      this.particles.emitWaterStream(spoutPos.x, spoutPos.y, spoutPos.z, wx, wz, Math.round(8 * emission));
      this.sound.modulateToolLoop(0.8, this.sandField.isUnderwaterAt(wx, wz));
      this.checkBlueprint('water', wx, wz);
    } else if (this.activeTool === 'rake') {
      this.sound.modulateToolLoop(0.5 + speed * 0.22, false);
    } else if (this.activeTool === 'smooth') {
      this.sound.modulateToolLoop(0.4 + speed * 0.2, false);
    }

    this.prevSculptPoint.set(wx, wy, wz);
  }

  private updateCameraTransform(dt: number): void {
    if (!this.started) {
      const t = this.elapsed;
      this.camAzimuthGoal = Math.sin(t * 0.22) * 0.36;
      this.camPolarGoal = 0.94 + Math.sin(t * 0.35) * 0.04;
    }

    const damp = 1 - Math.exp(-dt * 6.5);
    this.camAzimuth = THREE.MathUtils.lerp(this.camAzimuth, this.camAzimuthGoal, damp);
    this.camPolar = THREE.MathUtils.lerp(this.camPolar, this.camPolarGoal, damp);
    this.camDist = THREE.MathUtils.lerp(this.camDist, this.camDistGoal, damp);
    this.camTarget.lerp(this.camTargetGoal, damp);

    // Responsive portrait mobile framing: pull camera back cleanly when aspect < 1.0 so the FULL sandcastle fits!
    const aspect = this.camera.aspect;
    const portraitScale =
      aspect < 1.0 ? THREE.MathUtils.lerp(1.48, 1.0, THREE.MathUtils.clamp((aspect - 0.44) / 0.56, 0, 1)) : 1.0;
    const effDist = this.camDist * portraitScale;

    const sinP = Math.sin(this.camPolar);
    const cosP = Math.cos(this.camPolar);
    this.camera.position.set(
      this.camTarget.x + effDist * sinP * Math.sin(this.camAzimuth),
      this.camTarget.y + effDist * cosP,
      this.camTarget.z + effDist * sinP * Math.cos(this.camAzimuth)
    );
    this.camera.lookAt(this.camTarget);
  }

  private loop = (timestamp = 0): void => {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.loop);

    const interval = this.lastFrameTime ? (timestamp - this.lastFrameTime) / 1000 : 0;
    this.lastFrameTime = document.hidden ? 0 : timestamp;
    if (this.started && !document.hidden && this.budget.observe(interval)) {
      this.setPixelRatio(this.fullPixelRatio * this.budget.scale);
      this.callbacks.onFrameRate?.(this.budget.fps);
    }

    // Use the display timestamp so time spent loading and rendering the
    // first frame cannot trigger a backlog of physics substeps.
    const dt = Math.max(0, Math.min(0.05, interval));
    this.elapsed += dt;
    const elapsed = this.elapsed;

    this.updateCameraTransform(dt);
    const touch = this.pendingTouch;
    if (touch && performance.now() - touch.time >= 60) this.beginTool(touch.x, touch.y);
    this.applyContinuousSculpt(dt);

    this.molds.update(dt);
    this.sky.update(elapsed, dt, this.camera.position);
    const atm = this.sky.getAtmosphere();

    this.ocean.update(
      elapsed,
      dt,
      this.sky.sunDirection,
      this.sky.sunLight.color,
      atm.zenith,
      atm.horizon,
      atm.waterShallow,
      atm.waterDeep,
      atm.fogColor,
      atm.fogDensity,
      this.sky.biolumIntensity,
      atm.sunsetMix,
      atm.skyTint,
      atm.skyBrightness
    );
    this.sound.updateOceanSwash(this.ocean.swashIntensity, this.sky.currentTimeOfDay === 'twilight');

    this.sandField.update(elapsed, dt, this.sky.sunDirection, this.sky.biolumIntensity);
    this.world.update(elapsed, dt, this.sky.lanternIntensity);
    this.particles.update(elapsed, dt, this.sky.biolumIntensity);
    this.cursors.update(elapsed, dt);
    this.blueprints.update(elapsed);
    this.renderScene();
  };

  private renderScene(): void {
    // Only the lanterns and bioluminescence need the bloom passes.
    if (this.sky.lanternIntensity > 0) {
      this.bloomPass.strength = 0.14 * Math.min(1, this.sky.lanternIntensity * 2)
        + this.sky.biolumIntensity * 0.28 + this.sky.lanternIntensity * 0.04;
      this.composer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }
  }

  public dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    window.removeEventListener('resize', this.onResize);
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    this.canvas.removeEventListener('wheel', this.onWheel);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    window.removeEventListener('pointercancel', this.onPointerUp);
    this.bloomPass.dispose();
    this.composer.dispose();
    this.renderer.dispose();
  }
}
