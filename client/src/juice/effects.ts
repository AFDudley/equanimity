import type { JuiceDispatcher, JuiceEvent } from "../contracts";
import { ProceduralAudio } from "./audio";
import { HapticBridge, type HapticPattern } from "./haptics";

export interface WebGLJuiceDispatcherOptions {
  readonly onVisualVfx?: (event: JuiceEvent) => void;
  readonly audio?: ProceduralAudio;
  readonly haptics?: HapticBridge;
}

function hapticForJuice(event: JuiceEvent): HapticPattern {
  switch (event.tag) {
    case "swordStrike": return "strike";
    case "bowVolley": return "volley";
    case "wandSurge": return "surge";
    case "gloveEmber": return "ember";
    case "nescientMove": return "nescientThud";
    case "stoneShatter": return "shatter";
  }
}

/**
 * Authoritative zero-Pixi combat juice dispatcher: routes 3D visual VFX directly into
 * `WebGLHexSurface` while driving procedural Web Audio synth cues and mobile haptics.
 */
export class WebGLJuiceDispatcher implements JuiceDispatcher {
  private readonly onVisualVfx: ((event: JuiceEvent) => void) | undefined;
  private readonly audio: ProceduralAudio;
  private readonly haptics: HapticBridge;
  private muted = false;

  constructor(options: WebGLJuiceDispatcherOptions = {}) {
    this.onVisualVfx = options.onVisualVfx;
    this.audio = options.audio ?? new ProceduralAudio();
    this.haptics = options.haptics ?? new HapticBridge();
  }

  unlockAudio(): void {
    this.audio.unlock();
  }

  emit(event: JuiceEvent): void {
    this.onVisualVfx?.(event);
    if (!this.muted) {
      this.audio.play(event);
      this.haptics.trigger(hapticForJuice(event));
    }
  }

  update(_deltaMs: number): void {
    // 3D VFX lifetimes are ticked inside WebGLHexSurface's animation loop.
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.audio.setMuted(muted);
  }
}
