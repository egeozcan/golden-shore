import type { GameEngine } from './engine/GameEngine';
import './benchmark.css';

const stages = [
  ['Idle', 2000],
  ['Digging', 3000],
  ['Watering', 3000],
  ['Turtle', 1400],
  ['Wave', 5600],
  ['Twilight', 3000],
] as const;

const frame = () => new Promise<number>(resolve => requestAnimationFrame(resolve));

/** Opt-in, local-only test. Exercise the normal pointer, physics and drawing paths. */
export async function runBenchmark(game: GameEngine, canvas: HTMLCanvasElement): Promise<void> {
  const panel = document.createElement('section');
  panel.className = 'benchmark';
  panel.setAttribute('aria-live', 'polite');
  panel.textContent = 'Tap Play to start the 19-second test';
  document.body.append(panel);
  while (!game.started) await frame();

  // Keep the test repeatable. Nothing is saved and both exits reload the beach.
  const app = document.getElementById('app')!;
  app.inert = true;
  game.setCameraPreset('play', true);
  let interrupted = false;
  const interrupt = () => { interrupted = true; };
  document.addEventListener('visibilitychange', interrupt);

  function touch(type: string, x: number, z: number) {
    const point = game.worldToScreen(x, z);
    canvas.dispatchEvent(new PointerEvent(type, {
      bubbles: true, pointerId: 1, pointerType: 'touch',
      clientX: point.x, clientY: point.y, buttons: type === 'pointerup' ? 0 : 1,
    }));
  }

  panel.textContent = 'Warming up…';
  const warmup = await frame();
  while (await frame() - warmup < 1000 && !interrupted) { /* allow the splash to fade */ }

  const rows: string[] = [];
  for (const [name, duration] of stages) {
    if (interrupted) break;
    panel.textContent = `Testing ${rows.length + 1} / ${stages.length} · ${name}`;
    const intervals: number[] = [];
    let width = canvas.width, height = canvas.height;
    const start = await frame();
    let last = start;

    const drag = name === 'Digging' || name === 'Watering';
    if (drag) {
      game.setTool(name === 'Digging' ? 'dig' : 'water');
      touch('pointerdown', -1.6, 2.4);
    } else if (name === 'Turtle') {
      game.setMold('turtle');
      touch('pointerdown', 3.4, -3.8);
      touch('pointerup', 3.4, -3.8);
    } else if (name === 'Wave') {
      game.triggerBigWave();
    } else if (name === 'Twilight') {
      game.setTimeOfDay('twilight', true);
    }

    // Follow the same path in world space at any display refresh rate.
    while (last - start < duration && !interrupted) {
      if (drag) {
        const t = (last - start) / 1000;
        touch('pointermove', -1.6 + Math.sin(t * 3), 2.4 + Math.sin(t * 1.8) * 1.8);
      }
      const now = await frame();
      intervals.push(now - last);
      last = now;
      if (canvas.width * canvas.height < width * height) {
        width = canvas.width;
        height = canvas.height;
      }
    }
    if (drag) touch('pointerup', -1.6, 2.4);
    if (interrupted) break;
    const fps = 1000 * intervals.length / (last - start);
    intervals.sort((a, b) => a - b);
    const p95 = intervals[Math.ceil(intervals.length * 0.95) - 1];
    rows.push(`<tr><th scope="row">${name}</th><td>${fps.toFixed(1)}</td>
      <td>${p95.toFixed(1)} ms</td><td>${width} × ${height}</td></tr>`);
  }

  document.removeEventListener('visibilitychange', interrupt);
  panel.classList.add('finished');
  panel.innerHTML = interrupted
    ? '<p>Test interrupted. Keep the game visible for the full run.</p>'
    : `<table>
        <caption>Beach performance</caption>
        <thead><tr><th>Activity</th><th>FPS</th><th>p95</th><th>Min. pixels</th></tr></thead>
        <tbody>${rows.join('')}</tbody>
      </table>
      <p>95% of frames took the time shown or less.</p>`;
  const again = document.createElement('a');
  again.href = location.href;
  again.textContent = 'Run again';
  const play = document.createElement('a');
  play.href = location.pathname;
  play.textContent = 'Play normally';
  panel.append(again, play);
}
