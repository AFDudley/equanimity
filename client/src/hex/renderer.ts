import { Application, Container, Graphics, Text, type Ticker } from "pixi.js";
import type { BattleHexSurface, HexInteractionEvent } from "../contracts";
import type {
  BattleSnapshotView,
  BattleUnitView,
  HexDto,
  PlyAction,
} from "../generated/equanimity_wire";
import { HexCamera } from "./camera";
import {
  MAX_STONE_WEIGHT,
  darkenColor,
  directionAngleRad,
  elementColor,
  hexCornerPoints,
  hexKey,
  hexToPixel,
  lightenColor,
  nescientFootprintHexes,
  pixelToHex,
  stoneToColor,
  stoneWeight,
  type Point2D,
} from "./geometry";

export type HighlightKind = "move" | "attack" | "sextant";

export interface PixiHexSurfaceOptions {
  readonly container: HTMLElement;
  readonly hexSize?: number;
  readonly backgroundColor?: number;
}

interface PendingPreview {
  readonly hexKey: string;
  readonly hex: HexDto;
  readonly action: PlyAction;
}

const DEFAULT_HEX_SIZE = 34;
const DEFAULT_BACKGROUND_COLOR = 0x0f141c;

const HIGHLIGHT_STYLES: Readonly<Record<HighlightKind, { readonly fill: number; readonly fillAlpha: number; readonly stroke: number; readonly strokeAlpha: number }>> = {
  move: { fill: 0x2dd4bf, fillAlpha: 0.28, stroke: 0x5eead4, strokeAlpha: 0.92 },
  attack: { fill: 0xf43f5e, fillAlpha: 0.3, stroke: 0xfda4af, strokeAlpha: 0.95 },
  sextant: { fill: 0xf59e0b, fillAlpha: 0.26, stroke: 0xfcd34d, strokeAlpha: 0.95 },
};

const SIDE_ACCENT: Readonly<Record<BattleUnitView["side"], number>> = {
  attacker: 0xf5d08a,
  defender: 0xa8d8ff,
};

function hpRatioColor(ratio: number): number {
  if (ratio >= 0.6) {
    return 0x4ade80;
  }
  if (ratio >= 0.3) {
    return 0xfbbf24;
  }
  return 0xf87171;
}

function regularHexPoints(cx: number, cy: number, radius: number): Point2D[] {
  const [p0, p1, p2, p3, p4, p5] = hexCornerPoints(cx, cy, radius);
  return [p0, p1, p2, p3, p4, p5];
}

function rotatePoint(cx: number, cy: number, localX: number, localY: number, angleRad: number): Point2D {
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  return {
    x: cx + localX * c - localY * s,
    y: cy + localX * s + localY * c,
  };
}

/**
 * Mobile-first PixiJS v8 tactical hex battle surface implementing `BattleHexSurface`.
 * Scene layers: `tileLayer` -> `highlightLayer` -> `unitLayer` -> `overlayLayer`.
 */
export class PixiHexSurface implements BattleHexSurface {
  private readonly host: HTMLElement;
  private readonly hexSize: number;
  private readonly backgroundColor: number;
  private readonly camera = new HexCamera();

  private readonly app = new Application();
  private readonly worldContainer = new Container();
  private readonly tileLayer = new Container();
  private readonly highlightLayer = new Container();
  private readonly unitLayer = new Container();
  private readonly overlayLayer = new Container();

  private readonly tileGraphics = new Graphics();
  private readonly highlightGraphics: Readonly<Record<HighlightKind, Graphics>> = {
    sextant: new Graphics(),
    move: new Graphics(),
    attack: new Graphics(),
  };
  private readonly overlayGraphics = new Graphics();

  private readonly highlights: Record<HighlightKind, Map<string, HexDto>> = {
    move: new Map<string, HexDto>(),
    attack: new Map<string, HexDto>(),
    sextant: new Map<string, HexDto>(),
  };

  private readonly listeners = new Set<(ev: HexInteractionEvent) => void>();
  private readonly unitAtHex = new Map<string, BattleUnitView>();
  private readonly unitById = new Map<number, BattleUnitView>();

  private snapshot: BattleSnapshotView | null = null;
  private lastTileSignature = "";
  private activeUnitHalo: Graphics | null = null;
  private pulseTimeSec = 0;

  private selectedUnitId: number | null = null;
  private hoveredHex: HexDto | null = null;
  private hoveredKey: string | null = null;
  private pendingPreview: PendingPreview | null = null;

  private viewportWidth = 0;
  private viewportHeight = 0;
  private initialized = false;
  private destroyed = false;
  private cameraFitted = false;
  private readonly initPromise: Promise<void>;

  private boundPointerDown: ((e: PointerEvent) => void) | null = null;
  private boundPointerMove: ((e: PointerEvent) => void) | null = null;
  private boundPointerUp: ((e: PointerEvent) => void) | null = null;
  private boundPointerCancel: ((e: PointerEvent) => void) | null = null;
  private boundPointerLeave: (() => void) | null = null;
  private boundWheel: ((e: WheelEvent) => void) | null = null;
  private boundTick: ((ticker: Ticker) => void) | null = null;

  constructor(options: PixiHexSurfaceOptions) {
    this.host = options.container;
    this.hexSize = options.hexSize ?? DEFAULT_HEX_SIZE;
    this.backgroundColor = options.backgroundColor ?? DEFAULT_BACKGROUND_COLOR;

    this.tileLayer.label = "tileLayer";
    this.highlightLayer.label = "highlightLayer";
    this.unitLayer.label = "unitLayer";
    this.overlayLayer.label = "overlayLayer";
    this.worldContainer.label = "worldContainer";

    this.tileLayer.addChild(this.tileGraphics);
    this.highlightLayer.addChild(
      this.highlightGraphics.sextant,
      this.highlightGraphics.move,
      this.highlightGraphics.attack,
    );
    this.overlayLayer.addChild(this.overlayGraphics);

    this.worldContainer.addChild(
      this.tileLayer,
      this.highlightLayer,
      this.unitLayer,
      this.overlayLayer,
    );

    this.viewportWidth = Math.max(1, this.host.clientWidth || window.innerWidth || 800);
    this.viewportHeight = Math.max(1, this.host.clientHeight || window.innerHeight || 600);

    this.initPromise = this.initialize().catch((err: unknown) => {
      console.error("[Equanimity] PixiJS initialization failed:", err);
    });
  }

  /** Resolves once the PixiJS v8 WebGL/WebGPU renderer and canvas have mounted. */
  ready(): Promise<void> {
    return this.initPromise;
  }

  renderSnapshot(snapshot: BattleSnapshotView): void {
    if (this.destroyed) {
      return;
    }

    const previousMatchId = this.snapshot?.matchId;
    this.snapshot = snapshot;

    // Reset stale preview whenever board state advances.
    this.pendingPreview = null;

    if (previousMatchId !== undefined && previousMatchId !== snapshot.matchId) {
      this.selectedUnitId = null;
      this.cameraFitted = false;
    }

    if (this.selectedUnitId !== null && !snapshot.units.some((u) => u.id === this.selectedUnitId)) {
      this.selectedUnitId = null;
    }

    this.rebuildUnitIndex(snapshot);

    if (!this.initialized) {
      return;
    }

    if (!this.cameraFitted) {
      this.camera.fitRadius8(this.viewportWidth, this.viewportHeight, this.hexSize);
      this.camera.applyTo(this.worldContainer);
      this.cameraFitted = true;
    }

    this.redrawTiles(snapshot);
    this.redrawUnits(snapshot);
    this.redrawOverlay();
  }

  setHighlightedHexes(hexes: readonly HexDto[], kind: HighlightKind): void {
    if (this.destroyed) {
      return;
    }

    const bucket = this.highlights[kind];
    bucket.clear();
    for (const hex of hexes) {
      bucket.set(hexKey(hex), hex);
    }

    if (this.pendingPreview !== null) {
      const stillHighlighted =
        this.highlights.move.has(this.pendingPreview.hexKey) ||
        this.highlights.attack.has(this.pendingPreview.hexKey) ||
        this.highlights.sextant.has(this.pendingPreview.hexKey);
      if (!stillHighlighted) {
        this.pendingPreview = null;
      }
    }

    if (!this.initialized) {
      return;
    }

    this.redrawHighlightKind(kind);
    this.redrawOverlay();
  }

  onInteraction(listener: (ev: HexInteractionEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  resize(width: number, height: number): void {
    if (this.destroyed) {
      return;
    }
    const safeW = Math.max(1, Math.floor(width));
    const safeH = Math.max(1, Math.floor(height));
    this.viewportWidth = safeW;
    this.viewportHeight = safeH;

    if (!this.initialized) {
      return;
    }

    this.app.renderer.resize(safeW, safeH);
    if (!this.cameraFitted) {
      this.camera.fitRadius8(safeW, safeH, this.hexSize);
      this.cameraFitted = true;
    } else {
      this.camera.setViewport(safeW, safeH, this.hexSize);
    }
    this.camera.applyTo(this.worldContainer);
  }

  destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    this.listeners.clear();
    this.unitAtHex.clear();
    this.unitById.clear();
    this.highlights.move.clear();
    this.highlights.attack.clear();
    this.highlights.sextant.clear();
    this.pendingPreview = null;
    this.hoveredHex = null;
    this.hoveredKey = null;
    this.activeUnitHalo = null;

    if (!this.initialized) {
      return;
    }

    this.detachInputListeners();
    if (this.boundTick !== null) {
      this.app.ticker.remove(this.boundTick);
      this.boundTick = null;
    }

    this.clearUnitLayer();
    this.app.destroy({ removeView: true }, { children: true, texture: true });
    this.initialized = false;
  }

  private async initialize(): Promise<void> {
    const resolution = Math.min(window.devicePixelRatio || 1, 2);
    await this.app.init({
      width: this.viewportWidth,
      height: this.viewportHeight,
      backgroundColor: this.backgroundColor,
      antialias: true,
      autoDensity: true,
      resolution,
    });

    if (this.destroyed) {
      this.app.destroy({ removeView: true }, { children: true, texture: true });
      return;
    }

    const canvas = this.app.canvas;
    canvas.style.display = "block";
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    canvas.style.touchAction = "none";
    canvas.style.userSelect = "none";

    this.host.appendChild(canvas);
    this.app.stage.addChild(this.worldContainer);

    this.camera.fitRadius8(this.viewportWidth, this.viewportHeight, this.hexSize);
    this.camera.applyTo(this.worldContainer);
    this.cameraFitted = true;

    this.initialized = true;
    this.attachInputListeners(canvas);

    this.boundTick = (ticker: Ticker): void => {
      if (this.destroyed) {
        return;
      }
      this.camera.update(ticker.deltaMS);
      this.camera.applyTo(this.worldContainer);
      this.pulseTimeSec += ticker.deltaMS * 0.001;
      if (this.activeUnitHalo !== null) {
        const pulse = 0.65 + 0.35 * Math.sin(this.pulseTimeSec * 4.2);
        this.activeUnitHalo.alpha = pulse;
      }
    };
    this.app.ticker.add(this.boundTick);

    if (this.snapshot !== null) {
      this.redrawTiles(this.snapshot);
      this.redrawUnits(this.snapshot);
    } else {
      this.drawEmptyLattice();
    }
    this.redrawHighlightKind("sextant");
    this.redrawHighlightKind("move");
    this.redrawHighlightKind("attack");
    this.redrawOverlay();
  }

  private drawEmptyLattice(): void {
    const g = this.tileGraphics;
    g.clear();
    const outerR = this.hexSize * 0.965;
    for (let x = -8; x <= 8; x++) {
      for (let z = -8; z <= 8; z++) {
        const y = -x - z;
        if (Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) > 8) {
          continue;
        }
        const center = hexToPixel({ x, y, z }, this.hexSize);
        const outer = hexCornerPoints(center.x, center.y, outerR);
        g.poly([outer[0], outer[1], outer[2], outer[3], outer[4], outer[5]]);
        g.fill({ color: 0x1a2230, alpha: 0.92 });
        g.stroke({ color: 0x384963, width: 1.4, alpha: 0.95 });
      }
    }
  }

  private attachInputListeners(canvas: HTMLCanvasElement): void {
    const localPoint = (e: PointerEvent | WheelEvent): Point2D => {
      const rect = canvas.getBoundingClientRect();
      return {
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
      };
    };

    this.boundPointerDown = (e: PointerEvent): void => {
      canvas.setPointerCapture(e.pointerId);
      const pt = localPoint(e);
      this.camera.onPointerDown(e.pointerId, pt.x, pt.y, performance.now());
    };

    this.boundPointerMove = (e: PointerEvent): void => {
      const pt = localPoint(e);
      this.camera.onPointerMove(e.pointerId, pt.x, pt.y, performance.now());

      if (e.pointerType === "mouse" && !this.camera.isDragging()) {
        const world = this.camera.screenToWorld(pt.x, pt.y);
        const hex = pixelToHex(world.x, world.y, this.hexSize);
        this.setHoveredHex(hex);
      }
    };

    this.boundPointerUp = (e: PointerEvent): void => {
      if (canvas.hasPointerCapture(e.pointerId)) {
        canvas.releasePointerCapture(e.pointerId);
      }
      const pt = localPoint(e);
      const tapPoint = this.camera.onPointerUp(e.pointerId, pt.x, pt.y);
      if (tapPoint !== null) {
        this.handleTap(tapPoint.x, tapPoint.y);
      }
    };

    this.boundPointerCancel = (e: PointerEvent): void => {
      if (canvas.hasPointerCapture(e.pointerId)) {
        canvas.releasePointerCapture(e.pointerId);
      }
      this.camera.onPointerCancel(e.pointerId);
    };

    this.boundPointerLeave = (): void => {
      this.setHoveredHex(null);
    };

    this.boundWheel = (e: WheelEvent): void => {
      e.preventDefault();
      const pt = localPoint(e);
      this.camera.onWheel(pt.x, pt.y, e.deltaY);
    };

    canvas.addEventListener("pointerdown", this.boundPointerDown);
    canvas.addEventListener("pointermove", this.boundPointerMove);
    canvas.addEventListener("pointerup", this.boundPointerUp);
    canvas.addEventListener("pointercancel", this.boundPointerCancel);
    canvas.addEventListener("pointerleave", this.boundPointerLeave);
    canvas.addEventListener("wheel", this.boundWheel, { passive: false });
  }

  private detachInputListeners(): void {
    const canvas = this.app.canvas;
    if (this.boundPointerDown !== null) {
      canvas.removeEventListener("pointerdown", this.boundPointerDown);
      this.boundPointerDown = null;
    }
    if (this.boundPointerMove !== null) {
      canvas.removeEventListener("pointermove", this.boundPointerMove);
      this.boundPointerMove = null;
    }
    if (this.boundPointerUp !== null) {
      canvas.removeEventListener("pointerup", this.boundPointerUp);
      this.boundPointerUp = null;
    }
    if (this.boundPointerCancel !== null) {
      canvas.removeEventListener("pointercancel", this.boundPointerCancel);
      this.boundPointerCancel = null;
    }
    if (this.boundPointerLeave !== null) {
      canvas.removeEventListener("pointerleave", this.boundPointerLeave);
      this.boundPointerLeave = null;
    }
    if (this.boundWheel !== null) {
      canvas.removeEventListener("wheel", this.boundWheel);
      this.boundWheel = null;
    }
  }

  private setHoveredHex(hex: HexDto | null): void {
    const nextKey = hex === null ? null : hexKey(hex);
    if (nextKey === this.hoveredKey) {
      return;
    }
    this.hoveredHex = hex;
    this.hoveredKey = nextKey;
    this.emit({ tag: "hoverHex", hex });
    if (this.initialized) {
      this.redrawOverlay();
    }
  }

  private handleTap(screenX: number, screenY: number): void {
    const world = this.camera.screenToWorld(screenX, screenY);
    const hex = pixelToHex(world.x, world.y, this.hexSize);

    if (hex === null) {
      this.pendingPreview = null;
      this.selectedUnitId = null;
      this.emit({ tag: "selectUnit", unitId: null });
      this.refreshSelectionVisuals();
      return;
    }

    const key = hexKey(hex);

    // Second tap on the previewed destination/target confirms immediately.
    if (this.pendingPreview !== null && this.pendingPreview.hexKey === key) {
      const confirmed = this.pendingPreview.action;
      this.pendingPreview = null;
      this.emit({ tag: "confirmAction", action: confirmed });
      this.redrawOverlay();
      return;
    }

    const inAttack = this.highlights.attack.has(key);
    const inSextant = this.highlights.sextant.has(key);
    const inMove = this.highlights.move.has(key);

    if (inAttack || inSextant) {
      const activeId = this.snapshot?.actionQueue[0] ?? null;
      const activeUnit = activeId === null ? undefined : this.unitById.get(activeId);
      let action: PlyAction = { tag: "targetSingle", target: hex };
      if (activeUnit !== undefined && activeUnit.weapon === "bow") {
        const dx = hex.x - activeUnit.pos.x;
        const dy = hex.y - activeUnit.pos.y;
        const dz = hex.z - activeUnit.pos.z;
        const dir =
          dz < 0 && dx >= 0 && dy > 0 ? "north"
          : dx > 0 && dy <= 0 && dz < 0 ? "northeast"
          : dy < 0 && dx > 0 && dz >= 0 ? "southeast"
          : dz > 0 && dx <= 0 && dy < 0 ? "south"
          : dx < 0 && dy >= 0 && dz > 0 ? "southwest"
          : "northwest";
        action = { tag: "targetBow", dir, targets: [hex] };
      }
      this.pendingPreview = { hexKey: key, hex, action };
      this.emit({ tag: "previewAction", action });
      this.redrawOverlay();
      return;
    }

    const occupant = this.unitAtHex.get(key);
    if (inMove && occupant === undefined) {
      const action: PlyAction = { tag: "move", dest: hex };
      this.pendingPreview = { hexKey: key, hex, action };
      this.emit({ tag: "previewAction", action });
      this.redrawOverlay();
      return;
    }

    this.pendingPreview = null;
    if (occupant !== undefined) {
      this.selectedUnitId = occupant.id;
      this.emit({ tag: "selectUnit", unitId: occupant.id });
    } else {
      this.selectedUnitId = null;
      this.emit({ tag: "selectUnit", unitId: null });
    }
    this.refreshSelectionVisuals();
  }

  private refreshSelectionVisuals(): void {
    if (!this.initialized) {
      return;
    }
    if (this.snapshot !== null) {
      this.redrawUnits(this.snapshot);
    }
    this.redrawOverlay();
  }

  private emit(ev: HexInteractionEvent): void {
    for (const listener of this.listeners) {
      listener(ev);
    }
  }

  private rebuildUnitIndex(snapshot: BattleSnapshotView): void {
    this.unitAtHex.clear();
    this.unitById.clear();

    for (const unit of snapshot.units) {
      this.unitById.set(unit.id, unit);
      if (unit.kind === "wildNescient") {
        for (const tile of nescientFootprintHexes(unit.pos, unit.facing)) {
          this.unitAtHex.set(hexKey(tile), unit);
        }
      } else {
        this.unitAtHex.set(hexKey(unit.pos), unit);
      }
    }
  }

  private redrawTiles(snapshot: BattleSnapshotView): void {
    const signature = `${snapshot.matchId}:${snapshot.seq}:${snapshot.tiles.length}:${snapshot.fieldPrimary}`;
    if (signature === this.lastTileSignature) {
      return;
    }
    this.lastTileSignature = signature;

    const g = this.tileGraphics;
    g.clear();

    const outerR = this.hexSize * 0.965;
    const innerR = this.hexSize * 0.68;

    // Subtle field-primary ambient rim beneath the crystal hex lattice.
    const fieldTint = elementColor(snapshot.fieldPrimary);

    for (const tile of snapshot.tiles) {
      const center = hexToPixel(tile.pos, this.hexSize);
      const baseColor = stoneToColor(tile.comp);
      const density = Math.min(1, stoneWeight(tile.comp) / MAX_STONE_WEIGHT);

      const outer = hexCornerPoints(center.x, center.y, outerR);
      const inner = hexCornerPoints(center.x, center.y, innerR);

      // Base hex silhouette.
      g.poly([outer[0], outer[1], outer[2], outer[3], outer[4], outer[5]]);
      g.fill({ color: baseColor });
      g.stroke({ color: lightenColor(baseColor, 0.22), width: 1.5, alpha: 0.72 });

      // Beveled crystalline edge facets (lit upper-left, shaded lower-right).
      const facetAlpha = 0.22 + density * 0.34;
      const litColor = lightenColor(baseColor, 0.36 + density * 0.2);
      const midColor = lightenColor(baseColor, 0.08);
      const shadeColor = darkenColor(baseColor, 0.36);

      const facetColors = [midColor, shadeColor, shadeColor, midColor, litColor, litColor] as const;
      for (let i = 0; i < 6; i++) {
        const next = (i + 1) % 6;
        const o0 = outer[i];
        const o1 = outer[next];
        const i1 = inner[next];
        const i0 = inner[i];
        const fc = facetColors[i];
        if (o0 === undefined || o1 === undefined || i1 === undefined || i0 === undefined || fc === undefined) {
          continue;
        }
        g.poly([o0, o1, i1, i0]);
        g.fill({ color: fc, alpha: facetAlpha });
      }

      // Inner crystal crown sheen proportional to tile armor weight.
      g.poly([inner[0], inner[1], inner[2], inner[3], inner[4], inner[5]]);
      g.fill({ color: lightenColor(baseColor, 0.14 + density * 0.18), alpha: 0.16 + density * 0.28 });

      if (density > 0.12) {
        // Specular diagonal glint proportional to density.
        g.moveTo(inner[4].x, inner[4].y);
        g.lineTo(inner[5].x, inner[5].y);
        g.lineTo(inner[0].x, inner[0].y);
        g.stroke({ color: lightenColor(fieldTint, 0.55), width: 1, alpha: 0.14 + density * 0.34 });
      }
    }
  }

  private redrawHighlightKind(kind: HighlightKind): void {
    const g = this.highlightGraphics[kind];
    g.clear();

    const bucket = this.highlights[kind];
    if (bucket.size === 0) {
      return;
    }

    const style = HIGHLIGHT_STYLES[kind];
    const radius = kind === "sextant" ? this.hexSize * 0.88 : this.hexSize * 0.91;

    for (const hex of bucket.values()) {
      const center = hexToPixel(hex, this.hexSize);
      g.poly(regularHexPoints(center.x, center.y, radius));
      g.fill({ color: style.fill, alpha: style.fillAlpha });
      g.stroke({
        color: style.stroke,
        width: kind === "attack" ? 2.4 : 2.0,
        alpha: style.strokeAlpha,
      });

      if (kind === "attack") {
        // Crisp inner corner cross-ticks distinguish attack targets on small screens.
        const r = this.hexSize * 0.38;
        g.moveTo(center.x - r, center.y - r * 0.4);
        g.lineTo(center.x - r * 0.55, center.y - r * 0.85);
        g.moveTo(center.x + r, center.y + r * 0.4);
        g.lineTo(center.x + r * 0.55, center.y + r * 0.85);
        g.stroke({ color: style.stroke, width: 1.5, alpha: 0.72 });
      }
    }
  }

  private clearUnitLayer(): void {
    this.activeUnitHalo = null;
    const removed = this.unitLayer.removeChildren();
    for (const child of removed) {
      child.destroy({ children: true, texture: true });
    }
  }

  private redrawUnits(snapshot: BattleSnapshotView): void {
    this.clearUnitLayer();

    const activeUnitId = snapshot.actionQueue[0] ?? null;

    // Draw wildNescient bodies first so smaller riders/scients remain legible on overlaps.
    const sorted = [...snapshot.units].sort((a, b) => {
      const rank = (k: BattleUnitView["kind"]): number => (k === "wildNescient" ? 0 : k === "mounted" ? 1 : 2);
      return rank(a.kind) - rank(b.kind);
    });

    for (const unit of sorted) {
      const isActive = unit.id === activeUnitId;
      const isSelected = unit.id === this.selectedUnitId;
      const node = this.buildUnitNode(unit, isActive, isSelected);
      this.unitLayer.addChild(node);
    }
  }

  private buildUnitNode(unit: BattleUnitView, isActive: boolean, isSelected: boolean): Container {
    const group = new Container();
    const center = hexToPixel(unit.pos, this.hexSize);
    const elemHex = elementColor(unit.primary);
    const bodyHex = stoneToColor(unit.comp);
    const sideHex = SIDE_ACCENT[unit.side];
    const facingAngle = directionAngleRad(unit.facing);
    const hpRatio = unit.maxHp > 0 ? Math.max(0, Math.min(1, unit.hp / unit.maxHp)) : 0;

    if (isActive) {
      const halo = new Graphics();
      const haloRadius = unit.kind === "wildNescient" ? this.hexSize * 1.15 : this.hexSize * 0.86;
      halo.circle(center.x, center.y, haloRadius);
      halo.stroke({ color: 0xfff3b0, width: 3.2, alpha: 0.9 });
      halo.circle(center.x, center.y, haloRadius + 4.5);
      halo.stroke({ color: elemHex, width: 1.5, alpha: 0.48 });
      this.activeUnitHalo = halo;
      group.addChild(halo);
    }

    if (isSelected) {
      const sel = new Graphics();
      sel.poly(regularHexPoints(center.x, center.y, this.hexSize * 0.89));
      sel.stroke({ color: 0xffffff, width: 2.2, alpha: 0.95 });
      group.addChild(sel);
    }

    const g = new Graphics();

    if (unit.kind === "wildNescient") {
      this.drawWildNescient(g, unit, center, bodyHex, elemHex, sideHex, facingAngle);
    } else if (unit.kind === "mounted") {
      this.drawMounted(g, center, bodyHex, elemHex, sideHex, facingAngle);
    } else {
      this.drawScient(g, center, bodyHex, elemHex, sideHex, facingAngle);
    }

    // Radial HP ring arc around the unit anchor hex.
    const ringR = unit.kind === "wildNescient" ? this.hexSize * 0.64 : this.hexSize * 0.58;
    const startAngle = -Math.PI / 2;
    g.circle(center.x, center.y, ringR);
    g.stroke({ color: 0x0b1017, width: 4.4, alpha: 0.85 });
    if (hpRatio > 0) {
      g.moveTo(
        center.x + ringR * Math.cos(startAngle),
        center.y + ringR * Math.sin(startAngle),
      );
      g.arc(center.x, center.y, ringR, startAngle, startAngle + Math.PI * 2 * hpRatio);
      g.stroke({ color: hpRatioColor(hpRatio), width: 2.6, cap: "round", alpha: 0.98 });
    }

    // Facing chevron oriented strictly along the Lean stepVector projection.
    const fDist = this.hexSize * 0.72;
    const tip = rotatePoint(center.x, center.y, fDist + 5.5, 0, facingAngle);
    const wingL = rotatePoint(center.x, center.y, fDist - 2.5, -5, facingAngle);
    const wingR = rotatePoint(center.x, center.y, fDist - 2.5, 5, facingAngle);
    g.poly([tip, wingL, wingR]);
    g.fill({ color: sideHex });
    g.stroke({ color: 0x0b1017, width: 1 });

    // Elemental primary crest gem.
    const gemX = center.x;
    const gemY = center.y + this.hexSize * 0.42;
    g.poly([
      { x: gemX, y: gemY - 5 },
      { x: gemX + 4.5, y: gemY },
      { x: gemX, y: gemY + 5 },
      { x: gemX - 4.5, y: gemY },
    ]);
    g.fill({ color: elemHex });
    g.stroke({ color: 0x0b1017, width: 1.2 });

    group.addChild(g);

    // Compact numeric HP pill below crest for quick mobile readability.
    const hpText = new Text({
      text: `${unit.hp}`,
      style: {
        fontFamily: "system-ui, -apple-system, sans-serif",
        fontSize: Math.max(9, Math.round(this.hexSize * 0.3)),
        fontWeight: "700",
        fill: 0xf8fafc,
        stroke: { color: 0x090d14, width: 3 },
      },
    });
    hpText.anchor.set(0.5, 0.5);
    hpText.position.set(center.x, center.y - this.hexSize * 0.62);
    group.addChild(hpText);

    return group;
  }

  private drawScient(
    g: Graphics,
    center: Point2D,
    bodyHex: number,
    elemHex: number,
    sideHex: number,
    facingAngle: number,
  ): void {
    const s = this.hexSize;
    // Shadow disc.
    g.circle(center.x, center.y + 3, s * 0.42);
    g.fill({ color: 0x000000, alpha: 0.36 });

    // Shielded diamond cloak silhouette.
    const cloak = [
      rotatePoint(center.x, center.y, s * 0.46, 0, facingAngle),
      rotatePoint(center.x, center.y, -s * 0.08, -s * 0.34, facingAngle),
      rotatePoint(center.x, center.y, -s * 0.44, -s * 0.16, facingAngle),
      rotatePoint(center.x, center.y, -s * 0.44, s * 0.16, facingAngle),
      rotatePoint(center.x, center.y, -s * 0.08, s * 0.34, facingAngle),
    ];
    g.poly(cloak);
    g.fill({ color: darkenColor(bodyHex, 0.18) });
    g.stroke({ color: sideHex, width: 2 });

    // Inner helm/shoulder crest.
    g.circle(center.x, center.y, s * 0.2);
    g.fill({ color: lightenColor(elemHex, 0.22) });
    g.stroke({ color: 0x0b1017, width: 1.4 });
  }

  private drawMounted(
    g: Graphics,
    center: Point2D,
    bodyHex: number,
    elemHex: number,
    sideHex: number,
    facingAngle: number,
  ): void {
    const s = this.hexSize;
    // Shadow disc.
    g.circle(center.x, center.y + 3.5, s * 0.56);
    g.fill({ color: 0x000000, alpha: 0.42 });

    // Lower armored mount chassis (broad hexagonal beast frame).
    const mount = [
      rotatePoint(center.x, center.y, s * 0.56, 0, facingAngle),
      rotatePoint(center.x, center.y, s * 0.18, -s * 0.46, facingAngle),
      rotatePoint(center.x, center.y, -s * 0.48, -s * 0.38, facingAngle),
      rotatePoint(center.x, center.y, -s * 0.58, 0, facingAngle),
      rotatePoint(center.x, center.y, -s * 0.48, s * 0.38, facingAngle),
      rotatePoint(center.x, center.y, s * 0.18, s * 0.46, facingAngle),
    ];
    g.poly(mount);
    g.fill({ color: darkenColor(bodyHex, 0.32) });
    g.stroke({ color: sideHex, width: 2.2 });

    // Upper rider chevron banner clearly separating mounted from solo scient.
    const rider = [
      rotatePoint(center.x, center.y, s * 0.36, 0, facingAngle),
      rotatePoint(center.x, center.y, -s * 0.2, -s * 0.26, facingAngle),
      rotatePoint(center.x, center.y, -s * 0.08, 0, facingAngle),
      rotatePoint(center.x, center.y, -s * 0.2, s * 0.26, facingAngle),
    ];
    g.poly(rider);
    g.fill({ color: lightenColor(elemHex, 0.2) });
    g.stroke({ color: 0xffffff, width: 1.4 });
  }

  private drawWildNescient(
    g: Graphics,
    unit: BattleUnitView,
    headCenter: Point2D,
    bodyHex: number,
    elemHex: number,
    sideHex: number,
    facingAngle: number,
  ): void {
    const s = this.hexSize;
    const footprint = nescientFootprintHexes(unit.pos, unit.facing);

    // 4-hex carapace plates linking tail, flanks, and head.
    for (let i = 0; i < footprint.length; i++) {
      const hex = footprint[i];
      if (hex === undefined) {
        continue;
      }
      const p = hexToPixel(hex, s);
      const plateR = i === 0 ? s * 0.84 : s * 0.72;
      g.poly(regularHexPoints(p.x, p.y, plateR));
      g.fill({ color: darkenColor(bodyHex, i === 0 ? 0.18 : 0.4), alpha: i === 0 ? 0.92 : 0.78 });
      g.stroke({ color: elemHex, width: i === 0 ? 2.6 : 1.6, alpha: i === 0 ? 0.95 : 0.72 });

      if (i > 0) {
        g.moveTo(headCenter.x, headCenter.y);
        g.lineTo(p.x, p.y);
        g.stroke({ color: lightenColor(elemHex, 0.25), width: 3.2, alpha: 0.45 });
      }
    }

    // Horned crown head crest anchored on `unit.pos`.
    const head = [
      rotatePoint(headCenter.x, headCenter.y, s * 0.56, 0, facingAngle),
      rotatePoint(headCenter.x, headCenter.y, s * 0.14, -s * 0.44, facingAngle),
      rotatePoint(headCenter.x, headCenter.y, -s * 0.34, -s * 0.24, facingAngle),
      rotatePoint(headCenter.x, headCenter.y, -s * 0.46, 0, facingAngle),
      rotatePoint(headCenter.x, headCenter.y, -s * 0.34, s * 0.24, facingAngle),
      rotatePoint(headCenter.x, headCenter.y, s * 0.14, s * 0.44, facingAngle),
    ];
    g.poly(head);
    g.fill({ color: darkenColor(bodyHex, 0.08) });
    g.stroke({ color: sideHex, width: 2.2 });
  }

  private redrawOverlay(): void {
    const g = this.overlayGraphics;
    g.clear();

    if (this.hoveredHex !== null) {
      const c = hexToPixel(this.hoveredHex, this.hexSize);
      g.poly(regularHexPoints(c.x, c.y, this.hexSize * 0.95));
      g.stroke({ color: 0xe2e8f0, width: 1.8, alpha: 0.72 });
    }

    if (this.pendingPreview !== null) {
      const destCenter = hexToPixel(this.pendingPreview.hex, this.hexSize);
      const isAttack = this.pendingPreview.action.tag !== "move";
      const accent = isAttack ? 0xfda4af : 0x5eead4;

      g.poly(regularHexPoints(destCenter.x, destCenter.y, this.hexSize * 0.98));
      g.fill({ color: accent, alpha: 0.2 });
      g.stroke({ color: 0xffffff, width: 2.8, alpha: 0.98 });

      const originId = this.selectedUnitId ?? this.snapshot?.actionQueue[0] ?? null;
      const originUnit = originId === null ? undefined : this.unitById.get(originId);
      if (originUnit !== undefined) {
        const originCenter = hexToPixel(originUnit.pos, this.hexSize);
        const dx = destCenter.x - originCenter.x;
        const dy = destCenter.y - originCenter.y;
        const len = Math.hypot(dx, dy);
        if (len > 4) {
          const angle = Math.atan2(dy, dx);
          g.moveTo(originCenter.x, originCenter.y);
          g.lineTo(destCenter.x, destCenter.y);
          g.stroke({ color: accent, width: 3.4, cap: "round", alpha: 0.85 });

          const tip = { x: destCenter.x, y: destCenter.y };
          const left = rotatePoint(tip.x, tip.y, -11, -6.5, angle);
          const right = rotatePoint(tip.x, tip.y, -11, 6.5, angle);
          g.poly([tip, left, right]);
          g.fill({ color: 0xffffff });
        }
      }
    }
  }
}
