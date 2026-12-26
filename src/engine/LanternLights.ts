import { Object3D, PointLight, Scene, Vector3 } from 'three';

/**
 * Three compiles a different shader for every point-light count. Keep the
 * count fixed at night. Extra lanterns share the nearest pools of light,
 * while every flame retains its own glow and follows its post.
 */
export class LanternLights {
  private readonly lights = Array.from({ length: 6 }, () => new PointLight('#ffab4c', 0, 7.8, 1.8));
  private readonly groups: Object3D[][] = [];
  private readonly position = new Vector3();

  constructor(scene: Scene) {
    scene.add(...this.lights);
  }

  public clear(): void {
    this.groups.length = 0;
  }

  public add(flame: Object3D): void {
    this.groups.push([flame]);
    if (this.groups.length <= this.lights.length) return;

    // Lamps stay fixed in XZ. Merge the closest pair only on placement,
    // leaving a distant new lamp with its own illumination.
    const centers = this.groups.map(group => this.center(group, new Vector3()));
    let best = Infinity, a = 0, b = 1;
    for (let i = 0; i < centers.length; i++) {
      for (let j = i + 1; j < centers.length; j++) {
        const d = centers[i].distanceToSquared(centers[j]);
        if (d < best) {
          best = d;
          a = i;
          b = j;
        }
      }
    }
    this.groups[a].push(...this.groups[b]);
    this.groups.splice(b, 1);
  }

  public update(power: number): void {
    for (let i = 0; i < this.lights.length; i++) {
      const light = this.lights[i];
      const group = this.groups[i];
      light.visible = power > 0;
      light.intensity = group ? power * Math.sqrt(group.length) : 0;
      if (group && light.visible) this.center(group, light.position);
    }
  }

  private center(group: Object3D[], out: Vector3): Vector3 {
    out.set(0, 0, 0);
    for (const flame of group) out.add(flame.getWorldPosition(this.position));
    return out.multiplyScalar(1 / group.length);
  }
}
