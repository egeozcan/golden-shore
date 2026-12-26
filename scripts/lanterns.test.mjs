import assert from 'node:assert/strict';
import test from 'node:test';
import { Scene, Object3D } from 'three';
import { LanternLights } from '../src/engine/LanternLights.ts';

test('lanterns share a fixed light budget at night and follow the ground after placement', () => {
  const scene = new Scene();
  const lights = new LanternLights(scene);
  const bulbs = () => scene.children.filter(o => o.isPointLight && o.visible);
  lights.update(0);
  assert.equal(bulbs().length, 0);
  lights.update(2);
  const budget = bulbs().length;
  assert.ok(budget >= 2 && budget <= 8);
  const lamp = new Object3D();
  lamp.position.set(1, 0.9, 2);
  lights.add(lamp);
  lights.update(2);
  assert.ok(bulbs().some(o => o.position.equals(lamp.position) && o.intensity === 2));
  for (let i = 0; i < budget * 3; i++) {
    const neighbor = new Object3D();
    neighbor.position.set(-5 + i * 0.05, 0.9, 2);
    lights.add(neighbor);
  }
  lamp.position.y = 1.7;
  lights.update(2);
  assert.equal(bulbs().length, budget);
  assert.ok(bulbs().some(o => o.position.equals(lamp.position)));
  lights.clear();
  lights.update(2);
  assert.equal(bulbs().length, budget);
  assert.ok(bulbs().every(o => o.intensity === 0));
});
