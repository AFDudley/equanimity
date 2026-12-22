import type { Element, StoneDto } from "../generated/equanimity_wire";
import {
  EFWI_ELEMENTS,
  ELEMENT_VISUALS,
  formatStoneBars,
  getElementVisual,
} from "../ui/preview";

export type DetailLevel = "existence" | "adjacentDetail" | "fullDetail";

export const ALL_DETAIL_LEVEL = [
  "existence",
  "adjacentDetail",
  "fullDetail",
] as const;

export interface WorldFieldCardBase {
  readonly id: number;
  readonly quadrant: Element;
  readonly isOwnStronghold?: boolean;
  readonly hasRoad?: boolean;
  readonly intelGrantedByContractId?: number | null;
}

export interface ExistenceFieldCard extends WorldFieldCardBase {
  readonly detail: "existence";
}

export interface AdjacentDetailFieldCard extends WorldFieldCardBase {
  readonly detail: "adjacentDetail";
  readonly ownerId: number;
  readonly ownerLabel: string;
  readonly fieldWeight: number;
  readonly defendingSquadWeight: number;
  readonly defendingUnitCount: number;
  readonly inBattle: boolean;
}

export interface FullDetailFieldCard extends WorldFieldCardBase {
  readonly detail: "fullDetail";
  readonly ownerId: number;
  readonly ownerLabel: string;
  readonly fieldWeight: number;
  readonly defendingSquadWeight: number;
  readonly defendingUnitCount: number;
  readonly inBattle: boolean;
  readonly stoneComp: StoneDto;
  readonly tileCount: number;
  readonly attackerQueueCount: number;
  readonly factoryCount: number;
  readonly canEnterField: boolean;
  readonly canMoveSquad: boolean;
}

export type WorldFieldCard =
  | ExistenceFieldCard
  | AdjacentDetailFieldCard
  | FullDetailFieldCard;

export interface WorldOverviewModel {
  readonly worldSeedLabel: string;
  readonly gameYear?: number | undefined;
  readonly gameMonth?: number | undefined;
  readonly gameWeek?: number | undefined;
  readonly gameDay: number;
  readonly season?: string | undefined;
  readonly worldLog?: readonly string[] | undefined;
  readonly playerId: number;
  readonly fields: readonly WorldFieldCard[];
  readonly selectedFieldId: number | null;
  readonly activeQuadrantFilter: Element | null;
}

export type WorldOverviewEvent =
  | { readonly tag: "selectField"; readonly fieldId: number }
  | { readonly tag: "enterField"; readonly fieldId: number }
  | { readonly tag: "moveSquad"; readonly fieldId: number }
  | { readonly tag: "filterQuadrant"; readonly quadrant: Element | null };

const WORLD_STYLE_ID = "eq-world-overview-styles";

const WORLD_CSS = `
.eq-world-root {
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
  --eq-accent-ok: #39FF88;
  --eq-accent-warn: #FF9E1B;
  --eq-accent-err: #FF2A2A;
  --eq-accent-fire: #FF338A;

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

.eq-world-root *,
.eq-world-root *::before,
.eq-world-root *::after {
  box-sizing: border-box;
}

.eq-world-mono {
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-variant-numeric: tabular-nums;
}

.eq-world-header {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 0;
  border: 1px solid var(--eq-border);
  background: var(--eq-obsidian-bg);
  min-width: 0;
  max-width: 100%;
}

.eq-world-header-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--eq-border);
  min-width: 0;
}

.eq-world-title {
  margin: 0;
  font-size: 13px;
  font-weight: 700;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--eq-accent-cyan);
}

.eq-world-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
  max-width: 100%;
}

.eq-world-pill {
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

.eq-world-pill-muted {
  color: var(--eq-text-muted);
  font-weight: 600;
}

.eq-world-season-pill {
  border-color: var(--eq-accent-cyan);
  color: var(--eq-text);
}

.eq-world-chronicle {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--eq-border);
  background: var(--eq-obsidian-bg);
  min-width: 0;
  max-width: 100%;
}

.eq-world-chronicle-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  background: var(--eq-obsidian-elev);
  border-bottom: 1px solid var(--eq-border);
}

.eq-world-chronicle-title {
  margin: 0;
  font-size: 10px;
  font-weight: 800;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--eq-accent-cyan);
}

.eq-world-chronicle-count {
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--eq-text-muted);
}

.eq-world-chronicle-list {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
  max-height: 132px;
  overflow-y: auto;
}

.eq-world-chronicle-item {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 5px 10px;
  border-bottom: 1px solid var(--eq-border);
  font-size: 10px;
  line-height: 1.35;
  color: var(--eq-text);
}

.eq-world-chronicle-item:last-child {
  border-bottom: 0;
}

.eq-world-chronicle-prefix {
  color: var(--eq-accent-cyan);
  font-weight: 700;
  flex-shrink: 0;
}

.eq-world-chronicle-empty {
  padding: 8px 10px;
  font-size: 10px;
  color: var(--eq-text-dim);
  text-transform: uppercase;
  letter-spacing: 0.06em;
}

.eq-world-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  font-size: 10px;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--eq-text-muted);
  min-width: 0;
}

.eq-world-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.eq-world-fog-dot {
  width: 7px;
  height: 7px;
  border-radius: 0;
  flex-shrink: 0;
}

.eq-world-fog-dot[data-level="existence"] {
  background: var(--eq-text-dim);
}

.eq-world-fog-dot[data-level="adjacentDetail"] {
  background: var(--eq-accent-warn);
}

.eq-world-fog-dot[data-level="fullDetail"] {
  background: var(--eq-accent-ok);
}

.eq-world-filter-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  min-width: 0;
  max-width: 100%;
}

.eq-world-filter-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 32px;
  padding: 4px 10px;
  border-radius: 0;
  border: 1px solid var(--eq-border);
  background: var(--eq-surface);
  color: var(--eq-text-muted);
  font-family: inherit;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  cursor: pointer;
  touch-action: manipulation;
  transition: background-color 70ms cubic-bezier(0.2, 0, 0, 1), color 70ms cubic-bezier(0.2, 0, 0, 1), border-color 70ms cubic-bezier(0.2, 0, 0, 1);
}

.eq-world-filter-btn:hover {
  border-color: var(--eq-border-strong);
  background: var(--eq-surface-hover);
  color: var(--eq-text);
}

.eq-world-filter-btn[aria-pressed="true"] {
  border-color: var(--eq-text);
  background: var(--eq-text);
  color: var(--eq-void);
}

.eq-world-swatch {
  width: 8px;
  height: 8px;
  border-radius: 0;
  flex-shrink: 0;
}

.eq-world-quadrants {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  min-width: 0;
  max-width: 100%;
}

.eq-world-quadrant {
  display: flex;
  flex-direction: column;
  gap: 0;
  padding: 0;
  border-radius: 0;
  border: 1px solid var(--eq-border);
  background: var(--eq-obsidian-bg);
  min-width: 0;
  max-width: 100%;
}

.eq-world-quadrant-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  background: var(--eq-obsidian-elev);
  border-bottom: 1px solid var(--eq-border);
  min-width: 0;
}

.eq-world-quadrant-title-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.eq-world-quadrant-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border-radius: 0;
  font-size: 11px;
  font-weight: 800;
  color: var(--eq-void);
  flex-shrink: 0;
}

.eq-world-quadrant-title {
  margin: 0;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--eq-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.eq-world-quadrant-count {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--eq-text-muted);
  flex-shrink: 0;
}

.eq-world-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(220px, 100%), 1fr));
  gap: 8px;
  padding: 10px;
  min-width: 0;
}

.eq-world-empty {
  margin: 0;
  padding: 14px 8px;
  text-align: center;
  color: var(--eq-text-dim);
  font-size: 11px;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  grid-column: 1 / -1;
}

.eq-world-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 9px 10px;
  border-radius: 0;
  border: 1px solid var(--eq-border);
  background: var(--eq-surface);
  cursor: pointer;
  touch-action: manipulation;
  transition: border-color 70ms cubic-bezier(0.2, 0, 0, 1), background-color 70ms cubic-bezier(0.2, 0, 0, 1);
  min-width: 0;
  max-width: 100%;
  text-align: left;
}

.eq-world-card:hover {
  border-color: var(--eq-border-strong);
  background: var(--eq-surface-hover);
}

.eq-world-card[data-selected="true"] {
  border-color: var(--eq-accent-cyan);
  outline: 1px solid var(--eq-accent-cyan);
  outline-offset: -2px;
}

.eq-world-card[data-detail="existence"] {
  border-style: dashed;
  border-color: var(--eq-border);
  background: var(--eq-void);
}

.eq-world-card[data-detail="adjacentDetail"] {
  border-color: rgba(255, 158, 27, 0.45);
}

.eq-world-card[data-detail="fullDetail"] {
  border-color: rgba(57, 255, 136, 0.42);
}

.eq-world-card-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
}

.eq-world-field-id {
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--eq-text);
}

.eq-world-card-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  align-items: center;
  min-width: 0;
}

.eq-world-tag {
  display: inline-flex;
  align-items: center;
  padding: 2px 6px;
  border-radius: 0;
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  border: 1px solid var(--eq-border);
  background: var(--eq-obsidian-elev);
  color: var(--eq-text-muted);
}

.eq-world-tag-fog-existence {
  color: var(--eq-text-dim);
}

.eq-world-tag-fog-adjacentDetail {
  border-color: var(--eq-accent-warn);
  color: var(--eq-accent-warn);
}

.eq-world-tag-fog-fullDetail {
  border-color: var(--eq-accent-ok);
  color: var(--eq-accent-ok);
}

.eq-world-tag-home {
  border-color: var(--eq-accent-cyan);
  color: var(--eq-accent-cyan);
}

.eq-world-tag-battle {
  border-color: var(--eq-accent-err);
  background: #18080A;
  color: var(--eq-accent-err);
}

.eq-world-silhouette {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-height: 54px;
  border-radius: 0;
  background: repeating-linear-gradient(
    -45deg,
    rgba(234, 232, 225, 0.03),
    rgba(234, 232, 225, 0.03) 5px,
    transparent 5px,
    transparent 10px
  );
  border: 1px dashed var(--eq-border);
  color: var(--eq-text-dim);
  font-size: 10px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.eq-world-hex-glyph {
  font-size: 18px;
  line-height: 1;
  color: var(--eq-border-strong);
}

.eq-world-stats {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 1px;
  background: var(--eq-border);
  border: 1px solid var(--eq-border);
  min-width: 0;
}

.eq-world-stat {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 5px 7px;
  border-radius: 0;
  background: var(--eq-surface);
  min-width: 0;
}

.eq-world-stat-label {
  font-size: 9px;
  color: var(--eq-text-dim);
  text-transform: uppercase;
  letter-spacing: 0.08em;
}

.eq-world-stat-value {
  font-size: 11px;
  font-weight: 700;
  color: var(--eq-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.eq-world-bars {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.eq-world-bar-row {
  display: grid;
  grid-template-columns: 18px minmax(0, 1fr) 30px;
  align-items: center;
  gap: 6px;
  font-size: 10px;
  min-width: 0;
}

.eq-world-bar-track {
  height: 5px;
  border-radius: 0;
  background: var(--eq-obsidian-elev);
  border: 1px solid var(--eq-border);
  overflow: hidden;
}

.eq-world-bar-fill {
  height: 100%;
  border-radius: 0;
}

.eq-world-card-footer {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 1px;
  background: var(--eq-border);
  border: 1px solid var(--eq-border);
  margin-top: 2px;
  min-width: 0;
}

.eq-world-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 36px;
  min-width: 0;
  padding: 6px 8px;
  border-radius: 0;
  border: 0;
  background: var(--eq-surface);
  color: var(--eq-text);
  font-family: inherit;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  touch-action: manipulation;
  transition: background-color 70ms cubic-bezier(0.2, 0, 0, 1), color 70ms cubic-bezier(0.2, 0, 0, 1);
}

.eq-world-btn:hover:not(:disabled) {
  background: var(--eq-text);
  color: var(--eq-void);
}

.eq-world-btn:disabled {
  opacity: 0.36;
  cursor: not-allowed;
}

.eq-world-btn-primary {
  background: var(--eq-text);
  color: var(--eq-void);
}

.eq-world-btn-primary:hover:not(:disabled) {
  background: var(--eq-accent-cyan);
  color: var(--eq-void);
}

.eq-world-root [hidden] {
  display: none !important;
}

@media (max-width: 768px) {
  .eq-world-root {
    gap: 8px;
    padding: max(8px, env(safe-area-inset-top)) max(8px, env(safe-area-inset-right)) max(16px, env(safe-area-inset-bottom)) max(8px, env(safe-area-inset-left));
  }

  .eq-world-quadrants {
    grid-template-columns: minmax(0, 1fr);
  }

  .eq-world-grid {
    grid-template-columns: minmax(0, 1fr);
    padding: 8px;
  }

  .eq-world-pill {
    white-space: normal;
    overflow-wrap: anywhere;
  }

  .eq-world-filter-btn,
  .eq-world-btn {
    min-height: 44px;
    touch-action: manipulation;
  }
}
`;

function ensureWorldStyles(): void {
  if (document.getElementById(WORLD_STYLE_ID) !== null) {
    return;
  }
  const style = document.createElement("style");
  style.id = WORLD_STYLE_ID;
  style.textContent = WORLD_CSS;
  document.head.appendChild(style);
}

function cleanupWorldStylesIfUnused(): void {
  if (document.querySelector(".eq-world-root") !== null) {
    return;
  }
  document.getElementById(WORLD_STYLE_ID)?.remove();
}

function assertNever(value: never): never {
  throw new Error(`Unhandled discriminant: ${String(value)}`);
}

export function formatDetailLevelLabel(level: DetailLevel): string {
  switch (level) {
    case "existence":
      return "Existence";
    case "adjacentDetail":
      return "Adjacent";
    case "fullDetail":
      return "Full Detail";
    default:
      return assertNever(level);
  }
}

export function groupFieldsByQuadrant(
  fields: readonly WorldFieldCard[],
): Readonly<Record<Element, readonly WorldFieldCard[]>> {
  const earth: WorldFieldCard[] = [];
  const fire: WorldFieldCard[] = [];
  const wind: WorldFieldCard[] = [];
  const ice: WorldFieldCard[] = [];
  for (const field of fields) {
    switch (field.quadrant) {
      case "earth":
        earth.push(field);
        break;
      case "fire":
        fire.push(field);
        break;
      case "wind":
        wind.push(field);
        break;
      case "ice":
        ice.push(field);
        break;
      default:
        assertNever(field.quadrant);
    }
  }
  return { earth, fire, wind, ice };
}

function makeStat(label: string, value: string, mono = false): HTMLDivElement {
  const box = document.createElement("div");
  box.className = "eq-world-stat";
  const lbl = document.createElement("span");
  lbl.className = "eq-world-stat-label";
  lbl.textContent = label;
  const val = document.createElement("span");
  val.className = mono ? "eq-world-stat-value eq-world-mono" : "eq-world-stat-value";
  val.textContent = value;
  box.appendChild(lbl);
  box.appendChild(val);
  return box;
}

function makeTag(text: string, extraClass: string): HTMLSpanElement {
  const tag = document.createElement("span");
  tag.className = `eq-world-tag ${extraClass}`;
  tag.textContent = text;
  return tag;
}

export class WorldOverviewView {
  readonly element: HTMLElement;

  private readonly seedPillEl: HTMLSpanElement;
  private readonly seasonPillEl: HTMLSpanElement;
  private readonly seasonSwatchEl: HTMLSpanElement;
  private readonly seasonTextEl: HTMLSpanElement;
  private readonly dayPillEl: HTMLSpanElement;
  private readonly playerPillEl: HTMLSpanElement;
  private readonly chronicleCountEl: HTMLSpanElement;
  private readonly chronicleListEl: HTMLUListElement;
  private readonly filterButtons: Map<Element | "all", HTMLButtonElement> = new Map();
  private readonly quadrantSections: Readonly<Record<Element, HTMLElement>>;
  private readonly quadrantCounts: Readonly<Record<Element, HTMLSpanElement>>;
  private readonly quadrantGrids: Readonly<Record<Element, HTMLDivElement>>;

  private readonly listeners: Set<(ev: WorldOverviewEvent) => void> = new Set();
  private destroyed = false;

  constructor() {
    ensureWorldStyles();

    this.element = document.createElement("section");
    this.element.className = "eq-world-root";
    this.element.setAttribute("aria-label", "World overview");

    // Header
    const header = document.createElement("header");
    header.className = "eq-world-header";

    const headerTop = document.createElement("div");
    headerTop.className = "eq-world-header-top";

    const title = document.createElement("h2");
    title.className = "eq-world-title";
    title.textContent = "World Overview · EFWI Quadrants";

    const meta = document.createElement("div");
    meta.className = "eq-world-meta";

    this.seedPillEl = document.createElement("span");
    this.seedPillEl.className = "eq-world-pill eq-world-pill-muted eq-world-mono";
    this.seedPillEl.textContent = "Seed —";

    this.seasonPillEl = document.createElement("span");
    this.seasonPillEl.className = "eq-world-pill eq-world-season-pill eq-world-mono";
    this.seasonSwatchEl = document.createElement("span");
    this.seasonSwatchEl.className = "eq-world-swatch";
    this.seasonSwatchEl.style.background = ELEMENT_VISUALS.earth.color;
    this.seasonTextEl = document.createElement("span");
    this.seasonTextEl.textContent = "EARTH SEASON";
    this.seasonPillEl.appendChild(this.seasonSwatchEl);
    this.seasonPillEl.appendChild(this.seasonTextEl);

    this.dayPillEl = document.createElement("span");
    this.dayPillEl.className = "eq-world-pill eq-world-mono";
    this.dayPillEl.textContent = "Day 0";

    this.playerPillEl = document.createElement("span");
    this.playerPillEl.className = "eq-world-pill eq-world-mono";
    this.playerPillEl.textContent = "Player #—";

    meta.appendChild(this.seedPillEl);
    meta.appendChild(this.seasonPillEl);
    meta.appendChild(this.dayPillEl);
    meta.appendChild(this.playerPillEl);
    headerTop.appendChild(title);
    headerTop.appendChild(meta);

    // 3-tier fog legend
    const legend = document.createElement("div");
    legend.className = "eq-world-legend";
    legend.setAttribute("aria-label", "Fog of war visibility legend");
    for (const level of ALL_DETAIL_LEVEL) {
      const item = document.createElement("span");
      item.className = "eq-world-legend-item";
      const dot = document.createElement("span");
      dot.className = "eq-world-fog-dot";
      dot.dataset["level"] = level;
      const text = document.createElement("span");
      text.textContent =
        level === "existence"
          ? "Existence: silhouette & ID"
          : level === "adjacentDetail"
            ? "Adjacent: owner & weights"
            : "Full Detail: breakdown & actions";
      item.appendChild(dot);
      item.appendChild(text);
      legend.appendChild(item);
    }

    // Quadrant filter bar
    const filterBar = document.createElement("div");
    filterBar.className = "eq-world-filter-bar";
    filterBar.setAttribute("role", "group");
    filterBar.setAttribute("aria-label", "Filter quadrants");

    const allBtn = document.createElement("button");
    allBtn.type = "button";
    allBtn.className = "eq-world-filter-btn";
    allBtn.textContent = "All Quadrants";
    allBtn.setAttribute("aria-pressed", "true");
    allBtn.addEventListener("click", () => {
      this.emit({ tag: "filterQuadrant", quadrant: null });
    });
    filterBar.appendChild(allBtn);
    this.filterButtons.set("all", allBtn);

    for (const el of EFWI_ELEMENTS) {
      const vis = ELEMENT_VISUALS[el];
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "eq-world-filter-btn";
      btn.setAttribute("aria-pressed", "false");
      const sw = document.createElement("span");
      sw.className = "eq-world-swatch";
      sw.style.background = vis.color;
      const label = document.createElement("span");
      label.textContent = `${vis.label} (${vis.shortCode})`;
      btn.appendChild(sw);
      btn.appendChild(label);
      btn.addEventListener("click", () => {
        this.emit({ tag: "filterQuadrant", quadrant: el });
      });
      filterBar.appendChild(btn);
      this.filterButtons.set(el, btn);
    }

    header.appendChild(headerTop);
    header.appendChild(legend);
    header.appendChild(filterBar);
    this.element.appendChild(header);

    // Compact World Chronicle panel (PERMITTED // RIXIM)
    const chronicle = document.createElement("section");
    chronicle.className = "eq-world-chronicle";
    chronicle.setAttribute("aria-label", "World chronicle");

    const chronicleHeader = document.createElement("div");
    chronicleHeader.className = "eq-world-chronicle-header";

    const chronicleTitle = document.createElement("h3");
    chronicleTitle.className = "eq-world-chronicle-title";
    chronicleTitle.textContent = "WORLD CHRONICLE";

    this.chronicleCountEl = document.createElement("span");
    this.chronicleCountEl.className = "eq-world-chronicle-count eq-world-mono";
    this.chronicleCountEl.textContent = "0 EVENTS · LEAN KERNEL";

    chronicleHeader.appendChild(chronicleTitle);
    chronicleHeader.appendChild(this.chronicleCountEl);

    this.chronicleListEl = document.createElement("ul");
    this.chronicleListEl.className = "eq-world-chronicle-list";

    chronicle.appendChild(chronicleHeader);
    chronicle.appendChild(this.chronicleListEl);
    this.element.appendChild(chronicle);

    // 4 EFWI quadrant containers
    const quadrantsWrap = document.createElement("div");
    quadrantsWrap.className = "eq-world-quadrants";

    const buildQuadrant = (el: Element): {
      section: HTMLElement;
      count: HTMLSpanElement;
      grid: HTMLDivElement;
    } => {
      const vis = getElementVisual(el);
      const section = document.createElement("section");
      section.className = "eq-world-quadrant";
      section.dataset["quadrant"] = el;
      section.style.borderColor = vis.border;
      section.setAttribute("aria-label", `${vis.label} quadrant`);

      const qHeader = document.createElement("div");
      qHeader.className = "eq-world-quadrant-header";

      const titleWrap = document.createElement("div");
      titleWrap.className = "eq-world-quadrant-title-wrap";

      const badge = document.createElement("span");
      badge.className = "eq-world-quadrant-badge";
      badge.style.background = vis.color;
      badge.textContent = vis.shortCode;

      const qTitle = document.createElement("h3");
      qTitle.className = "eq-world-quadrant-title";
      qTitle.textContent = `${vis.label} Quadrant`;

      titleWrap.appendChild(badge);
      titleWrap.appendChild(qTitle);

      const count = document.createElement("span");
      count.className = "eq-world-quadrant-count eq-world-mono";
      count.textContent = "0 fields";

      qHeader.appendChild(titleWrap);
      qHeader.appendChild(count);

      const grid = document.createElement("div");
      grid.className = "eq-world-grid";

      section.appendChild(qHeader);
      section.appendChild(grid);
      quadrantsWrap.appendChild(section);
      return { section, count, grid };
    };

    const earthQ = buildQuadrant("earth");
    const fireQ = buildQuadrant("fire");
    const windQ = buildQuadrant("wind");
    const iceQ = buildQuadrant("ice");

    this.quadrantSections = {
      earth: earthQ.section,
      fire: fireQ.section,
      wind: windQ.section,
      ice: iceQ.section,
    };
    this.quadrantCounts = {
      earth: earthQ.count,
      fire: fireQ.count,
      wind: windQ.count,
      ice: iceQ.count,
    };
    this.quadrantGrids = {
      earth: earthQ.grid,
      fire: fireQ.grid,
      wind: windQ.grid,
      ice: iceQ.grid,
    };

    this.element.appendChild(quadrantsWrap);
  }

  onEvent(listener: (ev: WorldOverviewEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  update(model: WorldOverviewModel): void {
    if (this.destroyed) {
      return;
    }

    this.seedPillEl.textContent = `Seed ${model.worldSeedLabel}`;

    const rawSeason = (model.season ?? "earth").toLowerCase();
    const seasonEl: Element =
      rawSeason === "fire" || rawSeason === "wind" || rawSeason === "ice" ? rawSeason : "earth";
    const seasonVis = getElementVisual(seasonEl);
    this.seasonSwatchEl.style.background = seasonVis.color;
    this.seasonPillEl.style.borderColor = seasonVis.border;
    this.seasonTextEl.textContent = `${seasonVis.label.toUpperCase()} SEASON`;

    if (
      model.gameYear !== undefined &&
      model.gameMonth !== undefined &&
      model.gameWeek !== undefined
    ) {
      this.dayPillEl.textContent = `Y${model.gameYear + 1} · M${model.gameMonth + 1} · W${model.gameWeek + 1} · DAY ${model.gameDay}`;
    } else {
      this.dayPillEl.textContent = `Day ${model.gameDay}`;
    }
    this.playerPillEl.textContent = `Player #${model.playerId}`;

    const entries = model.worldLog ?? [];
    this.chronicleCountEl.textContent = `${entries.length} ${entries.length === 1 ? "EVENT" : "EVENTS"} · LEAN KERNEL`;
    this.chronicleListEl.replaceChildren();
    if (entries.length === 0) {
      const emptyLi = document.createElement("li");
      emptyLi.className = "eq-world-chronicle-empty";
      emptyLi.textContent = "Awaiting next world day rollover...";
      this.chronicleListEl.appendChild(emptyLi);
    } else {
      for (const line of entries) {
        const li = document.createElement("li");
        li.className = "eq-world-chronicle-item";
        const sepIdx = line.indexOf(": ");
        if (sepIdx > 0) {
          const prefix = document.createElement("span");
          prefix.className = "eq-world-chronicle-prefix";
          prefix.textContent = line.slice(0, sepIdx);
          const body = document.createElement("span");
          body.textContent = line.slice(sepIdx + 2);
          li.appendChild(prefix);
          li.appendChild(body);
        } else {
          li.textContent = line;
        }
        this.chronicleListEl.appendChild(li);
      }
    }

    for (const [key, btn] of this.filterButtons.entries()) {
      const pressed =
        key === "all"
          ? model.activeQuadrantFilter === null
          : model.activeQuadrantFilter === key;
      btn.setAttribute("aria-pressed", pressed ? "true" : "false");
    }

    const grouped = groupFieldsByQuadrant(model.fields);
    for (const el of EFWI_ELEMENTS) {
      const section = this.quadrantSections[el];
      const countEl = this.quadrantCounts[el];
      const grid = this.quadrantGrids[el];
      const fields = grouped[el];

      const visible =
        model.activeQuadrantFilter === null || model.activeQuadrantFilter === el;
      section.hidden = !visible;

      const noun = fields.length === 1 ? "field" : "fields";
      countEl.textContent = `${fields.length} ${noun}`;

      grid.replaceChildren();
      if (fields.length === 0) {
        const empty = document.createElement("p");
        empty.className = "eq-world-empty";
        empty.textContent = "No discovered fields in this quadrant.";
        grid.appendChild(empty);
        continue;
      }

      for (const card of fields) {
        const isSelected = model.selectedFieldId === card.id;
        grid.appendChild(this.renderFieldCard(card, isSelected));
      }
    }
  }

  destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    this.listeners.clear();
    this.element.remove();
    cleanupWorldStylesIfUnused();
  }

  private emit(ev: WorldOverviewEvent): void {
    if (this.destroyed) {
      return;
    }
    for (const listener of this.listeners) {
      listener(ev);
    }
  }

  private renderFieldCard(card: WorldFieldCard, isSelected: boolean): HTMLElement {
    const el = document.createElement("article");
    el.className = "eq-world-card";
    el.dataset["fieldId"] = String(card.id);
    el.dataset["detail"] = card.detail;
    el.dataset["selected"] = isSelected ? "true" : "false";
    el.tabIndex = 0;
    el.setAttribute("role", "button");
    el.setAttribute("aria-pressed", isSelected ? "true" : "false");
    el.setAttribute(
      "aria-label",
      `Field ${card.id}, ${getElementVisual(card.quadrant).label} quadrant, ${formatDetailLevelLabel(card.detail)}`,
    );

    const handleSelect = (): void => {
      this.emit({ tag: "selectField", fieldId: card.id });
    };
    el.addEventListener("click", handleSelect);
    el.addEventListener("keydown", (ev: KeyboardEvent) => {
      if (ev.target !== el) {
        return;
      }
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        handleSelect();
      }
    });

    // Top row: Field ID + fog level badge (+ structural hints)
    const top = document.createElement("div");
    top.className = "eq-world-card-top";

    const idSpan = document.createElement("span");
    idSpan.className = "eq-world-field-id eq-world-mono";
    idSpan.textContent = `Field #${card.id}`;

    const badges = document.createElement("div");
    badges.className = "eq-world-card-badges";
    badges.appendChild(
      makeTag(formatDetailLevelLabel(card.detail), `eq-world-tag-fog-${card.detail}`),
    );
    if (card.isOwnStronghold === true) {
      badges.appendChild(makeTag("Home", "eq-world-tag-home"));
    }
    if (card.hasRoad === true) {
      badges.appendChild(makeTag("Road", ""));
    }
    if (card.intelGrantedByContractId !== undefined && card.intelGrantedByContractId !== null) {
      badges.appendChild(makeTag(`Intel #${card.intelGrantedByContractId}`, ""));
    }

    top.appendChild(idSpan);
    top.appendChild(badges);
    el.appendChild(top);

    // Strictly branch rendering on the 3-tier DetailLevel discriminated union
    switch (card.detail) {
      case "existence": {
        const silhouette = document.createElement("div");
        silhouette.className = "eq-world-silhouette";
        silhouette.setAttribute("aria-hidden", "true");
        const hex = document.createElement("span");
        hex.className = "eq-world-hex-glyph";
        hex.textContent = "⬡";
        const caption = document.createElement("span");
        caption.textContent = "Unscouted territory · ID only";
        silhouette.appendChild(hex);
        silhouette.appendChild(caption);
        el.appendChild(silhouette);
        break;
      }

      case "adjacentDetail": {
        if (card.inBattle) {
          badges.appendChild(makeTag("Battle", "eq-world-tag-battle"));
        }
        const stats = document.createElement("div");
        stats.className = "eq-world-stats";
        stats.appendChild(makeStat("Owner", card.ownerLabel));
        stats.appendChild(makeStat("Field Wt", String(card.fieldWeight), true));
        stats.appendChild(makeStat("Def. Squad Wt", String(card.defendingSquadWeight), true));
        stats.appendChild(makeStat("Defenders", String(card.defendingUnitCount), true));
        el.appendChild(stats);
        break;
      }

      case "fullDetail": {
        if (card.inBattle) {
          badges.appendChild(makeTag("Battle", "eq-world-tag-battle"));
        }
        const stats = document.createElement("div");
        stats.className = "eq-world-stats";
        stats.appendChild(makeStat("Owner", card.ownerLabel));
        stats.appendChild(makeStat("Field Wt", String(card.fieldWeight), true));
        stats.appendChild(makeStat("Def. Squad Wt", String(card.defendingSquadWeight), true));
        stats.appendChild(
          makeStat("Queue / Tiles", `${card.attackerQueueCount}/6 · ${card.tileCount}`, true),
        );
        stats.appendChild(makeStat("Defenders", String(card.defendingUnitCount), true));
        stats.appendChild(makeStat("Factories", String(card.factoryCount), true));
        el.appendChild(stats);

        // Full EFWI stone composition breakdown
        const bars = document.createElement("div");
        bars.className = "eq-world-bars";
        for (const datum of formatStoneBars(card.stoneComp)) {
          const row = document.createElement("div");
          row.className = "eq-world-bar-row";

          const code = document.createElement("span");
          code.className = "eq-world-mono";
          code.style.color = datum.visual.color;
          code.style.fontWeight = "700";
          code.textContent = datum.visual.shortCode;

          const track = document.createElement("div");
          track.className = "eq-world-bar-track";
          const fill = document.createElement("div");
          fill.className = "eq-world-bar-fill";
          fill.style.width = `${datum.widthPct}%`;
          fill.style.background = datum.visual.color;
          track.appendChild(fill);

          const val = document.createElement("span");
          val.className = "eq-world-mono";
          val.style.textAlign = "right";
          val.style.color = "#8E939E";
          val.textContent = String(datum.value);

          row.appendChild(code);
          row.appendChild(track);
          row.appendChild(val);
          bars.appendChild(row);
        }
        el.appendChild(bars);

        const footer = document.createElement("div");
        footer.className = "eq-world-card-footer";

        const enterBtn = document.createElement("button");
        enterBtn.type = "button";
        enterBtn.className = "eq-world-btn eq-world-btn-primary";
        enterBtn.textContent = "Enter Field";
        enterBtn.disabled = !card.canEnterField;
        enterBtn.addEventListener("click", (ev: MouseEvent) => {
          ev.stopPropagation();
          this.emit({ tag: "enterField", fieldId: card.id });
        });

        const moveBtn = document.createElement("button");
        moveBtn.type = "button";
        moveBtn.className = "eq-world-btn";
        moveBtn.textContent = "Move Squad";
        moveBtn.disabled = !card.canMoveSquad;
        moveBtn.addEventListener("click", (ev: MouseEvent) => {
          ev.stopPropagation();
          this.emit({ tag: "moveSquad", fieldId: card.id });
        });

        footer.appendChild(enterBtn);
        footer.appendChild(moveBtn);
        el.appendChild(footer);
        break;
      }

      default:
        assertNever(card);
    }

    return el;
  }
}
