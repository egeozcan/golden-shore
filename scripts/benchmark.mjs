import { Ray, Vector3 } from 'three';
import { createBeach, advance } from './beach.mjs';

const beach = createBeach();
const { sand, water } = beach;
console.log(`Sand ${sand.gridSize}², water ${water.gridSize}². CPU milliseconds per frame, excluding WebGL.`);
const dt = 1 / 60;
let elapsed = 0;
function measure(name, frames, run) {
  const timings = [];
  for (let i = 0; i < frames; i++) {
    const start = performance.now();
    run(i);
    timings.push(performance.now() - start);
  }
  timings.sort((a, b) => a - b);
  const median = (timings[Math.floor((frames - 1) / 2)] + timings[Math.floor(frames / 2)]) / 2;
  const p95 = timings[Math.ceil(0.95 * frames) - 1];
  console.log(`${name.padEnd(18)} median ${median.toFixed(3)}   p95 ${p95.toFixed(3)}`);
}

// Fill a curved moat, then exercise the same sand and fluid updates used by the game.
for (let i = -11; i <= 11; i++) {
  const a = i * 0.1;
  sand.digSand(4.35 * Math.sin(a), 3.85 * Math.cos(a) - 1, 1.18, 0.92, 0.56);
}
sand.relaxSlopes(0, 1.2, 6.8, 8);
sand.stampMold(0, -1.65, 'keep', 0.08);
water.fillBasinToLevel(0, 0, 4.8, 0.28);
const tick = () => advance(beach, elapsed += dt, dt);
for (let i = 0; i < 150; i++) tick();
measure('Moat and surf', 240, tick);
measure('Digging a canal', 240, i => {
  sand.digSand(0.6, 2.5 + i / 65, 1.08, 1.62, dt);
  tick();
});
measure('Watering', 240, i => {
  sand.pourWater(3.8, -1.5 + i / 70, 1.42, dt);
  tick();
});
water.triggerBigWave();
measure('Breaking wave', 360, tick);

const ray = new Ray(new Vector3(3, 10, 12));
const hit = new Vector3();
function pick(i) {
  ray.direction.set(Math.sin(i * 0.07) * 6 - 3, -9, -12 + Math.cos(i * 0.12) * 4).normalize();
  if (!sand.intersectRay(ray, hit)) throw new Error('Expected to hit the beach');
}
for (let i = 0; i < 40; i++) pick(i);
measure('Pointer hit', 200, pick);
