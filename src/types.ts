export type ToolId =
  | 'pour'
  | 'dig'
  | 'water'
  | 'mold'
  | 'rake'
  | 'smooth'
  | 'prop';

export type MoldId =
  | 'tower'
  | 'keep'
  | 'wall'
  | 'pyramid'
  | 'turtle';

export type PropId =
  | 'flag_red'
  | 'flag_blue'
  | 'flag_gold'
  | 'conch'
  | 'scallop'
  | 'starfish'
  | 'seaglass'
  | 'bridge'
  | 'boat'
  | 'lantern';

export type TimeOfDay = 'morning' | 'noon' | 'sunset' | 'twilight';

export type CameraPreset = 'play' | 'hero' | 'top';

export type BlueprintId = 'none' | 'castle' | 'turtle_island' | 'bridge_kingdom';

export type TreasureKind = 'pearl' | 'doubloon' | 'ammonite' | 'sapphire' | 'chest';

export interface MoldDefinition {
  id: MoldId;
  color: number;
  radius: number;
  height: number;
}

export interface PropInstance {
  id: string;
  kind: PropId;
  x: number;
  z: number;
  baseY: number;
  rotationY: number;
  scale: number;
  floats: boolean;
  drift?: import('three').Vector2;
  mesh: import('three').Object3D;
  phase: number;
}

export interface GameCallbacks {
  onTreasureFound: (foundCount: number, totalCount: number, kind: TreasureKind) => void;
  onUndoDepthChange: (depth: number) => void;
  onBlueprintProgress: (done: number, total: number, completed: boolean) => void;
  onToolChange?: () => void;
  onTimeOfDayChange?: (tod: TimeOfDay) => void;
  onFrameRate?: (fps: number) => void;
}
