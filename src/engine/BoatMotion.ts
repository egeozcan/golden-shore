import { MathUtils, Vector2 } from 'three';
import type { PropInstance } from '../types';
import type { SandField } from './SandField';

const current = new Vector2();

function support(sand: SandField, x: number, z: number, level: number): number {
  const bed = sand.getHeightAt(x, z);
  const surface = sand.getWaterDepthAt(x, z) > 0.003 ? sand.waterSim.getWaterSurfaceAt(x, z) : bed;
  // A grounded end rests on its bank. Limit the lever arm against a cliff.
  return MathUtils.clamp(Math.max(bed, surface), level - 0.12, level + 0.12);
}

/** Drift in the current, then sample buoyancy in the hull's local frame. */
export function updateBoat(boat: PropInstance, sand: SandField, elapsed: number, dt: number): void {
  const { mesh, phase } = boat;
  const drift = boat.drift ??= new Vector2();
  const water = sand.waterSim;
  const rot = mesh.rotation;
  rot.order = 'YXZ';
  if (water.getWaterDepthAt(boat.x, boat.z) <= 0.045) {
    drift.set(0, 0);
    const rest = sand.getHeightAt(boat.x, boat.z) + 0.015;
    mesh.position.y = MathUtils.damp(mesh.position.y, rest, 8, dt);
    rot.z = MathUtils.damp(rot.z, 0.16, 4, dt);
    rot.x = MathUtils.damp(rot.x, 0, 4, dt);
    return;
  }

  water.getVelocityAt(boat.x, boat.z, current);
  const slip = drift.distanceTo(current);
  drift.lerp(current.multiplyScalar(0.78), 1 - Math.exp(-3.2 * dt));
  const nextX = MathUtils.clamp(boat.x + drift.x * dt, -8.6, 8.6);
  const nextZ = MathUtils.clamp(boat.z + drift.y * dt, -7.6, 8.2);
  if (water.getWaterDepthAt(nextX, nextZ) > 0.035) {
    boat.x = mesh.position.x = nextX;
    boat.z = mesh.position.z = nextZ;
  } else {
    drift.set(0, 0);
  }
  if (drift.lengthSq() > 0.01) {
    const turn = Math.atan2(drift.x, drift.y) - rot.y;
    rot.y += Math.atan2(Math.sin(turn), Math.cos(turn)) * (1 - Math.exp(-1.8 * dt));
  } else {
    rot.y += Math.sin(elapsed * 0.6 + phase) * 0.12 * dt;
  }

  const { x, z } = boat;
  const level = water.getWaterSurfaceAt(x, z);
  const fx = Math.sin(rot.y), fz = Math.cos(rot.y);
  const bow = support(sand, x + fx * 0.38, z + fz * 0.38, level);
  const stern = support(sand, x - fx * 0.38, z - fz * 0.38, level);
  const port = support(sand, x - fz * 0.18, z + fx * 0.18, level);
  const starboard = support(sand, x + fz * 0.18, z - fx * 0.18, level);
  const pitch = MathUtils.clamp(Math.atan2(stern - bow, 0.76), -0.3, 0.3);
  const roll = MathUtils.clamp(Math.atan2(starboard - port, 0.36), -0.3, 0.3);
  const heave = (bow + stern + port + starboard + 4 * level) / 8;
  mesh.position.y = MathUtils.damp(mesh.position.y, heave - 0.035 + Math.sin(elapsed * 2.8 + phase) * 0.012, 10, dt);
  rot.x = MathUtils.damp(rot.x, pitch + Math.cos(elapsed * 1.7 + phase) * 0.02, 6, dt);
  rot.z = MathUtils.damp(rot.z, roll + Math.sin(elapsed * 2.2 + phase) * 0.025, 6, dt);

  // The hull pushes water aside in proportion to its speed relative to it.
  if (slip > 0.1) water.disturbSurface(x + fx * 0.36, z + fz * 0.36, 0.29, Math.min(1, slip) * dt * 2);
}
