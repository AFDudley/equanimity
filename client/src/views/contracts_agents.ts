import type { Element, StoneDto } from "../generated/equanimity_wire";
import { EFWI_ELEMENTS, ELEMENT_VISUALS } from "../ui/preview";
import type { DetailLevel } from "./world";

export type ContractClauseKind = "trade" | "road" | "peaceTreaty" | "intelView";

export const ALL_CONTRACT_CLAUSE_KIND = [
  "trade",
  "road",
  "peaceTreaty",
  "intelView",
] as const;

export type TradeAssetDto =
  | { readonly tag: "stones"; readonly amount: StoneDto }
  | { readonly tag: "field"; readonly fieldId: number }
  | { readonly tag: "reserveUnit"; readonly unitId: number };

export type ContractClauseDto =
  | { readonly tag: "trade"; readonly offer: TradeAssetDto; readonly request: TradeAssetDto }
  | { readonly tag: "road"; readonly fieldId: number }
  | { readonly tag: "peaceTreaty"; readonly fieldId: number }
  | { readonly tag: "intelView"; readonly fieldId: number; readonly level: DetailLevel };

export type ContractStatusView =
  | { readonly tag: "proposed" }
  | {
      readonly tag: "queuedForRatification";
      readonly acceptedAtMs: number;
      readonly applyDay: number;
    }
  | {
      readonly tag: "active";
      readonly activatedDay: number;
      readonly expiresDay: number;
    }
  | {
      readonly tag: "broken";
      readonly brokenByPlayerId: number;
      readonly brokenByLabel: string;
      readonly effectiveEndDay: number;
    }
  | { readonly tag: "aborted"; readonly reason: string }
  | { readonly tag: "rejected" };

export interface ContractCard {
  readonly id: number;
  readonly name: string;
  readonly authorId: number;
  readonly authorLabel: string;
  readonly recipientId: number;
  readonly recipientLabel: string;
  readonly clause: ContractClauseDto;
  readonly durationDays: number;
  readonly proposedDay: number;
  readonly status: ContractStatusView;
}

export type AgentHostModeDto =
  | { readonly tag: "playerHardware" }
  | { readonly tag: "worldHosted"; readonly feePerDay: StoneDto };

export type AgentRunStateDto = "stopped" | "running";

export type AgentListingDto =
  | { readonly tag: "unlisted" }
  | { readonly tag: "forSale"; readonly price: StoneDto };

export interface AgentCard {
  readonly id: number;
  readonly ownerId: number;
  readonly ownerLabel: string;
  readonly name: string;
  readonly hostMode: AgentHostModeDto;
  readonly runState: AgentRunStateDto;
  readonly listing: AgentListingDto;
}

export type ContractsAgentsTab = "contracts" | "agents";

export interface ContractsAgentsModel {
  readonly currentPlayerId: number;
  readonly gameDay: number;
  readonly playerSilo: StoneDto;
  readonly contracts: readonly ContractCard[];
  readonly agents: readonly AgentCard[];
  readonly activeTab?: ContractsAgentsTab;
}

export type ContractsAgentsEvent =
  | { readonly tag: "switchTab"; readonly tab: ContractsAgentsTab }
  | { readonly tag: "acceptContract"; readonly contractId: number }
  | { readonly tag: "rejectContract"; readonly contractId: number }
  | { readonly tag: "breakContract"; readonly contractId: number }
  | {
      readonly tag: "createAgent";
      readonly name: string;
      readonly hostMode: "playerHardware" | "worldHosted";
    }
  | { readonly tag: "startAgent"; readonly agentId: number }
  | { readonly tag: "stopAgent"; readonly agentId: number }
  | {
      readonly tag: "listAgentForSale";
      readonly agentId: number;
      readonly price: StoneDto;
    }
  | { readonly tag: "buyAgent"; readonly agentId: number };

const CA_STYLE_ID = "eq-contracts-agents-styles";

const CA_CSS = `
.eq-ca-root {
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

.eq-ca-root *,
.eq-ca-root *::before,
.eq-ca-root *::after {
  box-sizing: border-box;
}

.eq-ca-mono {
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-variant-numeric: tabular-nums;
}

.eq-ca-header,
.eq-ca-section {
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

.eq-ca-header-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--eq-border);
  min-width: 0;
}

.eq-ca-title {
  margin: 0;
  font-size: 13px;
  font-weight: 700;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--eq-accent-cyan);
}

.eq-ca-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 1px;
  background: var(--eq-border);
  border: 1px solid var(--eq-border);
  align-self: flex-start;
  max-width: 100%;
}

.eq-ca-tab {
  min-height: 34px;
  padding: 5px 14px;
  border-radius: 0;
  border: 0;
  background: var(--eq-surface);
  color: var(--eq-text-muted);
  font-family: inherit;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  cursor: pointer;
  white-space: nowrap;
  touch-action: manipulation;
  transition: background-color 70ms cubic-bezier(0.2, 0, 0, 1), color 70ms cubic-bezier(0.2, 0, 0, 1);
}

.eq-ca-tab:hover {
  background: var(--eq-surface-hover);
  color: var(--eq-text);
}

.eq-ca-tab[aria-selected="true"] {
  background: var(--eq-text);
  color: var(--eq-void);
}

.eq-ca-filter-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  min-width: 0;
  max-width: 100%;
}

.eq-ca-filter-btn {
  min-height: 30px;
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

.eq-ca-filter-btn:hover {
  border-color: var(--eq-border-strong);
  background: var(--eq-surface-hover);
  color: var(--eq-text);
}

.eq-ca-filter-btn[aria-pressed="true"] {
  border-color: var(--eq-text);
  background: var(--eq-text);
  color: var(--eq-void);
}

.eq-ca-section-title {
  margin: -10px -12px 0;
  padding: 7px 12px;
  background: var(--eq-obsidian-elev);
  border-bottom: 1px solid var(--eq-border);
  font-size: 10px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.12em;
  color: var(--eq-accent-cyan);
}

.eq-ca-pill {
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
  letter-spacing: 0.06em;
  text-transform: uppercase;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.eq-ca-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(290px, 100%), 1fr));
  gap: 8px;
  min-width: 0;
}

.eq-ca-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 9px 10px;
  border-radius: 0;
  border: 1px solid var(--eq-border);
  background: var(--eq-surface);
  min-width: 0;
  max-width: 100%;
}

.eq-ca-card-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
}

.eq-ca-card-title {
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--eq-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
  max-width: 100%;
}

.eq-ca-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  min-width: 0;
}

.eq-ca-badge {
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

.eq-ca-badge-ok {
  border-color: var(--eq-ok);
  color: var(--eq-ok);
}

.eq-ca-badge-warn {
  border-color: var(--eq-warn);
  color: var(--eq-warn);
}

.eq-ca-badge-err {
  border-color: var(--eq-err);
  color: var(--eq-err);
}

.eq-ca-badge-info {
  border-color: var(--eq-accent-cyan);
  color: var(--eq-accent-cyan);
}

.eq-ca-detail {
  font-size: 11px;
  color: var(--eq-text);
  overflow-wrap: anywhere;
  min-width: 0;
}

.eq-ca-meta {
  font-size: 10px;
  color: var(--eq-text-muted);
  overflow-wrap: anywhere;
  min-width: 0;
}

.eq-ca-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  min-width: 0;
}

.eq-ca-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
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

.eq-ca-btn:hover:not(:disabled) {
  background: var(--eq-text);
  color: var(--eq-void);
}

.eq-ca-btn:disabled {
  opacity: 0.36;
  cursor: not-allowed;
}

.eq-ca-btn-ok {
  border-color: var(--eq-text);
  background: var(--eq-text);
  color: var(--eq-void);
}

.eq-ca-btn-ok:hover:not(:disabled) {
  border-color: var(--eq-accent-cyan);
  background: var(--eq-accent-cyan);
  color: var(--eq-void);
}

.eq-ca-btn-danger {
  border-color: var(--eq-err);
  background: #18080A;
  color: var(--eq-err);
}

.eq-ca-btn-danger:hover:not(:disabled) {
  background: var(--eq-err);
  color: var(--eq-void);
}

.eq-ca-form {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  min-width: 0;
  max-width: 100%;
}

.eq-ca-input,
.eq-ca-select {
  min-width: 0;
  max-width: 100%;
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

.eq-ca-input:focus,
.eq-ca-select:focus {
  outline: 1px solid var(--eq-accent-cyan);
  border-color: var(--eq-accent-cyan);
}

.eq-ca-input-grow {
  flex: 1 1 180px;
}

.eq-ca-price-row {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr)) auto;
  gap: 6px;
  align-items: end;
  min-width: 0;
}

.eq-ca-price-field {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.eq-ca-price-field label {
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.eq-ca-price-field .eq-ca-input {
  width: 100%;
  padding: 4px 6px;
}

.eq-ca-empty {
  margin: 0;
  padding: 12px 6px;
  text-align: center;
  color: var(--eq-text-dim);
  font-size: 11px;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  grid-column: 1 / -1;
}

.eq-ca-summary-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
  padding: 8px 10px;
  border-radius: 0;
  border: 1px solid var(--eq-warn);
  background: var(--eq-surface);
  color: var(--eq-warn);
  font-size: 11px;
  overflow-wrap: anywhere;
  min-width: 0;
}

.eq-ca-root [hidden] {
  display: none !important;
}

@media (max-width: 768px) {
  .eq-ca-root {
    gap: 8px;
    padding: max(8px, env(safe-area-inset-top)) max(8px, env(safe-area-inset-right)) max(16px, env(safe-area-inset-bottom)) max(8px, env(safe-area-inset-left));
  }

  .eq-ca-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .eq-ca-price-row {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .eq-ca-price-row .eq-ca-btn {
    grid-column: 1 / -1;
  }

  .eq-ca-pill {
    white-space: normal;
    overflow-wrap: anywhere;
  }

  .eq-ca-tab,
  .eq-ca-filter-btn,
  .eq-ca-btn,
  .eq-ca-input,
  .eq-ca-select {
    min-height: 44px;
    touch-action: manipulation;
  }
}
`;

function ensureCaStyles(): void {
  if (document.getElementById(CA_STYLE_ID) !== null) {
    return;
  }
  const style = document.createElement("style");
  style.id = CA_STYLE_ID;
  style.textContent = CA_CSS;
  document.head.appendChild(style);
}

function cleanupCaStylesIfUnused(): void {
  if (document.querySelector(".eq-ca-root") !== null) {
    return;
  }
  document.getElementById(CA_STYLE_ID)?.remove();
}

function assertNever(value: never): never {
  throw new Error(`Unhandled discriminant: ${String(value)}`);
}

function formatStoneCompact(s: StoneDto): string {
  return `E:${s.earth} F:${s.fire} W:${s.wind} I:${s.ice}`;
}

function addStonesCapped(a: StoneDto, b: StoneDto): StoneDto {
  return {
    earth: a.earth + b.earth,
    fire: a.fire + b.fire,
    wind: a.wind + b.wind,
    ice: a.ice + b.ice,
  };
}

function clampElem(raw: string): number {
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 0) {
    return 0;
  }
  return Math.min(255, n);
}

export function formatClauseKindLabel(kind: ContractClauseKind): string {
  switch (kind) {
    case "trade":
      return "Trade";
    case "road":
      return "Road";
    case "peaceTreaty":
      return "Peace Treaty";
    case "intelView":
      return "Intel View";
    default:
      return assertNever(kind);
  }
}

export function formatTradeAsset(asset: TradeAssetDto): string {
  switch (asset.tag) {
    case "stones":
      return `Stones [${formatStoneCompact(asset.amount)}]`;
    case "field":
      return `Field #${asset.fieldId}`;
    case "reserveUnit":
      return `Reserve Unit #${asset.unitId}`;
    default:
      return assertNever(asset);
  }
}

export function formatContractClause(clause: ContractClauseDto): string {
  switch (clause.tag) {
    case "trade":
      return `${formatTradeAsset(clause.offer)} ↔ ${formatTradeAsset(clause.request)}`;
    case "road":
      return `Road transit through Field #${clause.fieldId}`;
    case "peaceTreaty":
      return `Peace treaty covering Field #${clause.fieldId}`;
    case "intelView":
      return `Intel (${clause.level}) on Field #${clause.fieldId}`;
    default:
      return assertNever(clause);
  }
}

export function computeDailyHostingFee(
  agents: readonly AgentCard[],
  ownerId: number,
): StoneDto {
  let total: StoneDto = { earth: 0, fire: 0, wind: 0, ice: 0 };
  for (const agent of agents) {
    if (
      agent.ownerId === ownerId &&
      agent.runState === "running" &&
      agent.hostMode.tag === "worldHosted"
    ) {
      total = addStonesCapped(total, agent.hostMode.feePerDay);
    }
  }
  return total;
}

export class ContractsAgentsView {
  readonly element: HTMLElement;

  private readonly metaPillEl: HTMLSpanElement;
  private readonly contractsTabBtn: HTMLButtonElement;
  private readonly agentsTabBtn: HTMLButtonElement;
  private readonly contractsPanel: HTMLDivElement;
  private readonly agentsPanel: HTMLDivElement;

  private readonly clauseFilterBtns: Map<ContractClauseKind | "all", HTMLButtonElement> =
    new Map();
  private readonly proposalsGridEl: HTMLDivElement;
  private readonly activeGridEl: HTMLDivElement;
  private readonly historyGridEl: HTMLDivElement;

  private readonly hostingSummaryEl: HTMLDivElement;
  private readonly createNameInput: HTMLInputElement;
  private readonly createModeSelect: HTMLSelectElement;
  private readonly createErrorEl: HTMLDivElement;
  private readonly ownedAgentsGridEl: HTMLDivElement;
  private readonly marketAgentsGridEl: HTMLDivElement;

  private activeTab: ContractsAgentsTab = "contracts";
  private clauseFilter: ContractClauseKind | "all" = "all";
  private currentModel: ContractsAgentsModel | null = null;
  private readonly listeners: Set<(ev: ContractsAgentsEvent) => void> = new Set();
  private destroyed = false;

  constructor() {
    ensureCaStyles();

    this.element = document.createElement("section");
    this.element.className = "eq-ca-root";
    this.element.setAttribute("aria-label", "Contracts and agents");

    // Header
    const header = document.createElement("header");
    header.className = "eq-ca-header";

    const headerTop = document.createElement("div");
    headerTop.className = "eq-ca-header-top";

    const title = document.createElement("h2");
    title.className = "eq-ca-title";
    title.textContent = "Contracts & Agents";

    this.metaPillEl = document.createElement("span");
    this.metaPillEl.className = "eq-ca-pill eq-ca-mono";
    this.metaPillEl.textContent = "Player #— · Day 0";

    headerTop.appendChild(title);
    headerTop.appendChild(this.metaPillEl);

    const tabs = document.createElement("div");
    tabs.className = "eq-ca-tabs";
    tabs.setAttribute("role", "tablist");

    this.contractsTabBtn = document.createElement("button");
    this.contractsTabBtn.type = "button";
    this.contractsTabBtn.className = "eq-ca-tab";
    this.contractsTabBtn.id = "eq-ca-tab-contracts";
    this.contractsTabBtn.setAttribute("role", "tab");
    this.contractsTabBtn.setAttribute("aria-selected", "true");
    this.contractsTabBtn.setAttribute("aria-controls", "eq-ca-panel-contracts");
    this.contractsTabBtn.textContent = "Contracts (0)";
    this.contractsTabBtn.addEventListener("click", () => {
      this.setActiveTab("contracts");
    });

    this.agentsTabBtn = document.createElement("button");
    this.agentsTabBtn.type = "button";
    this.agentsTabBtn.className = "eq-ca-tab";
    this.agentsTabBtn.id = "eq-ca-tab-agents";
    this.agentsTabBtn.setAttribute("role", "tab");
    this.agentsTabBtn.setAttribute("aria-selected", "false");
    this.agentsTabBtn.setAttribute("aria-controls", "eq-ca-panel-agents");
    this.agentsTabBtn.textContent = "Agents (0)";
    this.agentsTabBtn.addEventListener("click", () => {
      this.setActiveTab("agents");
    });

    tabs.appendChild(this.contractsTabBtn);
    tabs.appendChild(this.agentsTabBtn);

    header.appendChild(headerTop);
    header.appendChild(tabs);
    this.element.appendChild(header);

    // === Contracts Panel ===
    this.contractsPanel = document.createElement("div");
    this.contractsPanel.id = "eq-ca-panel-contracts";
    this.contractsPanel.setAttribute("role", "tabpanel");
    this.contractsPanel.setAttribute("aria-labelledby", "eq-ca-tab-contracts");
    this.contractsPanel.style.display = "flex";
    this.contractsPanel.style.flexDirection = "column";
    this.contractsPanel.style.gap = "10px";
    this.contractsPanel.style.minWidth = "0";
    this.contractsPanel.style.maxWidth = "100%";

    const filterSection = document.createElement("div");
    filterSection.className = "eq-ca-filter-bar";
    filterSection.setAttribute("role", "group");
    filterSection.setAttribute("aria-label", "Filter contract clauses");

    const addClauseFilter = (kind: ContractClauseKind | "all", label: string): void => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "eq-ca-filter-btn";
      btn.setAttribute("aria-pressed", kind === "all" ? "true" : "false");
      btn.textContent = label;
      btn.addEventListener("click", () => {
        this.clauseFilter = kind;
        this.renderContracts();
      });
      filterSection.appendChild(btn);
      this.clauseFilterBtns.set(kind, btn);
    };
    addClauseFilter("all", "All Clauses");
    for (const kind of ALL_CONTRACT_CLAUSE_KIND) {
      addClauseFilter(kind, formatClauseKindLabel(kind));
    }
    this.contractsPanel.appendChild(filterSection);

    const makeContractSection = (heading: string): HTMLDivElement => {
      const sec = document.createElement("section");
      sec.className = "eq-ca-section";
      const h = document.createElement("h3");
      h.className = "eq-ca-section-title";
      h.textContent = heading;
      const grid = document.createElement("div");
      grid.className = "eq-ca-grid";
      sec.appendChild(h);
      sec.appendChild(grid);
      this.contractsPanel.appendChild(sec);
      return grid;
    };

    this.proposalsGridEl = makeContractSection("Proposals & Pending Ratification");
    this.activeGridEl = makeContractSection("Active Treaties");
    this.historyGridEl = makeContractSection("Past / Closed Contracts");

    // === Agents Panel ===
    this.agentsPanel = document.createElement("div");
    this.agentsPanel.id = "eq-ca-panel-agents";
    this.agentsPanel.setAttribute("role", "tabpanel");
    this.agentsPanel.setAttribute("aria-labelledby", "eq-ca-tab-agents");
    this.agentsPanel.hidden = true;
    this.agentsPanel.style.display = "flex";
    this.agentsPanel.style.flexDirection = "column";
    this.agentsPanel.style.gap = "10px";
    this.agentsPanel.style.minWidth = "0";
    this.agentsPanel.style.maxWidth = "100%";

    // Hosting summary + Create Agent form
    const createSec = document.createElement("section");
    createSec.className = "eq-ca-section";

    const createTitle = document.createElement("h3");
    createTitle.className = "eq-ca-section-title";
    createTitle.textContent = "Register Agent & Hosting";

    this.hostingSummaryEl = document.createElement("div");
    this.hostingSummaryEl.className = "eq-ca-summary-bar eq-ca-mono";
    this.hostingSummaryEl.textContent = "Daily world-hosting fee: E:0 F:0 W:0 I:0";

    const form = document.createElement("form");
    form.className = "eq-ca-form";

    this.createNameInput = document.createElement("input");
    this.createNameInput.type = "text";
    this.createNameInput.className = "eq-ca-input eq-ca-input-grow";
    this.createNameInput.placeholder = "Agent name (e.g. Scout-Alpha)";
    this.createNameInput.maxLength = 48;
    this.createNameInput.setAttribute("aria-label", "New agent name");

    this.createModeSelect = document.createElement("select");
    this.createModeSelect.className = "eq-ca-select";
    this.createModeSelect.setAttribute("aria-label", "Agent hosting mode");
    const byohOpt = document.createElement("option");
    byohOpt.value = "playerHardware";
    byohOpt.textContent = "BYOH (Player Hardware · 0 fee)";
    const hostedOpt = document.createElement("option");
    hostedOpt.value = "worldHosted";
    hostedOpt.textContent = "World Hosted (Daily stone fee)";
    this.createModeSelect.appendChild(byohOpt);
    this.createModeSelect.appendChild(hostedOpt);

    const createBtn = document.createElement("button");
    createBtn.type = "submit";
    createBtn.className = "eq-ca-btn eq-ca-btn-ok";
    createBtn.textContent = "Create Agent";

    this.createErrorEl = document.createElement("div");
    this.createErrorEl.className = "eq-ca-meta";
    this.createErrorEl.style.color = "#FF2A2A";
    this.createErrorEl.hidden = true;

    form.addEventListener("submit", (ev: SubmitEvent) => {
      ev.preventDefault();
      const trimmed = this.createNameInput.value.trim();
      if (trimmed.length === 0) {
        this.createErrorEl.textContent = "Agent name cannot be empty.";
        this.createErrorEl.hidden = false;
        return;
      }
      this.createErrorEl.hidden = true;
      const mode: "playerHardware" | "worldHosted" =
        this.createModeSelect.value === "worldHosted"
          ? "worldHosted"
          : "playerHardware";
      this.createNameInput.value = "";
      this.emit({ tag: "createAgent", name: trimmed, hostMode: mode });
    });

    form.appendChild(this.createNameInput);
    form.appendChild(this.createModeSelect);
    form.appendChild(createBtn);

    createSec.appendChild(createTitle);
    createSec.appendChild(this.hostingSummaryEl);
    createSec.appendChild(form);
    createSec.appendChild(this.createErrorEl);
    this.agentsPanel.appendChild(createSec);

    const ownedSec = document.createElement("section");
    ownedSec.className = "eq-ca-section";
    const ownedTitle = document.createElement("h3");
    ownedTitle.className = "eq-ca-section-title";
    ownedTitle.textContent = "Your Agents";
    this.ownedAgentsGridEl = document.createElement("div");
    this.ownedAgentsGridEl.className = "eq-ca-grid";
    ownedSec.appendChild(ownedTitle);
    ownedSec.appendChild(this.ownedAgentsGridEl);
    this.agentsPanel.appendChild(ownedSec);

    const marketSec = document.createElement("section");
    marketSec.className = "eq-ca-section";
    const marketTitle = document.createElement("h3");
    marketTitle.className = "eq-ca-section-title";
    marketTitle.textContent = "Agent Marketplace";
    this.marketAgentsGridEl = document.createElement("div");
    this.marketAgentsGridEl.className = "eq-ca-grid";
    marketSec.appendChild(marketTitle);
    marketSec.appendChild(this.marketAgentsGridEl);
    this.agentsPanel.appendChild(marketSec);

    this.element.appendChild(this.contractsPanel);
    this.element.appendChild(this.agentsPanel);
  }

  onEvent(listener: (ev: ContractsAgentsEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  update(model: ContractsAgentsModel): void {
    if (this.destroyed) {
      return;
    }
    this.currentModel = model;
    if (model.activeTab !== undefined) {
      this.activeTab = model.activeTab;
    }

    this.metaPillEl.textContent = `Player #${model.currentPlayerId} · Day ${model.gameDay} · Silo [${formatStoneCompact(model.playerSilo)}]`;
    this.contractsTabBtn.textContent = `Contracts (${model.contracts.length})`;
    this.agentsTabBtn.textContent = `Agents (${model.agents.length})`;
    this.applyTabVisibility();
    this.renderContracts();
    this.renderAgents();
  }

  destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    this.listeners.clear();
    this.currentModel = null;
    this.element.remove();
    cleanupCaStylesIfUnused();
  }

  private setActiveTab(tab: ContractsAgentsTab): void {
    this.activeTab = tab;
    this.applyTabVisibility();
    this.emit({ tag: "switchTab", tab });
  }

  private applyTabVisibility(): void {
    const onContracts = this.activeTab === "contracts";
    this.contractsTabBtn.setAttribute("aria-selected", onContracts ? "true" : "false");
    this.agentsTabBtn.setAttribute("aria-selected", onContracts ? "false" : "true");
    this.contractsPanel.hidden = !onContracts;
    this.agentsPanel.hidden = onContracts;
  }

  private emit(ev: ContractsAgentsEvent): void {
    if (this.destroyed) {
      return;
    }
    for (const listener of this.listeners) {
      listener(ev);
    }
  }

  private renderContracts(): void {
    for (const [kind, btn] of this.clauseFilterBtns.entries()) {
      btn.setAttribute("aria-pressed", this.clauseFilter === kind ? "true" : "false");
    }

    this.proposalsGridEl.replaceChildren();
    this.activeGridEl.replaceChildren();
    this.historyGridEl.replaceChildren();

    const model = this.currentModel;
    if (model === null) {
      return;
    }

    const filtered =
      this.clauseFilter === "all"
        ? model.contracts
        : model.contracts.filter((c) => c.clause.tag === this.clauseFilter);

    const proposals: ContractCard[] = [];
    const active: ContractCard[] = [];
    const history: ContractCard[] = [];

    for (const c of filtered) {
      switch (c.status.tag) {
        case "proposed":
        case "queuedForRatification":
          proposals.push(c);
          break;
        case "active":
          active.push(c);
          break;
        case "broken":
        case "aborted":
        case "rejected":
          history.push(c);
          break;
        default:
          assertNever(c.status);
      }
    }

    const fillGrid = (
      grid: HTMLDivElement,
      items: readonly ContractCard[],
      emptyText: string,
    ): void => {
      if (items.length === 0) {
        const p = document.createElement("p");
        p.className = "eq-ca-empty";
        p.textContent = emptyText;
        grid.appendChild(p);
        return;
      }
      for (const card of items) {
        grid.appendChild(this.renderContractCard(card, model));
      }
    };

    fillGrid(this.proposalsGridEl, proposals, "No pending contract proposals.");
    fillGrid(this.activeGridEl, active, "No active treaties.");
    fillGrid(this.historyGridEl, history, "No closed contracts.");
  }

  private renderContractCard(
    card: ContractCard,
    model: ContractsAgentsModel,
  ): HTMLElement {
    const el = document.createElement("article");
    el.className = "eq-ca-card";

    const top = document.createElement("div");
    top.className = "eq-ca-card-top";
    const title = document.createElement("span");
    title.className = "eq-ca-card-title";
    title.textContent = `${card.name} (#${card.id})`;

    const badges = document.createElement("div");
    badges.className = "eq-ca-badges";

    const clauseBadge = document.createElement("span");
    clauseBadge.className = "eq-ca-badge eq-ca-badge-info";
    clauseBadge.textContent = formatClauseKindLabel(card.clause.tag);
    badges.appendChild(clauseBadge);

    const statusBadge = document.createElement("span");
    switch (card.status.tag) {
      case "proposed":
        statusBadge.className = "eq-ca-badge eq-ca-badge-warn";
        statusBadge.textContent = "Proposed";
        break;
      case "queuedForRatification":
        statusBadge.className = "eq-ca-badge eq-ca-badge-warn";
        statusBadge.textContent = `Ratifies Day ${card.status.applyDay}`;
        break;
      case "active":
        statusBadge.className = "eq-ca-badge eq-ca-badge-ok";
        statusBadge.textContent = `Active → Day ${card.status.expiresDay}`;
        break;
      case "broken":
        statusBadge.className = "eq-ca-badge eq-ca-badge-err";
        statusBadge.textContent = `Broken · Day ${card.status.effectiveEndDay}`;
        break;
      case "aborted":
        statusBadge.className = "eq-ca-badge eq-ca-badge-err";
        statusBadge.textContent = "Aborted";
        break;
      case "rejected":
        statusBadge.className = "eq-ca-badge";
        statusBadge.textContent = "Rejected";
        break;
      default:
        assertNever(card.status);
    }
    badges.appendChild(statusBadge);

    top.appendChild(title);
    top.appendChild(badges);

    const detail = document.createElement("div");
    detail.className = "eq-ca-detail eq-ca-mono";
    detail.textContent = formatContractClause(card.clause);

    const meta = document.createElement("div");
    meta.className = "eq-ca-meta";
    meta.textContent = `${card.authorLabel} → ${card.recipientLabel} · ${card.durationDays}d (proposed Day ${card.proposedDay})`;

    el.appendChild(top);
    el.appendChild(detail);
    el.appendChild(meta);

    if (card.status.tag === "aborted") {
      const reason = document.createElement("div");
      reason.className = "eq-ca-meta";
      reason.style.color = "#FF2A2A";
      reason.textContent = `Reason: ${card.status.reason}`;
      el.appendChild(reason);
    } else if (card.status.tag === "broken") {
      const info = document.createElement("div");
      info.className = "eq-ca-meta";
      info.textContent = `Broken by ${card.status.brokenByLabel} (#${card.status.brokenByPlayerId})`;
      el.appendChild(info);
    }

    const actions = document.createElement("div");
    actions.className = "eq-ca-actions";

    const isRecipient = model.currentPlayerId === card.recipientId;
    const isParticipant =
      model.currentPlayerId === card.authorId || isRecipient;

    if (card.status.tag === "proposed" && isRecipient) {
      const acceptBtn = document.createElement("button");
      acceptBtn.type = "button";
      acceptBtn.className = "eq-ca-btn eq-ca-btn-ok";
      acceptBtn.textContent = "Accept";
      acceptBtn.addEventListener("click", () => {
        this.emit({ tag: "acceptContract", contractId: card.id });
      });

      const rejectBtn = document.createElement("button");
      rejectBtn.type = "button";
      rejectBtn.className = "eq-ca-btn eq-ca-btn-danger";
      rejectBtn.textContent = "Reject";
      rejectBtn.addEventListener("click", () => {
        this.emit({ tag: "rejectContract", contractId: card.id });
      });

      actions.appendChild(acceptBtn);
      actions.appendChild(rejectBtn);
    } else if (card.status.tag === "active" && isParticipant) {
      const canBreak = model.gameDay >= card.status.activatedDay + 1;
      const breakBtn = document.createElement("button");
      breakBtn.type = "button";
      breakBtn.className = "eq-ca-btn eq-ca-btn-danger";
      breakBtn.disabled = !canBreak;
      breakBtn.textContent = canBreak
        ? "Break Treaty"
        : `Break (Day ${card.status.activatedDay + 1}+)`;
      breakBtn.addEventListener("click", () => {
        this.emit({ tag: "breakContract", contractId: card.id });
      });
      actions.appendChild(breakBtn);
    }

    if (actions.childNodes.length > 0) {
      el.appendChild(actions);
    }

    return el;
  }

  private renderAgents(): void {
    this.ownedAgentsGridEl.replaceChildren();
    this.marketAgentsGridEl.replaceChildren();

    const model = this.currentModel;
    if (model === null) {
      return;
    }

    const dailyFee = computeDailyHostingFee(model.agents, model.currentPlayerId);
    this.hostingSummaryEl.textContent = `Active daily world-hosting fee: [${formatStoneCompact(dailyFee)}] · Silo: [${formatStoneCompact(model.playerSilo)}]`;

    const owned: AgentCard[] = [];
    const market: AgentCard[] = [];
    for (const agent of model.agents) {
      if (agent.ownerId === model.currentPlayerId) {
        owned.push(agent);
      } else if (agent.listing.tag === "forSale") {
        market.push(agent);
      }
    }

    if (owned.length === 0) {
      const p = document.createElement("p");
      p.className = "eq-ca-empty";
      p.textContent = "You do not own any agents yet.";
      this.ownedAgentsGridEl.appendChild(p);
    } else {
      for (const agent of owned) {
        this.ownedAgentsGridEl.appendChild(this.renderAgentCard(agent, true));
      }
    }

    if (market.length === 0) {
      const p = document.createElement("p");
      p.className = "eq-ca-empty";
      p.textContent = "No agents currently listed for sale by other players.";
      this.marketAgentsGridEl.appendChild(p);
    } else {
      for (const agent of market) {
        this.marketAgentsGridEl.appendChild(this.renderAgentCard(agent, false));
      }
    }
  }

  private renderAgentCard(agent: AgentCard, isOwned: boolean): HTMLElement {
    const el = document.createElement("article");
    el.className = "eq-ca-card";

    const top = document.createElement("div");
    top.className = "eq-ca-card-top";
    const title = document.createElement("span");
    title.className = "eq-ca-card-title";
    title.textContent = `${agent.name} (#${agent.id})`;

    const badges = document.createElement("div");
    badges.className = "eq-ca-badges";

    const runBadge = document.createElement("span");
    runBadge.className =
      agent.runState === "running"
        ? "eq-ca-badge eq-ca-badge-ok"
        : "eq-ca-badge";
    runBadge.textContent = agent.runState === "running" ? "Running" : "Stopped";
    badges.appendChild(runBadge);

    const modeBadge = document.createElement("span");
    modeBadge.className =
      agent.hostMode.tag === "worldHosted"
        ? "eq-ca-badge eq-ca-badge-warn"
        : "eq-ca-badge eq-ca-badge-info";
    modeBadge.textContent =
      agent.hostMode.tag === "worldHosted" ? "World Hosted" : "BYOH";
    badges.appendChild(modeBadge);

    if (agent.listing.tag === "forSale") {
      const saleBadge = document.createElement("span");
      saleBadge.className = "eq-ca-badge eq-ca-badge-ok";
      saleBadge.textContent = "For Sale";
      badges.appendChild(saleBadge);
    }

    top.appendChild(title);
    top.appendChild(badges);

    const meta = document.createElement("div");
    meta.className = "eq-ca-meta";
    meta.textContent = `Owner: ${agent.ownerLabel} (#${agent.ownerId})`;

    const hosting = document.createElement("div");
    hosting.className = "eq-ca-detail eq-ca-mono";
    hosting.textContent =
      agent.hostMode.tag === "worldHosted"
        ? `Hosting fee / day: [${formatStoneCompact(agent.hostMode.feePerDay)}]`
        : "Hosting fee / day: Free (player hardware)";

    el.appendChild(top);
    el.appendChild(meta);
    el.appendChild(hosting);

    if (agent.listing.tag === "forSale") {
      const priceEl = document.createElement("div");
      priceEl.className = "eq-ca-detail eq-ca-mono";
      priceEl.style.color = "#39FF88";
      priceEl.textContent = `Asking price: [${formatStoneCompact(agent.listing.price)}]`;
      el.appendChild(priceEl);
    }

    if (isOwned) {
      const actions = document.createElement("div");
      actions.className = "eq-ca-actions";

      const runBtn = document.createElement("button");
      runBtn.type = "button";
      runBtn.className =
        agent.runState === "running"
          ? "eq-ca-btn eq-ca-btn-danger"
          : "eq-ca-btn eq-ca-btn-ok";
      runBtn.textContent = agent.runState === "running" ? "Stop" : "Start";
      runBtn.addEventListener("click", () => {
        this.emit(
          agent.runState === "running"
            ? { tag: "stopAgent", agentId: agent.id }
            : { tag: "startAgent", agentId: agent.id },
        );
      });
      actions.appendChild(runBtn);
      el.appendChild(actions);

      // List-for-sale price controls (EFWI stones)
      const priceRow = document.createElement("div");
      priceRow.className = "eq-ca-price-row";
      const priceInputs: Partial<Record<Element, HTMLInputElement>> = {};
      const defaults: StoneDto =
        agent.listing.tag === "forSale"
          ? agent.listing.price
          : { earth: 0, fire: 0, wind: 0, ice: 0 };

      for (const elem of EFWI_ELEMENTS) {
        const vis = ELEMENT_VISUALS[elem];
        const field = document.createElement("div");
        field.className = "eq-ca-price-field";
        const lbl = document.createElement("label");
        lbl.style.color = vis.color;
        lbl.textContent = vis.shortCode;
        const input = document.createElement("input");
        input.type = "number";
        input.min = "0";
        input.max = "255";
        input.step = "1";
        input.value = String(defaults[elem]);
        input.className = "eq-ca-input eq-ca-mono";
        input.setAttribute("aria-label", `${agent.name} ${vis.label} sale price`);
        field.appendChild(lbl);
        field.appendChild(input);
        priceRow.appendChild(field);
        priceInputs[elem] = input;
      }

      const listBtn = document.createElement("button");
      listBtn.type = "button";
      listBtn.className = "eq-ca-btn";
      listBtn.textContent = agent.listing.tag === "forSale" ? "Update Price" : "List for Sale";
      listBtn.addEventListener("click", () => {
        const price: StoneDto = {
          earth: clampElem(priceInputs.earth?.value ?? "0"),
          fire: clampElem(priceInputs.fire?.value ?? "0"),
          wind: clampElem(priceInputs.wind?.value ?? "0"),
          ice: clampElem(priceInputs.ice?.value ?? "0"),
        };
        this.emit({ tag: "listAgentForSale", agentId: agent.id, price });
      });
      priceRow.appendChild(listBtn);
      el.appendChild(priceRow);
    } else if (agent.listing.tag === "forSale") {
      const actions = document.createElement("div");
      actions.className = "eq-ca-actions";
      const buyBtn = document.createElement("button");
      buyBtn.type = "button";
      buyBtn.className = "eq-ca-btn eq-ca-btn-ok";
      buyBtn.textContent = "Buy Agent";
      buyBtn.addEventListener("click", () => {
        this.emit({ tag: "buyAgent", agentId: agent.id });
      });
      actions.appendChild(buyBtn);
      el.appendChild(actions);
    }

    return el;
  }
}
