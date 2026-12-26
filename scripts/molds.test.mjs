import assert from 'node:assert/strict';
import test from 'node:test';
import { Scene, Texture } from 'three';
import { createBeach } from './beach.mjs';
import { MoldSystem } from '../src/engine/MoldSystem.ts';
import { ParticleSystem } from '../src/engine/ParticleSystem.ts';

function setup() {
  const { sand } = createBeach();
  const scene = new Scene();
  const textures = { softCircle: new Texture(), sparkle: new Texture() };
  const particles = new ParticleSystem(scene, textures, sand);
  const molds = new MoldSystem(scene, textures, sand, particles);
  return { sand, molds };
}

test('a descending bucket can be cancelled without pressing sand into the new beach', () => {
  const { sand, molds } = setup();
  const before = sand.height.slice();
  assert.ok(molds.triggerMoldStamp(0, 0, 'tower', 0));
  molds.update(0.15);
  molds.clearAllDetails();
  molds.update(1);
  assert.deepEqual(sand.height, before);
});

test('the bucket presses a complete mold into the live sand only at contact', () => {
  const { sand, molds } = setup();
  const instant = createBeach().sand;
  const before = sand.height.slice();
  assert.ok(molds.triggerMoldStamp(0, -2, 'turtle', 0.13));
  for (let i = 0; i < 16; i++) molds.update(1 / 60);
  assert.deepEqual(sand.height, before);
  for (const field of [sand, instant]) field.pourSand(0, -2, 0.6, 1, 0.24);
  instant.stampMold(0, -2, 'turtle', 0.13);
  for (let i = 0; i < 6; i++) molds.update(1 / 60);
  assert.deepEqual(sand.height, instant.height);
  assert.deepEqual(sand.detail, instant.detail);
});
