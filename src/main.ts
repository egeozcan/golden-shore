import './styles.css';
import { GameEngine } from './engine/GameEngine';
import { PreschoolUI } from './ui/PreschoolUI';

async function boot(): Promise<void> {
  const canvas = document.getElementById('game-canvas') as HTMLCanvasElement | null;
  const uiRoot = document.getElementById('ui-root') as HTMLElement | null;
  if (!canvas || !uiRoot) return;

  let ui: PreschoolUI | null = null;
  const params = new URLSearchParams(location.search);
  const benchmark = params.get('benchmark') === '1';
  const stats = !benchmark && params.get('stats') === '1'
    ? document.createElement('div')
    : null;
  if (stats) {
    stats.className = 'frame-stats';
    stats.setAttribute('aria-hidden', 'true');
    document.body.append(stats);
  }

  const engine = new GameEngine(canvas, {
    onTreasureFound: (found, total, kind) => ui?.onTreasureFound(found, total, kind),
    onUndoDepthChange: (depth) => ui?.setUndoDepth(depth),
    onBlueprintProgress: (done, total, completed) => ui?.onBlueprintProgress(done, total, completed),
    onToolChange: () => ui?.syncSelection(),
    onTimeOfDayChange: (tod) => ui?.syncTimeOfDay(tod),
    onFrameRate: fps => {
      if (stats) stats.textContent = `${fps.toFixed(1)} fps · ${canvas.width} × ${canvas.height}`;
    },
  });

  await engine.init();
  ui = new PreschoolUI(uiRoot, engine);

  // Expose lightweight debug hook for automated visual verification & testing
  (window as unknown as { __goldenShore?: GameEngine }).__goldenShore = engine;
  if (benchmark) {
    const { runBenchmark } = await import('./benchmark');
    void runBenchmark(engine, canvas);
  }
}

void boot();
