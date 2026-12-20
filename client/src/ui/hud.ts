import type { BattleHudSurface, NetStoreState } from "../contracts";
import type { PlyAction, WireRefusal } from "../generated/equanimity_wire";
import { UnitInspectorPanel } from "./inspector";
import {
  ELEMENT_VISUALS,
  detectSchemaMismatch,
  findUnitById,
  formatAntiStall,
  formatConfirmActionLabel,
  formatConnectionStatus,
  formatOutcomeBanner,
  formatPhaseBanner,
  formatRefusal,
  formatUnitKindShort,
  getActiveUnitId,
  shortSchemaHash,
} from "./preview";

const STYLE_ELEMENT_ID = "eq-battle-hud-styles";

const HUD_CSS = `
.eq-hud-root {
  --eq-obsidian-bg: rgba(11, 14, 21, 0.88);
  --eq-obsidian-elev: rgba(18, 23, 34, 0.94);
  --eq-border: rgba(182, 198, 224, 0.16);
  --eq-border-strong: rgba(182, 198, 224, 0.30);
  --eq-text: #eef3fa;
  --eq-text-muted: #9aa8bf;
  --eq-text-dim: #6f7e96;
  --eq-accent-ok: #4ad6a5;
  --eq-accent-warn: #f0b354;
  --eq-accent-err: #f2645a;
  --eq-accent-attacker: #f2845c;
  --eq-accent-defender: #6cb8ff;
  --eq-accent-world: #b88cff;

  position: fixed;
  inset: 0;
  z-index: 40;
  display: grid;
  grid-template-rows: auto 1fr auto;
  gap: 10px;
  padding: max(12px, env(safe-area-inset-top)) max(12px, env(safe-area-inset-right)) max(12px, env(safe-area-inset-bottom)) max(12px, env(safe-area-inset-left));
  pointer-events: none;
  box-sizing: border-box;
  font-family: "Inter", ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  color: var(--eq-text);
  font-size: 13px;
  line-height: 1.35;
}

.eq-hud-root *,
.eq-hud-root *::before,
.eq-hud-root *::after {
  box-sizing: border-box;
}

.eq-hud-mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-variant-numeric: tabular-nums;
}

.eq-hud-top-region {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.eq-hud-topbar {
  pointer-events: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 12px;
  border: 1px solid var(--eq-border);
  background: var(--eq-obsidian-bg);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.42), inset 0 1px 0 rgba(255, 255, 255, 0.05);
}

.eq-hud-status-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.eq-hud-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 28px;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid var(--eq-border);
  background: rgba(255, 255, 255, 0.04);
  color: var(--eq-text);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}

.eq-hud-pill-muted {
  color: var(--eq-text-muted);
  font-weight: 500;
}

.eq-hud-status-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--eq-text-dim);
  flex-shrink: 0;
}

.eq-hud-conn-pill[data-tone="ok"] {
  border-color: rgba(74, 214, 165, 0.4);
  background: rgba(74, 214, 165, 0.1);
}
.eq-hud-conn-pill[data-tone="ok"] .eq-hud-status-dot {
  background: var(--eq-accent-ok);
  box-shadow: 0 0 8px rgba(74, 214, 165, 0.7);
}
.eq-hud-conn-pill[data-tone="pending"] .eq-hud-status-dot {
  background: var(--eq-accent-warn);
}
.eq-hud-conn-pill[data-tone="error"] {
  border-color: rgba(242, 100, 90, 0.65);
  background: rgba(242, 100, 90, 0.18);
  color: #ffc8c3;
}
.eq-hud-conn-pill[data-tone="error"] .eq-hud-status-dot {
  background: var(--eq-accent-err);
  box-shadow: 0 0 8px rgba(242, 100, 90, 0.8);
}

.eq-hud-phase-pill[data-second="true"] {
  border-color: rgba(184, 140, 255, 0.5);
  background: rgba(184, 140, 255, 0.16);
  color: #e4d4ff;
}

.eq-hud-stall-pill[data-warning="true"] {
  border-color: rgba(240, 179, 84, 0.55);
  background: rgba(240, 179, 84, 0.15);
  color: #ffe0a8;
}

.eq-hud-crystal-dot {
  width: 8px;
  height: 8px;
  border-radius: 2px;
  transform: rotate(45deg);
  flex-shrink: 0;
  background: var(--eq-text-dim);
}

.eq-hud-queue-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.eq-hud-queue-label {
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--eq-text-dim);
  flex-shrink: 0;
}

.eq-hud-queue-list {
  display: flex;
  align-items: center;
  gap: 6px;
  overflow-x: auto;
  scrollbar-width: thin;
  padding-bottom: 2px;
  min-width: 0;
  flex: 1;
}

.eq-hud-queue-empty {
  color: var(--eq-text-dim);
  font-size: 12px;
}

.eq-hud-queue-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 32px;
  padding: 4px 10px;
  border-radius: 8px;
  border: 1px solid var(--eq-border);
  background: rgba(255, 255, 255, 0.04);
  color: var(--eq-text);
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  flex-shrink: 0;
  transition: border-color 140ms ease, background-color 140ms ease, transform 120ms ease;
}

.eq-hud-queue-chip:hover {
  border-color: var(--eq-border-strong);
  background: rgba(255, 255, 255, 0.09);
}

.eq-hud-queue-chip[data-active="true"] {
  border-color: rgba(255, 255, 255, 0.65);
  background: rgba(108, 184, 255, 0.2);
  box-shadow: 0 0 0 1px rgba(108, 184, 255, 0.35), 0 0 16px rgba(108, 184, 255, 0.18);
}

.eq-hud-queue-chip[data-selected="true"] {
  outline: 2px solid rgba(201, 162, 92, 0.75);
  outline-offset: 1px;
}

.eq-hud-queue-side-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--eq-text-dim);
}
.eq-hud-queue-side-dot[data-side="attacker"] {
  background: var(--eq-accent-attacker);
}
.eq-hud-queue-side-dot[data-side="defender"] {
  background: var(--eq-accent-defender);
}

.eq-hud-queue-kind {
  font-size: 10px;
  font-weight: 700;
  padding: 1px 4px;
  border-radius: 4px;
  background: rgba(255, 255, 255, 0.08);
  color: var(--eq-text-muted);
}

.eq-hud-alert-banner {
  pointer-events: auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 12px;
  border-radius: 10px;
  border: 1px solid rgba(242, 100, 90, 0.65);
  background: rgba(58, 16, 18, 0.92);
  backdrop-filter: blur(12px);
  color: #ffd6d2;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
}

.eq-hud-alert-body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.eq-hud-alert-title {
  font-size: 12px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: #ff9c94;
}

.eq-hud-alert-detail {
  font-size: 12px;
  color: #ffe8e6;
  overflow-wrap: anywhere;
}

.eq-hud-toast {
  pointer-events: auto;
  align-self: center;
  display: flex;
  align-items: center;
  gap: 10px;
  max-width: min(560px, 100%);
  padding: 6px 8px 6px 14px;
  border-radius: 10px;
  border: 1px solid rgba(240, 179, 84, 0.55);
  background: rgba(34, 24, 12, 0.93);
  backdrop-filter: blur(12px);
  color: #ffe9c2;
  box-shadow: 0 10px 26px rgba(0, 0, 0, 0.42);
}

.eq-hud-toast[data-critical="true"] {
  border-color: rgba(242, 100, 90, 0.72);
  background: rgba(58, 16, 18, 0.94);
  color: #ffd6d2;
}

.eq-hud-toast-text {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
  font-size: 12px;
}

.eq-hud-toast-title {
  font-weight: 700;
}

.eq-hud-toast-code {
  font-size: 11px;
  opacity: 0.8;
}

.eq-hud-toast-dismiss {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 44px;
  min-height: 44px;
  margin: -4px 0;
  border-radius: 8px;
  border: none;
  background: transparent;
  color: inherit;
  font-size: 18px;
  line-height: 1;
  cursor: pointer;
}
.eq-hud-toast-dismiss:hover {
  background: rgba(255, 255, 255, 0.1);
}

.eq-hud-outcome-banner {
  pointer-events: auto;
  align-self: center;
  padding: 8px 18px;
  border-radius: 999px;
  border: 1px solid var(--eq-border-strong);
  background: var(--eq-obsidian-elev);
  backdrop-filter: blur(12px);
  font-size: 14px;
  font-weight: 800;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  box-shadow: 0 12px 28px rgba(0, 0, 0, 0.5);
}

.eq-hud-outcome-banner[data-tone="attacker"] {
  border-color: rgba(242, 132, 92, 0.65);
  color: #ffbe9f;
}
.eq-hud-outcome-banner[data-tone="defender"] {
  border-color: rgba(108, 184, 255, 0.65);
  color: #b7dcff;
}
.eq-hud-outcome-banner[data-tone="world"] {
  border-color: rgba(184, 140, 255, 0.65);
  color: #e2ceff;
}

.eq-hud-middle {
  display: flex;
  align-items: flex-start;
  justify-content: flex-end;
  min-height: 0;
  pointer-events: none;
}

.eq-hud-inspector {
  pointer-events: auto;
  width: 288px;
  max-width: 100%;
  max-height: 100%;
  display: flex;
  flex-direction: column;
  border-radius: 12px;
  border: 1px solid var(--eq-border);
  background: var(--eq-obsidian-bg);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.05);
  overflow: hidden;
}

.eq-hud-sheet-grip {
  display: none;
  width: 38px;
  height: 4px;
  border-radius: 999px;
  background: rgba(182, 198, 224, 0.35);
  margin: 8px auto 0;
}

.eq-hud-inspector-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  min-height: 44px;
  padding: 8px 12px;
  border: none;
  border-bottom: 1px solid var(--eq-border);
  background: transparent;
  color: var(--eq-text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.eq-hud-inspector[data-collapsed="true"] .eq-hud-inspector-toggle {
  border-bottom-color: transparent;
}

.eq-hud-inspector-title-wrap {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}

.eq-hud-inspector-title {
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--eq-text-muted);
  flex-shrink: 0;
}

.eq-hud-inspector-summary {
  font-size: 12px;
  color: var(--eq-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.eq-hud-inspector-chevron {
  color: var(--eq-text-muted);
  font-size: 12px;
  flex-shrink: 0;
}

.eq-hud-inspector-body {
  padding: 12px;
  overflow-y: auto;
  min-height: 0;
}

.eq-hud-inspector[data-collapsed="true"] .eq-hud-inspector-body {
  display: none;
}

.eq-hud-inspector-empty {
  margin: 0;
  font-size: 12px;
  color: var(--eq-text-dim);
}

.eq-hud-inspector-content {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.eq-hud-inspector-id-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.eq-hud-unit-id {
  font-size: 15px;
  font-weight: 700;
  margin-right: auto;
}

.eq-hud-inspector-badges {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.eq-hud-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid var(--eq-border);
  background: rgba(255, 255, 255, 0.05);
  font-size: 11px;
  font-weight: 600;
  color: var(--eq-text);
}

.eq-hud-badge[data-side="attacker"] {
  border-color: rgba(242, 132, 92, 0.48);
  background: rgba(242, 132, 92, 0.14);
  color: #ffc3a6;
}

.eq-hud-badge[data-side="defender"] {
  border-color: rgba(108, 184, 255, 0.48);
  background: rgba(108, 184, 255, 0.14);
  color: #bfe0ff;
}

.eq-hud-badge[data-kind="mounted"] {
  border-color: rgba(184, 140, 255, 0.45);
  background: rgba(184, 140, 255, 0.14);
  color: #e4d1ff;
}

.eq-hud-badge[data-kind="wildNescient"] {
  border-color: rgba(201, 162, 92, 0.45);
  background: rgba(201, 162, 92, 0.14);
  color: #f3daa7;
}

.eq-hud-badge-active {
  border-color: rgba(74, 214, 165, 0.5);
  background: rgba(74, 214, 165, 0.15);
  color: #a4f0d4;
}

.eq-hud-owner-label {
  font-size: 11px;
  color: var(--eq-text-muted);
  margin-left: auto;
}

.eq-hud-hp-section,
.eq-hud-elem-section {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.eq-hud-bar-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
}

.eq-hud-section-label {
  font-size: 10px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--eq-text-muted);
}

.eq-hud-hp-track {
  height: 9px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
  overflow: hidden;
  border: 1px solid rgba(255, 255, 255, 0.06);
}

.eq-hud-hp-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--eq-accent-ok);
  transition: width 160ms ease, background-color 160ms ease;
}

.eq-hud-hp-fill[data-health="warn"] {
  background: var(--eq-accent-warn);
}

.eq-hud-hp-fill[data-health="critical"] {
  background: var(--eq-accent-err);
}

.eq-hud-stats-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
  margin: 0;
}

.eq-hud-stat-cell {
  padding: 6px 8px;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.07);
  background: rgba(255, 255, 255, 0.03);
}

.eq-hud-stat-label {
  margin: 0;
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--eq-text-dim);
}

.eq-hud-stat-value {
  margin: 2px 0 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--eq-text);
}

.eq-hud-elem-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.eq-hud-elem-row {
  display: grid;
  grid-template-columns: 58px 1fr 66px;
  align-items: center;
  gap: 8px;
  font-size: 11px;
}

.eq-hud-elem-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--eq-text);
  font-weight: 600;
}

.eq-hud-elem-track {
  height: 7px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
  overflow: hidden;
}

.eq-hud-elem-fill {
  height: 100%;
  border-radius: 999px;
  transition: width 160ms ease;
}

.eq-hud-elem-metrics {
  display: flex;
  justify-content: flex-end;
  gap: 4px;
  font-size: 11px;
}

.eq-hud-elem-pct {
  color: var(--eq-text-dim);
}

.eq-hud-actionbar {
  pointer-events: auto;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 8px 10px;
  border-radius: 12px;
  border: 1px solid var(--eq-border);
  background: var(--eq-obsidian-bg);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.05);
  justify-self: center;
  max-width: 100%;
}

.eq-hud-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 44px;
  min-width: 96px;
  padding: 8px 16px;
  border-radius: 10px;
  border: 1px solid var(--eq-border-strong);
  background: rgba(255, 255, 255, 0.06);
  color: var(--eq-text);
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  touch-action: manipulation;
  transition: background-color 120ms ease, border-color 120ms ease, opacity 120ms ease, transform 80ms ease;
}

.eq-hud-btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.12);
}

.eq-hud-btn:active:not(:disabled) {
  transform: translateY(1px);
}

.eq-hud-btn:disabled {
  opacity: 0.42;
  cursor: not-allowed;
}

.eq-hud-btn-confirm {
  border-color: rgba(86, 211, 178, 0.55);
  background: linear-gradient(180deg, rgba(86, 211, 178, 0.28), rgba(50, 148, 128, 0.24));
  color: #e9fff8;
  min-width: 168px;
}

.eq-hud-btn-confirm:hover:not(:disabled) {
  background: linear-gradient(180deg, rgba(86, 211, 178, 0.38), rgba(50, 148, 128, 0.32));
}

.eq-hud-btn-retreat {
  border-color: rgba(240, 179, 84, 0.45);
  color: #ffe2b0;
}

.eq-hud-btn-surrender {
  border-color: rgba(242, 100, 90, 0.48);
  color: #ffc5bf;
}

.eq-hud-root [hidden] {
  display: none !important;
}

@media (max-width: 768px) {
  .eq-hud-root {
    gap: 8px;
    padding: max(8px, env(safe-area-inset-top)) max(8px, env(safe-area-inset-right)) max(8px, env(safe-area-inset-bottom)) max(8px, env(safe-area-inset-left));
  }

  .eq-hud-topbar {
    padding: 8px 10px;
    border-radius: 10px;
  }

  .eq-hud-queue-chip {
    min-height: 44px;
    padding: 6px 12px;
  }

  .eq-hud-middle {
    align-items: flex-end;
    justify-content: stretch;
  }

  .eq-hud-inspector {
    width: 100%;
    max-height: 44vh;
    border-radius: 14px 14px 10px 10px;
  }

  .eq-hud-sheet-grip {
    display: block;
  }

  .eq-hud-inspector-body {
    padding: 10px 12px 12px;
  }

  .eq-hud-actionbar {
    width: 100%;
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 6px;
    padding: 8px;
  }

  .eq-hud-btn {
    min-height: 46px;
    min-width: 0;
    padding: 8px 10px;
    font-size: 13px;
  }

  .eq-hud-btn-confirm {
    grid-column: 1 / -1;
    min-width: 0;
  }
}
`;

function ensureStylesInjected(): void {
  if (document.getElementById(STYLE_ELEMENT_ID) !== null) {
    return;
  }
  const style = document.createElement("style");
  style.id = STYLE_ELEMENT_ID;
  style.textContent = HUD_CSS;
  document.head.appendChild(style);
}

function cleanupStylesIfUnused(): void {
  if (document.querySelector(".eq-hud-root") !== null) {
    return;
  }
  document.getElementById(STYLE_ELEMENT_ID)?.remove();
}

export class DomBattleHud implements BattleHudSurface {
  private readonly root: HTMLDivElement;

  private readonly connPillEl: HTMLSpanElement;
  private readonly connLabelEl: HTMLSpanElement;
  private readonly seqPillEl: HTMLSpanElement;
  private readonly fieldPillEl: HTMLSpanElement;
  private readonly fieldSwatchEl: HTMLSpanElement;
  private readonly fieldLabelEl: HTMLSpanElement;
  private readonly phasePillEl: HTMLSpanElement;
  private readonly passStreakEl: HTMLSpanElement;
  private readonly stallTurnsEl: HTMLSpanElement;
  private readonly queueListEl: HTMLDivElement;

  private readonly schemaAlertEl: HTMLDivElement;
  private readonly schemaAlertDetailEl: HTMLSpanElement;

  private readonly toastEl: HTMLDivElement;
  private readonly toastTitleEl: HTMLSpanElement;
  private readonly toastDetailEl: HTMLSpanElement;
  private readonly toastCodeEl: HTMLSpanElement;
  private readonly toastDismissBtn: HTMLButtonElement;

  private readonly outcomeBannerEl: HTMLDivElement;

  private readonly inspector: UnitInspectorPanel;

  private readonly confirmBtn: HTMLButtonElement;
  private readonly passBtn: HTMLButtonElement;
  private readonly retreatBtn: HTMLButtonElement;
  private readonly surrenderBtn: HTMLButtonElement;

  private readonly actionListeners = new Set<(action: PlyAction) => void>();

  private lastState: NetStoreState | null = null;
  private lastPropSelectedUnitId: number | null = null;
  private queuePreviewUnitId: number | null = null;
  private pendingAction: PlyAction | null = null;
  private dismissedRefusal: WireRefusal | null = null;
  private canSubmit = false;
  private destroyed = false;

  private readonly handleConfirmClick = (): void => {
    if (!this.canSubmit || this.pendingAction === null) {
      return;
    }
    this.emitAction(this.pendingAction);
  };

  private readonly handlePassClick = (): void => {
    if (!this.canSubmit) {
      return;
    }
    this.emitAction({ tag: "pass" });
  };

  private readonly handleRetreatClick = (): void => {
    if (!this.canSubmit) {
      return;
    }
    this.emitAction({ tag: "retreat" });
  };

  private readonly handleSurrenderClick = (): void => {
    if (!this.canSubmit) {
      return;
    }
    this.emitAction({ tag: "surrender" });
  };

  private readonly handleDismissToast = (): void => {
    if (this.lastState !== null) {
      this.dismissedRefusal = this.lastState.lastRefusal;
    }
    this.toastEl.hidden = true;
  };

  private readonly handleQueueClick = (event: MouseEvent): void => {
    const target = event.target;
    if (!(target instanceof Element)) {
      return;
    }
    const chip = target.closest(".eq-hud-queue-chip");
    if (!(chip instanceof HTMLButtonElement)) {
      return;
    }
    const rawId = chip.dataset["unitId"];
    if (rawId === undefined) {
      return;
    }
    const unitId = Number(rawId);
    if (!Number.isInteger(unitId) || this.lastState === null) {
      return;
    }
    this.queuePreviewUnitId = unitId;
    if (this.inspector.isCollapsed()) {
      this.inspector.setCollapsed(false);
    }
    this.renderQueueAndInspector(this.lastState, unitId);
  };

  constructor(mount: HTMLElement) {
    ensureStylesInjected();

    this.root = document.createElement("div");
    this.root.className = "eq-hud-root";

    // Top region: bar + schema alert + refusal toast + terminal outcome banner
    const topRegion = document.createElement("header");
    topRegion.className = "eq-hud-top-region";

    const topBar = document.createElement("div");
    topBar.className = "eq-hud-topbar";

    const statusRow = document.createElement("div");
    statusRow.className = "eq-hud-status-row";

    this.connPillEl = document.createElement("span");
    this.connPillEl.className = "eq-hud-pill eq-hud-conn-pill";
    this.connPillEl.dataset["tone"] = "offline";

    const connDot = document.createElement("span");
    connDot.className = "eq-hud-status-dot";
    connDot.setAttribute("aria-hidden", "true");

    this.connLabelEl = document.createElement("span");
    this.connLabelEl.textContent = "Disconnected";

    this.connPillEl.appendChild(connDot);
    this.connPillEl.appendChild(this.connLabelEl);

    this.seqPillEl = document.createElement("span");
    this.seqPillEl.className = "eq-hud-pill eq-hud-pill-muted eq-hud-mono";
    this.seqPillEl.textContent = "SEQ —";

    this.fieldPillEl = document.createElement("span");
    this.fieldPillEl.className = "eq-hud-pill";

    this.fieldSwatchEl = document.createElement("span");
    this.fieldSwatchEl.className = "eq-hud-crystal-dot";
    this.fieldSwatchEl.setAttribute("aria-hidden", "true");

    this.fieldLabelEl = document.createElement("span");
    this.fieldLabelEl.textContent = "Field —";

    this.fieldPillEl.appendChild(this.fieldSwatchEl);
    this.fieldPillEl.appendChild(this.fieldLabelEl);

    this.phasePillEl = document.createElement("span");
    this.phasePillEl.className = "eq-hud-pill eq-hud-phase-pill";
    this.phasePillEl.textContent = "Action —";

    this.passStreakEl = document.createElement("span");
    this.passStreakEl.className = "eq-hud-pill eq-hud-stall-pill eq-hud-mono";
    this.passStreakEl.textContent = "Pass streak 0/8";

    this.stallTurnsEl = document.createElement("span");
    this.stallTurnsEl.className = "eq-hud-pill eq-hud-stall-pill eq-hud-mono";
    this.stallTurnsEl.textContent = "Stall turns 0/4";

    statusRow.appendChild(this.connPillEl);
    statusRow.appendChild(this.seqPillEl);
    statusRow.appendChild(this.fieldPillEl);
    statusRow.appendChild(this.phasePillEl);
    statusRow.appendChild(this.passStreakEl);
    statusRow.appendChild(this.stallTurnsEl);

    const queueRow = document.createElement("div");
    queueRow.className = "eq-hud-queue-row";

    const queueLabel = document.createElement("span");
    queueLabel.className = "eq-hud-queue-label";
    queueLabel.textContent = "Queue";

    this.queueListEl = document.createElement("div");
    this.queueListEl.className = "eq-hud-queue-list";
    this.queueListEl.setAttribute("role", "list");
    this.queueListEl.setAttribute("aria-label", "Action queue");
    this.queueListEl.addEventListener("click", this.handleQueueClick);

    queueRow.appendChild(queueLabel);
    queueRow.appendChild(this.queueListEl);

    topBar.appendChild(statusRow);
    topBar.appendChild(queueRow);
    topRegion.appendChild(topBar);

    // Schema mismatch alert banner
    this.schemaAlertEl = document.createElement("div");
    this.schemaAlertEl.className = "eq-hud-alert-banner";
    this.schemaAlertEl.setAttribute("role", "alert");
    this.schemaAlertEl.hidden = true;

    const alertBody = document.createElement("div");
    alertBody.className = "eq-hud-alert-body";

    const alertTitle = document.createElement("span");
    alertTitle.className = "eq-hud-alert-title";
    alertTitle.textContent = "SCHEMA_HASH Mismatch";

    this.schemaAlertDetailEl = document.createElement("span");
    this.schemaAlertDetailEl.className = "eq-hud-alert-detail eq-hud-mono";

    alertBody.appendChild(alertTitle);
    alertBody.appendChild(this.schemaAlertDetailEl);
    this.schemaAlertEl.appendChild(alertBody);
    topRegion.appendChild(this.schemaAlertEl);

    // Refusal toast
    this.toastEl = document.createElement("div");
    this.toastEl.className = "eq-hud-toast";
    this.toastEl.setAttribute("role", "alert");
    this.toastEl.setAttribute("aria-live", "assertive");
    this.toastEl.hidden = true;

    const toastText = document.createElement("div");
    toastText.className = "eq-hud-toast-text";

    this.toastTitleEl = document.createElement("span");
    this.toastTitleEl.className = "eq-hud-toast-title";

    this.toastDetailEl = document.createElement("span");

    this.toastCodeEl = document.createElement("span");
    this.toastCodeEl.className = "eq-hud-toast-code eq-hud-mono";

    toastText.appendChild(this.toastTitleEl);
    toastText.appendChild(this.toastDetailEl);
    toastText.appendChild(this.toastCodeEl);

    this.toastDismissBtn = document.createElement("button");
    this.toastDismissBtn.type = "button";
    this.toastDismissBtn.className = "eq-hud-toast-dismiss";
    this.toastDismissBtn.setAttribute("aria-label", "Dismiss message");
    this.toastDismissBtn.textContent = "×";
    this.toastDismissBtn.addEventListener("click", this.handleDismissToast);

    this.toastEl.appendChild(toastText);
    this.toastEl.appendChild(this.toastDismissBtn);
    topRegion.appendChild(this.toastEl);

    // Battle outcome banner
    this.outcomeBannerEl = document.createElement("div");
    this.outcomeBannerEl.className = "eq-hud-outcome-banner";
    this.outcomeBannerEl.setAttribute("role", "status");
    this.outcomeBannerEl.hidden = true;
    topRegion.appendChild(this.outcomeBannerEl);

    this.root.appendChild(topRegion);

    // Middle region: collapsible desktop side card / mobile bottom sheet
    const middle = document.createElement("div");
    middle.className = "eq-hud-middle";

    this.inspector = new UnitInspectorPanel();
    if (window.matchMedia("(max-width: 768px)").matches) {
      this.inspector.setCollapsed(true);
    }
    middle.appendChild(this.inspector.element);
    this.root.appendChild(middle);

    // Bottom action bar
    const actionBar = document.createElement("footer");
    actionBar.className = "eq-hud-actionbar";
    actionBar.setAttribute("aria-label", "Battle actions");

    this.confirmBtn = document.createElement("button");
    this.confirmBtn.type = "button";
    this.confirmBtn.className = "eq-hud-btn eq-hud-btn-confirm";
    this.confirmBtn.textContent = "Confirm Action";
    this.confirmBtn.disabled = true;
    this.confirmBtn.addEventListener("click", this.handleConfirmClick);

    this.passBtn = document.createElement("button");
    this.passBtn.type = "button";
    this.passBtn.className = "eq-hud-btn";
    this.passBtn.textContent = "Pass";
    this.passBtn.disabled = true;
    this.passBtn.addEventListener("click", this.handlePassClick);

    this.retreatBtn = document.createElement("button");
    this.retreatBtn.type = "button";
    this.retreatBtn.className = "eq-hud-btn eq-hud-btn-retreat";
    this.retreatBtn.textContent = "Retreat";
    this.retreatBtn.disabled = true;
    this.retreatBtn.addEventListener("click", this.handleRetreatClick);

    this.surrenderBtn = document.createElement("button");
    this.surrenderBtn.type = "button";
    this.surrenderBtn.className = "eq-hud-btn eq-hud-btn-surrender";
    this.surrenderBtn.textContent = "Surrender";
    this.surrenderBtn.disabled = true;
    this.surrenderBtn.addEventListener("click", this.handleSurrenderClick);

    actionBar.appendChild(this.confirmBtn);
    actionBar.appendChild(this.passBtn);
    actionBar.appendChild(this.retreatBtn);
    actionBar.appendChild(this.surrenderBtn);
    this.root.appendChild(actionBar);

    mount.appendChild(this.root);
  }

  update(
    state: NetStoreState,
    selectedUnitId: number | null,
    pendingAction: PlyAction | null,
  ): void {
    if (this.destroyed) {
      return;
    }

    if (selectedUnitId !== this.lastPropSelectedUnitId) {
      this.lastPropSelectedUnitId = selectedUnitId;
      this.queuePreviewUnitId = null;
    }

    this.lastState = state;
    this.pendingAction = pendingAction;

    // Connection status
    const conn = formatConnectionStatus(state.status);
    this.connPillEl.dataset["tone"] = conn.tone;
    this.connLabelEl.textContent = conn.label;
    this.connPillEl.title = conn.detail ?? conn.label;

    // Schema mismatch alert
    const mismatch = detectSchemaMismatch(state.status, state.snapshot);
    if (mismatch !== null) {
      this.schemaAlertEl.hidden = false;
      this.schemaAlertDetailEl.textContent =
        `Expected ${shortSchemaHash(mismatch.expected)} · got ${shortSchemaHash(mismatch.actual)}. Action submission disabled.`;
      this.schemaAlertEl.title = `Expected: ${mismatch.expected}\nActual: ${mismatch.actual}`;
    } else {
      this.schemaAlertEl.hidden = true;
    }

    const snapshot = state.snapshot;
    if (snapshot === null) {
      this.seqPillEl.textContent = "SEQ —";
      this.fieldLabelEl.textContent = "Field —";
      this.fieldSwatchEl.style.backgroundColor = "";
      this.fieldPillEl.style.borderColor = "";
      this.fieldPillEl.style.backgroundColor = "";
      this.phasePillEl.textContent = "Action —";
      this.phasePillEl.dataset["second"] = "false";
      this.phasePillEl.title = "";

      const zeroStall = formatAntiStall(0, 0);
      this.passStreakEl.textContent = zeroStall.passStreakText;
      this.passStreakEl.dataset["warning"] = "false";
      this.stallTurnsEl.textContent = zeroStall.stallTurnsText;
      this.stallTurnsEl.dataset["warning"] = "false";

      this.outcomeBannerEl.hidden = true;
    } else {
      this.seqPillEl.textContent = `SEQ ${snapshot.seq}`;

      const fieldVisual = ELEMENT_VISUALS[snapshot.fieldPrimary];
      this.fieldSwatchEl.style.backgroundColor = fieldVisual.color;
      this.fieldLabelEl.textContent = `Field ${fieldVisual.label}`;
      this.fieldPillEl.style.borderColor = fieldVisual.border;
      this.fieldPillEl.style.backgroundColor = fieldVisual.surface;

      const phase = formatPhaseBanner(snapshot.phase);
      this.phasePillEl.textContent = phase.stepLabel;
      this.phasePillEl.dataset["second"] = phase.isSecondAction ? "true" : "false";
      this.phasePillEl.title = phase.detail;

      const antiStall = formatAntiStall(snapshot.passStreak, snapshot.stallTurns);
      this.passStreakEl.textContent = antiStall.passStreakText;
      this.passStreakEl.dataset["warning"] = antiStall.passStreakWarning ? "true" : "false";
      this.stallTurnsEl.textContent = antiStall.stallTurnsText;
      this.stallTurnsEl.dataset["warning"] = antiStall.stallTurnsWarning ? "true" : "false";

      const outcome = formatOutcomeBanner(snapshot.outcome);
      if (outcome.isTerminal) {
        this.outcomeBannerEl.hidden = false;
        this.outcomeBannerEl.textContent = outcome.label;
        this.outcomeBannerEl.dataset["tone"] = outcome.tone;
      } else {
        this.outcomeBannerEl.hidden = true;
      }
    }

    // Effective selection: explicit prop, else queue click preview, else active unit
    const effectiveSelectedId =
      this.queuePreviewUnitId ?? selectedUnitId ?? getActiveUnitId(snapshot);
    this.renderQueueAndInspector(state, effectiveSelectedId);

    // Refusal toast
    if (state.lastRefusal === null) {
      this.dismissedRefusal = null;
      this.toastEl.hidden = true;
    } else if (state.lastRefusal === this.dismissedRefusal) {
      this.toastEl.hidden = true;
    } else {
      const view = formatRefusal(state.lastRefusal);
      this.toastEl.hidden = false;
      this.toastEl.dataset["critical"] = view.isCritical ? "true" : "false";
      this.toastTitleEl.textContent = view.title;
      this.toastDetailEl.textContent = view.detail;
      this.toastCodeEl.textContent = `[${view.code}]`;
    }

    // Action buttons
    const isBattleEnded = snapshot !== null && snapshot.outcome !== "inProgress";
    this.canSubmit = mismatch === null && !isBattleEnded;

    this.confirmBtn.textContent = formatConfirmActionLabel(pendingAction);
    this.confirmBtn.disabled = !this.canSubmit || pendingAction === null;
    this.passBtn.disabled = !this.canSubmit;
    this.retreatBtn.disabled = !this.canSubmit;
    this.surrenderBtn.disabled = !this.canSubmit;
  }

  private renderQueueAndInspector(state: NetStoreState, selectedUnitId: number | null): void {
    const snapshot = state.snapshot;
    const activeUnitId = getActiveUnitId(snapshot);

    // Rebuild queue strip safely via DOM nodes
    const fragment = document.createDocumentFragment();
    if (snapshot === null || snapshot.actionQueue.length === 0) {
      const empty = document.createElement("span");
      empty.className = "eq-hud-queue-empty";
      empty.textContent = snapshot === null ? "Waiting for snapshot…" : "Queue empty";
      fragment.appendChild(empty);
    } else {
      for (const unitId of snapshot.actionQueue) {
        const unit = findUnitById(snapshot, unitId);
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "eq-hud-queue-chip";
        chip.setAttribute("role", "listitem");
        chip.dataset["unitId"] = String(unitId);
        chip.dataset["active"] = unitId === activeUnitId ? "true" : "false";
        chip.dataset["selected"] = unitId === selectedUnitId ? "true" : "false";

        if (unit !== null) {
          const sideDot = document.createElement("span");
          sideDot.className = "eq-hud-queue-side-dot";
          sideDot.dataset["side"] = unit.side;
          sideDot.setAttribute("aria-hidden", "true");
          chip.appendChild(sideDot);

          const kindTag = document.createElement("span");
          kindTag.className = "eq-hud-queue-kind";
          kindTag.textContent =
            unit.kind === "scient" ? unit.weapon.toUpperCase() : formatUnitKindShort(unit.kind);
          chip.appendChild(kindTag);
        }

        const idLabel = document.createElement("span");
        idLabel.className = "eq-hud-mono";
        idLabel.textContent = `#${unitId}`;
        chip.appendChild(idLabel);

        chip.setAttribute(
          "aria-label",
          unitId === activeUnitId ? `Unit ${unitId} (active)` : `Unit ${unitId}`,
        );
        fragment.appendChild(chip);
      }
    }
    this.queueListEl.replaceChildren(fragment);

    const inspectedUnit = findUnitById(snapshot, selectedUnitId);
    this.inspector.update(
      inspectedUnit,
      inspectedUnit !== null && inspectedUnit.id === activeUnitId,
    );
  }

  onSubmitAction(listener: (action: PlyAction) => void): () => void {
    this.actionListeners.add(listener);
    return () => {
      this.actionListeners.delete(listener);
    };
  }

  private emitAction(action: PlyAction): void {
    for (const listener of this.actionListeners) {
      listener(action);
    }
  }

  destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;

    this.confirmBtn.removeEventListener("click", this.handleConfirmClick);
    this.passBtn.removeEventListener("click", this.handlePassClick);
    this.retreatBtn.removeEventListener("click", this.handleRetreatClick);
    this.surrenderBtn.removeEventListener("click", this.handleSurrenderClick);
    this.toastDismissBtn.removeEventListener("click", this.handleDismissToast);
    this.queueListEl.removeEventListener("click", this.handleQueueClick);

    this.actionListeners.clear();
    this.inspector.destroy();
    this.root.remove();
    cleanupStylesIfUnused();
  }
}
