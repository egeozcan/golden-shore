import './styles.css';
import { GameEngine } from './engine/GameEngine';
import { PreschoolUI } from './ui/PreschoolUI';

async function boot(): Promise<void> {
  const canvas = document.getElementById('game-canvas') as HTMLCanvasElement | null;
  const uiRoot = document.getElementById('ui-root') as HTMLElement | null;
  if (!canvas || !uiRoot) return;

  let ui: PreschoolUI | null = null;

  const engine = new GameEngine(canvas, {
    onTreasureFound: (found, total, kind) => ui?.onTreasureFound(found, total, kind),
    onUndoDepthChange: (depth) => ui?.setUndoDepth(depth),
    onBlueprintProgress: (done, total, completed) => ui?.onBlueprintProgress(done, total, completed),
    onToolChange: () => ui?.syncSelection(),
    onTimeOfDayChange: (tod) => ui?.syncTimeOfDay(tod),
  });

  await engine.init();
  ui = new PreschoolUI(uiRoot, engine);

  // Expose lightweight debug hook for automated visual verification & testing
  (window as unknown as { __goldenShore?: GameEngine }).__goldenShore = engine;
}

void boot();
