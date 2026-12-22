import type { Direction, Element, HexDto, StoneDto } from "../generated/equanimity_wire";

export const HEX_RADIUS = 8;
export const HEX_COUNT = 217;
export const MAX_STONE_WEIGHT = 255 * 4;

const SQRT3 = Math.sqrt(3);
const INV_SQRT3 = SQRT3 / 3;
const POINTY_START_ANGLE = -Math.PI / 6;
const HEX_ANGLE_STEP = Math.PI / 3;

export interface Point2D {
  readonly x: number;
  readonly y: number;
}

export type HexCorners = readonly [Point2D, Point2D, Point2D, Point2D, Point2D, Point2D];

const ELEMENT_COLORS: Readonly<Record<Element, number>> = {
  earth: 0xc89b3c,
  fire: 0xe84838,
  wind: 0x34c789,
  ice: 0x45a8f5,
};

const VOID_STONE_COLOR = 0x262d38;

const DIRECTION_STEPS: Readonly<Record<Direction, HexDto>> = {
  north: { x: 0, y: 1, z: -1 },
  northeast: { x: 1, y: 0, z: -1 },
  southeast: { x: 1, y: -1, z: 0 },
  south: { x: 0, y: -1, z: 1 },
  southwest: { x: -1, y: 0, z: 1 },
  northwest: { x: -1, y: 1, z: 0 },
};

const ROTATE_CW: Readonly<Record<Direction, Direction>> = {
  north: "northeast",
  northeast: "southeast",
  southeast: "south",
  south: "southwest",
  southwest: "northwest",
  northwest: "north",
};

const ROTATE_CCW: Readonly<Record<Direction, Direction>> = {
  north: "northwest",
  northeast: "north",
  southeast: "northeast",
  south: "southeast",
  southwest: "south",
  northwest: "southwest",
};

function normalizeZero(n: number): number {
  return n === 0 ? 0 : n;
}

function clamp01(value: number): number {
  if (value <= 0) {
    return 0;
  }
  if (value >= 1) {
    return 1;
  }
  return value;
}

function packRgb(r: number, g: number, b: number): number {
  const cr = Math.max(0, Math.min(255, Math.round(r)));
  const cg = Math.max(0, Math.min(255, Math.round(g)));
  const cb = Math.max(0, Math.min(255, Math.round(b)));
  return (cr << 16) | (cg << 8) | cb;
}

function unpackRgb(color: number): readonly [number, number, number] {
  return [(color >>> 16) & 0xff, (color >>> 8) & 0xff, color & 0xff];
}

/**
 * Pure axial/cube pointy-top projection (`q = hex.x`, `r = hex.z`, `s = hex.y`).
 * Matches the authoritative cube coordinate frame of `Equanimity.Hex`.
 */
export function hexToPixel(hex: HexDto, hexSize: number): Point2D {
  return {
    x: hexSize * (SQRT3 * hex.x + (SQRT3 / 2) * hex.z),
    y: hexSize * (1.5 * hex.z),
  };
}

/**
 * Inverse pointy-top projection with exact cube rounding.
 * Returns `null` when the rounded coordinate falls outside the radius-8 board.
 */
export function pixelToHex(x: number, y: number, hexSize: number): HexDto | null {
  if (hexSize <= 0 || !Number.isFinite(x) || !Number.isFinite(y)) {
    return null;
  }

  const qf = (INV_SQRT3 * x - (1 / 3) * y) / hexSize;
  const rf = ((2 / 3) * y) / hexSize;
  const sf = -qf - rf;

  let rx = Math.round(qf);
  let rz = Math.round(rf);
  let ry = Math.round(sf);

  const dx = Math.abs(rx - qf);
  const dy = Math.abs(ry - sf);
  const dz = Math.abs(rz - rf);

  if (dx > dy && dx > dz) {
    rx = -ry - rz;
  } else if (dy > dz) {
    ry = -rx - rz;
  } else {
    rz = -rx - ry;
  }

  rx = normalizeZero(rx);
  ry = normalizeZero(ry);
  rz = normalizeZero(rz);

  if (Math.max(Math.abs(rx), Math.abs(ry), Math.abs(rz)) > HEX_RADIUS) {
    return null;
  }

  return { x: rx, y: ry, z: rz };
}

/**
 * Six vertices of a pointy-top hexagon centered at `(cx, cy)` with circumradius `size`.
 * Ordered clockwise from upper-right (`-30°`).
 */
export function hexCornerPoints(cx: number, cy: number, size: number): HexCorners {
  const corner = (index: number): Point2D => {
    const angle = POINTY_START_ANGLE + index * HEX_ANGLE_STEP;
    return {
      x: cx + size * Math.cos(angle),
      y: cy + size * Math.sin(angle),
    };
  };
  return [corner(0), corner(1), corner(2), corner(3), corner(4), corner(5)];
}

export function hexKey(hex: HexDto): string {
  return `${hex.x},${hex.y},${hex.z}`;
}

export function hexDistance(a: HexDto, b: HexDto): number {
  return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.z - b.z));
}

export function isInBounds(hex: HexDto): boolean {
  return (
    hex.x + hex.y + hex.z === 0 &&
    Math.max(Math.abs(hex.x), Math.abs(hex.y), Math.abs(hex.z)) <= HEX_RADIUS
  );
}

export function directionStep(dir: Direction): HexDto {
  return DIRECTION_STEPS[dir];
}

export function rotateCW(dir: Direction): Direction {
  return ROTATE_CW[dir];
}

export function rotateCCW(dir: Direction): Direction {
  return ROTATE_CCW[dir];
}

export function oppositeDirection(dir: Direction): Direction {
  return ROTATE_CW[ROTATE_CW[ROTATE_CW[dir]]];
}

/** Screen-space heading angle in radians pointing toward the adjacent hex in `dir`. */
export function directionAngleRad(dir: Direction): number {
  const v = hexToPixel(DIRECTION_STEPS[dir], 1);
  return Math.atan2(v.y, v.x);
}

function addHex(a: HexDto, b: HexDto): HexDto {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

/**
 * Mirrors Lean `Equanimity.Hex.nescientFootprint`:
 * `(head, left, right, tail)` diamond anchored at `head` facing `facing`.
 */
export function nescientFootprintHexes(head: HexDto, facing: Direction): readonly HexDto[] {
  const backLeft = DIRECTION_STEPS[ROTATE_CCW[ROTATE_CCW[facing]]];
  const backRight = DIRECTION_STEPS[ROTATE_CW[ROTATE_CW[facing]]];
  const left = addHex(head, backLeft);
  const right = addHex(head, backRight);
  const tail = addHex(left, backRight);
  const candidates: readonly HexDto[] = [head, left, right, tail];
  return candidates.filter(isInBounds);
}

/** Exact 1:1 mirror of Lean `Equanimity.Hex.HexCube.directionTo`. */
export function directionToHex(src: HexDto, dst: HexDto): Direction | null {
  const x = dst.x - src.x;
  const y = dst.y - src.y;
  const z = dst.z - src.z;
  if (z < 0 && x >= 0 && y > 0) return "north";
  if (x > 0 && y <= 0 && z < 0) return "northeast";
  if (y < 0 && x > 0 && z >= 0) return "southeast";
  if (z > 0 && x <= 0 && y < 0) return "south";
  if (x < 0 && y >= 0 && z > 0) return "southwest";
  if (y > 0 && x < 0 && z <= 0) return "northwest";
  return null;
}

/** Exact 1:1 mirror of Lean `Equanimity.Hex.HexCube.sextantLine` (Wand cross-sectional AOE wave). */
export function sextantLineHexes(origin: HexDto, target: HexDto): readonly HexDto[] {
  const dir = directionToHex(origin, target);
  if (dir === null) return [];
  const dx = target.x - origin.x;
  const dy = target.y - origin.y;
  const dz = target.z - origin.z;
  const pval =
    dir === "north" || dir === "south" ? dz
    : dir === "northeast" || dir === "southwest" ? dx
    : dy;
  const sgn = pval < 0 ? 1 : -1;
  const steps = Math.abs(pval);
  const out: HexDto[] = [];
  for (let i = 0; i <= steps; i++) {
    const a = sgn * i;
    const b = -pval - a;
    const [ox, oz] =
      dir === "north" || dir === "south" ? [a, pval]
      : dir === "northeast" || dir === "southwest" ? [pval, b]
      : [b, a];
    const hx = origin.x + ox;
    const hz = origin.z + oz;
    const hy = -hx - hz;
    const cand: HexDto = { x: hx, y: hy, z: hz };
    if (isInBounds(cand)) {
      out.push(cand);
    }
  }
  return out;
}

export function elementColor(elem: Element): number {
  return ELEMENT_COLORS[elem];
}

export function stoneWeight(comp: StoneDto): number {
  return comp.earth + comp.fire + comp.wind + comp.ice;
}

/**
 * Synthesizes an intuitive elemental crystal RGB color from a `[0..255]^4` stone composition.
 * Blends Earth (amber/ochre), Fire (vermilion), Wind (emerald/jade), and Ice (cerulean)
 * proportional to component weight, then modulates crystalline luminance by total density
 * so players can read terrain armor without lookup tables.
 */
export function stoneToColor(comp: StoneDto): number {
  const total = stoneWeight(comp);
  if (total <= 0) {
    return VOID_STONE_COLOR;
  }

  const [er, eg, eb] = unpackRgb(ELEMENT_COLORS.earth);
  const [fr, fg, fb] = unpackRgb(ELEMENT_COLORS.fire);
  const [wr, wg, wb] = unpackRgb(ELEMENT_COLORS.wind);
  const [ir, ig, ib] = unpackRgb(ELEMENT_COLORS.ice);

  const mixR = (er * comp.earth + fr * comp.fire + wr * comp.wind + ir * comp.ice) / total;
  const mixG = (eg * comp.earth + fg * comp.fire + wg * comp.wind + ig * comp.ice) / total;
  const mixB = (eb * comp.earth + fb * comp.fire + wb * comp.wind + ib * comp.ice) / total;

  // Concave curve gives clear separation across low-, mid-, and high-armor crystal tiles.
  const density = clamp01(total / MAX_STONE_WEIGHT);
  const luminance = 0.34 + 0.72 * Math.sqrt(density);
  const specularLift = 18 * density;

  return packRgb(
    mixR * luminance + specularLift,
    mixG * luminance + specularLift,
    mixB * luminance + specularLift,
  );
}

/** Linearly mixes `color` toward white by `amount` in `[0, 1]`. */
export function lightenColor(color: number, amount: number): number {
  const t = clamp01(amount);
  const [r, g, b] = unpackRgb(color);
  return packRgb(r + (255 - r) * t, g + (255 - g) * t, b + (255 - b) * t);
}

/** Linearly mixes `color` toward deep obsidian by `amount` in `[0, 1]`. */
export function darkenColor(color: number, amount: number): number {
  const t = clamp01(amount);
  const [r, g, b] = unpackRgb(color);
  return packRgb(r * (1 - t) + 12 * t, g * (1 - t) + 16 * t, b * (1 - t) + 24 * t);
}

/** Full world-space bounding dimensions of a radius-8 pointy-top board. */
export function boardWorldBounds(hexSize: number): { readonly width: number; readonly height: number } {
  return {
    width: (HEX_RADIUS * 2 + 1) * SQRT3 * hexSize,
    height: (HEX_RADIUS * 3 + 2) * hexSize,
  };
}
