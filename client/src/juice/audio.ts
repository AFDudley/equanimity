import type { JuiceEvent } from "../contracts";
import type { Element } from "../generated/equanimity_wire";

interface AudioContextConstructorLike {
  new (): AudioContext;
}

const ELEMENT_SHATTER_BASE_HZ: Readonly<Record<Element, number>> = {
  earth: 587.33,
  fire: 783.99,
  wind: 1046.5,
  ice: 1318.51,
};

const ELEMENT_WAND_ROOT_HZ: Readonly<Record<Element, number>> = {
  earth: 196.0,
  fire: 246.94,
  wind: 293.66,
  ice: 329.63,
};

const HEAL_MAJOR_9TH_HZ: readonly number[] = [293.66, 369.99, 440.0, 554.37, 659.25];
const BOW_VOLLEY_OFFSETS_HZ: readonly number[] = [0, 32, -18, 54];
const SWORD_METAL_RATIOS: readonly number[] = [1.0, 2.71, 4.12];
const SHATTER_PARTIAL_RATIOS: readonly number[] = [1.0, 1.38, 1.79, 2.27, 2.83, 3.41];

function isAudioContextConstructor(value: unknown): value is AudioContextConstructorLike {
  return typeof value === "function";
}

function getProp(target: object, key: string): unknown {
  let cursor: object | null = target;
  while (cursor !== null) {
    const desc = Object.getOwnPropertyDescriptor(cursor, key);
    if (desc !== undefined) {
      return desc.value;
    }
    cursor = Object.getPrototypeOf(cursor);
  }
  return undefined;
}

function getAudioContextConstructor(): AudioContextConstructorLike | null {
  if (typeof globalThis === "undefined") {
    return null;
  }
  const standard = getProp(globalThis, "AudioContext");
  if (isAudioContextConstructor(standard)) {
    return standard;
  }
  const prefixed = getProp(globalThis, "webkitAudioContext");
  if (isAudioContextConstructor(prefixed)) {
    return prefixed;
  }
  return null;
}

function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.max(min, Math.min(max, value));
}

export class ProceduralAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private muted = false;
  private disposed = false;

  public unlock(): void {
    if (this.disposed) {
      return;
    }
    const ctx = this.ensureContext();
    if (ctx === null) {
      return;
    }
    if (ctx.state === "suspended") {
      ctx.resume().catch(() => {
        // Ignore browser autoplay rejection until the next gesture.
      });
    }
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.ctx !== null && this.masterGain !== null) {
      const target = muted ? 0.0 : 0.42;
      this.masterGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.015);
    }
  }

  public play(event: JuiceEvent): void {
    if (this.muted || this.disposed) {
      return;
    }
    const ctx = this.ensureContext();
    const out = this.masterGain;
    if (ctx === null || out === null) {
      return;
    }
    if (ctx.state === "suspended") {
      ctx.resume().catch(() => {
        // Browser may require another user gesture before playback starts.
      });
    }

    const now = ctx.currentTime;
    switch (event.tag) {
      case "wandSurge":
        this.playWandSurge(ctx, out, now, event.element, event.isHeal, event.line.length);
        break;
      case "bowVolley":
        this.playBowVolley(ctx, out, now, event.targets.length);
        break;
      case "gloveEmber":
        this.playGloveEmber(ctx, out, now, event.element);
        break;
      case "swordStrike":
        this.playSwordStrike(ctx, out, now, event.damage);
        break;
      case "nescientMove":
        this.playNescientMove(ctx, out, now);
        break;
      case "stoneShatter":
        this.playStoneShatter(ctx, out, now, event.element);
        break;
    }
  }

  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    const ctx = this.ctx;
    const masterGain = this.masterGain;
    const compressor = this.compressor;
    this.ctx = null;
    this.masterGain = null;
    this.compressor = null;
    this.noiseBuffer = null;
    masterGain?.disconnect();
    compressor?.disconnect();
    if (ctx !== null) {
      ctx.close().catch(() => {
        // Safe cleanup in environments where close() rejects.
      });
    }
  }

  private ensureContext(): AudioContext | null {
    if (this.ctx !== null) {
      return this.ctx;
    }
    const Ctor = getAudioContextConstructor();
    if (Ctor === null) {
      return null;
    }
    try {
      const ctx = new Ctor();
      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.setValueAtTime(-16, ctx.currentTime);
      compressor.knee.setValueAtTime(12, ctx.currentTime);
      compressor.ratio.setValueAtTime(6, ctx.currentTime);
      compressor.attack.setValueAtTime(0.004, ctx.currentTime);
      compressor.release.setValueAtTime(0.12, ctx.currentTime);

      const masterGain = ctx.createGain();
      masterGain.gain.setValueAtTime(this.muted ? 0.0 : 0.42, ctx.currentTime);

      masterGain.connect(compressor);
      compressor.connect(ctx.destination);

      this.ctx = ctx;
      this.masterGain = masterGain;
      this.compressor = compressor;
      this.noiseBuffer = this.createNoiseBuffer(ctx);
      return ctx;
    } catch {
      return null;
    }
  }

  private createNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const length = Math.max(1, Math.floor(ctx.sampleRate * 0.6));
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const channel = buffer.getChannelData(0);
    // Deterministic LCG avoids platform variance and guarantees repeatable crackle texture.
    let seed = 0x51a7f3c9;
    for (let i = 0; i < length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      channel[i] = (seed / 0xffffffff) * 2.0 - 1.0;
    }
    return buffer;
  }

  private playWandSurge(
    ctx: AudioContext,
    out: AudioNode,
    now: number,
    element: Element,
    isHeal: boolean,
    lineLength: number,
  ): void {
    const spanSec = clampNumber(0.32 + lineLength * 0.035, 0.34, 0.65);

    if (isHeal) {
      for (let i = 0; i < HEAL_MAJOR_9TH_HZ.length; i++) {
        const freq = HEAL_MAJOR_9TH_HZ[i];
        if (freq === undefined) {
          continue;
        }
        const start = now + i * 0.024;
        const osc = ctx.createOscillator();
        const overtone = ctx.createOscillator();
        const gain = ctx.createGain();

        osc.type = "sine";
        osc.frequency.setValueAtTime(freq * 0.992, start);
        osc.frequency.exponentialRampToValueAtTime(freq * 1.015, start + spanSec);

        overtone.type = "triangle";
        overtone.frequency.setValueAtTime(freq * 2.0, start);
        overtone.frequency.exponentialRampToValueAtTime(freq * 2.02, start + spanSec);

        const overtoneGain = ctx.createGain();
        overtoneGain.gain.setValueAtTime(0.16, start);

        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.linearRampToValueAtTime(0.11 / (1 + i * 0.14), start + 0.045);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + spanSec + 0.18);

        osc.connect(gain);
        overtone.connect(overtoneGain);
        overtoneGain.connect(gain);
        gain.connect(out);

        osc.start(start);
        overtone.start(start);
        osc.stop(start + spanSec + 0.22);
        overtone.stop(start + spanSec + 0.22);
      }
      this.playFilteredNoise(ctx, out, now, 0.28, "bandpass", 1400, 3200, 3.2, 0.06);
      return;
    }

    const root = ELEMENT_WAND_ROOT_HZ[element];
    const ratios: readonly number[] = [1.0, 1.498, 2.0, 2.996];
    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.Q.setValueAtTime(4.0, now);
    filter.frequency.setValueAtTime(root * 2.2, now);
    filter.frequency.exponentialRampToValueAtTime(root * 6.5, now + spanSec * 0.7);
    filter.frequency.exponentialRampToValueAtTime(root * 1.8, now + spanSec);
    filter.connect(out);

    for (let i = 0; i < ratios.length; i++) {
      const ratio = ratios[i];
      if (ratio === undefined) {
        continue;
      }
      const start = now + i * 0.018;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = i % 2 === 0 ? "triangle" : "sawtooth";
      const baseFreq = root * ratio;
      osc.frequency.setValueAtTime(baseFreq * 1.04, start);
      osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.96, start + spanSec);

      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.linearRampToValueAtTime(0.14 / (1 + i * 0.22), start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + spanSec);

      osc.connect(gain);
      gain.connect(filter);

      osc.start(start);
      osc.stop(start + spanSec + 0.04);
    }

    this.playFilteredNoise(ctx, out, now, spanSec * 0.85, "bandpass", root * 5, root * 12, 2.5, 0.11);
  }

  private playBowVolley(
    ctx: AudioContext,
    out: AudioNode,
    now: number,
    targetCount: number,
  ): void {
    const shots = 4;
    const activeTargets = clampNumber(targetCount, 1, shots);
    for (let i = 0; i < shots; i++) {
      const offsetHz = BOW_VOLLEY_OFFSETS_HZ[i] ?? 0;
      const start = now + i * 0.058;
      const accent = i < activeTargets ? 1.0 : 0.58;

      // Plucked string twang
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const filter = ctx.createBiquadFilter();
      osc.type = "sawtooth";
      const twangStart = 310 + offsetHz;
      osc.frequency.setValueAtTime(twangStart, start);
      osc.frequency.exponentialRampToValueAtTime(twangStart * 0.62, start + 0.095);

      filter.type = "lowpass";
      filter.frequency.setValueAtTime(2800, start);
      filter.frequency.exponentialRampToValueAtTime(520, start + 0.11);
      filter.Q.setValueAtTime(3.2, start);

      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.linearRampToValueAtTime(0.18 * accent, start + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.13);

      osc.connect(filter);
      filter.connect(gain);
      gain.connect(out);
      osc.start(start);
      osc.stop(start + 0.14);

      // Crisp arrow impact pop delayed slightly after release
      const hitStart = start + 0.042;
      this.playFilteredNoise(ctx, out, hitStart, 0.055, "bandpass", 1900 + offsetHz * 8, 950, 1.8, 0.2 * accent);
      const body = ctx.createOscillator();
      const bodyGain = ctx.createGain();
      body.type = "triangle";
      body.frequency.setValueAtTime(190 + offsetHz * 0.5, hitStart);
      body.frequency.exponentialRampToValueAtTime(72, hitStart + 0.05);
      bodyGain.gain.setValueAtTime(0.0001, hitStart);
      bodyGain.gain.linearRampToValueAtTime(0.14 * accent, hitStart + 0.003);
      bodyGain.gain.exponentialRampToValueAtTime(0.0001, hitStart + 0.06);
      body.connect(bodyGain);
      bodyGain.connect(out);
      body.start(hitStart);
      body.stop(hitStart + 0.07);
    }
  }

  private playGloveEmber(
    ctx: AudioContext,
    out: AudioNode,
    now: number,
    element: Element,
  ): void {
    const base = ELEMENT_WAND_ROOT_HZ[element];
    // Continuous warm low-pass filtered sizzle bed
    this.playFilteredNoise(ctx, out, now, 0.34, "lowpass", 1850, 460, 1.9, 0.24);

    // 5 crisp ember crackle pops
    const offsets: readonly number[] = [0.02, 0.075, 0.135, 0.19, 0.255];
    for (let i = 0; i < offsets.length; i++) {
      const offset = offsets[i];
      if (offset === undefined) {
        continue;
      }
      const start = now + offset;
      const peakHz = 2100 + (i % 3) * 780;
      this.playFilteredNoise(ctx, out, start, 0.028, "bandpass", peakHz, peakHz * 0.55, 5.0, 0.22 - i * 0.02);
    }

    // Subtle glowing harmonic undertone
    const glow = ctx.createOscillator();
    const glowGain = ctx.createGain();
    glow.type = "sine";
    glow.frequency.setValueAtTime(base * 0.75, now);
    glow.frequency.exponentialRampToValueAtTime(base * 1.15, now + 0.18);
    glow.frequency.exponentialRampToValueAtTime(base * 0.65, now + 0.34);

    glowGain.gain.setValueAtTime(0.0001, now);
    glowGain.gain.linearRampToValueAtTime(0.16, now + 0.03);
    glowGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.35);

    glow.connect(glowGain);
    glowGain.connect(out);
    glow.start(now);
    glow.stop(now + 0.38);
  }

  private playSwordStrike(
    ctx: AudioContext,
    out: AudioNode,
    now: number,
    damage: number,
  ): void {
    const intensity = clampNumber(0.75 + damage * 0.06, 0.75, 1.25);

    // Low kinetic punch
    const punch = ctx.createOscillator();
    const punchGain = ctx.createGain();
    punch.type = "sine";
    punch.frequency.setValueAtTime(168, now);
    punch.frequency.exponentialRampToValueAtTime(46, now + 0.11);

    punchGain.gain.setValueAtTime(0.0001, now);
    punchGain.gain.linearRampToValueAtTime(0.36 * intensity, now + 0.004);
    punchGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.13);

    punch.connect(punchGain);
    punchGain.connect(out);
    punch.start(now);
    punch.stop(now + 0.15);

    // Sharp metallic slash noise transient
    this.playFilteredNoise(ctx, out, now, 0.095, "highpass", 1800, 4200, 1.4, 0.24 * intensity);

    // Ringing steel inharmonic partials
    const metalBase = 740;
    const metalFilter = ctx.createBiquadFilter();
    metalFilter.type = "bandpass";
    metalFilter.frequency.setValueAtTime(2200, now);
    metalFilter.Q.setValueAtTime(6.0, now);
    metalFilter.connect(out);

    for (let i = 0; i < SWORD_METAL_RATIOS.length; i++) {
      const ratio = SWORD_METAL_RATIOS[i];
      if (ratio === undefined) {
        continue;
      }
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = i === 0 ? "triangle" : "square";
      osc.frequency.setValueAtTime(metalBase * ratio, now);
      osc.frequency.exponentialRampToValueAtTime(metalBase * ratio * 0.985, now + 0.2);

      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime((0.11 * intensity) / (1 + i * 0.5), now + 0.002);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.22);

      osc.connect(gain);
      gain.connect(metalFilter);
      osc.start(now);
      osc.stop(now + 0.24);
    }
  }

  private playNescientMove(ctx: AudioContext, out: AudioNode, now: number): void {
    // Deep sub-bass thud: 65Hz -> 32Hz
    const sub = ctx.createOscillator();
    const subGain = ctx.createGain();
    sub.type = "sine";
    sub.frequency.setValueAtTime(65, now);
    sub.frequency.exponentialRampToValueAtTime(32, now + 0.26);

    subGain.gain.setValueAtTime(0.0001, now);
    subGain.gain.linearRampToValueAtTime(0.46, now + 0.008);
    subGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.3);

    sub.connect(subGain);
    subGain.connect(out);
    sub.start(now);
    sub.stop(now + 0.32);

    // Earthy low-pass gravel displacement
    this.playFilteredNoise(ctx, out, now, 0.22, "lowpass", 340, 120, 1.2, 0.18);
  }

  private playStoneShatter(
    ctx: AudioContext,
    out: AudioNode,
    now: number,
    element: Element,
  ): void {
    const baseHz = ELEMENT_SHATTER_BASE_HZ[element];

    // High brittle crack transient
    this.playFilteredNoise(ctx, out, now, 0.09, "highpass", 3200, 6200, 2.2, 0.22);

    // Cascading crystalline chimes
    for (let i = 0; i < SHATTER_PARTIAL_RATIOS.length; i++) {
      const ratio = SHATTER_PARTIAL_RATIOS[i];
      if (ratio === undefined) {
        continue;
      }
      const start = now + i * 0.019;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = i % 2 === 0 ? "sine" : "triangle";

      const freq = baseHz * ratio;
      osc.frequency.setValueAtTime(freq * 1.01, start);
      osc.frequency.exponentialRampToValueAtTime(freq * 0.996, start + 0.34);

      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.linearRampToValueAtTime(0.13 / (1 + i * 0.18), start + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.36);

      osc.connect(gain);
      gain.connect(out);
      osc.start(start);
      osc.stop(start + 0.39);
    }
  }

  private playFilteredNoise(
    ctx: AudioContext,
    out: AudioNode,
    startTime: number,
    durationSec: number,
    filterType: BiquadFilterType,
    startHz: number,
    endHz: number,
    q: number,
    volume: number,
  ): void {
    const buffer = this.noiseBuffer;
    if (buffer === null) {
      return;
    }
    const source = ctx.createBufferSource();
    source.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.Q.setValueAtTime(q, startTime);
    filter.frequency.setValueAtTime(Math.max(20, startHz), startTime);
    filter.frequency.exponentialRampToValueAtTime(Math.max(20, endHz), startTime + durationSec);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(volume, startTime + Math.min(0.012, durationSec * 0.25));
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + durationSec);

    source.connect(filter);
    filter.connect(gain);
    gain.connect(out);

    source.start(startTime);
    source.stop(startTime + durationSec + 0.02);
  }
}
