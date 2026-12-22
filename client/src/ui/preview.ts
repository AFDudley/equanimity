import {
  ALL_ELEMENT,
  SCHEMA_HASH,
  verifySchemaHash,
  type BattleOutcomeDto,
  type BattleSide,
  type BattleSnapshotView,
  type BattleUnitKind,
  type BattleUnitView,
  type Direction,
  type Element,
  type HexDto,
  type PlyAction,
  type PlyPhaseDto,
  type StoneDto,
  type TileView,
  type WireRefusal,
} from "../generated/equanimity_wire";
import type { ConnectionStatus } from "../contracts";

export const EFWI_ELEMENTS: readonly Element[] = ALL_ELEMENT;

export const PASS_STREAK_DISPLAY_LIMIT = 8 as const;
export const STALL_TURNS_DISPLAY_LIMIT = 4 as const;

export interface ElementVisual {
  readonly element: Element;
  readonly label: string;
  readonly shortCode: string;
  readonly color: string;
  readonly surface: string;
  readonly border: string;
}

export const ELEMENT_VISUALS: Readonly<Record<Element, ElementVisual>> = {
  earth: {
    element: "earth",
    label: "Earth",
    shortCode: "E",
    color: "#FF9E1B",
    surface: "rgba(255, 158, 27, 0.14)",
    border: "rgba(255, 158, 27, 0.55)",
  },
  fire: {
    element: "fire",
    label: "Fire",
    shortCode: "F",
    color: "#FF338A",
    surface: "rgba(255, 51, 138, 0.14)",
    border: "rgba(255, 51, 138, 0.55)",
  },
  wind: {
    element: "wind",
    label: "Wind",
    shortCode: "W",
    color: "#39FF88",
    surface: "rgba(57, 255, 136, 0.14)",
    border: "rgba(57, 255, 136, 0.55)",
  },
  ice: {
    element: "ice",
    label: "Ice",
    shortCode: "I",
    color: "#00E5FF",
    surface: "rgba(0, 229, 255, 0.14)",
    border: "rgba(0, 229, 255, 0.55)",
  },
};

export interface StoneBarDatum {
  readonly visual: ElementVisual;
  readonly value: number;
  readonly share: number;
  readonly widthPct: number;
}

export interface PhaseBannerView {
  readonly stepLabel: string;
  readonly detail: string;
  readonly isSecondAction: boolean;
}

export interface OutcomeBannerView {
  readonly label: string;
  readonly tone: "active" | "attacker" | "defender" | "world";
  readonly isTerminal: boolean;
}

export interface ConnectionStatusView {
  readonly label: string;
  readonly detail: string | null;
  readonly tone: "ok" | "pending" | "offline" | "error";
  readonly isSchemaMismatch: boolean;
}

export interface SchemaMismatchAlert {
  readonly expected: string;
  readonly actual: string;
}

export interface RefusalBannerView {
  readonly code: WireRefusal["tag"];
  readonly title: string;
  readonly detail: string;
  readonly isCritical: boolean;
}

export interface AntiStallView {
  readonly passStreakText: string;
  readonly passStreakWarning: boolean;
  readonly stallTurnsText: string;
  readonly stallTurnsWarning: boolean;
}

function assertNever(value: never): never {
  throw new Error(`Unhandled discriminant: ${String(value)}`);
}

export function getElementVisual(element: Element): ElementVisual {
  return ELEMENT_VISUALS[element];
}

export function shortSchemaHash(hash: string): string {
  return hash.length > 12 ? `${hash.slice(0, 12)}…` : hash;
}

export function formatHex(hex: HexDto): string {
  return `(${hex.x}, ${hex.y}, ${hex.z})`;
}

export function formatStoneBars(comp: StoneDto): readonly StoneBarDatum[] {
  const total = comp.earth + comp.fire + comp.wind + comp.ice;
  return EFWI_ELEMENTS.map((element): StoneBarDatum => {
    const value = comp[element];
    const share = total > 0 ? Math.min(1, Math.max(0, value / total)) : 0;
    return {
      visual: ELEMENT_VISUALS[element],
      value,
      share,
      widthPct: Math.round(share * 1000) / 10,
    };
  });
}

export function formatUnitKindLabel(kind: BattleUnitKind): string {
  switch (kind) {
    case "scient":
      return "Scient";
    case "wildNescient":
      return "Wild Nescient";
    case "mounted":
      return "Mounted";
    default:
      return assertNever(kind);
  }
}

export function formatUnitKindShort(kind: BattleUnitKind): string {
  switch (kind) {
    case "scient":
      return "S";
    case "wildNescient":
      return "W";
    case "mounted":
      return "M";
    default:
      return assertNever(kind);
  }
}

export function formatSideLabel(side: BattleSide): string {
  switch (side) {
    case "attacker":
      return "Attacker";
    case "defender":
      return "Defender";
    default:
      return assertNever(side);
  }
}

export function formatDirectionShort(dir: Direction): string {
  switch (dir) {
    case "north":
      return "N";
    case "northeast":
      return "NE";
    case "southeast":
      return "SE";
    case "south":
      return "S";
    case "southwest":
      return "SW";
    case "northwest":
      return "NW";
    default:
      return assertNever(dir);
  }
}

export function formatDirectionLabel(dir: Direction): string {
  switch (dir) {
    case "north":
      return "North (N)";
    case "northeast":
      return "Northeast (NE)";
    case "southeast":
      return "Southeast (SE)";
    case "south":
      return "South (S)";
    case "southwest":
      return "Southwest (SW)";
    case "northwest":
      return "Northwest (NW)";
    default:
      return assertNever(dir);
  }
}

export function formatPhaseBanner(phase: PlyPhaseDto): PhaseBannerView {
  switch (phase.tag) {
    case "firstAction":
      return {
        stepLabel: "Action 1/2",
        detail: "First action",
        isSecondAction: false,
      };
    case "secondAction":
      return {
        stepLabel: "Action 2/2",
        detail: `Unit #${phase.unitId} · after ${phase.firstKind}`,
        isSecondAction: true,
      };
    default:
      return assertNever(phase);
  }
}

export function formatOutcomeBanner(outcome: BattleOutcomeDto): OutcomeBannerView {
  switch (outcome) {
    case "inProgress":
      return {
        label: "In Progress",
        tone: "active",
        isTerminal: false,
      };
    case "attackerWins":
      return {
        label: "Attacker Wins",
        tone: "attacker",
        isTerminal: true,
      };
    case "defenderWins":
      return {
        label: "Defender Wins",
        tone: "defender",
        isTerminal: true,
      };
    case "worldWins":
      return {
        label: "World Wins",
        tone: "world",
        isTerminal: true,
      };
    default:
      return assertNever(outcome);
  }
}

export function formatActionLabel(action: PlyAction): string {
  switch (action.tag) {
    case "move":
      return `Move to ${formatHex(action.dest)}`;
    case "targetSingle":
      return `Target ${formatHex(action.target)}`;
    case "targetBow": {
      const count = action.targets.length;
      const noun = count === 1 ? "target" : "targets";
      return `Bow Volley ${formatDirectionShort(action.dir)} (${count} ${noun})`;
    }
    case "mount":
      return `Mount at ${formatHex(action.nescientHex)}`;
    case "pass":
      return "Pass";
    case "retreat":
      return "Retreat";
    case "surrender":
      return "Surrender";
    default:
      return assertNever(action);
  }
}

export function formatConfirmActionLabel(action: PlyAction | null): string {
  if (action === null) {
    return "Confirm Action";
  }
  return `Confirm: ${formatActionLabel(action)}`;
}

export function formatConnectionStatus(status: ConnectionStatus): ConnectionStatusView {
  switch (status.tag) {
    case "disconnected":
      return {
        label: "Disconnected",
        detail: null,
        tone: "offline",
        isSchemaMismatch: false,
      };
    case "connecting":
      return {
        label: "Connecting…",
        detail: null,
        tone: "pending",
        isSchemaMismatch: false,
      };
    case "handshaking":
      return {
        label: "Handshaking…",
        detail: null,
        tone: "pending",
        isSchemaMismatch: false,
      };
    case "connected":
      return {
        label: "Connected",
        detail: `last seq ${status.lastSeq}`,
        tone: "ok",
        isSchemaMismatch: false,
      };
    case "schemaMismatch":
      return {
        label: "Schema Mismatch",
        detail: `Expected ${shortSchemaHash(status.expected)} · got ${shortSchemaHash(status.actual)}`,
        tone: "error",
        isSchemaMismatch: true,
      };
    default:
      return assertNever(status);
  }
}

export function detectSchemaMismatch(
  status: ConnectionStatus,
  snapshot: BattleSnapshotView | null,
): SchemaMismatchAlert | null {
  if (status.tag === "schemaMismatch") {
    return {
      expected: status.expected,
      actual: status.actual,
    };
  }
  if (snapshot !== null && !verifySchemaHash(snapshot.schemaHash)) {
    return {
      expected: SCHEMA_HASH,
      actual: snapshot.schemaHash,
    };
  }
  return null;
}

export function formatRefusal(refusal: WireRefusal): RefusalBannerView {
  switch (refusal.tag) {
    case "schemaMismatch":
      return {
        code: refusal.tag,
        title: "Schema Mismatch",
        detail: `Expected ${shortSchemaHash(refusal.expected)} · received ${shortSchemaHash(refusal.actual)}.`,
        isCritical: true,
      };
    case "invalidCommand":
      return {
        code: refusal.tag,
        title: "Invalid Command",
        detail: refusal.reason,
        isCritical: false,
      };
    case "illegalAction":
      return {
        code: refusal.tag,
        title: "Illegal Action",
        detail: refusal.reason,
        isCritical: false,
      };
    case "notYourTurn":
      return {
        code: refusal.tag,
        title: "Not Your Turn",
        detail: `Active unit is #${refusal.activeUnit}.`,
        isCritical: false,
      };
    case "battleEnded":
      return {
        code: refusal.tag,
        title: "Battle Ended",
        detail: "No further actions are accepted for this battle.",
        isCritical: false,
      };
    default:
      return assertNever(refusal);
  }
}

export function formatAntiStall(passStreak: number, stallTurns: number): AntiStallView {
  return {
    passStreakText: `Pass streak ${passStreak}/${PASS_STREAK_DISPLAY_LIMIT}`,
    passStreakWarning: passStreak >= PASS_STREAK_DISPLAY_LIMIT - 2,
    stallTurnsText: `Stall turns ${stallTurns}/${STALL_TURNS_DISPLAY_LIMIT}`,
    stallTurnsWarning: stallTurns >= STALL_TURNS_DISPLAY_LIMIT - 1,
  };
}

export function getActiveUnitId(snapshot: BattleSnapshotView | null): number | null {
  if (snapshot === null || snapshot.outcome !== "inProgress") {
    return null;
  }
  if (snapshot.phase.tag === "secondAction") {
    return snapshot.phase.unitId;
  }
  return snapshot.actionQueue[0] ?? null;
}

export function findUnitById(
  snapshot: BattleSnapshotView | null,
  unitId: number | null,
): BattleUnitView | null {
  if (snapshot === null || unitId === null) {
    return null;
  }
  for (const unit of snapshot.units) {
    if (unit.id === unitId) {
      return unit;
    }
  }
  return null;
}

export function findTileAtHex(
  snapshot: BattleSnapshotView | null,
  hex: HexDto | null,
): TileView | null {
  if (snapshot === null || hex === null) {
    return null;
  }
  for (const tile of snapshot.tiles) {
    if (tile.pos.x === hex.x && tile.pos.y === hex.y && tile.pos.z === hex.z) {
      return tile;
    }
  }
  return null;
}

export interface TileDefenseSummary {
  readonly weight: number;
  readonly tierLabel: "FORTRESS" | "STRONG" | "EXPOSED";
  readonly tone: "shield" | "dot" | "muted";
}

export function describeTileDefense(comp: StoneDto): TileDefenseSummary {
  const weight = comp.earth + comp.fire + comp.wind + comp.ice;
  if (weight >= 420) {
    return { weight, tierLabel: "FORTRESS", tone: "shield" };
  }
  if (weight >= 220) {
    return { weight, tierLabel: "STRONG", tone: "dot" };
  }
  return { weight, tierLabel: "EXPOSED", tone: "muted" };
}

export function computeHpPercent(hp: number, maxHp: number): number {
  if (maxHp <= 0) {
    return 0;
  }
  return Math.min(100, Math.max(0, Math.round((hp / maxHp) * 1000) / 10));
}

export type BowTargetClickDecision =
  | { readonly kind: "preview"; readonly action: Extract<PlyAction, { readonly tag: "targetBow" }> }
  | { readonly kind: "confirm"; readonly action: Extract<PlyAction, { readonly tag: "targetBow" }> };

/**
 * Authoritative Bow 1–4 multi-target volley state transition shared by 3D board clicks
 * and bottom quick-target buttons:
 * - Same sextant & not yet selected (and < 4 targets): append target to volley
 * - Same sextant & already selected (> 1 targets): remove target from volley
 * - Same sextant & sole selected target: confirm immediately
 * - Different sextant (or non-Bow pending action): start new 1-target volley in that sextant
 */
export function resolveBowTargetClick(
  currentPending: PlyAction | null,
  targetHex: HexDto,
  dir: Direction,
): BowTargetClickDecision {
  const targetKey = `${targetHex.x},${targetHex.y},${targetHex.z}`;
  if (currentPending !== null && currentPending.tag === "targetBow" && currentPending.dir === dir) {
    const existingIdx = currentPending.targets.findIndex(
      (h) => `${h.x},${h.y},${h.z}` === targetKey,
    );
    if (existingIdx !== -1) {
      if (currentPending.targets.length === 1) {
        return { kind: "confirm", action: currentPending };
      }
      const nextTargets = currentPending.targets.filter((_, idx) => idx !== existingIdx);
      return {
        kind: "preview",
        action: { tag: "targetBow", dir, targets: nextTargets },
      };
    }
    if (currentPending.targets.length < 4) {
      return {
        kind: "preview",
        action: { tag: "targetBow", dir, targets: [...currentPending.targets, targetHex] },
      };
    }
    return { kind: "preview", action: currentPending };
  }
  return {
    kind: "preview",
    action: { tag: "targetBow", dir, targets: [targetHex] },
  };
}
