import assert from 'node:assert/strict';
import test from 'node:test';
import { Raycaster, Vector3 } from 'three';
import { createBeach, advance } from './beach.mjs';

test('picking finds the frontmost rendered triangle, even on steep walls or grid edges', () => {
  const { sand } = createBeach();
  sand.stampMold(0, 0, 'keep', 0.08);
  sand.digSand(1.8, 1, 0.85, 2, 0.5);
  sand.syncGeometry(true);
  const picks = [
    [[0, 10, 0], [0, 0, 0]],           // vertical, on a vertex
    [[-10, 2, -10], [-10, 0, -10]],    // outer edge
    [[1.8, 9, 1], [1.8, 0, 1]],        // dug hole
    [[0, 2, 7], [0, 1.4, -2]],         // front of keep
    [[-16, 5, 3], [1.2, 0, -2.4]],     // enter from outside
    [[2, 10, 15], [2, 0, 13]],         // miss
    [[0, 10, 0], [0, 15, 0]],          // behind the camera
  ];
  for (let i = 0; i < 16; i++) {
    picks.push([[12 * Math.cos(i), 4, 12 * Math.sin(i)], [Math.cos(i * 3), 1.6, Math.sin(i * 2)]]);
  }
  for (const [from, to] of picks) {
    const origin = new Vector3(...from);
    const caster = new Raycaster(origin, new Vector3(...to).sub(origin).normalize());
    const [expected] = caster.intersectObject(sand.mesh);
    const hit = new Vector3();
    assert.equal(sand.intersectRay(caster.ray, hit), !!expected, String(from));
    if (expected) assert.ok(hit.distanceTo(expected.point) < 1e-5, String(from));
  }
});

test('a vertical pick never falls through a grid line rounded to float32', () => {
  const { sand } = createBeach();
  const { ray } = new Raycaster(new Vector3(0, 7, 0), new Vector3(0, -1, 0));
  const hit = new Vector3();
  for (let i = 0; i < sand.gridSize; i++) {
    const at = sand.indexToWorld(i);
    for (const [x, z] of [[at, 0], [0, at], [at, -at]]) {
      ray.origin.set(x, 7, z);
      assert.ok(sand.intersectRay(ray, hit), `missed ${x}, ${z}`);
      assert.ok(Math.abs(hit.y - sand.getHeightAt(x, z)) < 1e-4);
    }
  }
});

test('oblique rays aimed at shared vertices cannot fall between triangles', () => {
  const { sand } = createBeach();
  const { ray } = new Raycaster(new Vector3(0, 18, 5));
  const hit = new Vector3(), target = new Vector3();
  // These multiples of 1/8 m are exactly representable mesh coordinates.
  for (let z = -7; z <= -3; z += 0.125) {
    for (let x = -7; x <= 7; x += 0.125) {
      target.set(x, sand.getHeightAt(x, z), z);
      ray.direction.subVectors(target, ray.origin).normalize();
      assert.ok(sand.intersectRay(ray, hit), `missed ${x}, ${z}`);
      assert.ok(hit.distanceTo(target) < 1e-6);
    }
  }
});

test('drying reaches every exposed row at 30 Hz without moving the surface', () => {
  const { sand } = createBeach();
  sand.wetness.fill(0.6);
  const height = sand.height.slice();
  for (let f = 1; f <= 60; f++) {
    sand.update(f / 30, 1 / 30, new Vector3(0, 1, 0), 0);
  }
  for (let z = 0; z < 24; z++) {
    const wet = sand.wetness[z * sand.gridSize + 10];
    assert.ok(Math.abs(wet - 0.578) < 0.001, `row ${z} has wetness ${wet}`);
  }
  assert.deepEqual(sand.height, height);
});

test('moisture wicks into adjacent dry grains without moving the bank', () => {
  const { sand } = createBeach();
  const center = sand.worldToIndexFloat(-5) * sand.gridSize + sand.worldToIndexFloat(0);
  sand.wetness.fill(0);
  sand.wetness[center] = 1;
  const height = sand.height.slice();
  const sun = new Vector3(0, 1, 0);
  for (let frame = 1; frame <= 60; frame++) sand.update(frame / 60, 1 / 60, sun, 0);
  for (const offset of [-1, 1, -sand.gridSize, sand.gridSize]) {
    assert.ok(sand.wetness[center + offset] > 0.02);
  }
  assert.ok(sand.wetness[center] < 0.8);
  assert.equal(sand.wetness[center + 9], 0);
  assert.deepEqual(sand.height, height);
});

test('settling a moat before stamping preserves new battlements until the shovel cuts them', () => {
  const { sand } = createBeach();
  sand.digSand(0, 1, 1.2, 1, 0.56);
  sand.relaxSlopes(0, 0, 5, 8);
  sand.stampMold(0, 0, 'tower', 0);
  const crest = sand.getHeightAt(0.7, 0);
  const tower = sand.height.slice();
  for (let frame = 1; frame <= 60; frame++) {
    sand.update(frame / 60, 1 / 60, new Vector3(0, 1, 0), 0);
  }
  assert.ok(sand.height.every((h, i) => h === tower[i]), "the stamped shape should stay intact");
  sand.digSand(0.7, 0, 0.6, 1.2, 0.5);
  assert.ok(sand.getHeightAt(0.7, 0) < crest - 0.5);
});

test('loose sand slides diagonally while conserving the pile at different refresh rates', () => {
  function settle(hz) {
    const { sand } = createBeach();
    sand.height.fill(0);
    sand.wetness.fill(0);
    sand.compaction.fill(0);
    const mid = Math.floor(sand.gridSize / 2);
    // Each axial slope is below the dry angle of repose, but the diagonal is steeper.
    for (let z = -6; z <= 6; z++) {
      for (let x = -6; x <= 6; x++) {
        sand.height[(mid + z) * sand.gridSize + mid + x] = (12 + x + z) * 0.6 * sand.cellSize;
      }
    }
    const corner = (mid - 6) * sand.gridSize + mid - 6;
    const total = sand.height.reduce((a, b) => a + b);
    sand.relaxSlopes(0, 0, 1, 1);
    assert.ok(sand.height[corner] > 0, 'sand from the diagonal neighbor should reach the low corner');
    assert.ok(Math.abs(sand.height.reduce((a, b) => a + b) - total) < 1e-4);
    sand.pourSand(0, 0, 0.32, 1, 0.6);
    for (let frame = 1; frame <= hz / 2; frame++) {
      sand.update(frame / hz, 1 / hz, new Vector3(0, 1, 0), 0);
    }
    return sand.getHeightAt(0, 0);
  }
  assert.ok(Math.abs(settle(30) - settle(120)) < 0.001);
});

test('a collapsing damp bank covers dry tool marks with loose, damp sand', () => {
  const { sand } = createBeach();
  const center = Math.floor(sand.height.length / 2);
  const toe = center - 1;
  sand.height.fill(0.51);
  sand.height[toe] = 0.5;
  sand.wetness.fill(0);
  sand.compaction.fill(0.8);
  sand.height[center] = 0.75;
  sand.wetness[center] = 0.85;
  sand.compaction[center] = 0.1;
  sand.detail[toe] = -0.5;
  sand.relaxSlopes(0, 0, 0.3, 1);
  assert.ok(sand.height[toe] > 0.55);
  assert.ok(sand.wetness[toe] > 0.6);
  assert.ok(sand.compaction[toe] < 0.3);
  assert.ok(Math.abs(sand.detail[toe]) < 0.1);
  assert.equal(sand.wetness[toe - 1], 0);
});

test('digging on opposite sides leaves the castle between the strokes intact', () => {
  const { sand } = createBeach();
  sand.stampMold(0, 0, 'tower', 0);
  const before = sand.height.slice();
  sand.digSand(-6, -2, 1, 1, 0.6);
  sand.digSand(6, 2, 1, 1, 0.6);
  for (let frame = 1; frame <= 60; frame++) {
    sand.update(frame / 60, 1 / 60, new Vector3(0, 1, 0), 0);
  }
  const N = sand.gridSize, mid = Math.floor(N / 2);
  for (let z = mid - 42; z <= mid + 42; z++) {
    for (let x = mid - 42; x <= mid + 42; x++) {
      assert.equal(sand.height[z * N + x], before[z * N + x]);
    }
  }
});

test('a stream undercuts a loose bank and the unsupported sand falls into the channel', () => {
  const beach = createBeach();
  const { sand, water } = beach;
  const n = sand.gridSize, mid = (n - 1) / 2;
  const toe = mid * n + mid;
  sand.compaction.fill(0.1);
  sand.wetness.fill(0.75);
  sand.height.fill(0);
  for (let z = 0; z < n; z++) sand.height.fill(0.36, z * n, z * n + mid);
  sand.height.fill(0.8, (n - 6) * n); // isolate the offshore reservoir
  water.syncBedFromSand(sand.height, n);
  water.resetOcean();
  const mass = () => sand.height.reduce((a, b) => a + b) + 4 * water.sediment.reduce((a, b) => a + b);
  const before = mass();
  const dryEdge = 20 * n + mid - 1;
  const initial = sand.height[dryEdge];
  water.fillBasinToLevel(-1.15, 0, 1.24, 0.62);
  for (let f = 1; f <= 30; f++) advance(beach, f / 60);
  assert.ok(sand.height[toe - 1] < 0.3, 'unsupported crest should slump');
  assert.ok(sand.height[toe] > 0.05, 'the toe should receive the fallen sand');
  assert.equal(sand.height[dryEdge], initial, 'the dry end of the bank should be unchanged');
  assert.ok(Math.abs(mass() - before) < 0.0001);
});

test('the last fifteen strokes stay independent when undo history wraps', () => {
  const { sand, water } = createBeach();
  const history = [];
  for (let i = 0; i < 19; i++) {
    history.push([sand.getHeightAt(0, 0), water.getWaterDepthAt(0, 0)]);
    sand.pushUndo();
    sand.digSand(0, 0, 1, 0.8, 0.04);
    sand.pourWater(0, 0, 0.5, 0.02);
  }
  assert.equal(sand.getUndoDepth(), 15);
  for (const [height, depth] of history.slice(-15).reverse()) {
    assert.ok(sand.undo());
    assert.equal(sand.getHeightAt(0, 0), height);
    assert.equal(water.getWaterDepthAt(0, 0), depth);
  }
  assert.equal(sand.undo(), false);
});

test('after disjoint strokes and flowing water the rendered terrain matches a full rebuild', () => {
  const { sand } = createBeach();
  sand.stampMold(-6.3, -6.2, 'turtle', 0.21);
  sand.digSand(8.7, 4.5, 0.95, 1, 0.8);
  sand.pourWater(-3.2, 1.2, 1.15, 0.6);
  for (let frame = 1; frame <= 20; frame++) {
    sand.stepWater(frame / 60, 1 / 60);
    sand.update(frame / 60, 1 / 60, new Vector3(0, 1, 0), 0);
  }
  const { position, normal } = sand.geometry.attributes;
  const vertices = position.array.slice();
  const normals = normal.array.slice();
  const heights = sand.terrainTexture.image.data.slice();
  const surface = sand.surfaceTexture.image.data.slice();
  sand.syncGeometry(true);
  assert.deepEqual(position.array, vertices);
  assert.deepEqual(normal.array, normals);
  assert.deepEqual(sand.terrainTexture.image.data, heights);
  assert.deepEqual(sand.surfaceTexture.image.data, surface);
});

test('moisture changes between settling ticks are visible in the same frame', () => {
  const { sand, water } = createBeach();
  const sun = new Vector3(0, 1, 0);
  water.fillBasinToLevel(-5, -4, 0.9, 0.96);
  sand.pourWater(7, -7, 0.8, 1 / 120);
  sand.stepWater(1 / 120, 1 / 120);
  sand.update(1 / 120, 1 / 120, sun, 0);
  const bytes = sand.surfaceTexture.image.data;
  for (let i = 0; i < sand.wetness.length; i++) {
    assert.equal(bytes[i * 4], Math.round(255 * sand.wetness[i]));
  }
});

test('each of the seven rake teeth leaves a furrow with a ridge of displaced sand', () => {
  const pitch = 0.21 * 0.82; // actual spacing on the scaled wooden rake
  function stroke(hz, angle) {
    const { sand } = createBeach();
    sand.height.fill(0.4);
    const total = () => sand.height.reduce((a, b) => a + b);
    const before = total();
    const dx = Math.cos(angle), dz = Math.sin(angle);
    for (let i = 1; i <= hz; i++) {
      const t = -0.7 + 1.4 * i / hz;
      sand.rakeSand(t * dx, t * dz, dx, dz, pitch * 3.5, 1.4 / hz);
    }
    const at = tine => sand.getHeightAt(-dz * tine * pitch, dx * tine * pitch);
    for (let i = -3; i <= 3; i++) {
      assert.ok(at(i) < 0.39, `missing groove at tooth ${i}`);
      assert.ok(at(i + 0.5) > 0.402, `missing ridge beside tooth ${i}`);
    }
    assert.ok(Math.abs(total() - before) < 0.0001);
    return sand.height;
  }
  for (const angle of [0, 0.48]) {
    const reference = stroke(60, angle);
    for (const hz of [30, 120]) {
      const result = stroke(hz, angle);
      assert.ok(result.every((h, i) => Math.abs(h - reference[i]) < 1e-5));
    }
  }
});
