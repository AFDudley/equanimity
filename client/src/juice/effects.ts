import { Container, Graphics } from "pixi.js";
import type { JuiceDispatcher, JuiceEvent } from "../contracts";
import type { Direction, Element, HexDto } from "../generated/equanimity_wire";
import { ProceduralAudio } from "./audio";
import { HapticBridge } from "./haptics";

export interface Point2D {
  readonly x: number;
  readonly y: number;
}

export interface ElementPalette {
  readonly core: number;
  readonly glow: number;
  readonly dark: number;
}

export interface PixiJuiceDispatcherOptions {
  readonly hexRadius?: number | undefined;
  readonly hexToPixel?: ((hex: HexDto) => Point2D) | undefined;
  readonly audio?: ProceduralAudio | undefined;
  readonly haptics?: HapticBridge | undefined;
  readonly maxParticles?: number | undefined;
  readonly maxBeams?: number | undefined;
  readonly maxArcs?: number | undefined;
  readonly maxShockwaves?: number | undefined;
  readonly maxSlashes?: number | undefined;
}

export const HEAL_GOLD = 0xffd65a;
const HEAL_GOLD_GLOW = 0xfff3b0;
const DUST_COLOR = 0xb8aa96;
const DUST_DARK = 0x736757;
const BOW_TRACER_CORE = 0xffe49e;
const BOW_TRACER_GLOW = 0xffb347;
const SLASH_CORE = 0xffffff;
const SLASH_GLOW = 0xff9b54;
const SWORD_HITSTOP_MS = 45;

export const ELEMENT_PALETTE: Readonly<Record<Element, ElementPalette>> = {
  earth: { core: 0x8ecf62, glow: 0xc9f28d, dark: 0x456b2e },
  fire: { core: 0xff6b35, glow: 0xffc15e, dark: 0x8c2318 },
  wind: { core: 0x5fe3d8, glow: 0xc2fff7, dark: 0x1f6e6f },
  ice: { core: 0x6cb8ff, glow: 0xd9f0ff, dark: 0x26548c },
};

const DIRECTION_VECTORS: Readonly<Record<Direction, HexDto>> = {
  north: { x: 0, y: 1, z: -1 },
  northeast: { x: 1, y: 0, z: -1 },
  southeast: { x: 1, y: -1, z: 0 },
  south: { x: 0, y: -1, z: 1 },
  southwest: { x: -1, y: 0, z: 1 },
  northwest: { x: -1, y: 1, z: 0 },
};

const SQRT3_HALF = Math.sqrt(3) * 0.5;

/** Flat-top cube projection matching Equanimity.Hex.Direction.stepVector (north = -Y). */
export function defaultHexToPixel(hex: HexDto, radius = 36): Point2D {
  return {
    x: radius * 1.5 * hex.x,
    y: radius * SQRT3_HALF * (hex.z - hex.y),
  };
}

type ParticleKind = "shard" | "spark" | "dust" | "orbiter";

interface ParticleSlot {
  active: boolean;
  kind: ParticleKind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  gravity: number;
  drag: number;
  rotation: number;
  spin: number;
  size: number;
  color: number;
  glowColor: number;
  ageMs: number;
  maxAgeMs: number;
  orbitCenterX: number;
  orbitCenterY: number;
  orbitRadius: number;
  orbitAngle: number;
  orbitSpeed: number;
  orbitTilt: number;
}

interface BeamSlot {
  active: boolean;
  points: Point2D[];
  color: number;
  glowColor: number;
  coreWidth: number;
  ageMs: number;
  maxAgeMs: number;
}

interface ArcSlot {
  active: boolean;
  sx: number;
  sy: number;
  cx: number;
  cy: number;
  ex: number;
  ey: number;
  delayMs: number;
  ageMs: number;
  durationMs: number;
  color: number;
  glowColor: number;
  impactSpawned: boolean;
}

interface ShockwaveSlot {
  active: boolean;
  x: number;
  y: number;
  startRadius: number;
  endRadius: number;
  lineWidth: number;
  color: number;
  ageMs: number;
  maxAgeMs: number;
}

interface SlashSlot {
  active: boolean;
  x: number;
  y: number;
  angle: number;
  radius: number;
  color: number;
  glowColor: number;
  ageMs: number;
  maxAgeMs: number;
}

function createParticleSlot(): ParticleSlot {
  return {
    active: false,
    kind: "spark",
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
    gravity: 0,
    drag: 0,
    rotation: 0,
    spin: 0,
    size: 4,
    color: 0xffffff,
    glowColor: 0xffffff,
    ageMs: 0,
    maxAgeMs: 300,
    orbitCenterX: 0,
    orbitCenterY: 0,
    orbitRadius: 0,
    orbitAngle: 0,
    orbitSpeed: 0,
    orbitTilt: 1,
  };
}

function createBeamSlot(): BeamSlot {
  return {
    active: false,
    points: [],
    color: 0xffffff,
    glowColor: 0xffffff,
    coreWidth: 4,
    ageMs: 0,
    maxAgeMs: 360,
  };
}

function createArcSlot(): ArcSlot {
  return {
    active: false,
    sx: 0,
    sy: 0,
    cx: 0,
    cy: 0,
    ex: 0,
    ey: 0,
    delayMs: 0,
    ageMs: 0,
    durationMs: 260,
    color: BOW_TRACER_CORE,
    glowColor: BOW_TRACER_GLOW,
    impactSpawned: false,
  };
}

function createShockwaveSlot(): ShockwaveSlot {
  return {
    active: false,
    x: 0,
    y: 0,
    startRadius: 6,
    endRadius: 48,
    lineWidth: 4,
    color: 0xffffff,
    ageMs: 0,
    maxAgeMs: 300,
  };
}

function createSlashSlot(): SlashSlot {
  return {
    active: false,
    x: 0,
    y: 0,
    angle: 0,
    radius: 36,
    color: SLASH_CORE,
    glowColor: SLASH_GLOW,
    ageMs: 0,
    maxAgeMs: 210,
  };
}

function easeOutCubic(t: number): number {
  const inv = 1 - t;
  return 1 - inv * inv * inv;
}

function quadPoint(
  sx: number,
  sy: number,
  cx: number,
  cy: number,
  ex: number,
  ey: number,
  t: number,
): Point2D {
  const u = 1 - t;
  return {
    x: u * u * sx + 2 * u * t * cx + t * t * ex,
    y: u * u * sy + 2 * u * t * cy + t * t * ey,
  };
}

export class PixiJuiceDispatcher implements JuiceDispatcher {
  public readonly layer: Container;
  public readonly audio: ProceduralAudio;
  public readonly haptics: HapticBridge;

  private readonly backGraphics: Graphics;
  private readonly beamGraphics: Graphics;
  private readonly particleGraphics: Graphics;
  private readonly slashGraphics: Graphics;

  private readonly hexToPixelFn: (hex: HexDto) => Point2D;
  private readonly hexRadius: number;

  private readonly particles: ParticleSlot[];
  private readonly beams: BeamSlot[];
  private readonly arcs: ArcSlot[];
  private readonly shockwaves: ShockwaveSlot[];
  private readonly slashes: SlashSlot[];

  private particleCursor = 0;
  private beamCursor = 0;
  private arcCursor = 0;
  private shockwaveCursor = 0;
  private slashCursor = 0;

  private hitstopRemainingMs = 0;
  private shakeAmplitude = 0;
  private shakeDurationMs = 0;
  private shakeAgeMs = 0;
  private shakeFreqRadPerMs = 0.095;
  private shakePhaseX = 0;
  private shakePhaseY = 1.3;
  private shakeX = 0;
  private shakeY = 0;

  private prngState = 0x9e3779b9;
  private destroyed = false;

  constructor(options: PixiJuiceDispatcherOptions = {}) {
    this.hexRadius = options.hexRadius ?? 36;
    const injectedHexToPixel = options.hexToPixel;
    this.hexToPixelFn =
      injectedHexToPixel !== undefined
        ? injectedHexToPixel
        : (hex: HexDto): Point2D => defaultHexToPixel(hex, this.hexRadius);

    this.audio = options.audio ?? new ProceduralAudio();
    this.haptics = options.haptics ?? new HapticBridge();

    this.layer = new Container();
    this.layer.label = "juiceLayer";
    this.layer.eventMode = "none";

    this.backGraphics = new Graphics();
    this.beamGraphics = new Graphics();
    this.particleGraphics = new Graphics();
    this.slashGraphics = new Graphics();

    this.layer.addChild(
      this.backGraphics,
      this.beamGraphics,
      this.particleGraphics,
      this.slashGraphics,
    );

    this.particles = Array.from({ length: options.maxParticles ?? 192 }, createParticleSlot);
    this.beams = Array.from({ length: options.maxBeams ?? 16 }, createBeamSlot);
    this.arcs = Array.from({ length: options.maxArcs ?? 24 }, createArcSlot);
    this.shockwaves = Array.from({ length: options.maxShockwaves ?? 24 }, createShockwaveSlot);
    this.slashes = Array.from({ length: options.maxSlashes ?? 12 }, createSlashSlot);
  }

  public unlockAudio(): void {
    this.audio.unlock();
  }

  public setMuted(muted: boolean): void {
    this.audio.setMuted(muted);
    this.haptics.setEnabled(!muted);
  }

  public isHitstopActive(): boolean {
    return this.hitstopRemainingMs > 0;
  }

  public getShakeOffset(): { readonly x: number; readonly y: number } {
    return { x: this.shakeX, y: this.shakeY };
  }

  public emit(event: JuiceEvent): void {
    if (this.destroyed) {
      return;
    }

    this.audio.play(event);
    this.haptics.emit(event);

    switch (event.tag) {
      case "wandSurge":
        this.spawnWandSurge(event.origin, event.line, event.element, event.isHeal);
        break;
      case "bowVolley":
        this.spawnBowVolley(event.origin, event.dir, event.targets);
        break;
      case "gloveEmber":
        this.spawnGloveEmber(event.origin, event.target, event.element);
        break;
      case "swordStrike":
        this.spawnSwordStrike(event.origin, event.target, event.damage);
        break;
      case "nescientMove":
        this.spawnNescientMove(event.from, event.to);
        break;
      case "stoneShatter":
        this.spawnStoneShatter(event.hex, event.element);
        break;
    }
  }

  public update(deltaMs: number): void {
    if (this.destroyed) {
      return;
    }
    const dt = Number.isFinite(deltaMs) ? Math.max(0, Math.min(deltaMs, 100)) : 0;

    this.updateShake(dt);

    if (this.hitstopRemainingMs > 0) {
      this.hitstopRemainingMs = Math.max(0, this.hitstopRemainingMs - dt);
      // Draw the current impact frame while keeping motion frozen during hitstop.
      this.render();
      return;
    }

    this.stepShockwaves(dt);
    this.stepBeams(dt);
    this.stepArcs(dt);
    this.stepParticles(dt);
    this.stepSlashes(dt);

    this.render();
  }

  public destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    this.audio.dispose();
    this.layer.destroy({ children: true });
  }

  private nextRand(): number {
    let x = this.prngState;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.prngState = x >>> 0;
    return this.prngState / 0xffffffff;
  }

  private randRange(min: number, max: number): number {
    return min + this.nextRand() * (max - min);
  }

  private triggerShake(amplitude: number, durationMs: number, freqRadPerMs: number): void {
    if (amplitude >= this.shakeAmplitude * (1 - this.shakeAgeMs / Math.max(1, this.shakeDurationMs))) {
      this.shakeAmplitude = amplitude;
      this.shakeDurationMs = durationMs;
      this.shakeAgeMs = 0;
      this.shakeFreqRadPerMs = freqRadPerMs;
      this.shakePhaseX = this.randRange(0, Math.PI * 2);
      this.shakePhaseY = this.shakePhaseX + 1.57;
    }
  }

  private updateShake(dt: number): void {
    if (this.shakeDurationMs <= 0 || this.shakeAgeMs >= this.shakeDurationMs) {
      this.shakeX = 0;
      this.shakeY = 0;
      this.shakeAmplitude = 0;
      return;
    }
    this.shakeAgeMs = Math.min(this.shakeDurationMs, this.shakeAgeMs + dt);
    const progress = this.shakeAgeMs / this.shakeDurationMs;
    const decay = (1 - progress) * (1 - progress);
    const t = this.shakeAgeMs * this.shakeFreqRadPerMs;
    this.shakeX = Math.sin(t + this.shakePhaseX) * this.shakeAmplitude * decay;
    this.shakeY = Math.cos(t * 1.27 + this.shakePhaseY) * this.shakeAmplitude * decay;
  }

  private spawnWandSurge(
    origin: HexDto,
    line: readonly HexDto[],
    element: Element,
    isHeal: boolean,
  ): void {
    const palette = ELEMENT_PALETTE[element];
    const color = isHeal ? HEAL_GOLD : palette.core;
    const glowColor = isHeal ? HEAL_GOLD_GLOW : palette.glow;

    const points: Point2D[] = [this.hexToPixelFn(origin)];
    for (let i = 0; i < line.length; i++) {
      const hex = line[i];
      if (hex !== undefined) {
        points.push(this.hexToPixelFn(hex));
      }
    }

    const beam = this.allocBeam();
    beam.points = points;
    beam.color = color;
    beam.glowColor = glowColor;
    beam.coreWidth = isHeal ? 6 : 5;
    beam.ageMs = 0;
    beam.maxAgeMs = 380 + Math.min(200, points.length * 28);

    for (let i = 0; i < points.length; i++) {
      const pt = points[i];
      if (pt === undefined) {
        continue;
      }
      const wave = this.allocShockwave();
      wave.x = pt.x;
      wave.y = pt.y;
      wave.startRadius = this.hexRadius * 0.16;
      wave.endRadius = this.hexRadius * (isHeal ? 0.92 : 0.78);
      wave.lineWidth = isHeal ? 3.5 : 3.0;
      wave.color = i === 0 ? glowColor : color;
      wave.ageMs = -i * 26;
      wave.maxAgeMs = 300;

      const count = isHeal ? 3 : 2;
      for (let k = 0; k < count; k++) {
        const p = this.allocParticle();
        p.kind = "spark";
        p.x = pt.x + this.randRange(-10, 10);
        p.y = pt.y + this.randRange(-10, 10);
        const angle = isHeal ? this.randRange(-Math.PI * 0.85, -Math.PI * 0.15) : this.randRange(0, Math.PI * 2);
        const speed = isHeal ? this.randRange(28, 72) : this.randRange(45, 110);
        p.vx = Math.cos(angle) * speed;
        p.vy = Math.sin(angle) * speed;
        p.gravity = isHeal ? -40 : 40;
        p.drag = 2.4;
        p.rotation = angle;
        p.spin = 0;
        p.size = isHeal ? this.randRange(2.8, 4.6) : this.randRange(2.4, 4.0);
        p.color = color;
        p.glowColor = glowColor;
        p.ageMs = -i * 20;
        p.maxAgeMs = isHeal ? 460 : 320;
      }
    }

    this.triggerShake(isHeal ? 1.8 : 2.8, 150, 0.11);
  }

  private spawnBowVolley(
    origin: HexDto,
    dir: Direction,
    targets: readonly HexDto[],
  ): void {
    const start = this.hexToPixelFn(origin);
    const resolvedTargets: Point2D[] = [];
    for (let i = 0; i < Math.min(4, targets.length); i++) {
      const hex = targets[i];
      if (hex !== undefined) {
        resolvedTargets.push(this.hexToPixelFn(hex));
      }
    }
    if (resolvedTargets.length === 0) {
      const step = DIRECTION_VECTORS[dir];
      resolvedTargets.push(
        this.hexToPixelFn({
          x: origin.x + step.x * 2,
          y: origin.y + step.y * 2,
          z: origin.z + step.z * 2,
        }),
      );
    }

    for (let i = 0; i < resolvedTargets.length; i++) {
      const end = resolvedTargets[i];
      if (end === undefined) {
        continue;
      }
      const midX = (start.x + end.x) * 0.5;
      const midY = (start.y + end.y) * 0.5;
      const dist = Math.hypot(end.x - start.x, end.y - start.y);
      const lift = Math.max(28, Math.min(92, dist * 0.42 + i * 6));

      const arc = this.allocArc();
      arc.sx = start.x;
      arc.sy = start.y;
      arc.cx = midX;
      arc.cy = midY - lift;
      arc.ex = end.x;
      arc.ey = end.y;
      arc.delayMs = i * 48;
      arc.ageMs = 0;
      arc.durationMs = Math.max(170, Math.min(270, 140 + dist * 0.35));
      arc.color = BOW_TRACER_CORE;
      arc.glowColor = BOW_TRACER_GLOW;
      arc.impactSpawned = false;
    }

    this.triggerShake(2.2, 160, 0.12);
  }

  private spawnGloveEmber(origin: HexDto, target: HexDto, element: Element): void {
    const start = this.hexToPixelFn(origin);
    const dest = this.hexToPixelFn(target);
    const palette = ELEMENT_PALETTE[element];

    const beam = this.allocBeam();
    beam.points = [start, dest];
    beam.color = palette.core;
    beam.glowColor = palette.glow;
    beam.coreWidth = 3.5;
    beam.ageMs = 0;
    beam.maxAgeMs = 210;

    const ring = this.allocShockwave();
    ring.x = dest.x;
    ring.y = dest.y;
    ring.startRadius = this.hexRadius * 0.25;
    ring.endRadius = this.hexRadius * 0.88;
    ring.lineWidth = 3.2;
    ring.color = palette.core;
    ring.ageMs = 0;
    ring.maxAgeMs = 380;

    const orbiterCount = 10;
    for (let i = 0; i < orbiterCount; i++) {
      const p = this.allocParticle();
      p.kind = "orbiter";
      const baseAngle = (Math.PI * 2 * i) / orbiterCount;
      const outer = i % 2 === 0;
      p.orbitCenterX = dest.x;
      p.orbitCenterY = dest.y;
      p.orbitRadius = this.hexRadius * (outer ? 0.64 : 0.42);
      p.orbitAngle = baseAngle;
      p.orbitSpeed = (outer ? 6.2 : -8.1) * 0.001;
      p.orbitTilt = outer ? 0.72 : 0.56;
      p.x = dest.x + Math.cos(baseAngle) * p.orbitRadius;
      p.y = dest.y + Math.sin(baseAngle) * p.orbitRadius * p.orbitTilt;
      p.vx = 0;
      p.vy = -12;
      p.gravity = -35;
      p.drag = 0;
      p.rotation = 0;
      p.spin = 0;
      p.size = outer ? 4.0 : 3.0;
      p.color = outer ? palette.core : HEAL_GOLD;
      p.glowColor = palette.glow;
      p.ageMs = 0;
      p.maxAgeMs = this.randRange(460, 620);
    }

    this.triggerShake(2.4, 165, 0.115);
  }

  private spawnSwordStrike(origin: HexDto, target: HexDto, damage: number): void {
    const from = this.hexToPixelFn(origin);
    const to = this.hexToPixelFn(target);
    const angle = Math.atan2(to.y - from.y, to.x - from.x);
    const scale = Math.max(0.85, Math.min(1.45, 0.9 + damage * 0.05));

    const slash = this.allocSlash();
    slash.x = to.x;
    slash.y = to.y;
    slash.angle = angle;
    slash.radius = this.hexRadius * 0.95 * scale;
    slash.color = SLASH_CORE;
    slash.glowColor = SLASH_GLOW;
    slash.ageMs = 0;
    slash.maxAgeMs = 220;

    const ring = this.allocShockwave();
    ring.x = to.x;
    ring.y = to.y;
    ring.startRadius = this.hexRadius * 0.15;
    ring.endRadius = this.hexRadius * 0.8 * scale;
    ring.lineWidth = 4.0;
    ring.color = SLASH_GLOW;
    ring.ageMs = 0;
    ring.maxAgeMs = 220;

    const sparkCount = 10;
    for (let i = 0; i < sparkCount; i++) {
      const p = this.allocParticle();
      p.kind = "spark";
      const spread = this.randRange(-0.9, 0.9);
      const speed = this.randRange(110, 260) * scale;
      p.x = to.x;
      p.y = to.y;
      p.vx = Math.cos(angle + spread) * speed;
      p.vy = Math.sin(angle + spread) * speed;
      p.gravity = 190;
      p.drag = 3.2;
      p.rotation = angle + spread;
      p.spin = 0;
      p.size = this.randRange(2.4, 4.4);
      p.color = SLASH_CORE;
      p.glowColor = SLASH_GLOW;
      p.ageMs = 0;
      p.maxAgeMs = this.randRange(180, 310);
    }

    this.hitstopRemainingMs = Math.max(this.hitstopRemainingMs, SWORD_HITSTOP_MS);
    this.triggerShake(4.2 + Math.min(3.5, damage * 0.35), 185, 0.145);
  }

  private spawnNescientMove(from: HexDto, to: HexDto): void {
    const start = this.hexToPixelFn(from);
    const dest = this.hexToPixelFn(to);

    const outerRing = this.allocShockwave();
    outerRing.x = dest.x;
    outerRing.y = dest.y;
    outerRing.startRadius = this.hexRadius * 0.25;
    outerRing.endRadius = this.hexRadius * 1.45;
    outerRing.lineWidth = 6.0;
    outerRing.color = DUST_COLOR;
    outerRing.ageMs = 0;
    outerRing.maxAgeMs = 380;

    const innerRing = this.allocShockwave();
    innerRing.x = dest.x;
    innerRing.y = dest.y;
    innerRing.startRadius = this.hexRadius * 0.14;
    innerRing.endRadius = this.hexRadius * 0.95;
    innerRing.lineWidth = 3.5;
    innerRing.color = DUST_DARK;
    innerRing.ageMs = -45;
    innerRing.maxAgeMs = 320;

    const puffCount = 10;
    for (let i = 0; i < puffCount; i++) {
      const p = this.allocParticle();
      p.kind = "dust";
      const ratio = i < 3 ? i / 3 : 1;
      const angle = this.randRange(0, Math.PI * 2);
      const speed = this.randRange(32, 95);
      p.x = start.x + (dest.x - start.x) * ratio + Math.cos(angle) * 6;
      p.y = start.y + (dest.y - start.y) * ratio + Math.sin(angle) * 4;
      p.vx = Math.cos(angle) * speed;
      p.vy = Math.sin(angle) * speed * 0.6 - 16;
      p.gravity = -18;
      p.drag = 3.8;
      p.rotation = 0;
      p.spin = 0;
      p.size = this.randRange(6, 11);
      p.color = i % 2 === 0 ? DUST_COLOR : DUST_DARK;
      p.glowColor = DUST_COLOR;
      p.ageMs = 0;
      p.maxAgeMs = this.randRange(320, 480);
    }

    this.triggerShake(5.5, 240, 0.068);
  }

  private spawnStoneShatter(hex: HexDto, element: Element): void {
    const center = this.hexToPixelFn(hex);
    const palette = ELEMENT_PALETTE[element];

    const flash = this.allocShockwave();
    flash.x = center.x;
    flash.y = center.y;
    flash.startRadius = this.hexRadius * 0.1;
    flash.endRadius = this.hexRadius * 1.1;
    flash.lineWidth = 4.5;
    flash.color = palette.glow;
    flash.ageMs = 0;
    flash.maxAgeMs = 260;

    // 16 faceted crystalline shards bursting radially with gravity and tumbling fade.
    const shardCount = 16;
    for (let i = 0; i < shardCount; i++) {
      const p = this.allocParticle();
      p.kind = "shard";
      const baseAngle = (Math.PI * 2 * i) / shardCount + this.randRange(-0.18, 0.18);
      const speed = this.randRange(95, 230);
      p.x = center.x + Math.cos(baseAngle) * 5;
      p.y = center.y + Math.sin(baseAngle) * 5;
      p.vx = Math.cos(baseAngle) * speed;
      p.vy = Math.sin(baseAngle) * speed - this.randRange(45, 115);
      p.gravity = 420;
      p.drag = 1.1;
      p.rotation = this.randRange(0, Math.PI * 2);
      p.spin = this.randRange(-0.014, 0.014);
      p.size = this.randRange(4.8, 8.8);
      p.color = i % 3 === 0 ? palette.glow : palette.core;
      p.glowColor = palette.dark;
      p.ageMs = 0;
      p.maxAgeMs = this.randRange(380, 620);
    }

    this.triggerShake(4.0, 175, 0.13);
  }

  private stepShockwaves(dt: number): void {
    for (let i = 0; i < this.shockwaves.length; i++) {
      const s = this.shockwaves[i];
      if (s === undefined || !s.active) {
        continue;
      }
      s.ageMs += dt;
      if (s.ageMs >= s.maxAgeMs) {
        s.active = false;
      }
    }
  }

  private stepBeams(dt: number): void {
    for (let i = 0; i < this.beams.length; i++) {
      const b = this.beams[i];
      if (b === undefined || !b.active) {
        continue;
      }
      b.ageMs += dt;
      if (b.ageMs >= b.maxAgeMs) {
        b.active = false;
      }
    }
  }

  private stepArcs(dt: number): void {
    for (let i = 0; i < this.arcs.length; i++) {
      const a = this.arcs[i];
      if (a === undefined || !a.active) {
        continue;
      }
      if (a.delayMs > 0) {
        a.delayMs = Math.max(0, a.delayMs - dt);
        continue;
      }
      a.ageMs += dt;
      if (a.ageMs >= a.durationMs && !a.impactSpawned) {
        a.impactSpawned = true;
        this.spawnArcImpact(a.ex, a.ey, a.color, a.glowColor);
      }
      if (a.ageMs >= a.durationMs + 95) {
        a.active = false;
      }
    }
  }

  private spawnArcImpact(x: number, y: number, color: number, glowColor: number): void {
    const ring = this.allocShockwave();
    ring.x = x;
    ring.y = y;
    ring.startRadius = 3;
    ring.endRadius = this.hexRadius * 0.56;
    ring.lineWidth = 3.0;
    ring.color = glowColor;
    ring.ageMs = 0;
    ring.maxAgeMs = 190;

    for (let i = 0; i < 6; i++) {
      const p = this.allocParticle();
      p.kind = "spark";
      const angle = this.randRange(0, Math.PI * 2);
      const speed = this.randRange(75, 165);
      p.x = x;
      p.y = y;
      p.vx = Math.cos(angle) * speed;
      p.vy = Math.sin(angle) * speed;
      p.gravity = 160;
      p.drag = 3.0;
      p.rotation = angle;
      p.spin = 0;
      p.size = this.randRange(2.0, 3.6);
      p.color = color;
      p.glowColor = glowColor;
      p.ageMs = 0;
      p.maxAgeMs = this.randRange(160, 250);
    }
  }

  private stepParticles(dt: number): void {
    const dtSec = dt * 0.001;
    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];
      if (p === undefined || !p.active) {
        continue;
      }
      p.ageMs += dt;
      if (p.ageMs >= p.maxAgeMs) {
        p.active = false;
        continue;
      }
      if (p.ageMs < 0) {
        continue;
      }

      if (p.kind === "orbiter") {
        p.orbitAngle += p.orbitSpeed * dt;
        p.orbitCenterY += p.vy * dtSec;
        const lifeT = p.ageMs / p.maxAgeMs;
        const radius = p.orbitRadius * (1 - lifeT * 0.35);
        p.x = p.orbitCenterX + Math.cos(p.orbitAngle) * radius;
        p.y = p.orbitCenterY + Math.sin(p.orbitAngle) * radius * p.orbitTilt;
        continue;
      }

      const damping = Math.exp(-p.drag * dtSec);
      p.vx *= damping;
      p.vy = p.vy * damping + p.gravity * dtSec;
      p.x += p.vx * dtSec;
      p.y += p.vy * dtSec;
      p.rotation += p.spin * dt;
    }
  }

  private stepSlashes(dt: number): void {
    for (let i = 0; i < this.slashes.length; i++) {
      const s = this.slashes[i];
      if (s === undefined || !s.active) {
        continue;
      }
      s.ageMs += dt;
      if (s.ageMs >= s.maxAgeMs) {
        s.active = false;
      }
    }
  }

  private render(): void {
    this.backGraphics.clear();
    this.beamGraphics.clear();
    this.particleGraphics.clear();
    this.slashGraphics.clear();

    this.renderShockwaves();
    this.renderBeams();
    this.renderArcs();
    this.renderParticles();
    this.renderSlashes();
  }

  private renderShockwaves(): void {
    const g = this.backGraphics;
    for (let i = 0; i < this.shockwaves.length; i++) {
      const s = this.shockwaves[i];
      if (s === undefined || !s.active || s.ageMs < 0) {
        continue;
      }
      const t = Math.min(1, s.ageMs / s.maxAgeMs);
      const eased = easeOutCubic(t);
      const radius = s.startRadius + (s.endRadius - s.startRadius) * eased;
      const alpha = (1 - t) * 0.85;
      g.circle(s.x, s.y, radius).stroke({
        color: s.color,
        width: Math.max(1, s.lineWidth * (1 - t * 0.65)),
        alpha,
      });
    }
  }

  private renderBeams(): void {
    const g = this.beamGraphics;
    for (let i = 0; i < this.beams.length; i++) {
      const b = this.beams[i];
      if (b === undefined || !b.active || b.points.length < 2) {
        continue;
      }
      const first = b.points[0];
      if (first === undefined) {
        continue;
      }
      const t = Math.min(1, b.ageMs / b.maxAgeMs);
      const fade = 1 - t * t;
      const widthScale = Math.max(0.25, 1 - t * 0.55);

      // Outer elemental/gold glow ribbon
      g.moveTo(first.x, first.y);
      for (let k = 1; k < b.points.length; k++) {
        const pt = b.points[k];
        if (pt !== undefined) {
          g.lineTo(pt.x, pt.y);
        }
      }
      g.stroke({
        color: b.color,
        width: b.coreWidth * 2.4 * widthScale,
        alpha: fade * 0.42,
        cap: "round",
        join: "round",
      });

      // Crisp luminous core wave
      g.moveTo(first.x, first.y);
      for (let k = 1; k < b.points.length; k++) {
        const pt = b.points[k];
        if (pt !== undefined) {
          g.lineTo(pt.x, pt.y);
        }
      }
      g.stroke({
        color: b.glowColor,
        width: b.coreWidth * widthScale,
        alpha: fade * 0.95,
        cap: "round",
        join: "round",
      });

      // Traveling crest orb surging along the hex-to-hex polyline
      const segCount = b.points.length - 1;
      const scaled = Math.min(segCount - 0.0001, t * segCount);
      const segIdx = Math.floor(scaled);
      const segT = scaled - segIdx;
      const a = b.points[segIdx];
      const c = b.points[segIdx + 1];
      if (a !== undefined && c !== undefined) {
        const ox = a.x + (c.x - a.x) * segT;
        const oy = a.y + (c.y - a.y) * segT;
        g.circle(ox, oy, b.coreWidth * 1.45 * fade).fill({ color: 0xffffff, alpha: fade });
      }
    }
  }

  private renderArcs(): void {
    const g = this.beamGraphics;
    for (let i = 0; i < this.arcs.length; i++) {
      const a = this.arcs[i];
      if (a === undefined || !a.active || a.delayMs > 0) {
        continue;
      }
      const headT = Math.min(1, a.ageMs / a.durationMs);
      const tailT = Math.max(0, (a.ageMs - 95) / a.durationMs);
      if (tailT >= 1) {
        continue;
      }

      const steps = 8;
      const startPt = quadPoint(a.sx, a.sy, a.cx, a.cy, a.ex, a.ey, tailT);
      g.moveTo(startPt.x, startPt.y);
      for (let s = 1; s <= steps; s++) {
        const u = tailT + ((headT - tailT) * s) / steps;
        const pt = quadPoint(a.sx, a.sy, a.cx, a.cy, a.ex, a.ey, u);
        g.lineTo(pt.x, pt.y);
      }
      g.stroke({
        color: a.glowColor,
        width: 5.5,
        alpha: 0.45 * (1 - tailT * 0.6),
        cap: "round",
      });

      g.moveTo(startPt.x, startPt.y);
      for (let s = 1; s <= steps; s++) {
        const u = tailT + ((headT - tailT) * s) / steps;
        const pt = quadPoint(a.sx, a.sy, a.cx, a.cy, a.ex, a.ey, u);
        g.lineTo(pt.x, pt.y);
      }
      g.stroke({
        color: a.color,
        width: 2.6,
        alpha: 0.95 * (1 - tailT * 0.5),
        cap: "round",
      });

      if (headT < 1) {
        const tip = quadPoint(a.sx, a.sy, a.cx, a.cy, a.ex, a.ey, headT);
        g.circle(tip.x, tip.y, 4.2).fill({ color: 0xffffff, alpha: 0.98 });
      }
    }
  }

  private renderParticles(): void {
    const g = this.particleGraphics;
    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];
      if (p === undefined || !p.active || p.ageMs < 0) {
        continue;
      }
      const t = Math.min(1, p.ageMs / p.maxAgeMs);
      const alpha = 1 - t * t;

      switch (p.kind) {
        case "shard": {
          const r = p.size * (1 - t * 0.25);
          const cos = Math.cos(p.rotation);
          const sin = Math.sin(p.rotation);
          const tipX = p.x + cos * r * 1.4;
          const tipY = p.y + sin * r * 1.4;
          const leftX = p.x - sin * r * 0.55;
          const leftY = p.y + cos * r * 0.55;
          const backX = p.x - cos * r * 0.85;
          const backY = p.y - sin * r * 0.85;
          const rightX = p.x + sin * r * 0.45;
          const rightY = p.y - cos * r * 0.45;
          g.poly([tipX, tipY, leftX, leftY, backX, backY, rightX, rightY], true)
            .fill({ color: p.color, alpha })
            .stroke({ color: p.glowColor, width: 1.0, alpha: alpha * 0.75 });
          break;
        }
        case "dust": {
          const radius = p.size * (0.85 + t * 0.9);
          g.circle(p.x, p.y, radius).fill({ color: p.color, alpha: alpha * 0.48 });
          break;
        }
        case "orbiter": {
          const radius = p.size * (1 - t * 0.4);
          g.circle(p.x, p.y, radius * 1.9).fill({ color: p.glowColor, alpha: alpha * 0.34 });
          g.circle(p.x, p.y, radius).fill({ color: p.color, alpha: alpha * 0.96 });
          break;
        }
        case "spark": {
          const len = p.size * (1.8 - t * 0.9);
          const speed = Math.hypot(p.vx, p.vy);
          const nx = speed > 1 ? p.vx / speed : Math.cos(p.rotation);
          const ny = speed > 1 ? p.vy / speed : Math.sin(p.rotation);
          g.moveTo(p.x - nx * len, p.y - ny * len)
            .lineTo(p.x + nx * len * 0.6, p.y + ny * len * 0.6)
            .stroke({
              color: p.color,
              width: Math.max(1.2, p.size * 0.62 * (1 - t * 0.5)),
              alpha,
              cap: "round",
            });
          g.circle(p.x, p.y, Math.max(1, p.size * 0.42 * (1 - t * 0.45))).fill({
            color: p.glowColor,
            alpha: alpha * 0.9,
          });
          break;
        }
      }
    }
  }

  private renderSlashes(): void {
    const g = this.slashGraphics;
    for (let i = 0; i < this.slashes.length; i++) {
      const s = this.slashes[i];
      if (s === undefined || !s.active) {
        continue;
      }
      const t = Math.min(1, s.ageMs / s.maxAgeMs);
      const eased = easeOutCubic(t);
      const alpha = 1 - t * t;
      const sweep = 1.65;
      const startAngle = s.angle - sweep * 0.5;
      const endAngle = startAngle + sweep * Math.min(1, 0.35 + eased * 0.85);
      const radius = s.radius * (0.85 + eased * 0.25);

      const arcStartX = s.x + radius * Math.cos(startAngle);
      const arcStartY = s.y + radius * Math.sin(startAngle);
      g.moveTo(arcStartX, arcStartY);
      g.arc(s.x, s.y, radius, startAngle, endAngle).stroke({
        color: s.glowColor,
        width: Math.max(2, 13 * (1 - t * 0.72)),
        alpha: alpha * 0.55,
        cap: "round",
      });
      g.moveTo(arcStartX, arcStartY);
      g.arc(s.x, s.y, radius, startAngle, endAngle).stroke({
        color: s.color,
        width: Math.max(1.2, 5.5 * (1 - t * 0.65)),
        alpha: alpha * 0.98,
        cap: "round",
      });
    }
  }

  private allocParticle(): ParticleSlot {
    const slot = this.particles[this.particleCursor] ?? createParticleSlot();
    this.particleCursor = (this.particleCursor + 1) % this.particles.length;
    slot.active = true;
    return slot;
  }

  private allocBeam(): BeamSlot {
    const slot = this.beams[this.beamCursor] ?? createBeamSlot();
    this.beamCursor = (this.beamCursor + 1) % this.beams.length;
    slot.active = true;
    return slot;
  }

  private allocArc(): ArcSlot {
    const slot = this.arcs[this.arcCursor] ?? createArcSlot();
    this.arcCursor = (this.arcCursor + 1) % this.arcs.length;
    slot.active = true;
    return slot;
  }

  private allocShockwave(): ShockwaveSlot {
    const slot = this.shockwaves[this.shockwaveCursor] ?? createShockwaveSlot();
    this.shockwaveCursor = (this.shockwaveCursor + 1) % this.shockwaves.length;
    slot.active = true;
    return slot;
  }

  private allocSlash(): SlashSlot {
    const slot = this.slashes[this.slashCursor] ?? createSlashSlot();
    this.slashCursor = (this.slashCursor + 1) % this.slashes.length;
    slot.active = true;
    return slot;
  }
}
