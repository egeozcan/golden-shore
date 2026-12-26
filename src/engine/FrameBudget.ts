/** Adjust only the 3D drawing buffer. The simulation and touch coordinates stay fixed. */
export class FrameBudget {
  public scale = 1;
  public fps = 0;
  private seconds = 0;
  private frames = 0;
  private late = 0;
  private lastMiss = 0;
  private stableWindows = 0;
  private windowsSinceIncrease = Infinity;
  private recoveryWindows = 8;

  /** Sample successive animation frame timestamps, in seconds. Report once per second. */
  public observe(interval: number): boolean {
    // Drop partial windows after backgrounding or a loading pause.
    if (interval <= 0 || interval > 0.25) {
      this.seconds = this.frames = this.late = this.stableWindows = 0;
      return false;
    }
    this.seconds += interval;
    this.frames++;
    if (interval > 0.021) {
      this.late++;
      this.lastMiss = this.seconds;
    }
    if (this.seconds < 1 - 1e-6) return false;

    this.fps = this.frames / this.seconds;
    this.windowsSinceIncrease++;
    // Require repeated misses so shader compilation or a screenshot cannot
    // lower quality. Probe higher resolution slowly and back off if it fails.
    const stillSlow = this.seconds - this.lastMiss < 0.25;
    if (stillSlow && this.fps < 55 && this.late >= Math.max(3, this.frames * 0.1)) {
      if (this.windowsSinceIncrease <= 3) {
        this.recoveryWindows = Math.min(32, this.recoveryWindows * 2);
      }
      this.scale = Math.max(0.625, this.scale - 0.125);
      this.windowsSinceIncrease = Infinity;
      this.stableWindows = 0;
    } else if (this.fps >= 58 && this.late <= 1) {
      if (this.windowsSinceIncrease > 3 && this.windowsSinceIncrease < Infinity) this.recoveryWindows = 8;
      if (this.scale < 1 && ++this.stableWindows >= this.recoveryWindows) {
        this.scale += 0.125;
        this.stableWindows = this.windowsSinceIncrease = 0;
      }
    } else {
      this.stableWindows = 0;
    }
    this.seconds = this.frames = this.late = 0;
    return true;
  }
}
