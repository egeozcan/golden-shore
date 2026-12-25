import type { BlueprintId, CameraPreset, MoldId, PropId, TimeOfDay, ToolId, TreasureKind } from '../types';
import type { GameEngine } from '../engine/GameEngine';

interface ToolButtonDef {
  id: ToolId;
  ariaLabel: string;
  accent: string;
  svg: string;
}

const TOOL_BUTTONS: ToolButtonDef[] = [
  {
    id: 'mold',
    ariaLabel: 'Castle Buckets',
    accent: '#ef4444',
    svg: `<svg viewBox="0 0 64 64"><path d="M16 20 L21 52 Q32 56 43 52 L48 20 Z" fill="#ef4444" stroke="#991b1b" stroke-width="2.5"/><ellipse cx="32" cy="20" rx="17" ry="5.5" fill="#fca5a5" stroke="#991b1b" stroke-width="2.5"/><path d="M17 22 Q32 4 47 22" fill="none" stroke="#fff7ed" stroke-width="3.5" stroke-linecap="round"/><path d="M24 38 V30 H28 V33 H31 V30 H35 V33 H38 V30 H40 V38 Z" fill="#fde68a"/></svg>`,
  },
  {
    id: 'pour',
    ariaLabel: 'Pour Sand',
    accent: '#f59e0b',
    svg: `<svg viewBox="0 0 64 64"><path d="M10 52 Q24 28 32 28 Q40 28 54 52 Z" fill="#f3c677" stroke="#b45309" stroke-width="2.5"/><circle cx="32" cy="14" r="3" fill="#fde68a"/><circle cx="27" cy="20" r="2.6" fill="#f59e0b"/><circle cx="36" cy="21" r="2.8" fill="#fbbf24"/><circle cx="31" cy="25" r="2.4" fill="#fde68a"/><path d="M22 46 Q32 39 42 46" fill="none" stroke="#d97706" stroke-width="2.5" stroke-linecap="round"/></svg>`,
  },
  {
    id: 'dig',
    ariaLabel: 'Dig Shovel',
    accent: '#f97316',
    svg: `<svg viewBox="0 0 64 64"><line x1="44" y1="14" x2="26" y2="36" stroke="#b45309" stroke-width="5.5" stroke-linecap="round"/><path d="M40 10 L50 18 L54 13 Q48 6 44 6 Z" fill="#ef4444" stroke="#991b1b" stroke-width="2"/><path d="M28 34 L16 46 Q12 52 18 54 L31 44 Z" fill="#ef4444" stroke="#991b1b" stroke-width="2.5"/><path d="M38 50 Q46 46 54 52" fill="none" stroke="#d97706" stroke-width="3" stroke-linecap="round"/></svg>`,
  },
  {
    id: 'water',
    ariaLabel: 'Watering Can',
    accent: '#06b6d4',
    svg: `<svg viewBox="0 0 64 64"><rect x="24" y="24" width="24" height="24" rx="5" fill="#06b6d4" stroke="#0e7490" stroke-width="2.5"/><path d="M48 28 Q57 34 48 44" fill="none" stroke="#fbbf24" stroke-width="4" stroke-linecap="round"/><path d="M24 38 L12 24 L17 20 L25 30 Z" fill="#22d3ee" stroke="#0e7490" stroke-width="2"/><ellipse cx="13" cy="21" rx="5" ry="3" transform="rotate(-40 13 21)" fill="#fbbf24" stroke="#b45309" stroke-width="1.8"/><circle cx="9" cy="34" r="2.6" fill="#38bdf8"/><circle cx="14" cy="40" r="2.4" fill="#7dd3fc"/><circle cx="8" cy="45" r="2.8" fill="#0ea5e9"/></svg>`,
  },
  {
    id: 'rake',
    ariaLabel: 'Sand Rake',
    accent: '#d97706',
    svg: `<svg viewBox="0 0 64 64"><line x1="32" y1="10" x2="32" y2="34" stroke="#b45309" stroke-width="5.5" stroke-linecap="round"/><rect x="12" y="32" width="40" height="7" rx="3.5" fill="#d97706" stroke="#78350f" stroke-width="2.2"/><path d="M16 39 V52 M24 39 V52 M32 39 V52 M40 39 V52 M48 39 V52" stroke="#92400e" stroke-width="4" stroke-linecap="round"/></svg>`,
  },
  {
    id: 'smooth',
    ariaLabel: 'Smooth Sand',
    accent: '#ec4899',
    svg: `<svg viewBox="0 0 64 64"><path d="M14 44 Q24 38 32 42 T52 42" fill="none" stroke="#f59e0b" stroke-width="5" stroke-linecap="round"/><path d="M22 33 V19 A3 3 0 0 1 28 19 V28 M28 28 V16 A3 3 0 0 1 34 16 V28 M34 28 V18 A3 3 0 0 1 40 18 V29 M40 29 V23 A3 3 0 0 1 46 23 V35 Q46 42 36 42 H26 Q19 42 19 35 V28 A3 3 0 0 1 22 25" fill="#fed7aa" stroke="#c2410c" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  },
  {
    id: 'prop',
    ariaLabel: 'Shells and Treasures',
    accent: '#8b5cf6',
    svg: `<svg viewBox="0 0 64 64"><path d="M32 10 L37 24 L52 24 L40 33 L45 48 L32 39 L19 48 L24 33 L12 24 L27 24 Z" fill="#fb7185" stroke="#be123c" stroke-width="2.5" stroke-linejoin="round"/><circle cx="32" cy="29" r="4" fill="#ffe4e6"/></svg>`,
  },
];

const MOLD_ITEMS: { id: MoldId; label: string; svg: string }[] = [
  {
    id: 'tower',
    label: 'Tower',
    svg: `<svg viewBox="0 0 56 56"><path d="M16 46 V20 H21 V25 H25 V20 H31 V25 H35 V20 H40 V46 Z" fill="#ecc484" stroke="#9a6428" stroke-width="2.4"/><path d="M24 46 V35 A4 4 0 0 1 32 35 V46 Z" fill="#7c4b1e"/></svg>`,
  },
  {
    id: 'keep',
    label: 'Fortress',
    svg: `<svg viewBox="0 0 56 56"><path d="M8 46 V20 H14 V24 H18 V20 H22 V26 H34 V20 H38 V24 H42 V20 H48 V46 Z" fill="#e6b772" stroke="#925d24" stroke-width="2.4"/><rect x="22" y="14" width="12" height="12" fill="#f2cf94" stroke="#925d24" stroke-width="2"/><path d="M23 46 V35 A5 5 0 0 1 33 35 V46 Z" fill="#71431a"/></svg>`,
  },
  {
    id: 'wall',
    label: 'Wall',
    svg: `<svg viewBox="0 0 56 56"><path d="M6 44 V24 H13 V29 H19 V24 H25 V29 H31 V24 H37 V29 H43 V24 H50 V44 Z" fill="#ebbf7d" stroke="#925d24" stroke-width="2.4"/></svg>`,
  },
  {
    id: 'pyramid',
    label: 'Pyramid',
    svg: `<svg viewBox="0 0 56 56"><rect x="8" y="38" width="40" height="8" rx="1.5" fill="#e5b36a" stroke="#8f5b22" stroke-width="2"/><rect x="14" y="30" width="28" height="8" rx="1.5" fill="#ecc07b" stroke="#8f5b22" stroke-width="2"/><rect x="20" y="22" width="16" height="8" rx="1.5" fill="#f3cd8e" stroke="#8f5b22" stroke-width="2"/><rect x="24" y="14" width="8" height="8" rx="1.5" fill="#f9dba3" stroke="#8f5b22" stroke-width="2"/></svg>`,
  },
  {
    id: 'turtle',
    label: 'Sea Turtle',
    svg: `<svg viewBox="0 0 56 56"><ellipse cx="28" cy="30" rx="14" ry="16" fill="#84cc16" stroke="#3f6212" stroke-width="2.4"/><circle cx="28" cy="11" r="5.5" fill="#a3e635" stroke="#3f6212" stroke-width="2"/><ellipse cx="12" cy="23" rx="6" ry="3.5" transform="rotate(-25 12 23)" fill="#a3e635" stroke="#3f6212" stroke-width="2"/><ellipse cx="44" cy="23" rx="6" ry="3.5" transform="rotate(25 44 23)" fill="#a3e635" stroke="#3f6212" stroke-width="2"/><ellipse cx="14" cy="41" rx="5" ry="3" transform="rotate(25 14 41)" fill="#a3e635" stroke="#3f6212" stroke-width="2"/><ellipse cx="42" cy="41" rx="5" ry="3" transform="rotate(-25 42 41)" fill="#a3e635" stroke="#3f6212" stroke-width="2"/><circle cx="26" cy="9.5" r="1.3" fill="#111"/><circle cx="30" cy="9.5" r="1.3" fill="#111"/></svg>`,
  },
];

const PROP_ITEMS: { id: PropId; label: string; svg: string }[] = [
  {
    id: 'flag_red',
    label: 'Red Flag',
    svg: `<svg viewBox="0 0 56 56"><line x1="18" y1="10" x2="18" y2="48" stroke="#92400e" stroke-width="3.5" stroke-linecap="round"/><path d="M20 12 L46 20 L20 28 Z" fill="#ef4444" stroke="#991b1b" stroke-width="2"/></svg>`,
  },
  {
    id: 'flag_blue',
    label: 'Blue Flag',
    svg: `<svg viewBox="0 0 56 56"><line x1="18" y1="10" x2="18" y2="48" stroke="#92400e" stroke-width="3.5" stroke-linecap="round"/><path d="M20 12 L46 20 L20 28 Z" fill="#3b82f6" stroke="#1d4ed8" stroke-width="2"/></svg>`,
  },
  {
    id: 'flag_gold',
    label: 'Gold Flag',
    svg: `<svg viewBox="0 0 56 56"><line x1="18" y1="10" x2="18" y2="48" stroke="#92400e" stroke-width="3.5" stroke-linecap="round"/><path d="M20 12 L46 20 L20 28 Z" fill="#f59e0b" stroke="#b45309" stroke-width="2"/></svg>`,
  },
  {
    id: 'conch',
    label: 'Conch Shell',
    svg: `<svg viewBox="0 0 56 56"><path d="M12 36 Q16 14 34 14 Q46 16 44 29 Q42 42 26 42 Q16 42 12 36 Z" fill="#fed7aa" stroke="#c2410c" stroke-width="2.4"/><path d="M24 28 Q32 22 36 28 Q34 35 26 33" fill="none" stroke="#ea580c" stroke-width="2.2" stroke-linecap="round"/></svg>`,
  },
  {
    id: 'scallop',
    label: 'Scallop',
    svg: `<svg viewBox="0 0 56 56"><path d="M10 34 Q10 14 28 14 Q46 14 46 34 L34 44 H22 Z" fill="#fce7f3" stroke="#be185d" stroke-width="2.4"/><path d="M28 44 V16 M28 44 L17 20 M28 44 L39 20" stroke="#f472b6" stroke-width="2"/></svg>`,
  },
  {
    id: 'starfish',
    label: 'Starfish',
    svg: `<svg viewBox="0 0 56 56"><path d="M28 8 L33 21 L47 21 L36 30 L40 44 L28 36 L16 44 L20 30 L9 21 L23 21 Z" fill="#fb923c" stroke="#c2410c" stroke-width="2.4" stroke-linejoin="round"/></svg>`,
  },
  {
    id: 'seaglass',
    label: 'Sea Glass',
    svg: `<svg viewBox="0 0 56 56"><ellipse cx="22" cy="34" rx="10" ry="8" fill="#2dd4bf" stroke="#0f766e" stroke-width="2.2"/><ellipse cx="36" cy="28" rx="9" ry="7" fill="#38bdf8" stroke="#0369a1" stroke-width="2.2"/><ellipse cx="29" cy="20" rx="7" ry="6" fill="#6ee7b7" stroke="#047857" stroke-width="2"/></svg>`,
  },
  {
    id: 'bridge',
    label: 'Bridge',
    svg: `<svg viewBox="0 0 56 56"><path d="M6 38 Q28 18 50 38" fill="none" stroke="#92400e" stroke-width="6" stroke-linecap="round"/><path d="M8 30 Q28 12 48 30" fill="none" stroke="#d97706" stroke-width="3" stroke-linecap="round"/><line x1="16" y1="24" x2="16" y2="34" stroke="#78350f" stroke-width="3"/><line x1="40" y1="24" x2="40" y2="34" stroke="#78350f" stroke-width="3"/></svg>`,
  },
  {
    id: 'boat',
    label: 'Sailboat',
    svg: `<svg viewBox="0 0 56 56"><path d="M10 38 H46 L40 46 H16 Z" fill="#ef4444" stroke="#991b1b" stroke-width="2.2"/><line x1="27" y1="12" x2="27" y2="38" stroke="#92400e" stroke-width="3"/><path d="M29 14 L44 34 H29 Z" fill="#fffbeb" stroke="#d97706" stroke-width="2"/></svg>`,
  },
  {
    id: 'lantern',
    label: 'Lantern',
    svg: `<svg viewBox="0 0 56 56"><path d="M18 18 L28 10 L38 18 Z" fill="#78350f"/><rect x="19" y="18" width="18" height="24" rx="4" fill="#fef08a" stroke="#78350f" stroke-width="2.4"/><circle cx="28" cy="30" r="5" fill="#f59e0b"/><rect x="16" y="42" width="24" height="5" rx="2" fill="#78350f"/></svg>`,
  },
];

/**
 * Word-free, oversized tactile touch UI designed specifically for preschoolers (ages 3-5).
 * Features bouncy beach-toy tool buttons, expandable mold/prop trays, time-of-day sky cycle,
 * wave button, camera presets, treasure discovery pips, and postcard photo capture!
 */
export class PreschoolUI {
  private readonly root: HTMLElement;
  private readonly engine: GameEngine;

  private splashEl!: HTMLElement;
  private hudEl!: HTMLElement;
  private subTrayEl!: HTMLElement;
  private undoBtn!: HTMLButtonElement;
  private todBtn!: HTMLButtonElement;
  private camBtn!: HTMLButtonElement;
  private bpBtn!: HTMLButtonElement;
  private muteBtn!: HTMLButtonElement;
  private resetBtn!: HTMLButtonElement;
  private treasureBarEl!: HTMLElement;
  private toastEl!: HTMLElement;
  private postcardModalEl!: HTMLElement;
  private postcardImgEl!: HTMLImageElement;
  private postcardDownloadEl!: HTMLAnchorElement;

  private resetConfirmTimer: number | null = null;
  private toastTimer: number | null = null;

  constructor(root: HTMLElement, engine: GameEngine) {
    this.root = root;
    this.engine = engine;
    this.buildDOM();
    this.refreshSelectionUI();
  }

  private buildDOM(): void {
    this.root.innerHTML = '';

    // 1. Welcoming full-bleed live-beach Splash Screen (zero wall of text!)
    this.splashEl = document.createElement('div');
    this.splashEl.className = 'splash-overlay';
    this.splashEl.innerHTML = `
      <div class="splash-card">
        <div class="splash-emblem" aria-hidden="true">
          <svg viewBox="0 0 120 84" width="120" height="84">
            <circle cx="92" cy="24" r="15" fill="#fde047"/>
            <path d="M8 70 Q34 62 60 68 T112 66 V80 H8 Z" fill="#f3c677"/>
            <path d="M30 70 V34 H39 V41 H46 V34 H56 V41 H64 V34 H74 V41 H81 V34 H90 V70 Z" fill="#e9b970" stroke="#9a6428" stroke-width="3"/>
            <path d="M51 70 V52 A9 9 0 0 1 69 52 V70 Z" fill="#7c4b1e"/>
            <line x1="60" y1="34" x2="60" y2="12" stroke="#92400e" stroke-width="3.5" stroke-linecap="round"/>
            <path d="M62 13 L82 20 L62 27 Z" fill="#ef4444"/>
          </svg>
        </div>
        <h1 class="splash-title">Golden Shore</h1>
        <button class="play-btn" type="button" aria-label="Play">
          <svg viewBox="0 0 64 64" width="44" height="44"><polygon points="20,12 52,32 20,52" fill="#ffffff" stroke="#ffffff" stroke-width="4" stroke-linejoin="round"/></svg>
        </button>
      </div>
    `;
    const playBtn = this.splashEl.querySelector('.play-btn') as HTMLButtonElement;
    playBtn.addEventListener('click', () => {
      this.splashEl.classList.add('hidden');
      this.hudEl.classList.remove('hidden');
      this.engine.startGame();
    });
    this.root.appendChild(this.splashEl);

    // 2. Main Touch HUD
    this.hudEl = document.createElement('div');
    this.hudEl.className = 'hud hidden';

    // Top-Left Quick Action Cluster (Undo, Wave, Blueprint, Fresh Beach)
    const topLeft = document.createElement('div');
    topLeft.className = 'hud-cluster top-left';

    this.undoBtn = this.makeActionBtn(
      'Undo',
      `<svg viewBox="0 0 48 48"><path d="M18 14 L8 24 L18 34 M10 24 H29 A11 11 0 0 1 29 44 H22" fill="none" stroke="currentColor" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
      () => this.engine.undo()
    );
    this.undoBtn.disabled = true;

    const waveBtn = this.makeActionBtn(
      'Make a Wave',
      `<svg viewBox="0 0 48 48"><path d="M5 30 Q12 16 20 24 Q27 31 35 20 Q40 14 44 24" fill="none" stroke="#0284c7" stroke-width="4.8" stroke-linecap="round"/><path d="M5 38 Q14 28 24 34 T44 34" fill="none" stroke="#38bdf8" stroke-width="4.2" stroke-linecap="round"/></svg>`,
      () => {
        this.engine.triggerBigWave();
        this.pulseButton(waveBtn);
      }
    );

    this.bpBtn = this.makeActionBtn(
      'Castle Blueprint Guide',
      `<svg viewBox="0 0 48 48"><rect x="8" y="8" width="32" height="32" rx="7" fill="none" stroke="#2563eb" stroke-width="3.5" stroke-dasharray="5 3"/><path d="M15 33 V20 H19 V23 H22 V20 H26 V23 H29 V20 H33 V33 Z" fill="#f59e0b" stroke="#92400e" stroke-width="2"/></svg>`,
      () => {
        const bp = this.engine.cycleBlueprint();
        this.updateBlueprintBtn(bp);
      }
    );

    this.resetBtn = this.makeActionBtn(
      'Fresh Beach',
      `<svg viewBox="0 0 48 48"><path d="M36 16 A13 13 0 1 0 38 28" fill="none" stroke="#059669" stroke-width="4.5" stroke-linecap="round"/><polyline points="29,16 37,16 37,8" fill="none" stroke="#059669" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
      () => this.handleResetTap()
    );

    topLeft.append(this.undoBtn, waveBtn, this.bpBtn, this.resetBtn);
    this.hudEl.appendChild(topLeft);

    // Top-Center Treasure Discovery Pips
    this.treasureBarEl = document.createElement('div');
    this.treasureBarEl.className = 'treasure-bar';
    this.treasureBarEl.setAttribute('aria-label', 'Buried Treasures Found');
    this.renderTreasurePips(0, 6);
    this.hudEl.appendChild(this.treasureBarEl);

    // Top-Right World Controls (Sky Time-of-Day, Camera Angle, Sound, Snapshot Camera)
    const topRight = document.createElement('div');
    topRight.className = 'hud-cluster top-right';

    this.todBtn = this.makeActionBtn('Time of Day', '', () => {
      const tod = this.engine.cycleTimeOfDay();
      this.updateTimeOfDayIcon(tod);
    });
    this.updateTimeOfDayIcon('noon');

    this.camBtn = this.makeActionBtn('Camera Angle', '', () => {
      const preset = this.engine.cycleCameraPreset();
      this.updateCameraIcon(preset);
    });
    this.updateCameraIcon('play');

    const photoBtn = this.makeActionBtn(
      'Take Photo',
      `<svg viewBox="0 0 48 48"><rect x="7" y="14" width="34" height="24" rx="6" fill="#475569" stroke="#1e293b" stroke-width="2.5"/><path d="M16 14 L19 9 H29 L32 14 Z" fill="#475569"/><circle cx="24" cy="26" r="7" fill="#38bdf8" stroke="#f8fafc" stroke-width="3"/><circle cx="35" cy="20" r="2.2" fill="#facc15"/></svg>`,
      () => this.openPostcard()
    );

    this.muteBtn = this.makeActionBtn('Toggle Sound', '', () => {
      const muted = this.engine.toggleMute();
      this.updateMuteIcon(muted);
    });
    this.updateMuteIcon(false);

    topRight.append(this.todBtn, this.camBtn, photoBtn, this.muteBtn);
    this.hudEl.appendChild(topRight);

    // Bottom Dock Wrapper (Sub-Tray + Main Tool Rail)
    const bottomWrap = document.createElement('div');
    bottomWrap.className = 'bottom-dock-wrap';

    this.subTrayEl = document.createElement('div');
    this.subTrayEl.className = 'sub-tray';
    bottomWrap.appendChild(this.subTrayEl);

    const dock = document.createElement('div');
    dock.className = 'tool-dock';
    for (const def of TOOL_BUTTONS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tool-btn';
      btn.dataset.tool = def.id;
      btn.setAttribute('aria-label', def.ariaLabel);
      btn.style.setProperty('--tool-accent', def.accent);
      btn.innerHTML = def.svg;
      btn.addEventListener('click', () => {
        this.engine.setTool(def.id);
        this.refreshSelectionUI();
      });
      dock.appendChild(btn);
    }
    bottomWrap.appendChild(dock);
    this.hudEl.appendChild(bottomWrap);

    // Joyful visual toast badge (icon-only sparkle chime banner!)
    this.toastEl = document.createElement('div');
    this.toastEl.className = 'joy-toast hidden';
    this.hudEl.appendChild(this.toastEl);

    // Postcard Snapshot Modal
    this.postcardModalEl = document.createElement('div');
    this.postcardModalEl.className = 'postcard-modal hidden';
    this.postcardModalEl.innerHTML = `
      <div class="postcard-frame">
        <img class="postcard-img" alt="Sandcastle Postcard" />
        <div class="postcard-actions">
          <a class="postcard-btn save" download="golden-shore-sandcastle.png" aria-label="Save Photo">
            <svg viewBox="0 0 48 48" width="34" height="34"><path d="M24 8 V30 M15 22 L24 31 L33 22 M10 38 H38" fill="none" stroke="#ffffff" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </a>
          <button class="postcard-btn close" type="button" aria-label="Close">
            <svg viewBox="0 0 48 48" width="34" height="34"><path d="M14 14 L34 34 M34 14 L14 34" stroke="#ffffff" stroke-width="4.5" stroke-linecap="round"/></svg>
          </button>
        </div>
      </div>
    `;
    this.postcardImgEl = this.postcardModalEl.querySelector('.postcard-img') as HTMLImageElement;
    this.postcardDownloadEl = this.postcardModalEl.querySelector('.postcard-btn.save') as HTMLAnchorElement;
    this.postcardModalEl.querySelector('.postcard-btn.close')!.addEventListener('click', () => {
      this.postcardModalEl.classList.add('hidden');
    });
    this.postcardModalEl.addEventListener('click', (e) => {
      if (e.target === this.postcardModalEl) {
        this.postcardModalEl.classList.add('hidden');
      }
    });

    this.root.append(this.hudEl, this.postcardModalEl);
  }

  private makeActionBtn(ariaLabel: string, svg: string, onClick: () => void): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'action-btn';
    btn.setAttribute('aria-label', ariaLabel);
    btn.innerHTML = svg;
    btn.addEventListener('click', onClick);
    return btn;
  }

  private pulseButton(btn: HTMLElement): void {
    btn.classList.remove('pop');
    void btn.offsetWidth;
    btn.classList.add('pop');
  }

  private handleResetTap(): void {
    if (this.resetConfirmTimer !== null) {
      window.clearTimeout(this.resetConfirmTimer);
      this.resetConfirmTimer = null;
      this.resetBtn.classList.remove('confirming');
      this.engine.resetFreshBeach();
      return;
    }
    // 1st tap wobbles gently so little kids don't accidentally wipe their castle!
    this.resetBtn.classList.add('confirming');
    this.engine.sound.playUiPop(0.8);
    this.resetConfirmTimer = window.setTimeout(() => {
      this.resetConfirmTimer = null;
      this.resetBtn.classList.remove('confirming');
    }, 2600);
  }

  private openPostcard(): void {
    const dataUrl = this.engine.capturePostcard();
    this.postcardImgEl.src = dataUrl;
    this.postcardDownloadEl.href = dataUrl;
    this.postcardModalEl.classList.remove('hidden');
  }

  public syncSelection(): void {
    this.refreshSelectionUI();
  }

  public syncTimeOfDay(tod: TimeOfDay): void {
    this.updateTimeOfDayIcon(tod);
  }

  private refreshSelectionUI(): void {
    const toolBtns = this.hudEl.querySelectorAll<HTMLButtonElement>('.tool-btn');
    toolBtns.forEach((b) => {
      b.classList.toggle('active', b.dataset.tool === this.engine.activeTool);
    });

    // Populate sub-tray for Castle Molds or Beach Props
    this.subTrayEl.innerHTML = '';
    if (this.engine.activeTool === 'mold') {
      this.subTrayEl.classList.add('visible');
      for (const m of MOLD_ITEMS) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `sub-btn ${this.engine.activeMold === m.id ? 'active' : ''}`;
        btn.setAttribute('aria-label', m.label);
        btn.innerHTML = m.svg;
        btn.addEventListener('click', () => {
          this.engine.setMold(m.id);
          this.refreshSelectionUI();
        });
        this.subTrayEl.appendChild(btn);
      }
    } else if (this.engine.activeTool === 'prop') {
      this.subTrayEl.classList.add('visible');
      for (const p of PROP_ITEMS) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `sub-btn ${this.engine.activeProp === p.id ? 'active' : ''}`;
        btn.setAttribute('aria-label', p.label);
        btn.innerHTML = p.svg;
        btn.addEventListener('click', () => {
          this.engine.setProp(p.id);
          this.refreshSelectionUI();
        });
        this.subTrayEl.appendChild(btn);
      }
    } else {
      this.subTrayEl.classList.remove('visible');
    }
  }

  public setUndoDepth(depth: number): void {
    this.undoBtn.disabled = depth <= 0;
  }

  public onTreasureFound(found: number, total: number, _kind: TreasureKind): void {
    this.renderTreasurePips(found, total);
    if (found > 0) {
      this.showJoyToast(`⭐ ${found}/${total}`);
    }
  }

  public onBlueprintProgress(done: number, total: number, completed: boolean): void {
    if (completed) {
      this.showJoyToast('🏰 ✨');
    } else if (total > 0 && done > 0) {
      this.showJoyToast(`✨ ${done}/${total}`);
    }
  }

  private renderTreasurePips(found: number, total: number): void {
    this.treasureBarEl.innerHTML = '';
    for (let i = 0; i < total; i++) {
      const pip = document.createElement('span');
      pip.className = `treasure-pip ${i < found ? 'found' : ''}`;
      pip.innerHTML = `<svg viewBox="0 0 24 24" width="20" height="20"><path d="M12 2 L14.8 8.6 L22 9.2 L16.5 13.8 L18.2 21 L12 17.2 L5.8 21 L7.5 13.8 L2 9.2 L9.2 8.6 Z" fill="currentColor"/></svg>`;
      this.treasureBarEl.appendChild(pip);
    }
  }

  private showJoyToast(content: string): void {
    this.toastEl.textContent = content;
    this.toastEl.classList.remove('hidden');
    if (this.toastTimer !== null) window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.toastEl.classList.add('hidden');
    }, 1800);
  }

  private updateTimeOfDayIcon(tod: TimeOfDay): void {
    const icons: Record<TimeOfDay, string> = {
      morning: `<svg viewBox="0 0 48 48"><path d="M8 32 H40" stroke="#f59e0b" stroke-width="4" stroke-linecap="round"/><path d="M14 32 A10 10 0 0 1 34 32 Z" fill="#fde047" stroke="#f59e0b" stroke-width="2.5"/><path d="M24 10 V15 M12 17 L15 20 M36 17 L33 20" stroke="#fbbf24" stroke-width="3.5" stroke-linecap="round"/></svg>`,
      noon: `<svg viewBox="0 0 48 48"><circle cx="24" cy="24" r="10" fill="#facc15" stroke="#ea580c" stroke-width="2.5"/><path d="M24 6 V10 M24 38 V42 M6 24 H10 M38 24 H42 M11 11 L14 14 M34 34 L37 37 M37 11 L34 14 M14 34 L11 37" stroke="#f59e0b" stroke-width="3.5" stroke-linecap="round"/></svg>`,
      sunset: `<svg viewBox="0 0 48 48"><circle cx="24" cy="28" r="10" fill="#fb923c" stroke="#c2410c" stroke-width="2.5"/><rect x="6" y="30" width="36" height="10" rx="5" fill="#0284c7" opacity="0.88"/><path d="M14 34 H34" stroke="#fde047" stroke-width="3" stroke-linecap="round"/></svg>`,
      twilight: `<svg viewBox="0 0 48 48"><path d="M30 10 A14 14 0 1 0 38 34 A11 11 0 1 1 30 10 Z" fill="#93c5fd" stroke="#1d4ed8" stroke-width="2.4"/><circle cx="34" cy="14" r="2.2" fill="#fef08a"/><circle cx="38" cy="23" r="1.8" fill="#fef08a"/></svg>`,
    };
    this.todBtn.innerHTML = icons[tod];
  }

  private updateCameraIcon(preset: CameraPreset): void {
    const icons: Record<CameraPreset, string> = {
      play: `<svg viewBox="0 0 48 48"><path d="M8 24 Q24 10 40 24 Q24 38 8 24 Z" fill="#e0f2fe" stroke="#0369a1" stroke-width="3"/><circle cx="24" cy="24" r="6" fill="#0284c7"/></svg>`,
      hero: `<svg viewBox="0 0 48 48"><path d="M10 36 V22 H16 V26 H20 V22 H28 V26 H32 V22 H38 V36 Z" fill="#f59e0b" stroke="#92400e" stroke-width="2.5"/><circle cx="36" cy="12" r="5" fill="#fde047"/></svg>`,
      top: `<svg viewBox="0 0 48 48"><rect x="10" y="10" width="28" height="28" rx="6" fill="#fde68a" stroke="#b45309" stroke-width="3"/><circle cx="24" cy="24" r="6" fill="#f59e0b"/></svg>`,
    };
    this.camBtn.innerHTML = icons[preset];
  }

  private updateBlueprintBtn(bp: BlueprintId): void {
    this.bpBtn.classList.toggle('active-toggle', bp !== 'none');
  }

  private updateMuteIcon(muted: boolean): void {
    this.muteBtn.innerHTML = muted
      ? `<svg viewBox="0 0 48 48"><path d="M10 19 H17 L27 11 V37 L17 29 H10 Z" fill="#94a3b8" stroke="#475569" stroke-width="2.5" stroke-linejoin="round"/><path d="M32 18 L41 30 M41 18 L32 30" stroke="#ef4444" stroke-width="4" stroke-linecap="round"/></svg>`
      : `<svg viewBox="0 0 48 48"><path d="M10 19 H17 L27 11 V37 L17 29 H10 Z" fill="#38bdf8" stroke="#0369a1" stroke-width="2.5" stroke-linejoin="round"/><path d="M32 18 Q38 24 32 30 M36 13 Q45 24 36 35" fill="none" stroke="#0284c7" stroke-width="3.5" stroke-linecap="round"/></svg>`;
  }
}
