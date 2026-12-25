/**
 * Procedural Web Audio Foley & Coastal Soundscape Engine.
 * Synthesizes realistic ocean waves, granular sand pour/dig/rake,
 * water splashes, hollow bucket pats, seagull cries, and warm wooden marimba chimes.
 */
export class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private muted = false;
  private initialized = false;

  // Ambient ocean wave nodes
  private surfGain: GainNode | null = null;
  private surfFilter: BiquadFilterNode | null = null;

  // Continuous tool sound nodes (pour / dig / water / rake / smooth)
  private noiseBuffer: AudioBuffer | null = null;
  private grainBuffer: AudioBuffer | null = null;
  private activeSource: AudioBufferSourceNode | null = null;
  private activeGain: GainNode | null = null;
  private activeFilter: BiquadFilterNode | null = null;
  private activeToolKind: string | null = null;
  private lastDropTime = 0;
  private lastSeagullTime = 0;

  // Harmonious pentatonic marimba scale (C5, D5, E5, G5, A5, C6, D6, E6)
  private readonly pentatonic = [523.25, 587.33, 659.25, 783.99, 880.0, 1046.5, 1174.66, 1318.51];
  private noteIndex = 0;

  public unlock(): void {
    if (this.initialized) {
      if (this.ctx && this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      return;
    }

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : 0.72;
      this.masterGain.connect(this.ctx.destination);

      this.createNoiseBuffers();
      this.startOceanAmbience();
      this.initialized = true;
    } catch {
      // Audio unavailable
    }
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.72, this.ctx.currentTime, 0.06);
    }
  }

  public isMuted(): boolean {
    return this.muted;
  }

  private createNoiseBuffers(): void {
    if (!this.ctx) return;
    const sr = this.ctx.sampleRate;

    // Pink-ish noise for ocean surf & wind (4 seconds looping)
    const len = sr * 4;
    const surf = this.ctx.createBuffer(2, len, sr);
    for (let ch = 0; ch < 2; ch++) {
      const data = surf.getChannelData(ch);
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
      for (let i = 0; i < len; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.99886 * b0 + white * 0.0555179;
        b1 = 0.99332 * b1 + white * 0.0750759;
        b2 = 0.96900 * b2 + white * 0.1538520;
        b3 = 0.86650 * b3 + white * 0.3104856;
        b4 = 0.55000 * b4 + white * 0.5329522;
        b5 = -0.7616 * b5 - white * 0.0168980;
        data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.045;
        b6 = white * 0.115926;
      }
      // Crossfade last 0.1s into first 0.1s for seamless loop
      const fade = Math.floor(sr * 0.1);
      for (let i = 0; i < fade; i++) {
        const t = i / fade;
        data[i] = data[i] * t + data[len - fade + i] * (1 - t);
      }
    }
    this.noiseBuffer = surf;

    // Granular crisp sand/gravel noise (2 seconds looping)
    const gLen = sr * 2;
    const grain = this.ctx.createBuffer(1, gLen, sr);
    const gData = grain.getChannelData(0);
    for (let i = 0; i < gLen; i++) {
      // Sparse high-frequency impulses mixed with soft hiss -> sounds like real sand grains!
      const white = Math.random() * 2 - 1;
      const crackle = Math.random() > 0.94 ? (Math.random() * 2 - 1) * 1.8 : 0;
      gData[i] = Math.max(-1, Math.min(1, white * 0.25 + crackle * 0.75));
    }
    this.grainBuffer = grain;
  }

  private startOceanAmbience(): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 340;
    filter.Q.value = 0.7;

    const gain = this.ctx.createGain();
    gain.gain.value = 0.16;

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    src.start();

    this.surfFilter = filter;
    this.surfGain = gain;
  }

  /** Called every frame with current wave swash intensity (0 = receding, 1 = shore break crest) */
  public updateOceanSwash(swashLevel: number, isTwilight: boolean): void {
    if (!this.ctx || !this.surfFilter || !this.surfGain) return;
    const now = this.ctx.currentTime;
    const clamped = Math.max(0, Math.min(1, swashLevel));
    const targetFreq = 220 + clamped * 680;
    const targetGain = (isTwilight ? 0.11 : 0.14) + clamped * 0.16;
    this.surfFilter.frequency.setTargetAtTime(targetFreq, now, 0.18);
    this.surfGain.gain.setTargetAtTime(targetGain, now, 0.18);

    // Occasional gentle distant seagull during daytime
    if (!isTwilight && now - this.lastSeagullTime > 16 + Math.random() * 14 && Math.random() < 0.008) {
      this.lastSeagullTime = now;
      this.playSeagull();
    }
  }

  public startToolLoop(kind: 'pour' | 'dig' | 'water' | 'rake' | 'smooth'): void {
    if (!this.ctx || !this.masterGain || !this.grainBuffer || !this.noiseBuffer) return;
    if (this.activeToolKind === kind && this.activeSource) return;
    this.stopToolLoop();

    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = kind === 'water' || kind === 'smooth' ? this.noiseBuffer : this.grainBuffer;
    src.loop = true;

    const filter = this.ctx.createBiquadFilter();
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);

    if (kind === 'pour') {
      filter.type = 'bandpass';
      filter.frequency.value = 2600;
      filter.Q.value = 0.9;
      gain.gain.linearRampToValueAtTime(0.22, now + 0.06);
    } else if (kind === 'dig') {
      filter.type = 'bandpass';
      filter.frequency.value = 820;
      filter.Q.value = 1.2;
      gain.gain.linearRampToValueAtTime(0.28, now + 0.05);
    } else if (kind === 'rake') {
      filter.type = 'bandpass';
      filter.frequency.value = 1450;
      filter.Q.value = 2.0;
      gain.gain.linearRampToValueAtTime(0.18, now + 0.05);
    } else if (kind === 'water') {
      filter.type = 'bandpass';
      filter.frequency.value = 1600;
      filter.Q.value = 0.7;
      gain.gain.linearRampToValueAtTime(0.24, now + 0.08);
    } else {
      // smooth pat
      filter.type = 'lowpass';
      filter.frequency.value = 540;
      filter.Q.value = 0.8;
      gain.gain.linearRampToValueAtTime(0.18, now + 0.06);
    }

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    src.start();

    this.activeSource = src;
    this.activeFilter = filter;
    this.activeGain = gain;
    this.activeToolKind = kind;
  }

  public modulateToolLoop(speed: number, isWater: boolean): void {
    if (!this.ctx || !this.activeFilter || !this.activeGain) return;
    const now = this.ctx.currentTime;
    const clampedSpeed = Math.min(1.5, Math.max(0.15, speed));

    if (this.activeToolKind === 'pour') {
      this.activeFilter.frequency.setTargetAtTime(2200 + clampedSpeed * 1200, now, 0.05);
      this.activeGain.gain.setTargetAtTime(0.14 + clampedSpeed * 0.1, now, 0.05);
    } else if (this.activeToolKind === 'dig') {
      this.activeFilter.frequency.setTargetAtTime(600 + clampedSpeed * 750, now, 0.05);
      this.activeGain.gain.setTargetAtTime(0.1 + clampedSpeed * 0.2, now, 0.05);
    } else if (this.activeToolKind === 'rake') {
      this.activeFilter.frequency.setTargetAtTime(1100 + clampedSpeed * 1100, now, 0.05);
      this.activeGain.gain.setTargetAtTime(0.06 + clampedSpeed * 0.16, now, 0.05);
    } else if (this.activeToolKind === 'water') {
      // Occasional cute water droplet plinks while pouring
      if (now - this.lastDropTime > 0.075 && Math.random() < 0.55) {
        this.lastDropTime = now;
        this.playWaterDrop();
      }
      this.activeGain.gain.setTargetAtTime(isWater ? 0.28 : 0.2, now, 0.06);
    }
  }

  public stopToolLoop(): void {
    if (!this.ctx || !this.activeSource || !this.activeGain) return;
    const now = this.ctx.currentTime;
    const src = this.activeSource;
    const gain = this.activeGain;
    gain.gain.cancelScheduledValues(now);
    gain.gain.setTargetAtTime(0.0001, now, 0.04);
    setTimeout(() => {
      try {
        src.stop();
        src.disconnect();
      } catch {
        // already stopped
      }
    }, 120);
    this.activeSource = null;
    this.activeFilter = null;
    this.activeGain = null;
    this.activeToolKind = null;
  }

  public playWaterDrop(): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    const base = 650 + Math.random() * 680;
    osc.type = 'sine';
    osc.frequency.setValueAtTime(base, now);
    osc.frequency.exponentialRampToValueAtTime(base * 1.75, now + 0.065);
    gain.gain.setValueAtTime(0.065, now);
    gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.07);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.075);
  }

  /** Satisfying pat-pat-PLOP! for stamping a beach bucket castle mold */
  public playMoldStamp(): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;

    // Two hollow plastic bucket pats + warm wet-sand thud + happy marimba chime
    const patTimes = [0.02, 0.16];
    for (const offset of patTimes) {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(210, now + offset);
      osc.frequency.exponentialRampToValueAtTime(95, now + offset + 0.08);
      gain.gain.setValueAtTime(0.28, now + offset);
      gain.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.095);
      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(now + offset);
      osc.stop(now + offset + 0.1);
    }

    // Pop lift sound
    const pop = this.ctx.createOscillator();
    const popGain = this.ctx.createGain();
    pop.type = 'sine';
    pop.frequency.setValueAtTime(280, now + 0.34);
    pop.frequency.exponentialRampToValueAtTime(620, now + 0.43);
    popGain.gain.setValueAtTime(0.2, now + 0.34);
    popGain.gain.exponentialRampToValueAtTime(0.001, now + 0.45);
    pop.connect(popGain);
    popGain.connect(this.masterGain);
    pop.start(now + 0.34);
    pop.stop(now + 0.46);

    setTimeout(() => this.playMarimbaNote(), 360);
  }

  public playMarimbaNote(freqOverride?: number): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const freq = freqOverride ?? this.pentatonic[this.noteIndex++ % this.pentatonic.length];

    const osc = this.ctx.createOscillator();
    const overtone = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    const overGain = this.ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, now);
    overtone.type = 'sine';
    overtone.frequency.setValueAtTime(freq * 4, now);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.24, now + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.48);

    overGain.gain.setValueAtTime(0.06, now);
    overGain.gain.exponentialRampToValueAtTime(0.0005, now + 0.08);

    osc.connect(gain);
    overtone.connect(overGain);
    overGain.connect(gain);
    gain.connect(this.masterGain);

    osc.start(now);
    overtone.start(now);
    osc.stop(now + 0.5);
    overtone.stop(now + 0.1);
  }

  public playTreasureFanfare(): void {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((n, idx) => {
      setTimeout(() => this.playMarimbaNote(n), idx * 90);
    });
  }

  public playWaveWhoosh(): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(280, now);
    filter.frequency.exponentialRampToValueAtTime(1250, now + 1.1);
    filter.frequency.exponentialRampToValueAtTime(320, now + 2.8);
    filter.Q.value = 0.65;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.45, now + 0.9);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 3.0);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    src.start(now);
    src.stop(now + 3.1);
  }

  public playCrabChirp(): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    for (let i = 0; i < 3; i++) {
      const t = now + i * 0.06;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(900 + i * 180, t);
      osc.frequency.exponentialRampToValueAtTime(1400 + i * 200, t + 0.045);
      gain.gain.setValueAtTime(0.11, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.05);
      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(t);
      osc.stop(t + 0.055);
    }
  }

  public playUiPop(pitch = 1.0): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(380 * pitch, now);
    osc.frequency.exponentialRampToValueAtTime(590 * pitch, now + 0.065);
    gain.gain.setValueAtTime(0.14, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.075);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.08);
  }

  public playShutter(): void {
    if (!this.ctx || !this.masterGain || !this.grainBuffer) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.grainBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.value = 1800;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.32, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.06);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    src.start(now);
    src.stop(now + 0.07);
    setTimeout(() => this.playMarimbaNote(1046.5), 75);
  }

  private playSeagull(): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    for (let call = 0; call < 2; call++) {
      const start = now + call * 0.42;
      const osc = this.ctx.createOscillator();
      const filter = this.ctx.createBiquadFilter();
      const gain = this.ctx.createGain();

      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(1650 + Math.random() * 120, start);
      osc.frequency.exponentialRampToValueAtTime(2250, start + 0.11);
      osc.frequency.exponentialRampToValueAtTime(1320, start + 0.32);

      filter.type = 'bandpass';
      filter.frequency.value = 1850;
      filter.Q.value = 4.5;

      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.linearRampToValueAtTime(0.045, start + 0.05);
      gain.gain.exponentialRampToValueAtTime(0.0005, start + 0.34);

      osc.connect(filter);
      filter.connect(gain);
      gain.connect(this.masterGain);
      osc.start(start);
      osc.stop(start + 0.36);
    }
  }
}
