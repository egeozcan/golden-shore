import assert from 'node:assert/strict';
import test from 'node:test';
import { Scene, Texture } from 'three';
import { ParticleSystem } from '../src/engine/ParticleSystem.ts';
import { createBeach } from './beach.mjs';

test('only live particles are drawn, including twilight fireflies', () => {
  const scene = new Scene();
  const particles = new ParticleSystem(scene, { softCircle: new Texture(), sparkle: new Texture() }, createBeach().sand);
  const pointCount = () => scene.children
    .filter(p => p.isPoints && p.visible)
    .reduce((n, p) => n + Math.min(p.geometry.drawRange.count, p.geometry.attributes.position.count), 0);
  particles.update(0, 0, 0);
  assert.equal(pointCount(), 0);
  particles.emitSandPour(0, 1, 0, 12);
  particles.emitSparkleBurst(0, 0, 0, 7);
  particles.update(0.01, 0.01, 0);
  assert.equal(pointCount(), 19);
  particles.update(3, 2.99, 0);
  assert.equal(pointCount(), 0);
  particles.update(3.01, 0.01, 1);
  assert.ok(pointCount() > 0);
});

test('droplets hit the pool at the end of their fall without duplicating watering-can volume', () => {
  const { sand, water } = createBeach();
  const particles = new ParticleSystem(new Scene(), { softCircle: new Texture(), sparkle: new Texture() }, sand);
  water.fillBasinToLevel(0, 0, 1.5, 0.9);
  water.uploadTextures();
  const before = water.depth.slice();
  particles.emitWaterStream(0, 1.4, 0, 0, 0, 12);
  particles.update(0.01, 0.01, 0);
  assert.ok(water.foam.every(value => !value));
  for (let i = 1; i <= 30; i++) particles.update(i / 60, 1 / 60, 0);
  assert.ok(water.foam.some(value => value > 0));
  assert.deepEqual(water.depth, before);
});
