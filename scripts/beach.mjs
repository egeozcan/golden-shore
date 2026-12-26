import { Texture } from 'three';
import { SandField } from '../src/engine/SandField.ts';
import { WaterSimulation } from '../src/engine/WaterSimulation.ts';

// The CPU simulation can run without a DOM, a WebGL context, or image downloads.
export function createBeach() {
  const maps = { albedo: new Texture(), normal: new Texture(), roughness: new Texture() };
  const water = new WaterSimulation();
  const sand = new SandField({ sandDry: maps, sandWet: maps }, water);
  return { sand, water };
}

export function advance({ sand }, elapsed, dt = 1 / 60) {
  sand.stepWater(elapsed, dt);
  sand.update(elapsed, dt, { x: 0.4, y: 0.7, z: -0.5 }, 0);
  // A real renderer consumes these ranges on every draw.
  sand.geometry.attributes.position.clearUpdateRanges();
  sand.geometry.attributes.normal.clearUpdateRanges();
}
