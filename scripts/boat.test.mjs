import assert from 'node:assert/strict';
import test from 'node:test';
import { Group } from 'three';
import { createBeach } from './beach.mjs';
import { updateBoat } from '../src/engine/BoatMotion.ts';

function pond() {
  const { sand, water } = createBeach();
  sand.height.fill(0.3);
  water.syncBedFromSand(sand.height, sand.gridSize);
  water.depth.fill(0.25);
  water.uploadTextures();
  const boat = { mesh: new Group(), x: 0, z: 0, phase: 0 };
  boat.mesh.position.y = 0.52;
  return { sand, water, boat };
}

test('the boat acquires drift gradually, coasts and deflects water around its bow', () => {
  const { boat, sand, water } = pond();
  water.vz.fill(1);
  updateBoat(boat, sand, 0, 1 / 60);
  assert.ok(boat.z > 0 && boat.z < 0.005);
  for (let i = 1; i < 60; i++) updateBoat(boat, sand, i / 60, 1 / 60);
  assert.ok(boat.z > 0.3 && boat.z < 0.8);
  assert.ok(water.foam.some(f => f > 0));
  const before = boat.z;
  water.vz.fill(0);
  updateBoat(boat, sand, 1, 1 / 60);
  assert.ok(boat.z > before);
  water.depth.fill(0);
  const landed = boat.z;
  for (let i = 0; i < 60; i++) updateBoat(boat, sand, 1 + i / 60, 1 / 60);
  assert.equal(boat.z, landed);
  assert.ok(Math.abs(boat.mesh.position.y - 0.315) < 0.005);
});

test('the bow lifts on an approaching crest in the direction the hull faces', () => {
  for (const yaw of [0, Math.PI / 2]) {
    const { boat, sand, water } = pond();
    boat.mesh.rotation.y = yaw;
    for (let z = 0; z < water.gridSize; z++) {
      for (let x = 0; x < water.gridSize; x++) {
        const along = water.indexToWorld(x) * Math.sin(yaw) + water.indexToWorld(z) * Math.cos(yaw);
        water.depth[z * water.gridSize + x] += Math.max(-0.15, Math.min(0.15, along * 0.22));
      }
    }
    water.uploadTextures();
    for (let i = 0; i < 30; i++) updateBoat(boat, sand, i / 60, 1 / 60);
    assert.ok(boat.mesh.rotation.x < -0.14);
    assert.ok(Math.abs(boat.mesh.rotation.z) < 0.05);
  }
});
