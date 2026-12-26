import assert from 'node:assert/strict';
import test from 'node:test';
import { WaterSimulation } from '../src/engine/WaterSimulation.ts';
import { createBeach } from './beach.mjs';

function runWater(beach, seconds, dt = 1 / 60) {
  const { water, sand } = beach;
  for (let frame = 1; frame <= Math.round(seconds / dt); frame++) {
    beach.elapsed = (beach.elapsed ?? 0) + dt;
    water.step(beach.elapsed, dt, sand.height, sand.wetness, sand.compaction, sand.gridSize, true);
  }
}

test('the wave crosses the shoreline, wets exposed sand and runs back out', () => {
  const beach = createBeach();
  const { water, sand } = beach;
  const z = 3.2;
  const i = Math.round(sand.worldToIndexFloat(z)) * sand.gridSize + Math.round(sand.worldToIndexFloat(0));
  const before = sand.wetness[i];
  assert.equal(water.getWaterDepthAt(0, z), 0);
  water.triggerBigWave();
  runWater(beach, 5);
  assert.ok(water.getWaterDepthAt(0, z) > 0.035, 'surge should advance into the play area');
  assert.ok(sand.wetness[i] > before + 0.1);
  runWater(beach, 8);
  assert.ok(water.getWaterDepthAt(0, z) < 0.01, 'backwash should expose the wet sand again');
  assert.ok(!water.isBigWaveActive());
});

// A horizontal, non-infiltrating bed with a wall isolating the offshore reservoir.
function closedBasin() {
  const water = new WaterSimulation();
  const gridSize = 2 * water.gridSize - 1;
  const height = new Float32Array(gridSize ** 2);
  height.fill(2, (gridSize - 5) * gridSize);
  const wetness = new Float32Array(height.length).fill(1);
  const compaction = new Float32Array(height.length);
  water.syncBedFromSand(height, gridSize);
  return { water, sand: { gridSize, height, wetness, compaction } };
}

const sum = a => a.reduce((total, value) => total + value, 0);

test('a released pool reaches the same bank at 30, 60 and 120 Hz', () => {
  function surge(hz) {
    const beach = closedBasin();
    const { water } = beach;
    water.fillBasinToLevel(0, 0, 1.15, 0.42);
    const volume = sum(water.depth);
    let arrival = Infinity, peak = 0;
    for (let frame = 1; frame <= hz; frame++) {
      runWater(beach, 1 / hz, 1 / hz);
      const depth = water.getWaterDepthAt(1.7, 0);
      if (depth > 0.01) arrival = Math.min(arrival, frame / hz);
      peak = Math.max(peak, depth);
    }
    assert.ok(Math.abs(sum(water.depth) - volume) < volume * 1e-5);
    return { arrival, peak, load: sum(water.sediment) };
  }
  const reference = surge(60);
  assert.ok(reference.peak > 0.1 && reference.load > 0);
  for (const hz of [30, 120]) {
    const wave = surge(hz);
    assert.ok(Math.abs(wave.arrival - reference.arrival) <= 0.05);
    assert.ok(Math.abs(wave.peak - reference.peak) < 0.01);
    assert.ok(Math.abs(wave.load / reference.load - 1) < 0.05);
  }
});

test('a spreading pool conserves water and carries eroded sand before dropping it downstream', () => {
  const beach = closedBasin();
  const { water, sand } = beach;
  water.fillBasinToLevel(0, 0, 1.15, 0.48);
  const waterBefore = sum(water.depth);
  const sandBefore = sum(sand.height);
  runWater(beach, 0.6);
  assert.ok(sum(water.sediment) > 0, 'rushing water should entrain loose sand');
  runWater(beach, 3);
  assert.ok(water.depth.every(d => d >= 0 && Number.isFinite(d)));
  assert.ok(Math.abs(sum(water.depth) - waterBefore) < waterBefore * 1e-5);
  // One water cell covers four sand cells. Suspended load is a height per water cell.
  const balance = sum(sand.height) - sandBefore + 4 * sum(water.sediment);
  assert.ok(Math.abs(balance) < 0.0001, `sand balance ${balance}`);
  const z = Math.floor(sand.gridSize / 2);
  const start = z * sand.gridSize + Math.ceil(water.worldToIndexFloat(1.3) * 2);
  assert.ok(sand.height.subarray(start, (z + 1) * sand.gridSize).some(h => h > 0.00001),
    'some of the displaced sand should settle beyond the original pool');
});

test('a surface impact sends out a ripple without adding water or splashing dry land', () => {
  const beach = closedBasin();
  const { water } = beach;
  water.depth.fill(0.18, 0, water.gridSize * (water.gridSize - 4));
  const before = sum(water.depth);
  water.disturbSurface(0, 0, 0.3, 0.5);
  assert.equal(sum(water.depth), before);
  runWater(beach, 0.12);
  assert.ok(water.getWaterDepthAt(0.3, 0) > 0.181);
  assert.ok(Math.abs(water.getWaterDepthAt(0.3, 0) - water.getWaterDepthAt(-0.3, 0)) < 1e-5);
  assert.ok(Math.abs(sum(water.depth) - before) < before * 1e-6);
  water.resetOcean();
  water.disturbSurface(0, 0, 0.3, 0.5);
  assert.equal(sum(water.foam), 0);
});

test('undo restores the suspended sand and cancels a wave in progress', () => {
  const { sand, water } = createBeach();
  water.sediment[214] = 0.002;
  const before = water.sediment.slice();
  sand.pushUndo();
  water.triggerBigWave();
  water.sediment.fill(0);
  assert.ok(sand.undo());
  assert.equal(water.sediment[214], before[214]);
  assert.ok(!water.isBigWaveActive());
});

test('calm water renders a level edge and a suspended plume that clears as grains settle', () => {
  const beach = closedBasin();
  const { water, sand } = beach;
  water.fillBasinToLevel(0, 0, 1, 0.2);
  const mid = Math.floor(water.depth.length / 2);
  water.sediment[mid] = 0.005;
  water.uploadTextures();
  const texels = water.foamTexture.image.data;
  assert.ok(texels[mid * 4 + 1] > 0, 'turbidity should be visible in still water');
  const bank = mid + Math.floor(1 / water.cellSize) + 1;
  assert.ok(Math.abs(water.surfaceH[bank] - 0.2) < 0.0001);
  runWater(beach, 1.5);
  water.uploadTextures();
  assert.ok(sand.height[Math.floor(sand.height.length / 2)] > 0);
  assert.equal(texels[mid * 4 + 1], 0);
});

test('a thin film soaks into the upper beach, more slowly on saturated sand', () => {
  const beach = closedBasin();
  const { water, sand } = beach;
  sand.height.fill(0.65);
  sand.wetness.fill(0, 0, Math.floor(sand.height.length / 2));
  water.syncBedFromSand(sand.height, sand.gridSize);
  for (const z of [-2, 2]) water.addWater(0, z, 0.3, 0.04, 1 / 60);
  runWater(beach, 0.15);
  assert.equal(water.getWaterDepthAt(0, -2), 0);
  assert.ok(water.getWaterDepthAt(0, 2) > 0.0004);
  runWater(beach, 1.6);
  assert.equal(sum(water.depth), 0);
});

test('water wets both banks symmetrically at the finer sand spacing', () => {
  const beach = closedBasin();
  const { water, sand } = beach;
  sand.wetness.fill(0);
  water.fillBasinToLevel(0, 0, 1, 0.1);
  runWater(beach, 0.15);
  const mid = Math.floor(sand.height.length / 2);
  assert.ok(sand.wetness[mid] > 0.25);
  for (let dx = 1; dx < 36; dx++) {
    assert.ok(Math.abs(sand.wetness[mid + dx] - sand.wetness[mid - dx]) < 0.01,
      `mismatched moisture ${dx} samples from the center`);
  }
});

test('surf follows the connected wave front and ignores isolated pools inland', () => {
  const beach = closedBasin();
  const { water, sand } = beach;
  const coast = Math.round(water.worldToIndexFloat(7)) * 2;
  sand.height.fill(0.9, 0, coast * sand.gridSize);
  sand.height.fill(-0.2, coast * sand.gridSize);
  water.syncBedFromSand(sand.height, sand.gridSize);
  water.resetOcean();
  water.fillBasinToLevel(0, 0, 3, 1.1);
  runWater(beach, 0.1);
  assert.ok(Math.abs(water.currentSwashZ - 7) <= water.cellSize);
  assert.ok(Math.abs(water.currentSwashWaterY - water.seaLevel) < 0.01);
  assert.ok(water.swashIntensity < 0.01, 'the offshore swell has yet to reach the wall');
});
