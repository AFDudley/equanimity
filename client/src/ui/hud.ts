import type { BattleHudSurface, NetStoreState } from "../contracts";
import type { BattleSnapshotView, BattleUnitView, PlyAction, WeaponKind, WireRefusal } from "../generated/equanimity_wire";
import type { ProjectedUnitAnchor } from "../hex/renderer";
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
  --eq-void: #050507;
  --eq-obsidian-bg: rgba(12, 13, 16, 0.92);
  --eq-obsidian-elev: #14161B;
  --eq-border: #232730;
  --eq-border-strong: #474B52;
  --eq-text: #EAE8E1;
  --eq-text-muted: #8E939E;
  --eq-text-dim: #5E636E;
  --eq-accent-ok: #39FF88;
  --eq-accent-warn: #FF9E1B;
  --eq-accent-err: #FF2A2A;
  --eq-accent-cyan: #00E5FF;
  --eq-accent-attacker: #FF9E1B;
  --eq-accent-defender: #00E5FF;
  --eq-accent-world: #EAE8E1;

  position: fixed;
  inset: 0;
  z-index: 40;
  display: grid;
  grid-template-rows: auto 1fr auto;
  gap: 8px;
  padding: max(10px, env(safe-area-inset-top)) max(12px, env(safe-area-inset-right)) max(12px, env(safe-area-inset-bottom)) max(12px, env(safe-area-inset-left));
  pointer-events: none;
  box-sizing: border-box;
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  color: var(--eq-text);
  font-size: 11px;
  line-height: 1.35;
}

.eq-hud-root *,
.eq-hud-root *::before,
.eq-hud-root *::after {
  box-sizing: border-box;
}

.eq-hud-mono {
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-variant-numeric: tabular-nums;
}

.eq-hud-top-region {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.eq-hud-topbar {
  pointer-events: auto;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px;
  border-radius: 0;
  border: 1px solid var(--eq-border);
  background: var(--eq-obsidian-bg);
}

.eq-hud-status-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.eq-hud-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 24px;
  padding: 2px 8px;
  border-radius: 0;
  border: 1px solid var(--eq-border);
  background: #0C0D10;
  color: var(--eq-text);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  white-space: nowrap;
}

.eq-hud-pill-muted {
  color: var(--eq-text-muted);
  font-weight: 500;
}

.eq-hud-status-dot {
  width: 6px;
  height: 6px;
  border-radius: 9999px;
  background: var(--eq-text-dim);
  flex-shrink: 0;
}

.eq-hud-conn-pill[data-tone="ok"] {
  border-color: rgba(57, 255, 136, 0.45);
}
.eq-hud-conn-pill[data-tone="ok"] .eq-hud-status-dot {
  background: var(--eq-accent-ok);
}
.eq-hud-conn-pill[data-tone="pending"] .eq-hud-status-dot {
  background: var(--eq-accent-warn);
}
.eq-hud-conn-pill[data-tone="error"] {
  border-color: var(--eq-accent-err);
  color: var(--eq-accent-err);
}
.eq-hud-conn-pill[data-tone="error"] .eq-hud-status-dot {
  background: var(--eq-accent-err);
}

.eq-hud-phase-pill[data-second="true"] {
  border-color: var(--eq-accent-cyan);
  color: var(--eq-accent-cyan);
}

.eq-hud-stall-pill[data-warning="true"] {
  border-color: var(--eq-accent-warn);
  color: var(--eq-accent-warn);
}

.eq-hud-crystal-dot {
  width: 7px;
  height: 7px;
  border-radius: 0;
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
  font-size: 10px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.12em;
  color: var(--eq-accent-cyan);
  flex-shrink: 0;
}

.eq-hud-queue-list {
  display: flex;
  align-items: center;
  gap: 4px;
  overflow-x: auto;
  scrollbar-width: thin;
  padding-bottom: 2px;
  min-width: 0;
  flex: 1;
}

.eq-hud-queue-empty {
  color: var(--eq-text-dim);
  font-size: 11px;
}

.eq-hud-queue-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 28px;
  padding: 3px 9px;
  border-radius: 0;
  border: 1px solid var(--eq-border);
  background: #0C0D10;
  color: var(--eq-text);
  font: inherit;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  cursor: pointer;
  flex-shrink: 0;
  transition: background-color 70ms cubic-bezier(0.2, 0, 0, 1), color 70ms cubic-bezier(0.2, 0, 0, 1);
}

.eq-hud-queue-chip:hover {
  border-color: var(--eq-border-strong);
  background: #1E2128;
}

.eq-hud-queue-chip[data-active="true"] {
  border-color: var(--eq-text);
  background: var(--eq-text);
  color: var(--eq-void);
}
.eq-hud-queue-chip[data-active="true"] .eq-hud-queue-kind {
  background: var(--eq-void);
  color: var(--eq-text);
}

.eq-hud-queue-chip[data-selected="true"] {
  outline: 1px solid var(--eq-accent-cyan);
  outline-offset: 1px;
}

.eq-hud-queue-side-dot {
  width: 7px;
  height: 7px;
  border-radius: 0;
  background: var(--eq-text-dim);
}
.eq-hud-queue-side-dot[data-team="ally"] {
  background: #F4F3EF;
}
.eq-hud-queue-side-dot[data-team="enemy"] {
  background: #FF2A2A;
  transform: rotate(45deg);
}
.eq-hud-queue-side-dot[data-team="wild"] {
  background: #FF9E1B;
}
.eq-hud-team-tag {
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 0.08em;
}
.eq-hud-team-tag[data-team="ally"] { color: #F4F3EF; }
.eq-hud-team-tag[data-team="enemy"] { color: #FF2A2A; }
.eq-hud-team-tag[data-team="wild"] { color: #FF9E1B; }
.eq-hud-queue-chip[data-active="true"] .eq-hud-team-tag[data-team="ally"] { color: #050507; }
.eq-hud-queue-chip[data-active="true"] .eq-hud-queue-side-dot[data-team="ally"] { background: #00E5FF; }

.eq-hud-queue-kind {
  font-size: 9px;
  font-weight: 700;
  padding: 1px 4px;
  border-radius: 0;
  background: #1E2128;
  color: var(--eq-text-muted);
}

.eq-hud-alert-banner {
  pointer-events: auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 12px;
  border-radius: 0;
  border: 1px solid var(--eq-accent-err);
  background: #18080A;
  color: #EAE8E1;
}

.eq-hud-alert-body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.eq-hud-alert-title {
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.1em;
  color: var(--eq-accent-err);
}

.eq-hud-alert-detail {
  font-size: 11px;
  color: var(--eq-text);
  overflow-wrap: anywhere;
}

.eq-hud-toast {
  pointer-events: auto;
  align-self: center;
  display: flex;
  align-items: center;
  gap: 10px;
  max-width: min(560px, 100%);
  padding: 6px 8px 6px 12px;
  border-radius: 0;
  border: 1px solid var(--eq-accent-warn);
  background: #0C0D10;
  color: var(--eq-text);
}

.eq-hud-toast[data-critical="true"] {
  border-color: var(--eq-accent-err);
}

.eq-hud-toast-text {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
  font-size: 11px;
}

.eq-hud-toast-title {
  font-weight: 700;
  text-transform: uppercase;
  color: var(--eq-accent-warn);
}
.eq-hud-toast[data-critical="true"] .eq-hud-toast-title {
  color: var(--eq-accent-err);
}

.eq-hud-toast-code {
  font-size: 10px;
  color: var(--eq-text-muted);
}

.eq-hud-toast-dismiss {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 32px;
  min-height: 32px;
  border-radius: 0;
  border: 1px solid var(--eq-border);
  background: transparent;
  color: inherit;
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
}
.eq-hud-toast-dismiss:hover {
  background: var(--eq-text);
  color: var(--eq-void);
}

.eq-hud-outcome-banner {
  pointer-events: auto;
  align-self: center;
  padding: 8px 20px;
  border-radius: 0;
  border: 2px solid var(--eq-text);
  background: var(--eq-void);
  font-size: 14px;
  font-weight: 700;
  letter-spacing: 0.16em;
  text-transform: uppercase;
}

.eq-hud-outcome-banner[data-tone="attacker"] {
  border-color: var(--eq-accent-attacker);
  color: var(--eq-accent-attacker);
}
.eq-hud-outcome-banner[data-tone="defender"] {
  border-color: var(--eq-accent-defender);
  color: var(--eq-accent-defender);
}
.eq-hud-outcome-banner[data-tone="world"] {
  border-color: var(--eq-text);
  color: var(--eq-text);
}

.eq-hud-middle {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 12px;
  min-height: 0;
  pointer-events: none;
}

.eq-hud-right-rail {
  pointer-events: auto;
  width: 268px;
  max-width: 100%;
  max-height: 100%;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.eq-hud-panel {
  border: 1px solid var(--eq-border);
  background: var(--eq-obsidian-bg);
  display: flex;
  flex-direction: column;
}

.eq-hud-panel-head {
  padding: 5px 8px;
  background: #14161B;
  border-bottom: 1px solid var(--eq-border);
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--eq-accent-cyan);
  display: flex;
  justify-content: space-between;
}

.eq-hud-roster-list {
  display: flex;
  flex-direction: column;
  gap: 1px;
  background: var(--eq-border);
}

.eq-hud-roster-row {
  appearance: none;
  border: 0;
  background: #0C0D10;
  color: var(--eq-text);
  font: inherit;
  padding: 5px 8px;
  display: grid;
  grid-template-columns: 12px 1fr auto;
  align-items: center;
  gap: 6px;
  text-align: left;
  cursor: pointer;
}
.eq-hud-roster-row:hover { background: #1A1D24; }
.eq-hud-roster-row[data-active="true"] { background: #141B22; box-shadow: inset 2px 0 0 #00E5FF; }
.eq-hud-roster-hpbar {
  grid-column: 2 / -1;
  height: 3px;
  background: #1E2128;
  overflow: hidden;
}
.eq-hud-roster-hpfill { height: 100%; }

.eq-hud-log-list {
  padding: 6px 8px;
  max-height: 150px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 3px;
  font-size: 10px;
  line-height: 1.35;
}
.eq-hud-log-line { color: var(--eq-text-muted); }
.eq-hud-log-line[data-tone="hit"] { color: #FF9E1B; }
.eq-hud-log-line[data-tone="shield"] { color: #00E5FF; font-weight: 700; }
.eq-hud-log-line[data-tone="ko"] { color: #FF2A2A; font-weight: 700; }
.eq-hud-log-line[data-tone="heal"] { color: #39FF88; font-weight: 700; }

.eq-world-overlay {
  position: fixed;
  inset: 0;
  z-index: 30;
  pointer-events: none;
  overflow: hidden;
}

.eq-world-hp {
  position: absolute;
  transform: translate(-50%, -100%);
  background: rgba(5, 5, 7, 0.88);
  border: 1px solid #EAE8E1;
  padding: 2px 4px;
  min-width: 58px;
  font-family: "JetBrains Mono", ui-monospace, monospace;
  font-size: 9px;
  line-height: 1.1;
  color: #EAE8E1;
  white-space: nowrap;
}
.eq-world-hp[data-team="enemy"] { border-color: #FF2A2A; }
.eq-world-hp[data-team="active"] { border-color: #00E5FF; }
.eq-world-hp-head {
  display: flex;
  justify-content: space-between;
  gap: 4px;
  margin-bottom: 2px;
}
.eq-world-hp-track {
  height: 3px;
  background: #2A1214;
}
.eq-world-hp-fill {
  height: 100%;
  background: #39FF88;
  transition: width 180ms linear;
}

@keyframes eqPopupRise {
  0%   { opacity: 0; transform: translate(-50%, 6px) scale(0.92); }
  14%  { opacity: 1; transform: translate(-50%, -8px) scale(1.06); }
  75%  { opacity: 1; transform: translate(-50%, -32px) scale(1.0); }
  100% { opacity: 0; transform: translate(-50%, -48px) scale(0.96); }
}

.eq-world-popup {
  position: absolute;
  font-family: "JetBrains Mono", ui-monospace, monospace;
  font-size: 12px;
  font-weight: 800;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  padding: 2px 6px;
  background: rgba(5, 5, 7, 0.92);
  border: 1px solid #EAE8E1;
  color: #EAE8E1;
  white-space: nowrap;
  animation: eqPopupRise 1.25s cubic-bezier(0.16, 1, 0.3, 1) forwards;
}
.eq-world-popup[data-tone="damage"] { border-color: #FF2A2A; color: #FF5555; }
.eq-world-popup[data-tone="shield"] { border-color: #00E5FF; color: #00E5FF; }
.eq-world-popup[data-tone="ko"]     { border-color: #FF2A2A; background: #FF2A2A; color: #050507; font-size: 13px; }
.eq-world-popup[data-tone="heal"]   { border-color: #39FF88; color: #39FF88; }
.eq-world-popup[data-tone="pass"]   { border-color: #474B52; color: #8E939E; font-size: 10px; }

.eq-hud-inspector {
  pointer-events: auto;
  width: 280px;
  max-width: 100%;
  max-height: 100%;
  display: flex;
  flex-direction: column;
  border-radius: 0;
  border: 1px solid var(--eq-border);
  background: var(--eq-obsidian-bg);
  overflow: hidden;
}

.eq-hud-sheet-grip {
  display: none;
  width: 32px;
  height: 2px;
  border-radius: 0;
  background: var(--eq-border-strong);
  margin: 6px auto 0;
}

.eq-hud-inspector-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  min-height: 36px;
  padding: 6px 10px;
  border: none;
  border-bottom: 1px solid var(--eq-border);
  background: #14161B;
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
  font-size: 10px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.12em;
  color: var(--eq-accent-cyan);
  flex-shrink: 0;
}

.eq-hud-inspector-summary {
  font-size: 11px;
  color: var(--eq-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.eq-hud-inspector-chevron {
  color: var(--eq-text-muted);
  font-size: 11px;
  flex-shrink: 0;
}

.eq-hud-inspector-body {
  padding: 10px;
  overflow-y: auto;
  min-height: 0;
}

.eq-hud-inspector[data-collapsed="true"] .eq-hud-inspector-body {
  display: none;
}

.eq-hud-inspector-empty {
  margin: 0;
  font-size: 11px;
  color: var(--eq-text-dim);
}

.eq-hud-inspector-content {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.eq-hud-inspector-id-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.eq-hud-unit-id {
  font-size: 13px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  margin-right: auto;
}

.eq-hud-inspector-badges {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
}

.eq-hud-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 6px;
  border-radius: 0;
  border: 1px solid var(--eq-border);
  background: #14161B;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--eq-text);
}

.eq-hud-badge[data-side="attacker"] {
  border-color: var(--eq-accent-attacker);
  color: var(--eq-accent-attacker);
}

.eq-hud-badge[data-side="defender"] {
  border-color: var(--eq-accent-defender);
  color: var(--eq-accent-defender);
}

.eq-hud-badge[data-kind="mounted"] {
  border-color: var(--eq-text);
  color: var(--eq-text);
}

.eq-hud-badge[data-kind="wildNescient"] {
  border-color: var(--eq-accent-warn);
  color: var(--eq-accent-warn);
}

.eq-hud-badge-active {
  border-color: var(--eq-accent-ok);
  color: var(--eq-accent-ok);
}

.eq-hud-owner-label {
  font-size: 10px;
  color: var(--eq-text-muted);
  margin-left: auto;
  text-transform: uppercase;
}

.eq-hud-hp-section,
.eq-hud-elem-section {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.eq-hud-bar-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
}

.eq-hud-section-label {
  font-size: 10px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.1em;
  color: var(--eq-text-muted);
}

.eq-hud-hp-track {
  height: 6px;
  border-radius: 0;
  background: #14161B;
  overflow: hidden;
  border: 1px solid var(--eq-border);
}

.eq-hud-hp-fill {
  height: 100%;
  border-radius: 0;
  background: var(--eq-accent-ok);
  transition: width 140ms linear;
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
  gap: 1px;
  background: var(--eq-border);
  border: 1px solid var(--eq-border);
  margin: 0;
}

.eq-hud-stat-cell {
  padding: 5px 7px;
  border-radius: 0;
  border: none;
  background: #0C0D10;
}

.eq-hud-stat-label {
  margin: 0;
  font-size: 9px;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--eq-text-dim);
}

.eq-hud-stat-value {
  margin: 2px 0 0;
  font-size: 11px;
  font-weight: 700;
  color: var(--eq-text);
}

.eq-hud-elem-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.eq-hud-elem-row {
  display: grid;
  grid-template-columns: 52px 1fr 62px;
  align-items: center;
  gap: 6px;
  font-size: 10px;
}

.eq-hud-elem-label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--eq-text);
  font-weight: 700;
  text-transform: uppercase;
}

.eq-hud-elem-track {
  height: 5px;
  border-radius: 0;
  background: #14161B;
  overflow: hidden;
}

.eq-hud-elem-fill {
  height: 100%;
  border-radius: 0;
  transition: width 140ms linear;
}

.eq-hud-elem-metrics {
  display: flex;
  justify-content: flex-end;
  gap: 4px;
  font-size: 10px;
}

.eq-hud-elem-pct {
  color: var(--eq-text-dim);
}

.eq-hud-actionbar {
  pointer-events: auto;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 1px;
  flex-wrap: wrap;
  padding: 1px;
  border-radius: 0;
  border: 1px solid var(--eq-border);
  background: var(--eq-border);
  justify-self: end;
  max-width: 100%;
}

.eq-hud-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 38px;
  min-width: 88px;
  padding: 6px 14px;
  border-radius: 0;
  border: 0;
  background: #0C0D10;
  color: var(--eq-text);
  font: inherit;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  cursor: pointer;
  touch-action: manipulation;
  transition: background-color 70ms cubic-bezier(0.2, 0, 0, 1), color 70ms cubic-bezier(0.2, 0, 0, 1);
}

.eq-hud-btn:hover:not(:disabled) {
  background: var(--eq-text);
  color: var(--eq-void);
}

.eq-hud-btn:disabled {
  opacity: 0.36;
  cursor: not-allowed;
}

.eq-hud-btn-confirm {
  background: var(--eq-text);
  color: var(--eq-void);
  min-width: 168px;
}

.eq-hud-btn-confirm:hover:not(:disabled) {
  background: var(--eq-accent-cyan);
  color: var(--eq-void);
}

.eq-hud-btn-attack-quick {
  background: #FF9E1B;
  color: #050507;
  font-weight: 800;
}
.eq-hud-btn-attack-quick:hover:not(:disabled) {
  background: #FFF2A6;
  color: #050507;
}

.eq-hud-btn-pass-prompt {
  background: var(--eq-accent-warn);
  color: var(--eq-void);
  border: 1px solid #FFF2A6;
}
.eq-hud-btn-pass-prompt:hover:not(:disabled) {
  background: #FFF2A6;
  color: var(--eq-void);
}

.eq-hud-btn-retreat {
  color: var(--eq-accent-warn);
}

.eq-hud-btn-surrender {
  color: var(--eq-accent-err);
}

.eq-hud-view-strip {
  display: inline-flex;
  gap: 1px;
  background: var(--eq-border);
  border: 1px solid var(--eq-border);
  margin-left: auto;
}

.eq-hud-view-btn {
  appearance: none;
  border: 0;
  background: #0C0D10;
  color: var(--eq-text-muted);
  font: inherit;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  padding: 4px 8px;
  cursor: pointer;
}
.eq-hud-view-btn:hover {
  background: #1E2128;
  color: var(--eq-text);
}
.eq-hud-view-btn.active {
  background: var(--eq-text);
  color: var(--eq-void);
}

.eq-hud-root [hidden] {
  display: none !important;
}

@media (max-width: 768px) {
  .eq-hud-root {
    gap: 6px;
    padding: max(6px, env(safe-area-inset-top)) max(6px, env(safe-area-inset-right)) max(6px, env(safe-area-inset-bottom)) max(6px, env(safe-area-inset-left));
  }

  .eq-hud-queue-chip {
    min-height: 36px;
    padding: 5px 10px;
  }

  .eq-hud-middle {
    align-items: flex-end;
    justify-content: stretch;
  }

  .eq-hud-inspector {
    width: 100%;
    max-height: 40vh;
  }

  .eq-hud-sheet-grip {
    display: block;
  }

  .eq-hud-actionbar {
    width: 100%;
    justify-self: stretch;
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }

  .eq-hud-btn {
    min-height: 44px;
    min-width: 0;
    padding: 8px 8px;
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
  private readonly worldOverlayEl: HTMLDivElement;
  private readonly worldHpLayerEl: HTMLDivElement;
  private readonly worldPopupLayerEl: HTMLDivElement;
  private readonly worldHpNodes = new Map<number, HTMLDivElement>();
  private readonly rosterListEl: HTMLDivElement;
  private readonly logListEl: HTMLDivElement;

  private readonly statusRowEl: HTMLDivElement;
  private readonly connPillEl: HTMLSpanElement;
  private readonly connLabelEl: HTMLSpanElement;
  private readonly seqPillEl: HTMLSpanElement;
  private readonly fieldPillEl: HTMLSpanElement;
  private readonly fieldSwatchEl: HTMLSpanElement;
  private readonly fieldLabelEl: HTMLSpanElement;
  private readonly phasePillEl: HTMLSpanElement;
  private readonly rangePillEl: HTMLSpanElement;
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
  private readonly outcomeLabelEl: HTMLSpanElement;
  private readonly newMatchListeners = new Set<() => void>();

  private readonly inspector: UnitInspectorPanel;

  private readonly quickTargetsWrap: HTMLDivElement;
  private readonly confirmBtn: HTMLButtonElement;
  private readonly passBtn: HTMLButtonElement;
  private readonly retreatBtn: HTMLButtonElement;
  private readonly surrenderBtn: HTMLButtonElement;

  private readonly actionListeners = new Set<(action: PlyAction) => void>();
  private readonly selectUnitListeners = new Set<(unitId: number) => void>();
  private readonly quickTargetListeners = new Set<(targetUnitId: number) => void>();

  private localPlayerId = 1;
  private localTurnActive = true;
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
    for (const listener of this.selectUnitListeners) {
      listener(unitId);
    }
  };

  constructor(mount: HTMLElement) {
    ensureStylesInjected();

    this.root = document.createElement("div");
    this.root.className = "eq-hud-root";

    this.worldOverlayEl = document.createElement("div");
    this.worldOverlayEl.className = "eq-world-overlay";
    this.worldHpLayerEl = document.createElement("div");
    this.worldPopupLayerEl = document.createElement("div");
    this.worldOverlayEl.appendChild(this.worldHpLayerEl);
    this.worldOverlayEl.appendChild(this.worldPopupLayerEl);
    mount.appendChild(this.worldOverlayEl);

    // Top region: bar + schema alert + refusal toast + terminal outcome banner
    const topRegion = document.createElement("header");
    topRegion.className = "eq-hud-top-region";

    const topBar = document.createElement("div");
    topBar.className = "eq-hud-topbar";

    const statusRow = document.createElement("div");
    statusRow.className = "eq-hud-status-row";
    this.statusRowEl = statusRow;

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

    this.rangePillEl = document.createElement("span");
    this.rangePillEl.className = "eq-hud-pill eq-hud-mono";
    this.rangePillEl.textContent = "TARGETS: —";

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
    statusRow.appendChild(this.rangePillEl);
    statusRow.appendChild(this.passStreakEl);
    statusRow.appendChild(this.stallTurnsEl);

    const teamKey = document.createElement("span");
    teamKey.className = "eq-hud-pill";
    teamKey.innerHTML =
      `<span style="display:inline-block;width:7px;height:7px;background:#F4F3EF"></span><span>YOU (WHITE)</span>` +
      `<span style="color:#474B52">/</span>` +
      `<span style="display:inline-block;width:7px;height:7px;background:#FF2A2A;transform:rotate(45deg)"></span><span style="color:#FF2A2A">ENEMY (RED)</span>`;
    statusRow.appendChild(teamKey);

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

    // Battle outcome banner (with direct 1-click NEW MATCH button!)
    this.outcomeBannerEl = document.createElement("div");
    this.outcomeBannerEl.className = "eq-hud-outcome-banner";
    this.outcomeBannerEl.setAttribute("role", "status");
    this.outcomeBannerEl.style.display = "flex";
    this.outcomeBannerEl.style.alignItems = "center";
    this.outcomeBannerEl.style.gap = "14px";
    this.outcomeBannerEl.hidden = true;

    this.outcomeLabelEl = document.createElement("span");
    this.outcomeBannerEl.appendChild(this.outcomeLabelEl);

    const outcomeNewBtn = document.createElement("button");
    outcomeNewBtn.type = "button";
    outcomeNewBtn.className = "eq-hud-btn eq-hud-btn-confirm";
    outcomeNewBtn.style.minHeight = "30px";
    outcomeNewBtn.style.minWidth = "116px";
    outcomeNewBtn.style.padding = "4px 12px";
    outcomeNewBtn.textContent = "New Match";
    outcomeNewBtn.addEventListener("click", () => {
      for (const l of this.newMatchListeners) l();
    });
    this.outcomeBannerEl.appendChild(outcomeNewBtn);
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

    // Right rail: All-Units Squad Roster + Live Combat Log
    const rightRail = document.createElement("div");
    rightRail.className = "eq-hud-right-rail";

    const rosterPanel = document.createElement("section");
    rosterPanel.className = "eq-hud-panel";
    const rosterHead = document.createElement("div");
    rosterHead.className = "eq-hud-panel-head";
    rosterHead.innerHTML = `<span>SQUAD ROSTER</span><span>HP</span>`;
    this.rosterListEl = document.createElement("div");
    this.rosterListEl.className = "eq-hud-roster-list";
    rosterPanel.appendChild(rosterHead);
    rosterPanel.appendChild(this.rosterListEl);

    const logPanel = document.createElement("section");
    logPanel.className = "eq-hud-panel";
    const logHead = document.createElement("div");
    logHead.className = "eq-hud-panel-head";
    logHead.innerHTML = `<span>COMBAT LOG</span><span>LIVE</span>`;
    this.logListEl = document.createElement("div");
    this.logListEl.className = "eq-hud-log-list";
    logPanel.appendChild(logHead);
    logPanel.appendChild(this.logListEl);

    rightRail.appendChild(rosterPanel);
    rightRail.appendChild(logPanel);
    middle.appendChild(rightRail);
    this.root.appendChild(middle);

    // Bottom action bar
    const actionBar = document.createElement("footer");
    actionBar.className = "eq-hud-actionbar";
    actionBar.setAttribute("aria-label", "Battle actions");

    this.quickTargetsWrap = document.createElement("div");
    this.quickTargetsWrap.style.display = "contents";
    actionBar.appendChild(this.quickTargetsWrap);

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

      const actUnit = findUnitById(snapshot, getActiveUnitId(snapshot));
      const rng = actUnit === null ? "" : (actUnit.weapon === "sword" || actUnit.weapon === "glove" ? "RNG 1" : "RNG 5–8");
      const nTgt = snapshot.legalTargets.length;
      const nMov = snapshot.legalMoves.length;
      const mustPass = this.localTurnActive && snapshot.outcome === "inProgress" && nTgt === 0 && nMov === 0;
      if (mustPass) {
        this.rangePillEl.textContent = `NO ACTIONS LEFT (${rng}) · PASS TO END TURN`;
        this.rangePillEl.style.borderColor = "#FF9E1B";
        this.rangePillEl.style.color = "#FF9E1B";
      } else {
        this.rangePillEl.textContent = nTgt > 0
          ? `ATTACK READY (${nTgt} GOLD LOCK-ON · ${rng})`
          : `NO TARGETS IN RANGE (${rng})`;
        this.rangePillEl.style.borderColor = nTgt > 0 ? "#FF9E1B" : "";
        this.rangePillEl.style.color = nTgt > 0 ? "#FF9E1B" : "#8E939E";
      }

      const antiStall = formatAntiStall(snapshot.passStreak, snapshot.stallTurns);
      this.passStreakEl.textContent = antiStall.passStreakText;
      this.passStreakEl.dataset["warning"] = antiStall.passStreakWarning ? "true" : "false";
      this.stallTurnsEl.textContent = antiStall.stallTurnsText;
      this.stallTurnsEl.dataset["warning"] = antiStall.stallTurnsWarning ? "true" : "false";

      const outcome = formatOutcomeBanner(snapshot.outcome);
      if (outcome.isTerminal) {
        this.outcomeBannerEl.hidden = false;
        this.outcomeLabelEl.textContent = outcome.label;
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
    this.canSubmit = mismatch === null && !isBattleEnded && this.localTurnActive;
    const mustPassNow =
      this.canSubmit &&
      snapshot !== null &&
      snapshot.legalMoves.length === 0 &&
      snapshot.legalTargets.length === 0;

    this.confirmBtn.textContent = formatConfirmActionLabel(pendingAction);
    this.confirmBtn.disabled = !this.canSubmit || pendingAction === null;
    this.passBtn.disabled = !this.canSubmit;
    this.passBtn.classList.toggle("eq-hud-btn-pass-prompt", mustPassNow);
    this.passBtn.textContent = mustPassNow ? "Pass (End Turn)" : "Pass";
    this.retreatBtn.disabled = !this.canSubmit;
    this.surrenderBtn.disabled = !this.canSubmit;

    // Render 1-click ATTACK quick-target buttons whenever enemies are in legalTargets (zero 3D occlusion!)
    const qtFrag = document.createDocumentFragment();
    if (this.canSubmit && snapshot !== null && snapshot.legalTargets.length > 0) {
      for (const tHex of snapshot.legalTargets) {
        const tgt = snapshot.units.find(
          (u) => u.pos.x === tHex.x && u.pos.y === tHex.y && u.pos.z === tHex.z,
        );
        if (tgt === undefined) continue;
        const qb = document.createElement("button");
        qb.type = "button";
        qb.className = "eq-hud-btn eq-hud-btn-attack-quick";
        qb.textContent = `⊕ Attack #${tgt.id} ${tgt.weapon.toUpperCase()}`;
        qb.addEventListener("click", () => {
          for (const l of this.quickTargetListeners) l(tgt.id);
        });
        qtFrag.appendChild(qb);
      }
    }
    this.quickTargetsWrap.replaceChildren(qtFrag);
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
          const team = unit.kind === "wildNescient" ? "wild" : unit.owner === this.localPlayerId ? "ally" : "enemy";
          const sideDot = document.createElement("span");
          sideDot.className = "eq-hud-queue-side-dot";
          sideDot.dataset["team"] = team;
          sideDot.setAttribute("aria-hidden", "true");
          chip.appendChild(sideDot);

          const teamTag = document.createElement("span");
          teamTag.className = "eq-hud-team-tag";
          teamTag.dataset["team"] = team;
          teamTag.textContent = team === "ally" ? "YOU" : team === "enemy" ? "FOE" : "WILD";
          chip.appendChild(teamTag);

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
    this.renderRoster(snapshot, activeUnitId);
  }

  private renderRoster(snapshot: BattleSnapshotView | null, activeUnitId: number | null): void {
    const frag = document.createDocumentFragment();
    if (snapshot === null || snapshot.units.length === 0) {
      this.rosterListEl.replaceChildren(frag);
      return;
    }
    const weaponGlyph = (w: WeaponKind): string =>
      w === "sword" ? "◆" : w === "bow" ? "⌃" : w === "glove" ? "◎" : "⦵";
    const sorted = [...snapshot.units].sort((a, b) => {
      const aAlly = a.owner === this.localPlayerId ? 0 : 1;
      const bAlly = b.owner === this.localPlayerId ? 0 : 1;
      return aAlly - bAlly || a.id - b.id;
    });
    for (const u of sorted) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "eq-hud-roster-row";
      btn.dataset["active"] = u.id === activeUnitId ? "true" : "false";
      const isAlly = u.owner === this.localPlayerId && u.kind !== "wildNescient";
      const teamColor = u.kind === "wildNescient" ? "#FF9E1B" : isAlly ? "#F4F3EF" : "#FF2A2A";
      const elVis = ELEMENT_VISUALS[u.primary];
      const pct = Math.max(0, Math.min(100, Math.round((u.hp / Math.max(1, u.maxHp)) * 100)));
      const hpColor = pct >= 60 ? "#39FF88" : pct >= 30 ? "#FF9E1B" : "#FF2A2A";
      btn.innerHTML =
        `<span style="display:inline-block;width:7px;height:7px;background:${teamColor};${isAlly ? "" : "transform:rotate(45deg)"}"></span>` +
        `<span><strong style="color:${elVis.color}">${weaponGlyph(u.weapon)}</strong> #${u.id} ${u.weapon.toUpperCase()}</span>` +
        `<span class="eq-hud-mono">${u.hp}/${u.maxHp}</span>` +
        `<div class="eq-hud-roster-hpbar"><div class="eq-hud-roster-hpfill" style="width:${pct}%;background:${hpColor}"></div></div>`;
      btn.addEventListener("click", () => {
        for (const l of this.selectUnitListeners) l(u.id);
      });
      frag.appendChild(btn);
    }
    this.rosterListEl.replaceChildren(frag);
  }

  pushCombatLog(message: string, tone: "info" | "hit" | "shield" | "ko" | "heal" = "info"): void {
    const line = document.createElement("div");
    line.className = "eq-hud-log-line";
    line.dataset["tone"] = tone;
    line.textContent = `> ${message}`;
    this.logListEl.appendChild(line);
    while (this.logListEl.childElementCount > 18) {
      this.logListEl.firstElementChild?.remove();
    }
    this.logListEl.scrollTop = this.logListEl.scrollHeight;
  }

  syncWorldHpBars(anchors: readonly ProjectedUnitAnchor[], activeUnitId: number | null): void {
    const seen = new Set<number>();
    const glyph = (w: WeaponKind): string =>
      w === "sword" ? "◆" : w === "bow" ? "⌃" : w === "glove" ? "◎" : "⦵";
    for (const a of anchors) {
      const u: BattleUnitView = a.unit;
      seen.add(u.id);
      let el = this.worldHpNodes.get(u.id);
      if (el === undefined) {
        el = document.createElement("div");
        el.className = "eq-world-hp";
        el.innerHTML = `<div class="eq-world-hp-head"><span class="lbl"></span><span class="hp"></span></div><div class="eq-world-hp-track"><div class="eq-world-hp-fill"></div></div>`;
        this.worldHpLayerEl.appendChild(el);
        this.worldHpNodes.set(u.id, el);
      }
      if (!a.visible) {
        el.style.display = "none";
        continue;
      }
      el.style.display = "block";
      el.style.left = `${a.screenX.toFixed(1)}px`;
      el.style.top = `${(a.screenY - 6).toFixed(1)}px`;
      const isAlly = u.owner === this.localPlayerId && u.kind !== "wildNescient";
      el.dataset["team"] = u.id === activeUnitId ? "active" : isAlly ? "ally" : "enemy";
      const pct = Math.max(0, Math.min(100, (u.hp / Math.max(1, u.maxHp)) * 100));
      const lbl = el.querySelector(".lbl");
      const hp = el.querySelector(".hp");
      const fill = el.querySelector(".eq-world-hp-fill") as HTMLDivElement | null;
      if (lbl !== null) lbl.textContent = `${glyph(u.weapon)}#${u.id}`;
      if (hp !== null) hp.textContent = `${u.hp}`;
      if (fill !== null) {
        fill.style.width = `${pct.toFixed(1)}%`;
        fill.style.background = pct >= 60 ? "#39FF88" : pct >= 30 ? "#FF9E1B" : "#FF2A2A";
      }
    }
    for (const [id, node] of this.worldHpNodes) {
      if (!seen.has(id)) {
        node.remove();
        this.worldHpNodes.delete(id);
      }
    }
  }

  spawnWorldPopup(
    screenX: number,
    screenY: number,
    text: string,
    tone: "damage" | "shield" | "ko" | "heal" | "pass" = "damage",
  ): void {
    const el = document.createElement("div");
    el.className = "eq-world-popup";
    el.dataset["tone"] = tone;
    el.textContent = text;
    el.style.left = `${screenX.toFixed(1)}px`;
    el.style.top = `${screenY.toFixed(1)}px`;
    this.worldPopupLayerEl.appendChild(el);
    window.setTimeout(() => el.remove(), 1280);
  }

  setLocalPlayerId(playerId: number): void {
    this.localPlayerId = playerId;
  }

  setLocalTurn(active: boolean): void {
    this.localTurnActive = active;
  }

  attachViewControls(callbacks: {
    readonly onCamera: (preset: "flat" | "iso" | "horizon") => void;
    readonly onRetro: (mode: "hd" | "n64_240" | "snes_hi") => void;
  }): void {
    const camStrip = document.createElement("div");
    camStrip.className = "eq-hud-view-strip";
    const camBtns: HTMLButtonElement[] = [];
    for (const [id, label] of [["flat", "90°"], ["iso", "3/4"], ["horizon", "Globe 22°"]] as const) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "eq-hud-view-btn" + (id === "iso" ? " active" : "");
      b.textContent = label;
      b.addEventListener("click", () => {
        for (const x of camBtns) x.classList.toggle("active", x === b);
        callbacks.onCamera(id);
      });
      camBtns.push(b);
      camStrip.appendChild(b);
    }

    const modeStrip = document.createElement("div");
    modeStrip.className = "eq-hud-view-strip";
    modeStrip.style.marginLeft = "4px";
    const modeBtns: HTMLButtonElement[] = [];
    for (const [id, label] of [["hd", "HD"], ["n64_240", "N64"], ["snes_hi", "SNES"]] as const) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "eq-hud-view-btn" + (id === "hd" ? " active" : "");
      b.textContent = label;
      b.addEventListener("click", () => {
        for (const x of modeBtns) x.classList.toggle("active", x === b);
        callbacks.onRetro(id);
      });
      modeBtns.push(b);
      modeStrip.appendChild(b);
    }

    const newMatchBtn = document.createElement("button");
    newMatchBtn.type = "button";
    newMatchBtn.className = "eq-hud-view-btn";
    newMatchBtn.style.marginLeft = "4px";
    newMatchBtn.style.border = "1px solid var(--eq-border-strong)";
    newMatchBtn.style.color = "var(--eq-text)";
    newMatchBtn.textContent = "+ New Match";
    newMatchBtn.addEventListener("click", () => {
      for (const l of this.newMatchListeners) l();
    });

    this.statusRowEl.appendChild(camStrip);
    this.statusRowEl.appendChild(modeStrip);
    this.statusRowEl.appendChild(newMatchBtn);
  }

  onNewMatch(listener: () => void): () => void {
    this.newMatchListeners.add(listener);
    return () => {
      this.newMatchListeners.delete(listener);
    };
  }

  onQuickTarget(listener: (targetUnitId: number) => void): () => void {
    this.quickTargetListeners.add(listener);
    return () => {
      this.quickTargetListeners.delete(listener);
    };
  }

  onSelectUnit(listener: (unitId: number) => void): () => void {
    this.selectUnitListeners.add(listener);
    return () => {
      this.selectUnitListeners.delete(listener);
    };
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
    this.worldOverlayEl.remove();
    this.root.remove();
    cleanupStylesIfUnused();
  }
}
