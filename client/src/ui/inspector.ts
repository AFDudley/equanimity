import type { BattleUnitView, Element, TileView, WeaponKind } from "../generated/equanimity_wire";
import {
  EFWI_ELEMENTS,
  ELEMENT_VISUALS,
  computeHpPercent,
  describeTileDefense,
  formatDirectionLabel,
  formatHex,
  formatSideLabel,
  formatStoneBars,
  formatUnitKindLabel,
} from "./preview";

const WEAPON_LABELS: Readonly<Record<WeaponKind, string>> = {
  sword: "Sword · Melee (1)",
  glove: "Glove · DoT (1)",
  wand: "Wand · Line (5–8)",
  bow: "Bow · Volley (5–8)",
};

interface ElementBarRefs {
  readonly fill: HTMLDivElement;
  readonly value: HTMLSpanElement;
  readonly pct: HTMLSpanElement;
}

export class UnitInspectorPanel {
  readonly element: HTMLElement;

  private readonly toggleBtn: HTMLButtonElement;
  private readonly summaryEl: HTMLSpanElement;
  private readonly chevronEl: HTMLSpanElement;
  private readonly bodyEl: HTMLDivElement;
  private readonly emptyEl: HTMLParagraphElement;
  private readonly contentEl: HTMLDivElement;

  private readonly unitIdEl: HTMLSpanElement;
  private readonly activeBadgeEl: HTMLSpanElement;
  private readonly kindBadgeEl: HTMLSpanElement;
  private readonly sideBadgeEl: HTMLSpanElement;
  private readonly ownerEl: HTMLSpanElement;
  private readonly primaryBadgeEl: HTMLSpanElement;
  private readonly primarySwatchEl: HTMLSpanElement;
  private readonly primaryTextEl: HTMLSpanElement;

  private readonly hpValueEl: HTMLSpanElement;
  private readonly hpFillEl: HTMLDivElement;

  private readonly weightValEl: HTMLSpanElement;
  private readonly weaponValEl: HTMLSpanElement;
  private readonly slotValEl: HTMLSpanElement;
  private readonly facingValEl: HTMLSpanElement;
  private readonly posValEl: HTMLSpanElement;
  private readonly tileDefValEl: HTMLSpanElement;
  private readonly tileEfwiEl: HTMLDivElement;

  private readonly elementBars: Readonly<Record<Element, ElementBarRefs>>;

  private collapsed = false;
  private readonly handleToggleClick = (): void => {
    this.setCollapsed(!this.collapsed);
  };

  constructor() {
    this.element = document.createElement("aside");
    this.element.className = "eq-hud-inspector";
    this.element.setAttribute("aria-label", "Unit inspector");
    this.element.dataset["collapsed"] = "false";

    const grip = document.createElement("div");
    grip.className = "eq-hud-sheet-grip";
    grip.setAttribute("aria-hidden", "true");
    this.element.appendChild(grip);

    this.toggleBtn = document.createElement("button");
    this.toggleBtn.type = "button";
    this.toggleBtn.className = "eq-hud-inspector-toggle";
    this.toggleBtn.setAttribute("aria-expanded", "true");
    this.toggleBtn.addEventListener("click", this.handleToggleClick);

    const titleWrap = document.createElement("span");
    titleWrap.className = "eq-hud-inspector-title-wrap";

    const titleEl = document.createElement("span");
    titleEl.className = "eq-hud-inspector-title";
    titleEl.textContent = "Inspector";

    this.summaryEl = document.createElement("span");
    this.summaryEl.className = "eq-hud-inspector-summary";
    this.summaryEl.textContent = "No unit selected";

    titleWrap.appendChild(titleEl);
    titleWrap.appendChild(this.summaryEl);

    this.chevronEl = document.createElement("span");
    this.chevronEl.className = "eq-hud-inspector-chevron";
    this.chevronEl.setAttribute("aria-hidden", "true");
    this.chevronEl.textContent = "▾";

    this.toggleBtn.appendChild(titleWrap);
    this.toggleBtn.appendChild(this.chevronEl);
    this.element.appendChild(this.toggleBtn);

    this.bodyEl = document.createElement("div");
    this.bodyEl.className = "eq-hud-inspector-body";

    this.emptyEl = document.createElement("p");
    this.emptyEl.className = "eq-hud-inspector-empty";
    this.emptyEl.textContent = "Select a unit on the board or turn queue to inspect stats.";
    this.bodyEl.appendChild(this.emptyEl);

    this.contentEl = document.createElement("div");
    this.contentEl.className = "eq-hud-inspector-content";
    this.contentEl.hidden = true;

    // Header identity row
    const idRow = document.createElement("div");
    idRow.className = "eq-hud-inspector-id-row";

    this.unitIdEl = document.createElement("span");
    this.unitIdEl.className = "eq-hud-unit-id";

    this.activeBadgeEl = document.createElement("span");
    this.activeBadgeEl.className = "eq-hud-badge eq-hud-badge-active";
    this.activeBadgeEl.textContent = "Active Turn";
    this.activeBadgeEl.hidden = true;

    this.primaryBadgeEl = document.createElement("span");
    this.primaryBadgeEl.className = "eq-hud-badge eq-hud-badge-element";

    this.primarySwatchEl = document.createElement("span");
    this.primarySwatchEl.className = "eq-hud-crystal-dot";
    this.primarySwatchEl.setAttribute("aria-hidden", "true");

    this.primaryTextEl = document.createElement("span");

    this.primaryBadgeEl.appendChild(this.primarySwatchEl);
    this.primaryBadgeEl.appendChild(this.primaryTextEl);

    idRow.appendChild(this.unitIdEl);
    idRow.appendChild(this.activeBadgeEl);
    idRow.appendChild(this.primaryBadgeEl);
    this.contentEl.appendChild(idRow);

    // Kind, side & owner row
    const metaBadges = document.createElement("div");
    metaBadges.className = "eq-hud-inspector-badges";

    this.kindBadgeEl = document.createElement("span");
    this.kindBadgeEl.className = "eq-hud-badge";

    this.sideBadgeEl = document.createElement("span");
    this.sideBadgeEl.className = "eq-hud-badge";

    this.ownerEl = document.createElement("span");
    this.ownerEl.className = "eq-hud-owner-label";

    metaBadges.appendChild(this.kindBadgeEl);
    metaBadges.appendChild(this.sideBadgeEl);
    metaBadges.appendChild(this.ownerEl);
    this.contentEl.appendChild(metaBadges);

    // HP bar
    const hpSection = document.createElement("div");
    hpSection.className = "eq-hud-hp-section";

    const hpHead = document.createElement("div");
    hpHead.className = "eq-hud-bar-head";

    const hpLabel = document.createElement("span");
    hpLabel.className = "eq-hud-section-label";
    hpLabel.textContent = "HP";

    this.hpValueEl = document.createElement("span");
    this.hpValueEl.className = "eq-hud-mono";

    hpHead.appendChild(hpLabel);
    hpHead.appendChild(this.hpValueEl);

    const hpTrack = document.createElement("div");
    hpTrack.className = "eq-hud-hp-track";

    this.hpFillEl = document.createElement("div");
    this.hpFillEl.className = "eq-hud-hp-fill";
    hpTrack.appendChild(this.hpFillEl);

    hpSection.appendChild(hpHead);
    hpSection.appendChild(hpTrack);
    this.contentEl.appendChild(hpSection);

    // Stat grid
    const statsGrid = document.createElement("dl");
    statsGrid.className = "eq-hud-stats-grid";

    this.weaponValEl = this.appendStatCell(statsGrid, "Weapon");
    this.weightValEl = this.appendStatCell(statsGrid, "Weight");
    this.slotValEl = this.appendStatCell(statsGrid, "Squad Slot");
    this.facingValEl = this.appendStatCell(statsGrid, "Facing");
    this.posValEl = this.appendStatCell(statsGrid, "Hex");
    this.tileDefValEl = this.appendStatCell(statsGrid, "Tile Defense");

    this.contentEl.appendChild(statsGrid);

    // Standing tile EFWI armor readout
    const tileSection = document.createElement("div");
    tileSection.className = "eq-hud-elem-section";
    const tileTitle = document.createElement("div");
    tileTitle.className = "eq-hud-section-label";
    tileTitle.textContent = "Tile Armor (Subtracted per Element)";
    this.tileEfwiEl = document.createElement("div");
    this.tileEfwiEl.className = "eq-hud-tile-efwi eq-hud-mono";
    tileSection.appendChild(tileTitle);
    tileSection.appendChild(this.tileEfwiEl);
    this.contentEl.appendChild(tileSection);

    // Elemental bars in EFWI order
    const elemSection = document.createElement("div");
    elemSection.className = "eq-hud-elem-section";

    const elemTitle = document.createElement("div");
    elemTitle.className = "eq-hud-section-label";
    elemTitle.textContent = "Composition (EFWI)";
    elemSection.appendChild(elemTitle);

    const barList = document.createElement("div");
    barList.className = "eq-hud-elem-list";

    const barsByElement: Record<Element, ElementBarRefs> = {
      earth: this.createElementBarRow(barList, "earth"),
      fire: this.createElementBarRow(barList, "fire"),
      wind: this.createElementBarRow(barList, "wind"),
      ice: this.createElementBarRow(barList, "ice"),
    };
    this.elementBars = barsByElement;

    elemSection.appendChild(barList);
    this.contentEl.appendChild(elemSection);

    this.bodyEl.appendChild(this.contentEl);
    this.element.appendChild(this.bodyEl);
  }

  private appendStatCell(grid: HTMLDListElement, label: string): HTMLSpanElement {
    const cell = document.createElement("div");
    cell.className = "eq-hud-stat-cell";

    const dt = document.createElement("dt");
    dt.className = "eq-hud-stat-label";
    dt.textContent = label;

    const dd = document.createElement("dd");
    dd.className = "eq-hud-stat-value eq-hud-mono";

    const val = document.createElement("span");
    dd.appendChild(val);
    cell.appendChild(dt);
    cell.appendChild(dd);
    grid.appendChild(cell);
    return val;
  }

  private createElementBarRow(parent: HTMLElement, element: Element): ElementBarRefs {
    const visual = ELEMENT_VISUALS[element];

    const row = document.createElement("div");
    row.className = "eq-hud-elem-row";
    row.dataset["element"] = element;

    const label = document.createElement("span");
    label.className = "eq-hud-elem-label";

    const swatch = document.createElement("span");
    swatch.className = "eq-hud-crystal-dot";
    swatch.style.backgroundColor = visual.color;
    swatch.setAttribute("aria-hidden", "true");

    const name = document.createElement("span");
    name.textContent = visual.label;

    label.appendChild(swatch);
    label.appendChild(name);

    const track = document.createElement("div");
    track.className = "eq-hud-elem-track";

    const fill = document.createElement("div");
    fill.className = "eq-hud-elem-fill";
    fill.style.backgroundColor = visual.color;
    track.appendChild(fill);

    const metrics = document.createElement("span");
    metrics.className = "eq-hud-elem-metrics eq-hud-mono";

    const value = document.createElement("span");
    value.className = "eq-hud-elem-val";

    const pct = document.createElement("span");
    pct.className = "eq-hud-elem-pct";

    metrics.appendChild(value);
    metrics.appendChild(pct);

    row.appendChild(label);
    row.appendChild(track);
    row.appendChild(metrics);
    parent.appendChild(row);

    return { fill, value, pct };
  }

  update(unit: BattleUnitView | null, isActive: boolean, standingTile: TileView | null = null): void {
    if (unit === null) {
      this.summaryEl.textContent = "No unit selected";
      this.emptyEl.hidden = false;
      this.contentEl.hidden = true;
      return;
    }

    const kindLabel = formatUnitKindLabel(unit.kind);
    const sideLabel = formatSideLabel(unit.side);
    const primaryVisual = ELEMENT_VISUALS[unit.primary];
    const tileDesc = standingTile !== null ? describeTileDefense(standingTile.comp) : null;

    this.summaryEl.textContent =
      tileDesc !== null
        ? `#${unit.id} · ${WEAPON_LABELS[unit.weapon]} · ${unit.hp}/${unit.maxHp} · TILE DEF ${tileDesc.weight}`
        : `#${unit.id} · ${WEAPON_LABELS[unit.weapon]} · ${unit.hp}/${unit.maxHp}`;
    this.emptyEl.hidden = true;
    this.contentEl.hidden = false;

    this.unitIdEl.textContent = `Unit #${unit.id}`;
    this.activeBadgeEl.hidden = !isActive;

    this.primaryBadgeEl.style.backgroundColor = primaryVisual.surface;
    this.primaryBadgeEl.style.borderColor = primaryVisual.border;
    this.primaryBadgeEl.style.color = primaryVisual.color;
    this.primarySwatchEl.style.backgroundColor = primaryVisual.color;
    this.primaryTextEl.textContent = primaryVisual.label;

    this.kindBadgeEl.textContent = kindLabel;
    this.kindBadgeEl.dataset["kind"] = unit.kind;

    this.sideBadgeEl.textContent = sideLabel;
    this.sideBadgeEl.dataset["side"] = unit.side;

    this.ownerEl.textContent = `Owner #${unit.owner}`;

    const hpPct = computeHpPercent(unit.hp, unit.maxHp);
    this.hpValueEl.textContent = `${unit.hp} / ${unit.maxHp}`;
    this.hpFillEl.style.width = `${hpPct}%`;
    this.hpFillEl.dataset["health"] = hpPct <= 25 ? "critical" : hpPct <= 55 ? "warn" : "ok";

    this.weaponValEl.textContent = WEAPON_LABELS[unit.weapon];
    this.weightValEl.textContent = String(unit.weight);
    this.slotValEl.textContent = `#${unit.squadSlot}`;
    this.facingValEl.textContent = formatDirectionLabel(unit.facing);
    this.posValEl.textContent = formatHex(unit.pos);
    if (standingTile !== null && tileDesc !== null) {
      this.tileDefValEl.textContent = `${tileDesc.weight} · ${tileDesc.tierLabel}`;
      this.tileDefValEl.style.color =
        tileDesc.tone === "shield" ? "#00E5FF" : tileDesc.tone === "dot" ? "#FF9E1B" : "#8E939E";
      const c = standingTile.comp;
      this.tileEfwiEl.innerHTML =
        `<span style="color:#FF9E1B">E ${c.earth}</span>` +
        `<span style="color:#FF338A">F ${c.fire}</span>` +
        `<span style="color:#39FF88">W ${c.wind}</span>` +
        `<span style="color:#00E5FF">I ${c.ice}</span>`;
    } else {
      this.tileDefValEl.textContent = "—";
      this.tileDefValEl.style.color = "";
      this.tileEfwiEl.textContent = "—";
    }

    const bars = formatStoneBars(unit.comp);
    for (let i = 0; i < EFWI_ELEMENTS.length; i++) {
      const element = EFWI_ELEMENTS[i];
      const datum = bars[i];
      if (element === undefined || datum === undefined) {
        continue;
      }
      const ref = this.elementBars[element];
      ref.fill.style.width = `${datum.widthPct}%`;
      ref.value.textContent = String(datum.value);
      ref.pct.textContent = `(${Math.round(datum.widthPct)}%)`;
    }
  }

  setCollapsed(collapsed: boolean): void {
    this.collapsed = collapsed;
    this.element.dataset["collapsed"] = collapsed ? "true" : "false";
    this.toggleBtn.setAttribute("aria-expanded", collapsed ? "false" : "true");
    this.chevronEl.textContent = collapsed ? "▸" : "▾";
  }

  isCollapsed(): boolean {
    return this.collapsed;
  }

  destroy(): void {
    this.toggleBtn.removeEventListener("click", this.handleToggleClick);
    this.element.remove();
  }
}
