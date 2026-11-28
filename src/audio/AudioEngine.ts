export class AudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private engineOscLow: OscillatorNode | null = null;
  private engineOscHigh: OscillatorNode | null = null;
  private engineGain: GainNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private rainGain: GainNode | null = null;
  private initialized = false;
  private enabled = true;
  private volume = 0.65;
  private lastStallBeepTime = 0;

  unlock() {
    if (!this.initialized) {
      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as {webkitAudioContext: typeof AudioContext})
            .webkitAudioContext;
        if (!AudioCtx) return;
        this.ctx = new AudioCtx();
        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.value = this.enabled ? this.volume : 0;
        this.masterGain.connect(this.ctx.destination);

        this.setupContinuousLoops();
        this.initialized = true;
      } catch {
        // Web Audio unavailable
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
  }

  private createNoiseBuffer(seconds = 2): AudioBuffer {
    const ctx = this.ctx!;
    const length = Math.floor(ctx.sampleRate * seconds);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99765 * b0 + white * 0.099046;
      b1 = 0.963 * b1 + white * 0.2965164;
      b2 = 0.57 * b2 + white * 1.0526913;
      data[i] = (b0 + b1 + b2 + white * 0.1848) * 0.16;
    }
    return buffer;
  }

  private setupContinuousLoops() {
    if (!this.ctx || !this.masterGain) return;
    const ctx = this.ctx;

    // Engine oscillator pair
    this.engineFilter = ctx.createBiquadFilter();
    this.engineFilter.type = 'lowpass';
    this.engineFilter.frequency.value = 180;

    this.engineGain = ctx.createGain();
    this.engineGain.gain.value = 0;

    this.engineOscLow = ctx.createOscillator();
    this.engineOscLow.type = 'sawtooth';
    this.engineOscLow.frequency.value = 55;

    this.engineOscHigh = ctx.createOscillator();
    this.engineOscHigh.type = 'triangle';
    this.engineOscHigh.frequency.value = 110;

    const highSubGain = ctx.createGain();
    highSubGain.gain.value = 0.35;

    this.engineOscLow.connect(this.engineFilter);
    this.engineOscHigh.connect(highSubGain);
    highSubGain.connect(this.engineFilter);
    this.engineFilter.connect(this.engineGain);
    this.engineGain.connect(this.masterGain);

    this.engineOscLow.start();
    this.engineOscHigh.start();

    // Wind & Rain noise loops
    const noiseBuf = this.createNoiseBuffer(2.5);

    const windSource = ctx.createBufferSource();
    windSource.buffer = noiseBuf;
    windSource.loop = true;
    this.windFilter = ctx.createBiquadFilter();
    this.windFilter.type = 'bandpass';
    this.windFilter.frequency.value = 380;
    this.windFilter.Q.value = 0.7;
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0;
    windSource.connect(this.windFilter);
    this.windFilter.connect(this.windGain);
    this.windGain.connect(this.masterGain);
    windSource.start();

    const rainSource = ctx.createBufferSource();
    rainSource.buffer = noiseBuf;
    rainSource.loop = true;
    const rainFilter = ctx.createBiquadFilter();
    rainFilter.type = 'highpass';
    rainFilter.frequency.value = 1400;
    this.rainGain = ctx.createGain();
    this.rainGain.gain.value = 0;
    rainSource.connect(rainFilter);
    rainFilter.connect(this.rainGain);
    this.rainGain.connect(this.masterGain);
    rainSource.start();
  }

  setAudioConfig(enabled: boolean, volume: number) {
    this.enabled = enabled;
    this.volume = Math.max(0, Math.min(1, volume));
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(
        this.enabled ? this.volume : 0,
        this.ctx.currentTime,
        0.05
      );
    }
  }

  updateFlightAudio(params: {
    active: boolean;
    engineType: 'prop' | 'turboprop' | 'jet' | 'quadjet';
    n1: number; // 0..100
    airspeedKts: number;
    rainIntensity: number; // 0..1
    stallWarning: boolean;
    isCockpit: boolean;
  }) {
    if (!this.initialized || !this.ctx) return;
    const now = this.ctx.currentTime;

    if (!params.active) {
      this.engineGain?.gain.setTargetAtTime(0, now, 0.15);
      this.windGain?.gain.setTargetAtTime(0, now, 0.15);
      this.rainGain?.gain.setTargetAtTime(0, now, 0.15);
      return;
    }

    const n1Norm = Math.max(0, Math.min(1, params.n1 / 100));
    const cockpitDamp = params.isCockpit ? 0.58 : 1.0;

    if (this.engineOscLow && this.engineOscHigh && this.engineFilter && this.engineGain) {
      if (params.engineType === 'prop') {
        this.engineOscLow.type = 'sawtooth';
        this.engineOscLow.frequency.setTargetAtTime(34 + n1Norm * 72, now, 0.08);
        this.engineOscHigh.frequency.setTargetAtTime(68 + n1Norm * 144, now, 0.08);
        this.engineFilter.frequency.setTargetAtTime(160 + n1Norm * 540, now, 0.08);
      } else if (params.engineType === 'turboprop') {
        this.engineOscLow.type = 'sawtooth';
        this.engineOscLow.frequency.setTargetAtTime(48 + n1Norm * 95, now, 0.08);
        this.engineOscHigh.frequency.setTargetAtTime(220 + n1Norm * 420, now, 0.08);
        this.engineFilter.frequency.setTargetAtTime(280 + n1Norm * 1100, now, 0.08);
      } else {
        this.engineOscLow.type = 'triangle';
        this.engineOscLow.frequency.setTargetAtTime(75 + n1Norm * 125, now, 0.08);
        this.engineOscHigh.frequency.setTargetAtTime(420 + n1Norm * 820, now, 0.08);
        this.engineFilter.frequency.setTargetAtTime(350 + n1Norm * 1900, now, 0.08);
      }

      const targetEngineGain =
        n1Norm > 0.02 ? (0.045 + n1Norm * 0.11) * cockpitDamp : 0;
      this.engineGain.gain.setTargetAtTime(targetEngineGain, now, 0.08);
    }

    if (this.windGain && this.windFilter) {
      const speedNorm = Math.min(1, params.airspeedKts / 280);
      this.windFilter.frequency.setTargetAtTime(240 + speedNorm * 850, now, 0.1);
      this.windGain.gain.setTargetAtTime(
        speedNorm * 0.14 * cockpitDamp,
        now,
        0.1
      );
    }

    if (this.rainGain) {
      this.rainGain.gain.setTargetAtTime(
        params.rainIntensity * 0.11 * (params.isCockpit ? 0.72 : 1.0),
        now,
        0.15
      );
    }

    if (params.stallWarning && performance.now() - this.lastStallBeepTime > 650) {
      this.lastStallBeepTime = performance.now();
      this.playTone(880, 0.09, 'square', 0.09);
    }
  }

  playTone(
    freq: number,
    duration = 0.1,
    type: OscillatorType = 'sine',
    gainVal = 0.12
  ) {
    if (!this.enabled) return;
    this.unlock();
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(gainVal, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  playClick() {
    this.playTone(620, 0.045, 'triangle', 0.07);
  }

  playGearServo() {
    if (!this.enabled) return;
    this.unlock();
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(140, now);
    osc.frequency.linearRampToValueAtTime(210, now + 0.35);
    gain.gain.setValueAtTime(0.05, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.42);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.45);
  }

  playTouchdown(intensity = 0.6) {
    if (!this.enabled) return;
    this.unlock();
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(110, now);
    osc.frequency.exponentialRampToValueAtTime(34, now + 0.22);
    gain.gain.setValueAtTime(Math.min(0.28, 0.08 + intensity * 0.2), now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.26);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.28);
  }

  playMissionComplete() {
    this.playTone(523.25, 0.14, 'triangle', 0.12);
    setTimeout(() => this.playTone(659.25, 0.16, 'triangle', 0.12), 110);
    setTimeout(() => this.playTone(783.99, 0.28, 'triangle', 0.14), 220);
  }

  playCrash() {
    this.playTouchdown(1.2);
    setTimeout(() => this.playTone(95, 0.35, 'sawtooth', 0.16), 40);
  }
}
