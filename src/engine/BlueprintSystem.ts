import * as THREE from 'three';
import type { BlueprintId, MoldId, PropId, ToolId } from '../types';
import type { SandField } from './SandField';
import type { ParticleSystem } from './ParticleSystem';

interface BlueprintGoal {
  x: number;
  z: number;
  radius: number;
  expectedTool: ToolId;
  expectedMold?: MoldId;
  expectedProp?: PropId;
  done: boolean;
  ringMesh: THREE.Mesh;
}

/**
 * Optional Guided-Build Sand Blueprint System for Preschoolers:
 * Displays softly pulsing golden target rings on the sand for building a
 * Royal Sandcastle, Turtle Island, or Bridge Kingdom — zero text, pure visual delight!
 */
export class BlueprintSystem {
  public activeBlueprint: BlueprintId = 'none';

  private readonly scene: THREE.Scene;
  private readonly sandField: SandField;
  private readonly particles: ParticleSystem;
  private readonly goals: BlueprintGoal[] = [];

  constructor(scene: THREE.Scene, sandField: SandField, particles: ParticleSystem) {
    this.scene = scene;
    this.sandField = sandField;
    this.particles = particles;
  }

  public cycleBlueprint(): BlueprintId {
    const order: BlueprintId[] = ['none', 'castle', 'turtle_island', 'bridge_kingdom'];
    const idx = order.indexOf(this.activeBlueprint);
    const next = order[(idx + 1) % order.length];
    this.setBlueprint(next);
    return next;
  }

  public setBlueprint(id: BlueprintId): void {
    this.clearGoals();
    this.activeBlueprint = id;
    if (id === 'none') return;

    const defs: Array<{ x: number; z: number; r: number; tool: ToolId; mold?: MoldId; prop?: PropId }> =
      id === 'castle'
        ? [
            { x: 0, z: -0.8, r: 2.1, tool: 'mold', mold: 'keep' },
            { x: -3.1, z: -2.2, r: 1.5, tool: 'mold', mold: 'tower' },
            { x: 3.1, z: -2.2, r: 1.5, tool: 'mold', mold: 'tower' },
            { x: -3.1, z: 1.4, r: 1.5, tool: 'mold', mold: 'tower' },
            { x: 3.1, z: 1.4, r: 1.5, tool: 'mold', mold: 'tower' },
            { x: 0, z: -0.8, r: 1.4, tool: 'prop', prop: 'flag_red' },
          ]
        : id === 'turtle_island'
        ? [
            { x: 0, z: 0.2, r: 1.9, tool: 'mold', mold: 'turtle' },
            { x: -2.8, z: 0.2, r: 1.4, tool: 'dig' },
            { x: 2.8, z: 0.2, r: 1.4, tool: 'dig' },
            { x: 0, z: 2.8, r: 1.5, tool: 'water' },
            { x: -1.6, z: -1.8, r: 1.1, tool: 'prop', prop: 'starfish' },
          ]
        : [
            { x: -3.0, z: -0.4, r: 1.5, tool: 'mold', mold: 'tower' },
            { x: 3.0, z: -0.4, r: 1.5, tool: 'mold', mold: 'tower' },
            { x: 0, z: -0.4, r: 1.5, tool: 'dig' },
            { x: 0, z: -0.4, r: 1.5, tool: 'water' },
            { x: 0, z: -0.4, r: 1.6, tool: 'prop', prop: 'bridge' },
            { x: 0, z: 1.9, r: 1.2, tool: 'prop', prop: 'boat' },
          ];

    for (const d of defs) {
      const geo = new THREE.RingGeometry(d.r * 0.78, d.r * 0.94, 36);
      geo.rotateX(-Math.PI / 2);
      const color =
        d.tool === 'dig' ? '#fb923c' : d.tool === 'water' ? '#38bdf8' : d.tool === 'prop' ? '#f472b6' : '#facc15';
      const mat = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.8,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const ring = new THREE.Mesh(geo, mat);
      ring.position.set(d.x, this.sandField.getHeightAt(d.x, d.z) + 0.12, d.z);
      this.scene.add(ring);
      this.goals.push({
        x: d.x,
        z: d.z,
        radius: d.r,
        expectedTool: d.tool,
        expectedMold: d.mold,
        expectedProp: d.prop,
        done: false,
        ringMesh: ring,
      });
    }
  }

  private clearGoals(): void {
    for (const g of this.goals) {
      this.scene.remove(g.ringMesh);
    }
    this.goals.length = 0;
  }

  public notifyAction(
    tool: ToolId,
    wx: number,
    wz: number
  ): { progressed: boolean; done: number; total: number; completed: boolean } {
    if (this.goals.length === 0) {
      return { progressed: false, done: 0, total: 0, completed: false };
    }

    let progressed = false;
    for (const g of this.goals) {
      if (g.done) continue;
      // Forgiving preschool radius & tool match!
      if (Math.hypot(wx - g.x, wz - g.z) <= g.radius * 1.15 && (tool === g.expectedTool || (g.expectedTool === 'mold' && tool === 'pour'))) {
        g.done = true;
        g.ringMesh.visible = false;
        this.particles.emitSparkleBurst(g.x, this.sandField.getHeightAt(g.x, g.z) + 0.75, g.z, 22);
        progressed = true;
        break;
      }
    }

    const done = this.goals.filter((g) => g.done).length;
    const total = this.goals.length;
    const completed = progressed && done === total;
    if (completed) {
      this.particles.emitCelebrationBubbles(0, 1.2, 0, 48);
    }
    return { progressed, done, total, completed };
  }

  public getProgress(): { done: number; total: number } {
    return {
      done: this.goals.filter((g) => g.done).length,
      total: this.goals.length,
    };
  }

  public update(elapsed: number): void {
    for (let i = 0; i < this.goals.length; i++) {
      const g = this.goals[i];
      if (g.done) continue;
      const pulse = 1 + Math.sin(elapsed * 4.2 + i * 0.9) * 0.08;
      g.ringMesh.scale.setScalar(pulse);
      g.ringMesh.position.y = this.sandField.getHeightAt(g.x, g.z) + 0.14;
    }
  }
}
