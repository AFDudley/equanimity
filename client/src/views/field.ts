import {
  ALL_WEAPON_KIND,
  type Element,
  type StoneDto,
  type WeaponKind,
} from "../generated/equanimity_wire";
import {
  EFWI_ELEMENTS,
  ELEMENT_VISUALS,
  formatStoneBars,
  getElementVisual,
} from "../ui/preview";

export type FieldPhase = "produce" | "yield" | "battle" | "wildEcology";

export const ALL_FIELD_PHASE = [
  "produce",
  "yield",
  "battle",
  "wildEcology",
] as const;

export type FactoryKind = "armory" | "farm" | "home" | "stable";

export const ALL_FACTORY_KIND = [
  "armory",
  "farm",
  "home",
  "stable",
] as const;

export type ConversionRatio = "direct" | "orthogonal" | "opposite";

export const ATTACKER_QUEUE_CAPACITY = 6 as const;
export const MAX_ELEM_VAL = 255 as const;
export const MAX_STONE_WEIGHT = 1020 as const;

export interface StrongholdFactoryView {
  readonly kind: FactoryKind;
  readonly active: boolean;
  readonly note?: string;
}

export type AttackerQueueSlotView =
  | { readonly slotIndex: number; readonly state: "empty" }
  | {
      readonly slotIndex: number;
      readonly state: "occupied";
      readonly attackerId: number;
      readonly attackerLabel: string;
      readonly squadWeight: number;
      readonly unitCount: number;
      readonly isCurrentBattle: boolean;
    };

export interface GarrisonScientView {
  readonly id: number;
  readonly ownerId: number;
  readonly primary: Element;
  readonly comp: StoneDto;
  readonly ageYears: number;
  readonly maxYears: number;
  readonly weaponKind: WeaponKind;
  readonly isAlive: boolean;
}

export interface GarrisonNescientView {
  readonly id: number;
  readonly primary: Element;
  readonly species: string;
  readonly comp: StoneDto;
  readonly ageYears: number;
  readonly maxYears: number;
  readonly mountedByUnitId: number | null;
}

export interface ArmoryWeaponView {
  readonly id: number;
  readonly kind: WeaponKind;
  readonly primary: Element;
  readonly comp: StoneDto;
}

export interface FieldDetailModel {
  readonly fieldId: number;
  readonly quadrant: Element;
  readonly phase: FieldPhase;
  readonly ownerId: number;
  readonly ownerLabel: string;
  readonly fieldWeight: number;
  readonly tileCount: number;
  readonly gameDay: number;
  readonly strongholdCapacity: number;
  readonly silo: StoneDto;
  readonly factories: readonly StrongholdFactoryView[];
  readonly attackerQueue: readonly AttackerQueueSlotView[];
  readonly garrisonScients: readonly GarrisonScientView[];
  readonly garrisonNescients: readonly GarrisonNescientView[];
  readonly armoryWeapons: readonly ArmoryWeaponView[];
  readonly isOwner: boolean;
}

export interface TransmuterEdgePreview {
  readonly src: Element;
  readonly dst: Element;
  readonly ratio: ConversionRatio;
  readonly unitsPerOutput: number;
  readonly spentUnits: number;
  readonly producedUnits: number;
}

export interface TransmuterPreviewResult {
  readonly ok: boolean;
  readonly spent: StoneDto;
  readonly remaining: StoneDto;
  readonly produced: StoneDto;
  readonly unmet: StoneDto;
  readonly edges: readonly TransmuterEdgePreview[];
}

export type FieldStrongholdEvent =
  | { readonly tag: "backToWorld" }
  | { readonly tag: "enterBattle"; readonly fieldId: number }
  | { readonly tag: "requestFeedGarrison"; readonly fieldId: number }
  | {
      readonly tag: "requestForgeWeapon";
      readonly fieldId: number;
      readonly kind: WeaponKind;
      readonly primary: Element;
      readonly need: StoneDto;
    }
  | {
      readonly tag: "inspectUnit";
      readonly unitKind: "scient" | "nescient";
      readonly unitId: number;
    };

const FIELD_STYLE_ID = "eq-field-stronghold-styles";

const FIELD_CSS = `
.eq-field-root {
  --eq-void: #050507;
  --eq-obsidian-bg: rgba(12, 13, 16, 0.94);
  --eq-obsidian-elev: #14161B;
  --eq-surface: #0C0D10;
  --eq-surface-hover: #1A1D24;
  --eq-border: #232730;
  --eq-border-strong: #474B52;
  --eq-text: #EAE8E1;
  --eq-text-muted: #8E939E;
  --eq-text-dim: #5E636E;
  --eq-accent-cyan: #00E5FF;
  --eq-ok: #39FF88;
  --eq-warn: #FF9E1B;
  --eq-err: #FF2A2A;
  --eq-fire: #FF338A;

  display: flex;
  flex-direction: column;
  gap: 10px;
  width: 100%;
  max-width: 100vw;
  min-width: 0;
  overflow-x: hidden;
  overflow-y: auto;
  background: var(--eq-void);
  padding: max(12px, env(safe-area-inset-top)) max(12px, env(safe-area-inset-right)) max(14px, env(safe-area-inset-bottom)) max(12px, env(safe-area-inset-left));
  color: var(--eq-text);
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  font-size: 11px;
  line-height: 1.35;
  box-sizing: border-box;
}

.eq-field-root *,
.eq-field-root *::before,
.eq-field-root *::after {
  box-sizing: border-box;
}

.eq-field-mono {
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-variant-numeric: tabular-nums;
}

.eq-field-header,
.eq-field-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 0;
  border: 1px solid var(--eq-border);
  background: var(--eq-obsidian-bg);
  min-width: 0;
  max-width: 100%;
}

.eq-field-header-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--eq-border);
  min-width: 0;
}

.eq-field-header-left {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
  max-width: 100%;
}

.eq-field-title {
  margin: 0;
  font-size: 13px;
  font-weight: 700;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--eq-text);
}

.eq-field-panel-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin: -10px -12px 0;
  padding: 7px 12px;
  background: var(--eq-obsidian-elev);
  border-bottom: 1px solid var(--eq-border);
  min-width: 0;
}

.eq-field-panel-title {
  margin: 0;
  font-size: 10px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.12em;
  color: var(--eq-accent-cyan);
}

.eq-field-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 24px;
  max-width: 100%;
  padding: 2px 8px;
  border-radius: 0;
  border: 1px solid var(--eq-border);
  background: var(--eq-surface);
  color: var(--eq-text);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.eq-field-phase-badge[data-phase="produce"] {
  border-color: var(--eq-ok);
  color: var(--eq-ok);
}

.eq-field-phase-badge[data-phase="yield"] {
  border-color: var(--eq-warn);
  color: var(--eq-warn);
}

.eq-field-phase-badge[data-phase="battle"] {
  border-color: var(--eq-err);
  background: #18080A;
  color: var(--eq-err);
}

.eq-field-phase-badge[data-phase="wildEcology"] {
  border-color: var(--eq-accent-cyan);
  color: var(--eq-accent-cyan);
}

.eq-field-phase-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 1px;
  background: var(--eq-border);
  border: 1px solid var(--eq-border);
  align-self: flex-start;
  max-width: 100%;
}

.eq-field-phase-step {
  padding: 4px 10px;
  border-radius: 0;
  border: 0;
  background: var(--eq-surface);
  color: var(--eq-text-dim);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.eq-field-phase-step[data-active="true"] {
  background: var(--eq-text);
  color: var(--eq-void);
}

.eq-field-layout {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  min-width: 0;
  max-width: 100%;
}

.eq-field-silo-bars {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.eq-field-silo-row {
  display: grid;
  grid-template-columns: 68px minmax(0, 1fr) 68px;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.eq-field-silo-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-weight: 700;
  font-size: 10px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  min-width: 0;
}

.eq-field-swatch {
  width: 8px;
  height: 8px;
  border-radius: 0;
  flex-shrink: 0;
}

.eq-field-bar-track {
  height: 8px;
  border-radius: 0;
  background: var(--eq-obsidian-elev);
  border: 1px solid var(--eq-border);
  overflow: hidden;
}

.eq-field-bar-fill {
  height: 100%;
  border-radius: 0;
  transition: width 140ms linear;
}

.eq-field-ratio-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 10px;
  min-width: 0;
}

.eq-field-ratio-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 7px;
  border-radius: 0;
  border: 1px solid var(--eq-border);
  background: var(--eq-surface);
  color: var(--eq-text-muted);
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

.eq-field-ratio-chip[data-ratio="direct"] {
  border-color: var(--eq-ok);
  color: var(--eq-ok);
}

.eq-field-ratio-chip[data-ratio="orthogonal"] {
  border-color: var(--eq-warn);
  color: var(--eq-warn);
}

.eq-field-ratio-chip[data-ratio="opposite"] {
  border-color: var(--eq-err);
  color: var(--eq-err);
}

.eq-field-tx-inputs {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 6px;
  min-width: 0;
}

.eq-field-tx-input-group {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.eq-field-tx-input-label {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

.eq-field-input,
.eq-field-select {
  width: 100%;
  min-width: 0;
  min-height: 34px;
  padding: 5px 8px;
  border-radius: 0;
  border: 1px solid var(--eq-border-strong);
  background: var(--eq-void);
  color: var(--eq-text);
  font-family: inherit;
  font-size: 11px;
  touch-action: manipulation;
}

.eq-field-input:focus,
.eq-field-select:focus {
  outline: 1px solid var(--eq-accent-cyan);
  border-color: var(--eq-accent-cyan);
}

.eq-field-tx-summary {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 8px 10px;
  border-radius: 0;
  border: 1px solid var(--eq-border);
  background: var(--eq-surface);
  font-size: 11px;
  min-width: 0;
  overflow-wrap: anywhere;
}

.eq-field-tx-summary[data-ok="true"] {
  border-color: rgba(57, 255, 136, 0.5);
}

.eq-field-tx-summary[data-ok="false"] {
  border-color: var(--eq-err);
  background: #18080A;
}

.eq-field-tx-edges {
  margin: 0;
  padding-left: 16px;
  color: var(--eq-text-muted);
  font-size: 10px;
  overflow-wrap: anywhere;
}

.eq-field-forge-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.eq-field-forge-row .eq-field-select {
  flex: 1 1 110px;
}

.eq-field-factory-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 1px;
  background: var(--eq-border);
  border: 1px solid var(--eq-border);
  min-width: 0;
}

.eq-field-factory-card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 10px;
  border-radius: 0;
  border: 0;
  background: var(--eq-surface);
  min-width: 0;
}

.eq-field-factory-card[data-active="false"] {
  background: var(--eq-void);
  color: var(--eq-text-dim);
}

.eq-field-factory-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
}

.eq-field-factory-name {
  font-weight: 700;
  font-size: 11px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.eq-field-factory-desc {
  font-size: 10px;
  color: var(--eq-text-muted);
  overflow-wrap: anywhere;
}

.eq-field-queue-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 1px;
  background: var(--eq-border);
  border: 1px solid var(--eq-border);
  min-width: 0;
}

.eq-field-slot {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 8px 9px;
  border-radius: 0;
  border: 0;
  background: var(--eq-surface);
  min-height: 62px;
  min-width: 0;
}

.eq-field-slot[data-state="empty"] {
  background: var(--eq-void);
  color: var(--eq-text-dim);
}

.eq-field-slot[data-current="true"] {
  background: #18080A;
  outline: 1px solid var(--eq-err);
  outline-offset: -1px;
}

.eq-field-slot-index {
  font-size: 9px;
  text-transform: uppercase;
  letter-spacing: 0.1em;
  color: var(--eq-text-dim);
}

.eq-field-slot-label {
  font-size: 11px;
  font-weight: 700;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.eq-field-slot-meta {
  font-size: 10px;
  color: var(--eq-text-muted);
  overflow-wrap: anywhere;
}

.eq-field-garrison-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 1px;
  background: var(--eq-border);
  border: 1px solid var(--eq-border);
  max-width: 100%;
}

.eq-field-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.eq-field-row-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px;
  border-radius: 0;
  border: 1px solid var(--eq-border);
  background: var(--eq-surface);
  min-width: 0;
}

.eq-field-row-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
}

.eq-field-row-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 10px;
  color: var(--eq-text-muted);
  overflow-wrap: anywhere;
}

.eq-field-mini-bars {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 6px;
  min-width: 0;
}

.eq-field-mini-bar {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 10px;
  min-width: 0;
}

.eq-field-empty {
  margin: 0;
  padding: 12px 6px;
  text-align: center;
  color: var(--eq-text-dim);
  font-size: 11px;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

.eq-field-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 34px;
  padding: 5px 12px;
  border-radius: 0;
  border: 1px solid var(--eq-border-strong);
  background: var(--eq-surface);
  color: var(--eq-text);
  font-family: inherit;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  cursor: pointer;
  white-space: nowrap;
  touch-action: manipulation;
  transition: background-color 70ms cubic-bezier(0.2, 0, 0, 1), color 70ms cubic-bezier(0.2, 0, 0, 1);
}

.eq-field-garrison-tabs .eq-field-btn {
  border: 0;
}

.eq-field-btn:hover:not(:disabled) {
  background: var(--eq-text);
  color: var(--eq-void);
}

.eq-field-btn:disabled {
  opacity: 0.36;
  cursor: not-allowed;
}

.eq-field-btn[aria-selected="true"] {
  border-color: var(--eq-text);
  background: var(--eq-text);
  color: var(--eq-void);
}

.eq-field-btn-primary {
  border-color: var(--eq-text);
  background: var(--eq-text);
  color: var(--eq-void);
}

.eq-field-btn-primary:hover:not(:disabled) {
  border-color: var(--eq-accent-cyan);
  background: var(--eq-accent-cyan);
  color: var(--eq-void);
}

.eq-field-btn-danger {
  border-color: var(--eq-err);
  background: #18080A;
  color: var(--eq-err);
}

.eq-field-btn-danger:hover:not(:disabled) {
  background: var(--eq-err);
  color: var(--eq-void);
}

.eq-field-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 6px;
  border-radius: 0;
  border: 1px solid var(--eq-border);
  background: var(--eq-obsidian-elev);
  font-size: 9px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--eq-text-muted);
}

.eq-field-badge-ok {
  border-color: var(--eq-ok);
  color: var(--eq-ok);
}

.eq-field-badge-warn {
  border-color: var(--eq-warn);
  color: var(--eq-warn);
}

.eq-field-badge-err {
  border-color: var(--eq-err);
  color: var(--eq-err);
}

.eq-field-span-2 {
  grid-column: 1 / -1;
}

.eq-field-root [hidden] {
  display: none !important;
}

@media (max-width: 768px) {
  .eq-field-root {
    gap: 8px;
    padding: max(8px, env(safe-area-inset-top)) max(8px, env(safe-area-inset-right)) max(16px, env(safe-area-inset-bottom)) max(8px, env(safe-area-inset-left));
  }

  .eq-field-layout {
    grid-template-columns: minmax(0, 1fr);
  }

  .eq-field-tx-inputs {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .eq-field-factory-grid,
  .eq-field-queue-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .eq-field-pill {
    white-space: normal;
    overflow-wrap: anywhere;
  }

  .eq-field-btn,
  .eq-field-input,
  .eq-field-select {
    min-height: 44px;
    touch-action: manipulation;
  }
}
`;

type GarrisonTab = "scients" | "nescients" | "weapons";

function ensureFieldStyles(): void {
  if (document.getElementById(FIELD_STYLE_ID) !== null) {
    return;
  }
  const style = document.createElement("style");
  style.id = FIELD_STYLE_ID;
  style.textContent = FIELD_CSS;
  document.head.appendChild(style);
}

function cleanupFieldStylesIfUnused(): void {
  if (document.querySelector(".eq-field-root") !== null) {
    return;
  }
  document.getElementById(FIELD_STYLE_ID)?.remove();
}

function assertNever(value: never): never {
  throw new Error(`Unhandled discriminant: ${String(value)}`);
}

export function formatFieldPhaseLabel(phase: FieldPhase): string {
  switch (phase) {
    case "produce":
      return "Produce";
    case "yield":
      return "Yield";
    case "battle":
      return "Battle";
    case "wildEcology":
      return "Wild Ecology";
    default:
      return assertNever(phase);
  }
}

export function formatFactoryLabel(kind: FactoryKind): string {
  switch (kind) {
    case "armory":
      return "Armory";
    case "farm":
      return "Farm";
    case "home":
      return "Home";
    case "stable":
      return "Stable";
    default:
      return assertNever(kind);
  }
}

export function formatFactoryRole(kind: FactoryKind): string {
  switch (kind) {
    case "armory":
      return "Forges weapons from silo stones via transmuter.";
    case "farm":
      return "Produces elemental upkeep for garrison units.";
    case "home":
      return "Houses Scients and defines stronghold capacity.";
    case "stable":
      return "Shelters tamed Nescients and mounts.";
    default:
      return assertNever(kind);
  }
}

function formatWeaponLabel(kind: WeaponKind): string {
  switch (kind) {
    case "sword":
      return "Sword";
    case "bow":
      return "Bow";
    case "glove":
      return "Glove";
    case "wand":
      return "Wand";
    default:
      return assertNever(kind);
  }
}

function stoneWeight(s: StoneDto): number {
  return s.earth + s.fire + s.wind + s.ice;
}

function orthLeft(el: Element): Element {
  switch (el) {
    case "earth":
      return "ice";
    case "fire":
      return "earth";
    case "wind":
      return "fire";
    case "ice":
      return "wind";
    default:
      return assertNever(el);
  }
}

function orthRight(el: Element): Element {
  switch (el) {
    case "earth":
      return "fire";
    case "fire":
      return "wind";
    case "wind":
      return "ice";
    case "ice":
      return "earth";
    default:
      return assertNever(el);
  }
}

function opposite(el: Element): Element {
  switch (el) {
    case "earth":
      return "wind";
    case "fire":
      return "ice";
    case "wind":
      return "earth";
    case "ice":
      return "fire";
    default:
      return assertNever(el);
  }
}

function cloneMutableStone(s: StoneDto): Record<Element, number> {
  return {
    earth: s.earth,
    fire: s.fire,
    wind: s.wind,
    ice: s.ice,
  };
}

function toStoneDto(s: Readonly<Record<Element, number>>): StoneDto {
  return {
    earth: s.earth,
    fire: s.fire,
    wind: s.wind,
    ice: s.ice,
  };
}

function formatStoneCompact(s: StoneDto): string {
  return `E:${s.earth} F:${s.fire} W:${s.wind} I:${s.ice}`;
}

/**
 * Pure UX preview calculator mirroring the 3-phase EFWI integer transmuter
 * (1:1 direct, 2:1 orthogonal, 4:1 opposite). Server remains authoritative.
 */
export function previewTransmutation(
  silo: StoneDto,
  need: StoneDto,
): TransmuterPreviewResult {
  const remSilo = cloneMutableStone(silo);
  const remNeed = cloneMutableStone(need);
  const spent: Record<Element, number> = { earth: 0, fire: 0, wind: 0, ice: 0 };
  const edges: TransmuterEdgePreview[] = [];

  const drawEdge = (
    src: Element,
    dst: Element,
    ratio: ConversionRatio,
    unitsPerOutput: number,
  ): void => {
    const avail = Math.floor(remSilo[src] / unitsPerOutput);
    const k = Math.min(remNeed[dst], avail);
    if (k <= 0) {
      return;
    }
    const cost = unitsPerOutput * k;
    remSilo[src] -= cost;
    remNeed[dst] -= k;
    spent[src] += cost;
    edges.push({ src, dst, ratio, unitsPerOutput, spentUnits: cost, producedUnits: k });
  };

  // Phase 1: 1:1 direct
  for (const el of EFWI_ELEMENTS) {
    drawEdge(el, el, "direct", 1);
  }
  // Phase 2: 2:1 orthogonal (left then right)
  for (const dst of EFWI_ELEMENTS) {
    drawEdge(orthLeft(dst), dst, "orthogonal", 2);
    drawEdge(orthRight(dst), dst, "orthogonal", 2);
  }
  // Phase 3: 4:1 opposite
  for (const dst of EFWI_ELEMENTS) {
    drawEdge(opposite(dst), dst, "opposite", 4);
  }

  const ok =
    remNeed.earth === 0 &&
    remNeed.fire === 0 &&
    remNeed.wind === 0 &&
    remNeed.ice === 0;

  return {
    ok,
    spent: toStoneDto(spent),
    remaining: toStoneDto(remSilo),
    produced: toStoneDto(cloneMutableStone(need)),
    unmet: toStoneDto(remNeed),
    edges,
  };
}

function clampElemVal(raw: string): number {
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return 0;
  }
  return Math.min(MAX_ELEM_VAL, parsed);
}

function renderMiniStoneBars(comp: StoneDto): HTMLDivElement {
  const wrap = document.createElement("div");
  wrap.className = "eq-field-mini-bars";
  for (const datum of formatStoneBars(comp)) {
    const col = document.createElement("div");
    col.className = "eq-field-mini-bar";
    const lbl = document.createElement("span");
    lbl.className = "eq-field-mono";
    lbl.style.color = datum.visual.color;
    lbl.textContent = `${datum.visual.shortCode}:${datum.value}`;
    const track = document.createElement("div");
    track.className = "eq-field-bar-track";
    track.style.height = "5px";
    const fill = document.createElement("div");
    fill.className = "eq-field-bar-fill";
    fill.style.width = `${datum.widthPct}%`;
    fill.style.background = datum.visual.color;
    track.appendChild(fill);
    col.appendChild(lbl);
    col.appendChild(track);
    wrap.appendChild(col);
  }
  return wrap;
}

interface SiloBarRefs {
  readonly fill: HTMLDivElement;
  readonly value: HTMLSpanElement;
}

export class FieldStrongholdView {
  readonly element: HTMLElement;

  private readonly titleEl: HTMLHeadingElement;
  private readonly quadrantBadgeEl: HTMLSpanElement;
  private readonly ownerPillEl: HTMLSpanElement;
  private readonly metaPillEl: HTMLSpanElement;
  private readonly phaseBadgeEl: HTMLSpanElement;
  private readonly enterBattleBtn: HTMLButtonElement;
  private readonly feedBtn: HTMLButtonElement;
  private readonly phaseStepEls: Readonly<Record<FieldPhase, HTMLSpanElement>>;

  private readonly siloWeightEl: HTMLSpanElement;
  private readonly siloBars: Readonly<Record<Element, SiloBarRefs>>;

  private readonly txInputs: Readonly<Record<Element, HTMLInputElement>>;
  private readonly txSummaryEl: HTMLDivElement;
  private readonly txStatusEl: HTMLDivElement;
  private readonly txAmountsEl: HTMLDivElement;
  private readonly txEdgesEl: HTMLUListElement;
  private readonly forgeWeaponSelect: HTMLSelectElement;
  private readonly forgePrimarySelect: HTMLSelectElement;
  private readonly forgeBtn: HTMLButtonElement;

  private readonly factoryCapEl: HTMLSpanElement;
  private readonly factoryGridEl: HTMLDivElement;

  private readonly queueCountEl: HTMLSpanElement;
  private readonly queueGridEl: HTMLDivElement;

  private readonly garrisonTabBtns: Readonly<Record<GarrisonTab, HTMLButtonElement>>;
  private readonly garrisonListEl: HTMLDivElement;

  private activeGarrisonTab: GarrisonTab = "scients";
  private currentModel: FieldDetailModel | null = null;
  private txNeed: Record<Element, number> = { earth: 0, fire: 0, wind: 0, ice: 0 };

  private readonly listeners: Set<(ev: FieldStrongholdEvent) => void> = new Set();
  private destroyed = false;

  constructor() {
    ensureFieldStyles();

    this.element = document.createElement("section");
    this.element.className = "eq-field-root";
    this.element.setAttribute("aria-label", "Field and stronghold detail");

    // Header
    const header = document.createElement("header");
    header.className = "eq-field-header";

    const headerTop = document.createElement("div");
    headerTop.className = "eq-field-header-top";

    const headerLeft = document.createElement("div");
    headerLeft.className = "eq-field-header-left";

    const backBtn = document.createElement("button");
    backBtn.type = "button";
    backBtn.className = "eq-field-btn";
    backBtn.textContent = "← World";
    backBtn.addEventListener("click", () => {
      this.emit({ tag: "backToWorld" });
    });

    this.titleEl = document.createElement("h2");
    this.titleEl.className = "eq-field-title eq-field-mono";
    this.titleEl.textContent = "Field #—";

    this.quadrantBadgeEl = document.createElement("span");
    this.quadrantBadgeEl.className = "eq-field-pill";
    this.quadrantBadgeEl.textContent = "—";

    this.phaseBadgeEl = document.createElement("span");
    this.phaseBadgeEl.className = "eq-field-pill eq-field-phase-badge";
    this.phaseBadgeEl.dataset["phase"] = "produce";
    this.phaseBadgeEl.textContent = "Produce";

    headerLeft.appendChild(backBtn);
    headerLeft.appendChild(this.titleEl);
    headerLeft.appendChild(this.quadrantBadgeEl);
    headerLeft.appendChild(this.phaseBadgeEl);

    const headerRight = document.createElement("div");
    headerRight.className = "eq-field-header-left";

    this.ownerPillEl = document.createElement("span");
    this.ownerPillEl.className = "eq-field-pill";
    this.ownerPillEl.textContent = "Owner —";

    this.metaPillEl = document.createElement("span");
    this.metaPillEl.className = "eq-field-pill eq-field-mono";
    this.metaPillEl.textContent = "Wt 0 · 0 tiles";

    this.feedBtn = document.createElement("button");
    this.feedBtn.type = "button";
    this.feedBtn.className = "eq-field-btn";
    this.feedBtn.textContent = "Feed Garrison";
    this.feedBtn.hidden = true;
    this.feedBtn.addEventListener("click", () => {
      if (this.currentModel !== null) {
        this.emit({ tag: "requestFeedGarrison", fieldId: this.currentModel.fieldId });
      }
    });

    this.enterBattleBtn = document.createElement("button");
    this.enterBattleBtn.type = "button";
    this.enterBattleBtn.className = "eq-field-btn eq-field-btn-danger";
    this.enterBattleBtn.textContent = "Enter Battle";
    this.enterBattleBtn.hidden = true;
    this.enterBattleBtn.addEventListener("click", () => {
      if (this.currentModel !== null) {
        this.emit({ tag: "enterBattle", fieldId: this.currentModel.fieldId });
      }
    });

    headerRight.appendChild(this.ownerPillEl);
    headerRight.appendChild(this.metaPillEl);
    headerRight.appendChild(this.feedBtn);
    headerRight.appendChild(this.enterBattleBtn);

    headerTop.appendChild(headerLeft);
    headerTop.appendChild(headerRight);

    const phaseStrip = document.createElement("div");
    phaseStrip.className = "eq-field-phase-strip";
    phaseStrip.setAttribute("aria-label", "Field phase cycle");
    const makeStep = (phase: FieldPhase): HTMLSpanElement => {
      const span = document.createElement("span");
      span.className = "eq-field-phase-step";
      span.dataset["active"] = "false";
      span.textContent = formatFieldPhaseLabel(phase);
      phaseStrip.appendChild(span);
      return span;
    };
    this.phaseStepEls = {
      produce: makeStep("produce"),
      yield: makeStep("yield"),
      battle: makeStep("battle"),
      wildEcology: makeStep("wildEcology"),
    };

    header.appendChild(headerTop);
    header.appendChild(phaseStrip);
    this.element.appendChild(header);

    // Main 2-column responsive grid
    const layout = document.createElement("div");
    layout.className = "eq-field-layout";

    // 1. Silo panel
    const siloPanel = document.createElement("section");
    siloPanel.className = "eq-field-panel";
    siloPanel.setAttribute("aria-label", "Elemental silo");

    const siloHead = document.createElement("div");
    siloHead.className = "eq-field-panel-head";
    const siloTitle = document.createElement("h3");
    siloTitle.className = "eq-field-panel-title";
    siloTitle.textContent = "Stronghold Silo (EFWI)";
    this.siloWeightEl = document.createElement("span");
    this.siloWeightEl.className = "eq-field-pill eq-field-mono";
    this.siloWeightEl.textContent = `0 / ${MAX_STONE_WEIGHT}`;
    siloHead.appendChild(siloTitle);
    siloHead.appendChild(this.siloWeightEl);

    const siloBarsWrap = document.createElement("div");
    siloBarsWrap.className = "eq-field-silo-bars";
    const makeSiloBar = (el: Element): SiloBarRefs => {
      const vis = ELEMENT_VISUALS[el];
      const row = document.createElement("div");
      row.className = "eq-field-silo-row";
      const lbl = document.createElement("span");
      lbl.className = "eq-field-silo-label";
      const sw = document.createElement("span");
      sw.className = "eq-field-swatch";
      sw.style.background = vis.color;
      const txt = document.createElement("span");
      txt.textContent = vis.label;
      lbl.appendChild(sw);
      lbl.appendChild(txt);

      const track = document.createElement("div");
      track.className = "eq-field-bar-track";
      const fill = document.createElement("div");
      fill.className = "eq-field-bar-fill";
      fill.style.background = vis.color;
      fill.style.width = "0%";
      track.appendChild(fill);

      const value = document.createElement("span");
      value.className = "eq-field-mono";
      value.style.textAlign = "right";
      value.style.fontSize = "12px";
      value.textContent = `0 / ${MAX_ELEM_VAL}`;

      row.appendChild(lbl);
      row.appendChild(track);
      row.appendChild(value);
      siloBarsWrap.appendChild(row);
      return { fill, value };
    };
    this.siloBars = {
      earth: makeSiloBar("earth"),
      fire: makeSiloBar("fire"),
      wind: makeSiloBar("wind"),
      ice: makeSiloBar("ice"),
    };

    siloPanel.appendChild(siloHead);
    siloPanel.appendChild(siloBarsWrap);

    // 2. Interactive Transmuter Preview panel
    const txPanel = document.createElement("section");
    txPanel.className = "eq-field-panel";
    txPanel.setAttribute("aria-label", "Transmuter preview");

    const txHead = document.createElement("div");
    txHead.className = "eq-field-panel-head";
    const txTitle = document.createElement("h3");
    txTitle.className = "eq-field-panel-title";
    txTitle.textContent = "Transmuter Preview";
    txHead.appendChild(txTitle);

    const legend = document.createElement("div");
    legend.className = "eq-field-ratio-legend";
    const addLegendChip = (ratio: ConversionRatio, text: string): void => {
      const chip = document.createElement("span");
      chip.className = "eq-field-ratio-chip eq-field-mono";
      chip.dataset["ratio"] = ratio;
      chip.textContent = text;
      legend.appendChild(chip);
    };
    addLegendChip("direct", "1:1 Direct");
    addLegendChip("orthogonal", "2:1 Orthogonal");
    addLegendChip("opposite", "4:1 Opposite");

    const txInputsWrap = document.createElement("div");
    txInputsWrap.className = "eq-field-tx-inputs";
    const makeTxInput = (el: Element): HTMLInputElement => {
      const vis = ELEMENT_VISUALS[el];
      const group = document.createElement("label");
      group.className = "eq-field-tx-input-group";
      const lbl = document.createElement("span");
      lbl.className = "eq-field-tx-input-label";
      lbl.style.color = vis.color;
      lbl.textContent = `${vis.label} (${vis.shortCode})`;
      const input = document.createElement("input");
      input.type = "number";
      input.min = "0";
      input.max = String(MAX_ELEM_VAL);
      input.step = "1";
      input.value = "0";
      input.className = "eq-field-input eq-field-mono";
      input.setAttribute("aria-label", `Target ${vis.label} stones`);
      input.addEventListener("input", () => {
        const clamped = clampElemVal(input.value);
        this.txNeed[el] = clamped;
        this.renderTransmuterPreview();
      });
      group.appendChild(lbl);
      group.appendChild(input);
      txInputsWrap.appendChild(group);
      return input;
    };
    this.txInputs = {
      earth: makeTxInput("earth"),
      fire: makeTxInput("fire"),
      wind: makeTxInput("wind"),
      ice: makeTxInput("ice"),
    };

    this.txSummaryEl = document.createElement("div");
    this.txSummaryEl.className = "eq-field-tx-summary";
    this.txSummaryEl.dataset["ok"] = "true";

    this.txStatusEl = document.createElement("div");
    this.txStatusEl.style.fontWeight = "700";

    this.txAmountsEl = document.createElement("div");
    this.txAmountsEl.className = "eq-field-mono";
    this.txAmountsEl.style.color = "#8E939E";

    this.txEdgesEl = document.createElement("ul");
    this.txEdgesEl.className = "eq-field-tx-edges eq-field-mono";

    this.txSummaryEl.appendChild(this.txStatusEl);
    this.txSummaryEl.appendChild(this.txAmountsEl);
    this.txSummaryEl.appendChild(this.txEdgesEl);

    const forgeRow = document.createElement("div");
    forgeRow.className = "eq-field-forge-row";

    this.forgeWeaponSelect = document.createElement("select");
    this.forgeWeaponSelect.className = "eq-field-select";
    this.forgeWeaponSelect.setAttribute("aria-label", "Weapon kind to forge");
    for (const kind of ALL_WEAPON_KIND) {
      const opt = document.createElement("option");
      opt.value = kind;
      opt.textContent = formatWeaponLabel(kind);
      this.forgeWeaponSelect.appendChild(opt);
    }

    this.forgePrimarySelect = document.createElement("select");
    this.forgePrimarySelect.className = "eq-field-select";
    this.forgePrimarySelect.setAttribute("aria-label", "Weapon primary element");
    for (const el of EFWI_ELEMENTS) {
      const opt = document.createElement("option");
      opt.value = el;
      opt.textContent = ELEMENT_VISUALS[el].label;
      this.forgePrimarySelect.appendChild(opt);
    }

    this.forgeBtn = document.createElement("button");
    this.forgeBtn.type = "button";
    this.forgeBtn.className = "eq-field-btn eq-field-btn-primary";
    this.forgeBtn.textContent = "Forge Weapon";
    this.forgeBtn.disabled = true;
    this.forgeBtn.addEventListener("click", () => {
      if (this.currentModel === null) {
        return;
      }
      const need = toStoneDto(this.txNeed);
      if (stoneWeight(need) <= 0) {
        return;
      }
      this.emit({
        tag: "requestForgeWeapon",
        fieldId: this.currentModel.fieldId,
        kind: this.forgeWeaponSelect.value as WeaponKind,
        primary: this.forgePrimarySelect.value as Element,
        need,
      });
    });

    forgeRow.appendChild(this.forgeWeaponSelect);
    forgeRow.appendChild(this.forgePrimarySelect);
    forgeRow.appendChild(this.forgeBtn);

    txPanel.appendChild(txHead);
    txPanel.appendChild(legend);
    txPanel.appendChild(txInputsWrap);
    txPanel.appendChild(this.txSummaryEl);
    txPanel.appendChild(forgeRow);

    // 3. Factories panel
    const factoryPanel = document.createElement("section");
    factoryPanel.className = "eq-field-panel";
    factoryPanel.setAttribute("aria-label", "Stronghold factories");

    const factoryHead = document.createElement("div");
    factoryHead.className = "eq-field-panel-head";
    const factoryTitle = document.createElement("h3");
    factoryTitle.className = "eq-field-panel-title";
    factoryTitle.textContent = "Stronghold Factories";
    this.factoryCapEl = document.createElement("span");
    this.factoryCapEl.className = "eq-field-pill eq-field-mono";
    this.factoryCapEl.textContent = "Cap 0";
    factoryHead.appendChild(factoryTitle);
    factoryHead.appendChild(this.factoryCapEl);

    this.factoryGridEl = document.createElement("div");
    this.factoryGridEl.className = "eq-field-factory-grid";

    factoryPanel.appendChild(factoryHead);
    factoryPanel.appendChild(this.factoryGridEl);

    // 4. Attacker Queue (0..6 slots)
    const queuePanel = document.createElement("section");
    queuePanel.className = "eq-field-panel";
    queuePanel.setAttribute("aria-label", "Attacker queue");

    const queueHead = document.createElement("div");
    queueHead.className = "eq-field-panel-head";
    const queueTitle = document.createElement("h3");
    queueTitle.className = "eq-field-panel-title";
    queueTitle.textContent = "Attacker Queue";
    this.queueCountEl = document.createElement("span");
    this.queueCountEl.className = "eq-field-pill eq-field-mono";
    this.queueCountEl.textContent = `0 / ${ATTACKER_QUEUE_CAPACITY}`;
    queueHead.appendChild(queueTitle);
    queueHead.appendChild(this.queueCountEl);

    this.queueGridEl = document.createElement("div");
    this.queueGridEl.className = "eq-field-queue-grid";

    queuePanel.appendChild(queueHead);
    queuePanel.appendChild(this.queueGridEl);

    // 5. Garrison list (Scients / Nescients / Armory Weapons)
    const garrisonPanel = document.createElement("section");
    garrisonPanel.className = "eq-field-panel eq-field-span-2";
    garrisonPanel.setAttribute("aria-label", "Garrison and armory");

    const garrisonHead = document.createElement("div");
    garrisonHead.className = "eq-field-panel-head";
    const garrisonTitle = document.createElement("h3");
    garrisonTitle.className = "eq-field-panel-title";
    garrisonTitle.textContent = "Garrison & Armory";

    const tabs = document.createElement("div");
    tabs.className = "eq-field-garrison-tabs";
    tabs.setAttribute("role", "tablist");
    const makeTab = (tab: GarrisonTab, label: string): HTMLButtonElement => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "eq-field-btn";
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-selected", tab === this.activeGarrisonTab ? "true" : "false");
      btn.textContent = label;
      btn.addEventListener("click", () => {
        this.activeGarrisonTab = tab;
        this.renderGarrison();
      });
      tabs.appendChild(btn);
      return btn;
    };
    this.garrisonTabBtns = {
      scients: makeTab("scients", "Scients (0)"),
      nescients: makeTab("nescients", "Nescients (0)"),
      weapons: makeTab("weapons", "Weapons (0)"),
    };

    garrisonHead.appendChild(garrisonTitle);
    garrisonHead.appendChild(tabs);

    this.garrisonListEl = document.createElement("div");
    this.garrisonListEl.className = "eq-field-list";

    garrisonPanel.appendChild(garrisonHead);
    garrisonPanel.appendChild(this.garrisonListEl);

    layout.appendChild(siloPanel);
    layout.appendChild(txPanel);
    layout.appendChild(factoryPanel);
    layout.appendChild(queuePanel);
    layout.appendChild(garrisonPanel);
    this.element.appendChild(layout);
  }

  onEvent(listener: (ev: FieldStrongholdEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  update(model: FieldDetailModel): void {
    if (this.destroyed) {
      return;
    }
    this.currentModel = model;

    const qVis = getElementVisual(model.quadrant);
    this.titleEl.textContent = `Field #${model.fieldId}`;
    this.quadrantBadgeEl.textContent = `${qVis.label} (${qVis.shortCode})`;
    this.quadrantBadgeEl.style.borderColor = qVis.border;
    this.quadrantBadgeEl.style.color = qVis.color;

    this.phaseBadgeEl.dataset["phase"] = model.phase;
    this.phaseBadgeEl.textContent = formatFieldPhaseLabel(model.phase);
    for (const p of ALL_FIELD_PHASE) {
      this.phaseStepEls[p].dataset["active"] = p === model.phase ? "true" : "false";
    }

    this.ownerPillEl.textContent = `${model.ownerLabel} (#${model.ownerId})`;
    this.metaPillEl.textContent = `Wt ${model.fieldWeight} · ${model.tileCount} tiles · Day ${model.gameDay}`;

    this.feedBtn.hidden = !model.isOwner;
    this.enterBattleBtn.hidden = model.phase !== "battle";

    // Silo bars
    this.siloWeightEl.textContent = `${stoneWeight(model.silo)} / ${MAX_STONE_WEIGHT}`;
    for (const el of EFWI_ELEMENTS) {
      const val = model.silo[el];
      const pct = Math.min(100, Math.max(0, (val / MAX_ELEM_VAL) * 100));
      const refs = this.siloBars[el];
      refs.fill.style.width = `${pct.toFixed(1)}%`;
      refs.value.textContent = `${val} / ${MAX_ELEM_VAL}`;
    }

    this.renderTransmuterPreview();
    this.renderFactories(model);
    this.renderAttackerQueue(model);
    this.renderGarrison();
  }

  destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    this.listeners.clear();
    this.currentModel = null;
    this.element.remove();
    cleanupFieldStylesIfUnused();
  }

  private emit(ev: FieldStrongholdEvent): void {
    if (this.destroyed) {
      return;
    }
    for (const listener of this.listeners) {
      listener(ev);
    }
  }

  private renderTransmuterPreview(): void {
    const silo: StoneDto =
      this.currentModel !== null
        ? this.currentModel.silo
        : { earth: 0, fire: 0, wind: 0, ice: 0 };
    const need = toStoneDto(this.txNeed);
    const result = previewTransmutation(silo, need);

    for (const el of EFWI_ELEMENTS) {
      this.txInputs[el].value = String(this.txNeed[el]);
    }

    this.txSummaryEl.dataset["ok"] = result.ok ? "true" : "false";
    const reqWeight = stoneWeight(need);
    if (reqWeight === 0) {
      this.txStatusEl.textContent = "Enter target stones to preview conversion cost.";
      this.txStatusEl.style.color = "#8E939E";
    } else if (result.ok) {
      const spentWt = stoneWeight(result.spent);
      const tax = Math.max(0, spentWt - reqWeight);
      this.txStatusEl.textContent =
        tax === 0
          ? "Preview OK · Direct 1:1 (0 tax)"
          : `Preview OK · Spent ${spentWt} for ${reqWeight} (tax +${tax})`;
      this.txStatusEl.style.color = "#39FF88";
    } else {
      this.txStatusEl.textContent = `Insufficient Silo · Unmet ${formatStoneCompact(result.unmet)}`;
      this.txStatusEl.style.color = "#FF2A2A";
    }

    this.txAmountsEl.textContent = `Spent [${formatStoneCompact(result.spent)}] · Remaining [${formatStoneCompact(result.remaining)}]`;

    this.txEdgesEl.replaceChildren();
    for (const edge of result.edges) {
      const li = document.createElement("li");
      const srcCode = ELEMENT_VISUALS[edge.src].shortCode;
      const dstCode = ELEMENT_VISUALS[edge.dst].shortCode;
      li.textContent = `${edge.spentUnits}${srcCode} → ${edge.producedUnits}${dstCode} (${edge.unitsPerOutput}:1 ${edge.ratio})`;
      this.txEdgesEl.appendChild(li);
    }

    const hasArmory =
      this.currentModel !== null &&
      this.currentModel.factories.some((f) => f.kind === "armory" && f.active);
    this.forgeBtn.disabled =
      this.currentModel === null ||
      !this.currentModel.isOwner ||
      !hasArmory ||
      reqWeight === 0 ||
      !result.ok;
  }

  private renderFactories(model: FieldDetailModel): void {
    this.factoryCapEl.textContent = `Cap ${model.strongholdCapacity}`;
    this.factoryGridEl.replaceChildren();

    const byKind = new Map<FactoryKind, StrongholdFactoryView>();
    for (const f of model.factories) {
      byKind.set(f.kind, f);
    }

    for (const kind of ALL_FACTORY_KIND) {
      const entry = byKind.get(kind);
      const active = entry?.active ?? false;

      const card = document.createElement("div");
      card.className = "eq-field-factory-card";
      card.dataset["active"] = active ? "true" : "false";

      const top = document.createElement("div");
      top.className = "eq-field-factory-top";
      const name = document.createElement("span");
      name.className = "eq-field-factory-name";
      name.textContent = formatFactoryLabel(kind);
      const badge = document.createElement("span");
      badge.className = active
        ? "eq-field-badge eq-field-badge-ok"
        : "eq-field-badge";
      badge.textContent = active ? "Active" : "Absent";
      top.appendChild(name);
      top.appendChild(badge);

      const desc = document.createElement("span");
      desc.className = "eq-field-factory-desc";
      desc.textContent = entry?.note ?? formatFactoryRole(kind);

      card.appendChild(top);
      card.appendChild(desc);
      this.factoryGridEl.appendChild(card);
    }
  }

  private renderAttackerQueue(model: FieldDetailModel): void {
    const slotMap = new Map<number, AttackerQueueSlotView>();
    let occupiedCount = 0;
    for (const slot of model.attackerQueue) {
      if (slot.slotIndex >= 0 && slot.slotIndex < ATTACKER_QUEUE_CAPACITY) {
        slotMap.set(slot.slotIndex, slot);
        if (slot.state === "occupied") {
          occupiedCount += 1;
        }
      }
    }

    this.queueCountEl.textContent = `${occupiedCount} / ${ATTACKER_QUEUE_CAPACITY}`;
    this.queueGridEl.replaceChildren();

    for (let i = 0; i < ATTACKER_QUEUE_CAPACITY; i++) {
      const slot = slotMap.get(i);
      const el = document.createElement("div");
      el.className = "eq-field-slot";

      const idx = document.createElement("span");
      idx.className = "eq-field-slot-index eq-field-mono";
      idx.textContent = `Slot ${i + 1}`;
      el.appendChild(idx);

      if (slot === undefined || slot.state === "empty") {
        el.dataset["state"] = "empty";
        el.dataset["current"] = "false";
        const lbl = document.createElement("span");
        lbl.className = "eq-field-slot-label";
        lbl.textContent = "Open";
        el.appendChild(lbl);
      } else {
        el.dataset["state"] = "occupied";
        el.dataset["current"] = slot.isCurrentBattle ? "true" : "false";
        const lbl = document.createElement("span");
        lbl.className = "eq-field-slot-label";
        lbl.textContent = slot.attackerLabel;
        const meta = document.createElement("span");
        meta.className = "eq-field-slot-meta eq-field-mono";
        const statusText = slot.isCurrentBattle ? "Fighting" : "Queued";
        meta.textContent = `${statusText} · Wt ${slot.squadWeight} · ${slot.unitCount}u`;
        el.appendChild(lbl);
        el.appendChild(meta);
      }

      this.queueGridEl.appendChild(el);
    }
  }

  private renderGarrison(): void {
    const model = this.currentModel;
    const scientsCount = model?.garrisonScients.length ?? 0;
    const nescientsCount = model?.garrisonNescients.length ?? 0;
    const weaponsCount = model?.armoryWeapons.length ?? 0;

    this.garrisonTabBtns.scients.textContent = `Scients (${scientsCount})`;
    this.garrisonTabBtns.nescients.textContent = `Nescients (${nescientsCount})`;
    this.garrisonTabBtns.weapons.textContent = `Weapons (${weaponsCount})`;

    for (const tab of ["scients", "nescients", "weapons"] as const) {
      this.garrisonTabBtns[tab].setAttribute(
        "aria-selected",
        tab === this.activeGarrisonTab ? "true" : "false",
      );
    }

    this.garrisonListEl.replaceChildren();
    if (model === null) {
      return;
    }

    switch (this.activeGarrisonTab) {
      case "scients": {
        if (model.garrisonScients.length === 0) {
          const empty = document.createElement("p");
          empty.className = "eq-field-empty";
          empty.textContent = "No Scients garrisoned in this stronghold.";
          this.garrisonListEl.appendChild(empty);
          return;
        }
        for (const s of model.garrisonScients) {
          const card = document.createElement("div");
          card.className = "eq-field-row-card";
          const top = document.createElement("div");
          top.className = "eq-field-row-top";

          const left = document.createElement("div");
          left.className = "eq-field-header-left";
          const idEl = document.createElement("span");
          idEl.className = "eq-field-mono";
          idEl.style.fontWeight = "700";
          idEl.textContent = `Scient #${s.id}`;
          const vis = getElementVisual(s.primary);
          const primBadge = document.createElement("span");
          primBadge.className = "eq-field-badge";
          primBadge.style.borderColor = vis.border;
          primBadge.style.color = vis.color;
          primBadge.textContent = vis.label;
          const statusBadge = document.createElement("span");
          statusBadge.className = s.isAlive
            ? "eq-field-badge eq-field-badge-ok"
            : "eq-field-badge eq-field-badge-err";
          statusBadge.textContent = s.isAlive ? "Alive" : "Expired";
          left.appendChild(idEl);
          left.appendChild(primBadge);
          left.appendChild(statusBadge);

          const inspectBtn = document.createElement("button");
          inspectBtn.type = "button";
          inspectBtn.className = "eq-field-btn";
          inspectBtn.textContent = "Inspect";
          inspectBtn.addEventListener("click", () => {
            this.emit({ tag: "inspectUnit", unitKind: "scient", unitId: s.id });
          });

          top.appendChild(left);
          top.appendChild(inspectBtn);

          const meta = document.createElement("div");
          meta.className = "eq-field-row-meta eq-field-mono";
          meta.textContent = `Weapon: ${formatWeaponLabel(s.weaponKind)} · Age ${s.ageYears}/${s.maxYears}y · Wt ${stoneWeight(s.comp)}`;

          card.appendChild(top);
          card.appendChild(meta);
          card.appendChild(renderMiniStoneBars(s.comp));
          this.garrisonListEl.appendChild(card);
        }
        return;
      }

      case "nescients": {
        if (model.garrisonNescients.length === 0) {
          const empty = document.createElement("p");
          empty.className = "eq-field-empty";
          empty.textContent = "No Nescients stabled in this stronghold.";
          this.garrisonListEl.appendChild(empty);
          return;
        }
        for (const n of model.garrisonNescients) {
          const card = document.createElement("div");
          card.className = "eq-field-row-card";
          const top = document.createElement("div");
          top.className = "eq-field-row-top";

          const left = document.createElement("div");
          left.className = "eq-field-header-left";
          const idEl = document.createElement("span");
          idEl.className = "eq-field-mono";
          idEl.style.fontWeight = "700";
          idEl.textContent = `Nescient #${n.id} · ${n.species}`;
          const vis = getElementVisual(n.primary);
          const primBadge = document.createElement("span");
          primBadge.className = "eq-field-badge";
          primBadge.style.borderColor = vis.border;
          primBadge.style.color = vis.color;
          primBadge.textContent = vis.label;
          left.appendChild(idEl);
          left.appendChild(primBadge);
          if (n.mountedByUnitId !== null) {
            const mounted = document.createElement("span");
            mounted.className = "eq-field-badge eq-field-badge-warn";
            mounted.textContent = `Mounted #${n.mountedByUnitId}`;
            left.appendChild(mounted);
          }

          const inspectBtn = document.createElement("button");
          inspectBtn.type = "button";
          inspectBtn.className = "eq-field-btn";
          inspectBtn.textContent = "Inspect";
          inspectBtn.addEventListener("click", () => {
            this.emit({ tag: "inspectUnit", unitKind: "nescient", unitId: n.id });
          });

          top.appendChild(left);
          top.appendChild(inspectBtn);

          const meta = document.createElement("div");
          meta.className = "eq-field-row-meta eq-field-mono";
          meta.textContent = `Age ${n.ageYears}/${n.maxYears}y · Wt ${stoneWeight(n.comp)}`;

          card.appendChild(top);
          card.appendChild(meta);
          card.appendChild(renderMiniStoneBars(n.comp));
          this.garrisonListEl.appendChild(card);
        }
        return;
      }

      case "weapons": {
        if (model.armoryWeapons.length === 0) {
          const empty = document.createElement("p");
          empty.className = "eq-field-empty";
          empty.textContent = "Armory holds no forged weapons.";
          this.garrisonListEl.appendChild(empty);
          return;
        }
        for (const w of model.armoryWeapons) {
          const card = document.createElement("div");
          card.className = "eq-field-row-card";
          const top = document.createElement("div");
          top.className = "eq-field-row-top";

          const left = document.createElement("div");
          left.className = "eq-field-header-left";
          const idEl = document.createElement("span");
          idEl.className = "eq-field-mono";
          idEl.style.fontWeight = "700";
          idEl.textContent = `${formatWeaponLabel(w.kind)} #${w.id}`;
          const vis = getElementVisual(w.primary);
          const primBadge = document.createElement("span");
          primBadge.className = "eq-field-badge";
          primBadge.style.borderColor = vis.border;
          primBadge.style.color = vis.color;
          primBadge.textContent = vis.label;
          left.appendChild(idEl);
          left.appendChild(primBadge);

          const wt = document.createElement("span");
          wt.className = "eq-field-mono";
          wt.style.fontSize = "11px";
          wt.style.color = "#8E939E";
          wt.textContent = `Wt ${stoneWeight(w.comp)}`;

          top.appendChild(left);
          top.appendChild(wt);

          card.appendChild(top);
          card.appendChild(renderMiniStoneBars(w.comp));
          this.garrisonListEl.appendChild(card);
        }
        return;
      }

      default:
        assertNever(this.activeGarrisonTab);
    }
  }
}
