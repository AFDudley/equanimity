import { boardWorldBounds, type Point2D } from "./geometry";

export const MIN_ZOOM = 0.45;
export const MAX_ZOOM = 2.6;
export const TAP_MOVE_THRESHOLD_PX = 8;

const ZOOM_SMOOTHING_RATE = 0.018;
const INERTIA_DECAY_PER_MS = 0.0065;
const VELOCITY_STOP_EPSILON = 0.01;
const FIT_MARGIN_RATIO = 0.92;
const WHEEL_ZOOM_SENSITIVITY = 0.0014;
const PAN_MARGIN_FACTOR = 0.72;

export interface CameraTransform {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

export interface CameraTarget {
  x: number;
  y: number;
  readonly scale: {
    set(x: number, y?: number): void;
  };
}

interface ActivePointer {
  x: number;
  y: number;
}

interface SingleGestureState {
  readonly startX: number;
  readonly startY: number;
  maxDisplacement: number;
  multiTouchSeen: boolean;
  lastMoveMs: number;
}

interface PinchState {
  lastMidX: number;
  lastMidY: number;
  lastDist: number;
}

function clamp(value: number, min: number, max: number): number {
  if (value <= min) {
    return min;
  }
  if (value >= max) {
    return max;
  }
  return value;
}

function distance(ax: number, ay: number, bx: number, by: number): number {
  return Math.hypot(bx - ax, by - ay);
}

/**
 * Interactive 2D camera supporting desktop wheel zoom + drag pan,
 * mobile two-finger pinch-zoom + drag pan, inertial pan damping,
 * and a strict `< 8px` tap-vs-drag threshold so taps never misfire during pan.
 */
export class HexCamera {
  private x = 0;
  private y = 0;
  private zoom = 1;
  private targetZoom = 1;
  private anchorScreenX = 0;
  private anchorScreenY = 0;
  private zoomAnimating = false;

  private vx = 0;
  private vy = 0;

  private viewportWidth = 1;
  private viewportHeight = 1;
  private boardHalfWidth = 600;
  private boardHalfHeight = 600;

  private readonly pointers = new Map<number, ActivePointer>();
  private gesture: SingleGestureState | null = null;
  private pinch: PinchState | null = null;

  getTransform(): CameraTransform {
    return { x: this.x, y: this.y, zoom: this.zoom };
  }

  screenToWorld(sx: number, sy: number): Point2D {
    return {
      x: (sx - this.x) / this.zoom,
      y: (sy - this.y) / this.zoom,
    };
  }

  worldToScreen(wx: number, wy: number): Point2D {
    return {
      x: wx * this.zoom + this.x,
      y: wy * this.zoom + this.y,
    };
  }

  /** Fits the full radius-8 pointy-top board cleanly inside `(width, height)`. */
  fitRadius8(width: number, height: number, hexSize: number): void {
    const safeW = Math.max(1, width);
    const safeH = Math.max(1, height);
    const bounds = boardWorldBounds(Math.max(1, hexSize));

    this.viewportWidth = safeW;
    this.viewportHeight = safeH;
    this.boardHalfWidth = bounds.width * 0.5;
    this.boardHalfHeight = bounds.height * 0.5;

    const zoomX = (safeW * FIT_MARGIN_RATIO) / bounds.width;
    const zoomY = (safeH * FIT_MARGIN_RATIO) / bounds.height;
    const fitted = clamp(Math.min(zoomX, zoomY), MIN_ZOOM, MAX_ZOOM);

    this.zoom = fitted;
    this.targetZoom = fitted;
    this.zoomAnimating = false;
    this.x = safeW * 0.5;
    this.y = safeH * 0.5;
    this.vx = 0;
    this.vy = 0;
  }

  setViewport(width: number, height: number, hexSize: number): void {
    const safeW = Math.max(1, width);
    const safeH = Math.max(1, height);
    const bounds = boardWorldBounds(Math.max(1, hexSize));

    const dx = (safeW - this.viewportWidth) * 0.5;
    const dy = (safeH - this.viewportHeight) * 0.5;

    this.viewportWidth = safeW;
    this.viewportHeight = safeH;
    this.boardHalfWidth = bounds.width * 0.5;
    this.boardHalfHeight = bounds.height * 0.5;

    this.x += dx;
    this.y += dy;
    this.clampPan();
  }

  /** Adjusts zoom smoothly around `(screenX, screenY)`. */
  zoomAt(screenX: number, screenY: number, factor: number, immediate = false): void {
    if (!Number.isFinite(factor) || factor <= 0) {
      return;
    }
    const nextTarget = clamp(this.targetZoom * factor, MIN_ZOOM, MAX_ZOOM);
    if (immediate) {
      const worldBefore = this.screenToWorld(screenX, screenY);
      this.zoom = clamp(this.zoom * factor, MIN_ZOOM, MAX_ZOOM);
      this.targetZoom = this.zoom;
      this.zoomAnimating = false;
      this.x = screenX - worldBefore.x * this.zoom;
      this.y = screenY - worldBefore.y * this.zoom;
      this.clampPan();
      return;
    }

    this.targetZoom = nextTarget;
    this.anchorScreenX = screenX;
    this.anchorScreenY = screenY;
    this.zoomAnimating = true;
  }

  onWheel(screenX: number, screenY: number, deltaY: number): void {
    if (!Number.isFinite(deltaY) || deltaY === 0) {
      return;
    }
    const factor = Math.exp(-deltaY * WHEEL_ZOOM_SENSITIVITY);
    this.zoomAt(screenX, screenY, factor, false);
  }

  onPointerDown(pointerId: number, screenX: number, screenY: number, nowMs: number): void {
    this.pointers.set(pointerId, { x: screenX, y: screenY });
    this.vx = 0;
    this.vy = 0;

    if (this.pointers.size === 1) {
      this.gesture = {
        startX: screenX,
        startY: screenY,
        maxDisplacement: 0,
        multiTouchSeen: false,
        lastMoveMs: nowMs,
      };
      this.pinch = null;
      return;
    }

    if (this.gesture !== null) {
      this.gesture.multiTouchSeen = true;
    }

    const pair = this.firstTwoPointers();
    if (pair !== null) {
      const [a, b] = pair;
      this.pinch = {
        lastMidX: (a.x + b.x) * 0.5,
        lastMidY: (a.y + b.y) * 0.5,
        lastDist: Math.max(1, distance(a.x, a.y, b.x, b.y)),
      };
    }
  }

  onPointerMove(pointerId: number, screenX: number, screenY: number, nowMs: number): void {
    const prev = this.pointers.get(pointerId);
    if (prev === undefined) {
      return;
    }

    const prevX = prev.x;
    const prevY = prev.y;
    prev.x = screenX;
    prev.y = screenY;

    if (this.pointers.size >= 2) {
      const pair = this.firstTwoPointers();
      if (pair === null) {
        return;
      }
      const [a, b] = pair;
      const midX = (a.x + b.x) * 0.5;
      const midY = (a.y + b.y) * 0.5;
      const dist = Math.max(1, distance(a.x, a.y, b.x, b.y));

      if (this.pinch !== null) {
        this.x += midX - this.pinch.lastMidX;
        this.y += midY - this.pinch.lastMidY;
        const scaleFactor = dist / this.pinch.lastDist;
        this.zoomAt(midX, midY, scaleFactor, true);
      }

      this.pinch = {
        lastMidX: midX,
        lastMidY: midY,
        lastDist: dist,
      };
      return;
    }

    const gesture = this.gesture;
    if (gesture !== null) {
      const excursion = distance(gesture.startX, gesture.startY, screenX, screenY);
      if (excursion > gesture.maxDisplacement) {
        gesture.maxDisplacement = excursion;
      }

      if (gesture.maxDisplacement >= TAP_MOVE_THRESHOLD_PX) {
        const dx = screenX - prevX;
        const dy = screenY - prevY;
        this.x += dx;
        this.y += dy;
        this.clampPan();

        const dt = Math.max(1, nowMs - gesture.lastMoveMs);
        const instantVx = dx / dt;
        const instantVy = dy / dt;
        this.vx = this.vx * 0.45 + instantVx * 0.55;
        this.vy = this.vy * 0.45 + instantVy * 0.55;
      }
      gesture.lastMoveMs = nowMs;
    }
  }

  /**
   * Ends tracking for `pointerId`.
   * Returns `{ x, y }` iff the completed gesture was a clean single-finger tap
   * with total displacement strictly under `TAP_MOVE_THRESHOLD_PX` (8px).
   */
  onPointerUp(pointerId: number, screenX: number, screenY: number): Point2D | null {
    const tracked = this.pointers.get(pointerId);
    if (tracked === undefined) {
      return null;
    }

    this.pointers.delete(pointerId);

    if (this.pointers.size >= 2) {
      const pair = this.firstTwoPointers();
      if (pair !== null) {
        const [a, b] = pair;
        this.pinch = {
          lastMidX: (a.x + b.x) * 0.5,
          lastMidY: (a.y + b.y) * 0.5,
          lastDist: Math.max(1, distance(a.x, a.y, b.x, b.y)),
        };
      }
      return null;
    }

    if (this.pointers.size === 1) {
      this.pinch = null;
      this.vx = 0;
      this.vy = 0;
      return null;
    }

    this.pinch = null;
    const gesture = this.gesture;
    this.gesture = null;

    if (gesture === null) {
      return null;
    }

    const finalDist = distance(gesture.startX, gesture.startY, screenX, screenY);
    const maxDist = Math.max(gesture.maxDisplacement, finalDist);

    if (!gesture.multiTouchSeen && maxDist < TAP_MOVE_THRESHOLD_PX) {
      this.vx = 0;
      this.vy = 0;
      return { x: screenX, y: screenY };
    }

    return null;
  }

  onPointerCancel(pointerId: number): void {
    this.pointers.delete(pointerId);
    if (this.pointers.size < 2) {
      this.pinch = null;
    }
    if (this.pointers.size === 0) {
      this.gesture = null;
      this.vx = 0;
      this.vy = 0;
    }
  }

  isDragging(): boolean {
    return this.gesture !== null && (this.gesture.multiTouchSeen || this.gesture.maxDisplacement >= TAP_MOVE_THRESHOLD_PX);
  }

  /** Advances smooth zoom easing and inertial pan damping. */
  update(deltaMs: number): void {
    const dt = Math.max(0, Math.min(deltaMs, 64));
    if (dt === 0) {
      return;
    }

    if (this.zoomAnimating) {
      const alpha = 1 - Math.exp(-ZOOM_SMOOTHING_RATE * dt);
      const nextZoom = this.zoom + (this.targetZoom - this.zoom) * alpha;
      const worldBefore = this.screenToWorld(this.anchorScreenX, this.anchorScreenY);

      if (Math.abs(this.targetZoom - nextZoom) < 0.0008) {
        this.zoom = this.targetZoom;
        this.zoomAnimating = false;
      } else {
        this.zoom = nextZoom;
      }

      this.x = this.anchorScreenX - worldBefore.x * this.zoom;
      this.y = this.anchorScreenY - worldBefore.y * this.zoom;
      this.clampPan();
    }

    if (this.pointers.size === 0 && (this.vx !== 0 || this.vy !== 0)) {
      this.x += this.vx * dt;
      this.y += this.vy * dt;
      this.clampPan();

      const decay = Math.exp(-INERTIA_DECAY_PER_MS * dt);
      this.vx *= decay;
      this.vy *= decay;

      if (Math.hypot(this.vx, this.vy) < VELOCITY_STOP_EPSILON) {
        this.vx = 0;
        this.vy = 0;
      }
    }
  }

  applyTo(target: CameraTarget): void {
    target.x = this.x;
    target.y = this.y;
    target.scale.set(this.zoom, this.zoom);
  }

  private firstTwoPointers(): readonly [ActivePointer, ActivePointer] | null {
    const iter = this.pointers.values();
    const first = iter.next();
    const second = iter.next();
    if (first.done || second.done) {
      return null;
    }
    return [first.value, second.value];
  }

  private clampPan(): void {
    const maxOffsetX = this.boardHalfWidth * this.zoom + this.viewportWidth * PAN_MARGIN_FACTOR;
    const maxOffsetY = this.boardHalfHeight * this.zoom + this.viewportHeight * PAN_MARGIN_FACTOR;
    const centerX = this.viewportWidth * 0.5;
    const centerY = this.viewportHeight * 0.5;

    const clampedX = clamp(this.x, centerX - maxOffsetX, centerX + maxOffsetX);
    const clampedY = clamp(this.y, centerY - maxOffsetY, centerY + maxOffsetY);

    if (clampedX !== this.x) {
      this.vx = 0;
      this.x = clampedX;
    }
    if (clampedY !== this.y) {
      this.vy = 0;
      this.y = clampedY;
    }
  }
}
