import type { NetStoreState } from "./contracts";
import type {
  ActionPreviewView,
  BattleSnapshotView,
  BattleUnitView,
  DotTicketView,
  Element,
  HexDto,
  PlyAction,
} from "./generated/equanimity_wire";
import { directionToHex, hexDistance, hexKey, sextantLineHexes, stoneWeight } from "./hex/geometry";
import { WebGLHexSurface } from "./hex/renderer";
import { WebGLJuiceDispatcher } from "./juice/effects";
import { EquanimityNetClient } from "./net/client";
import { type AuthSession, PasskeyAuthModal } from "./ui/auth";
import { DomBattleHud } from "./ui/hud";
import { findTileAtHex, getActiveUnitId, resolveBowTargetClick } from "./ui/preview";
import {
  type ContractsAgentsModel,
  ContractsAgentsView,
} from "./views/contracts_agents";
import {
  type FieldDetailModel,
  FieldStrongholdView,
} from "./views/field";
import {
  type WorldFieldCard,
  type WorldOverviewModel,
  WorldOverviewView,
} from "./views/world";

interface QueuedPresentation {
  readonly state: NetStoreState;
  readonly delayMs: number;
}

interface PendingLocalActionMeta {
  readonly actorId: number;
  readonly action: PlyAction;
}

type ShellTab = "battle" | "world" | "stronghold" | "contracts";

interface WorldApiPayload {
  readonly world: {
    readonly worldSeedLabel: string;
    readonly gameYear?: number;
    readonly gameMonth?: number;
    readonly gameWeek?: number;
    readonly gameDay: number;
    readonly season?: string;
    readonly seq?: number;
    readonly victory?: { readonly tag: string; readonly winnerId?: number };
    readonly playerId: number;
    readonly worldLog?: readonly string[];
    readonly nextTickAtMs?: number;
    readonly dayDurationMs?: number;
    readonly fields: readonly WorldFieldCard[];
  };
  readonly fieldDetails: Readonly<Record<string, FieldDetailModel>>;
  readonly contractsAgents: ContractsAgentsModel;
}

interface WorldApiEnvelope {
  readonly ok: boolean;
  readonly error?: string;
  readonly nextTickAtMs?: number;
  readonly dayDurationMs?: number;
  readonly state?: WorldApiPayload;
}

const AUTH_STORAGE_KEY = "eq_auth_token";
const NAV_HEIGHT_PX = 36;
const SHELL_STYLE_ID = "eq-shell-nav-styles";

const SHELL_CSS = `
:root {
  --eq-nav-height: ${NAV_HEIGHT_PX}px;
}

.eq-shell-nav {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  height: ${NAV_HEIGHT_PX}px;
  z-index: 90;
  display: flex;
  align-items: stretch;
  justify-content: space-between;
  gap: 8px;
  padding: 0 max(8px, env(safe-area-inset-right)) 0 max(8px, env(safe-area-inset-left));
  background: #0C0D10;
  border-bottom: 1px solid #232730;
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  font-size: 10px;
  color: #EAE8E1;
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: none;
  white-space: nowrap;
  box-sizing: border-box;
}

.eq-shell-nav::-webkit-scrollbar {
  display: none;
}

.eq-shell-nav *,
.eq-shell-nav *::before,
.eq-shell-nav *::after {
  box-sizing: border-box;
}

.eq-shell-nav-left {
  display: inline-flex;
  align-items: stretch;
  gap: 2px;
  flex-shrink: 0;
}

.eq-shell-brand {
  display: inline-flex;
  align-items: center;
  padding: 0 10px 0 4px;
  margin-right: 4px;
  border-right: 1px solid #232730;
  font-size: 10px;
  font-weight: 800;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: #00E5FF;
  flex-shrink: 0;
}

.eq-shell-tab {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 100%;
  padding: 0 11px;
  border: 0;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: #8E939E;
  font-family: inherit;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  cursor: pointer;
  white-space: nowrap;
  flex-shrink: 0;
  touch-action: manipulation;
  transition: color 70ms linear, background-color 70ms linear, border-color 70ms linear;
}

.eq-shell-tab:hover {
  background: #14161B;
  color: #EAE8E1;
}

.eq-shell-tab[aria-selected="true"] {
  border-bottom-color: #00E5FF;
  background: #14161B;
  color: #EAE8E1;
}

.eq-shell-nav-right {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.eq-shell-clock-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  align-self: center;
  height: 26px;
  padding: 0 9px;
  border: 1px solid #232730;
  background: #050507;
  color: #00E5FF;
  font-family: inherit;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  cursor: pointer;
  white-space: nowrap;
  flex-shrink: 0;
  touch-action: manipulation;
}

.eq-shell-clock-pill:hover {
  border-color: #00E5FF;
  color: #EAE8E1;
}

.eq-shell-clock-dot {
  width: 6px;
  height: 6px;
  background: #D4A359;
  flex-shrink: 0;
}

.eq-shell-auth-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  align-self: center;
  height: 26px;
  padding: 0 10px;
  border: 1px solid #474B52;
  background: #050507;
  color: #EAE8E1;
  font-family: inherit;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  cursor: pointer;
  white-space: nowrap;
  flex-shrink: 0;
  touch-action: manipulation;
}

.eq-shell-auth-pill:hover {
  border-color: #00E5FF;
  color: #00E5FF;
}

.eq-shell-auth-dot {
  width: 6px;
  height: 6px;
  background: #39FF88;
  flex-shrink: 0;
}

.eq-shell-panel {
  position: fixed;
  top: ${NAV_HEIGHT_PX}px;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 60;
  display: flex;
  flex-direction: column;
  overflow-y: auto;
  overflow-x: hidden;
  background: #050507;
  color: #EAE8E1;
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
}

.eq-shell-panel[hidden] {
  display: none !important;
}

.eq-shell-actionbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  background: #0C0D10;
  border-bottom: 1px solid #232730;
  font-size: 10px;
  flex-shrink: 0;
}

.eq-shell-actionbar-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.eq-shell-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 28px;
  padding: 4px 10px;
  border: 1px solid #474B52;
  background: #14161B;
  color: #EAE8E1;
  font-family: inherit;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  cursor: pointer;
  white-space: nowrap;
  touch-action: manipulation;
}

.eq-shell-btn:hover:not(:disabled) {
  background: #EAE8E1;
  color: #050507;
}

.eq-shell-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.eq-shell-btn-cyan {
  border-color: #00E5FF;
  background: #00E5FF;
  color: #050507;
}

.eq-shell-btn-cyan:hover:not(:disabled) {
  background: #EAE8E1;
  border-color: #EAE8E1;
}

.eq-shell-btn[data-active="true"] {
  border-color: #00E5FF;
  color: #00E5FF;
  background: #050507;
}

.eq-shell-banner {
  padding: 6px 12px;
  border-bottom: 1px solid #232730;
  background: #14161B;
  color: #8E939E;
  font-size: 10px;
  letter-spacing: 0.04em;
  flex-shrink: 0;
}

.eq-shell-banner[hidden] {
  display: none !important;
}

.eq-shell-banner[data-tone="ok"] {
  border-bottom-color: rgba(57, 255, 136, 0.4);
  color: #39FF88;
}

.eq-shell-banner[data-tone="err"] {
  border-bottom-color: #FF2A2A;
  background: #18080A;
  color: #FF2A2A;
}

@media (max-width: 600px) {
  .eq-shell-brand {
    display: none;
  }
  .eq-shell-tab {
    padding: 0 8px;
    font-size: 9px;
  }
  .eq-shell-clock-pill {
    padding: 0 6px;
    font-size: 9px;
    gap: 4px;
  }
  .eq-shell-auth-pill {
    padding: 0 7px;
    font-size: 9px;
  }
}
`;

function ensureShellStyles(): void {
  if (document.getElementById(SHELL_STYLE_ID) !== null) {
    return;
  }
  const style = document.createElement("style");
  style.id = SHELL_STYLE_ID;
  style.textContent = SHELL_CSS;
  document.head.appendChild(style);
}

function registerServiceWorker(): void {
  if (!("serviceWorker" in navigator)) {
    return;
  }
  const register = (): void => {
    navigator.serviceWorker.register("/sw.js").catch(() => undefined);
  };
  if (document.readyState === "complete") {
    register();
  } else {
    window.addEventListener("load", register, { once: true });
  }
}

function readStoredToken(): string | null {
  try {
    return window.localStorage.getItem(AUTH_STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeStoredToken(token: string | null): void {
  try {
    if (token === null) {
      window.localStorage.removeItem(AUTH_STORAGE_KEY);
    } else {
      window.localStorage.setItem(AUTH_STORAGE_KEY, token);
    }
  } catch {
    // ignore storage quota/privacy mode errors
  }
}

function boot(): void {
  registerServiceWorker();
  ensureShellStyles();

  const root = document.getElementById("app");
  if (root === null) {
    return;
  }

  root.style.position = "relative";
  root.style.width = "100%";
  root.style.height = "100vh";
  root.style.height = "100dvh";
  root.style.margin = "0";
  root.style.overflow = "hidden";
  root.style.background = "#050507";

  const params = new URLSearchParams(window.location.search);
  const rawMatchId = Number(params.get("matchId") ?? "1");
  let matchId = Number.isInteger(rawMatchId) && rawMatchId > 0 ? rawMatchId : 1;

  const queryToken = params.get("token");
  const savedToken = readStoredToken();
  let authToken = queryToken ?? savedToken ?? "dev-p1";
  let currentSession: AuthSession = {
    token: authToken,
    playerId: authToken === "p2" || authToken === "dev-p2" ? 2 : 1,
    username: authToken === "dev-p2" ? "DEV-P2" : authToken === "dev-p1" ? "DEV-P1" : "PLAYER",
    kind: "human",
  };
  let localPlayerId = currentSession.playerId;

  const wsProto = window.location.protocol === "https:" ? "wss:" : "ws:";
  const buildWsUrl = (mid: number): string =>
    params.get("ws") ?? `${wsProto}//${window.location.host}/ws/matches/${mid}`;

  // === Top Navigation Bar (height: 36px, PERMITTED // RIXIM) ===
  const navBar = document.createElement("nav");
  navBar.className = "eq-shell-nav";
  navBar.setAttribute("aria-label", "Primary navigation");

  const navLeft = document.createElement("div");
  navLeft.className = "eq-shell-nav-left";
  navLeft.setAttribute("role", "tablist");

  const brand = document.createElement("span");
  brand.className = "eq-shell-brand";
  brand.textContent = "EQUANIMITY";
  navLeft.appendChild(brand);

  const tabButtons = new Map<ShellTab, HTMLButtonElement>();
  const addNavTab = (tab: ShellTab, label: string): void => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "eq-shell-tab";
    btn.setAttribute("role", "tab");
    btn.setAttribute("aria-selected", tab === "battle" ? "true" : "false");
    btn.textContent = label;
    btn.addEventListener("click", () => switchTab(tab));
    navLeft.appendChild(btn);
    tabButtons.set(tab, btn);
  };

  addNavTab("battle", "BATTLE");
  addNavTab("world", "WORLD");
  addNavTab("stronghold", "STRONGHOLD");
  addNavTab("contracts", "CONTRACTS & AGENTS");

  const navRight = document.createElement("div");
  navRight.className = "eq-shell-nav-right";

  const navClockBtn = document.createElement("button");
  navClockBtn.type = "button";
  navClockBtn.className = "eq-shell-clock-pill";
  navClockBtn.title = "Live World Clock Countdown · Click to open World Overview";
  const navClockDot = document.createElement("span");
  navClockDot.className = "eq-shell-clock-dot";
  const navClockText = document.createElement("span");
  navClockText.textContent = "DAY 0 · EARTH · 04:00";
  navClockBtn.appendChild(navClockDot);
  navClockBtn.appendChild(navClockText);
  navClockBtn.addEventListener("click", () => {
    if (activeTab === "world") {
      void fetchWorldState(false);
    } else {
      switchTab("world");
    }
  });

  const authPillBtn = document.createElement("button");
  authPillBtn.type = "button";
  authPillBtn.className = "eq-shell-auth-pill";
  const authDot = document.createElement("span");
  authDot.className = "eq-shell-auth-dot";
  const authLabel = document.createElement("span");
  authLabel.textContent = `#${currentSession.playerId} ${currentSession.username}`;
  authPillBtn.appendChild(authDot);
  authPillBtn.appendChild(authLabel);

  navRight.appendChild(navClockBtn);
  navRight.appendChild(authPillBtn);

  navBar.appendChild(navLeft);
  navBar.appendChild(navRight);
  root.appendChild(navBar);

  // === Battle Stage (starts cleanly below 36px nav bar) ===
  const battleStage = document.createElement("div");
  battleStage.style.position = "fixed";
  battleStage.style.top = `${NAV_HEIGHT_PX}px`;
  battleStage.style.left = "0";
  battleStage.style.right = "0";
  battleStage.style.bottom = "0";
  root.appendChild(battleStage);

  const canvasHost = document.createElement("div");
  canvasHost.style.position = "absolute";
  canvasHost.style.inset = "0";
  battleStage.appendChild(canvasHost);

  const hudHost = document.createElement("div");
  hudHost.style.position = "absolute";
  hudHost.style.inset = "0";
  hudHost.style.pointerEvents = "none";
  battleStage.appendChild(hudHost);

  // === World Panel ===
  const worldPanel = document.createElement("div");
  worldPanel.className = "eq-shell-panel";
  worldPanel.hidden = true;

  const worldBar = document.createElement("div");
  worldBar.className = "eq-shell-actionbar";
  const worldBarInfo = document.createElement("div");
  worldBarInfo.className = "eq-shell-actionbar-group";
  const worldClockPill = document.createElement("span");
  worldClockPill.style.color = "#00E5FF";
  worldClockPill.style.fontWeight = "700";
  worldClockPill.textContent = "DAY 0 · EARTH SEASON";
  worldBarInfo.appendChild(worldClockPill);

  const worldBarBtns = document.createElement("div");
  worldBarBtns.className = "eq-shell-actionbar-group";
  const refreshWorldBtn = document.createElement("button");
  refreshWorldBtn.type = "button";
  refreshWorldBtn.className = "eq-shell-btn";
  refreshWorldBtn.textContent = "SYNC WORLD";
  refreshWorldBtn.addEventListener("click", () => {
    void fetchWorldState();
  });
  const advanceDayBtn = document.createElement("button");
  advanceDayBtn.type = "button";
  advanceDayBtn.className = "eq-shell-btn eq-shell-btn-cyan";
  advanceDayBtn.textContent = "ADVANCE DAY";
  advanceDayBtn.addEventListener("click", () => {
    void sendWorldCommand({ tag: "advanceDay" }, "Advanced world clock +1 game day.");
  });
  worldBarBtns.appendChild(refreshWorldBtn);
  worldBarBtns.appendChild(advanceDayBtn);
  worldBar.appendChild(worldBarInfo);
  worldBar.appendChild(worldBarBtns);

  const worldBanner = document.createElement("div");
  worldBanner.className = "eq-shell-banner";
  worldBanner.hidden = true;

  const worldView = new WorldOverviewView();
  worldPanel.appendChild(worldBar);
  worldPanel.appendChild(worldBanner);
  worldPanel.appendChild(worldView.element);
  root.appendChild(worldPanel);

  // === Stronghold Panel ===
  const strongholdPanel = document.createElement("div");
  strongholdPanel.className = "eq-shell-panel";
  strongholdPanel.hidden = true;

  const strongholdBar = document.createElement("div");
  strongholdBar.className = "eq-shell-actionbar";
  const strongholdSwitchGroup = document.createElement("div");
  strongholdSwitchGroup.className = "eq-shell-actionbar-group";
  const strongholdRightGroup = document.createElement("div");
  strongholdRightGroup.className = "eq-shell-actionbar-group";
  const strongholdAdvBtn = document.createElement("button");
  strongholdAdvBtn.type = "button";
  strongholdAdvBtn.className = "eq-shell-btn eq-shell-btn-cyan";
  strongholdAdvBtn.textContent = "ADVANCE DAY";
  strongholdAdvBtn.addEventListener("click", () => {
    void sendWorldCommand({ tag: "advanceDay" }, "Advanced world clock +1 game day.");
  });
  strongholdRightGroup.appendChild(strongholdAdvBtn);
  strongholdBar.appendChild(strongholdSwitchGroup);
  strongholdBar.appendChild(strongholdRightGroup);

  const strongholdBanner = document.createElement("div");
  strongholdBanner.className = "eq-shell-banner";
  strongholdBanner.hidden = true;

  const strongholdView = new FieldStrongholdView();
  strongholdPanel.appendChild(strongholdBar);
  strongholdPanel.appendChild(strongholdBanner);
  strongholdPanel.appendChild(strongholdView.element);
  root.appendChild(strongholdPanel);

  // === Contracts & Agents Panel ===
  const contractsPanel = document.createElement("div");
  contractsPanel.className = "eq-shell-panel";
  contractsPanel.hidden = true;

  const caBar = document.createElement("div");
  caBar.className = "eq-shell-actionbar";
  const caLeftGroup = document.createElement("div");
  caLeftGroup.className = "eq-shell-actionbar-group";
  const caClockPill = document.createElement("span");
  caClockPill.style.color = "#00E5FF";
  caClockPill.style.fontWeight = "700";
  caClockPill.textContent = "AUTHORITATIVE LEAN LEDGER";
  caLeftGroup.appendChild(caClockPill);
  const caRightGroup = document.createElement("div");
  caRightGroup.className = "eq-shell-actionbar-group";
  const caAdvBtn = document.createElement("button");
  caAdvBtn.type = "button";
  caAdvBtn.className = "eq-shell-btn eq-shell-btn-cyan";
  caAdvBtn.textContent = "ADVANCE DAY";
  caAdvBtn.addEventListener("click", () => {
    void sendWorldCommand({ tag: "advanceDay" }, "Advanced world clock +1 game day.");
  });
  caRightGroup.appendChild(caAdvBtn);
  caBar.appendChild(caLeftGroup);
  caBar.appendChild(caRightGroup);

  const caBanner = document.createElement("div");
  caBanner.className = "eq-shell-banner";
  caBanner.hidden = true;

  const contractsAgentsView = new ContractsAgentsView();
  contractsPanel.appendChild(caBar);
  contractsPanel.appendChild(caBanner);
  contractsPanel.appendChild(contractsAgentsView.element);
  root.appendChild(contractsPanel);

  // === Shell State ===
  let activeTab: ShellTab = "battle";
  let worldPayload: WorldApiPayload | null = null;
  let selectedWorldFieldId: number | null = null;
  let activeQuadrantFilter: Element | null = null;
  let selectedStrongholdFieldId: number | null = null;
  let nextTickAtMs: number | null = null;
  let dayDurationMs = 240_000;
  let lastRolloverFetchMs = 0;
  let worldFetchInFlight = false;

  const seasonDotColor = (season: string): string => {
    switch (season.toLowerCase()) {
      case "fire":
        return "#FF338A";
      case "wind":
        return "#39FF88";
      case "ice":
        return "#00E5FF";
      default:
        return "#D4A359";
    }
  };

  const formatCountdown = (remainingMs: number): string => {
    const totalSec = Math.max(0, Math.ceil(remainingMs / 1000));
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  };

  const updateNavClockBadge = (): void => {
    const day = worldPayload?.world.gameDay ?? 0;
    const seasonRaw = worldPayload?.world.season ?? "earth";
    const seasonUpper = seasonRaw.toUpperCase();
    const remainingMs =
      nextTickAtMs !== null ? Math.max(0, nextTickAtMs - Date.now()) : dayDurationMs;
    navClockDot.style.background = seasonDotColor(seasonRaw);
    navClockText.textContent = `DAY ${day} · ${seasonUpper} · ${formatCountdown(remainingMs)}`;
  };

  const syncClockMetadata = (env: WorldApiEnvelope): void => {
    const nextTick = env.nextTickAtMs ?? env.state?.world.nextTickAtMs;
    const dayDur = env.dayDurationMs ?? env.state?.world.dayDurationMs;
    if (typeof dayDur === "number" && Number.isFinite(dayDur) && dayDur > 0) {
      dayDurationMs = dayDur;
    }
    if (typeof nextTick === "number" && Number.isFinite(nextTick) && nextTick > 0) {
      nextTickAtMs = nextTick;
    }
    updateNavClockBadge();
  };

  const showBanner = (msg: string, tone: "ok" | "err" | "info"): void => {
    for (const b of [worldBanner, strongholdBanner, caBanner]) {
      b.textContent = msg;
      b.dataset["tone"] = tone;
      b.hidden = msg.length === 0;
    }
  };

  const renderWorldPanels = (): void => {
    if (worldPayload === null) {
      return;
    }
    const w = worldPayload.world;
    const seasonLabel = (w.season ?? "earth").toUpperCase();
    worldClockPill.textContent = `DAY ${w.gameDay} · ${seasonLabel} SEASON · SEQ ${w.seq ?? 0}`;
    caClockPill.textContent = `DAY ${w.gameDay} · PLAYER #${w.playerId} · LEAN KERNEL`;

    const detailIds = Object.keys(worldPayload.fieldDetails)
      .map((k) => Number(k))
      .filter((n) => Number.isFinite(n))
      .sort((a, b) => a - b);

    if (
      selectedStrongholdFieldId === null ||
      worldPayload.fieldDetails[String(selectedStrongholdFieldId)] === undefined
    ) {
      const ownFirst = detailIds.find(
        (id) => worldPayload?.fieldDetails[String(id)]?.isOwner === true,
      );
      selectedStrongholdFieldId = ownFirst ?? detailIds[0] ?? null;
    }

    if (selectedWorldFieldId === null) {
      selectedWorldFieldId = selectedStrongholdFieldId;
    }

    const overviewModel: WorldOverviewModel = {
      worldSeedLabel: w.worldSeedLabel,
      gameYear: w.gameYear,
      gameMonth: w.gameMonth,
      gameWeek: w.gameWeek,
      gameDay: w.gameDay,
      season: w.season,
      worldLog: w.worldLog,
      playerId: w.playerId,
      fields: w.fields,
      selectedFieldId: selectedWorldFieldId,
      activeQuadrantFilter,
    };
    worldView.update(overviewModel);
    updateNavClockBadge();

    // Stronghold selector strip
    strongholdSwitchGroup.replaceChildren();
    for (const fid of detailIds) {
      const detail = worldPayload.fieldDetails[String(fid)];
      if (detail === undefined) continue;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "eq-shell-btn";
      btn.dataset["active"] = fid === selectedStrongholdFieldId ? "true" : "false";
      const phaseSuffix = detail.phase === "battle" ? " · BATTLE" : "";
      const ownerTag = detail.isOwner ? "" : " [INTEL]";
      btn.textContent = `FIELD #${fid} (${detail.quadrant[0]?.toUpperCase() ?? ""}${phaseSuffix}${ownerTag})`;
      btn.addEventListener("click", () => {
        selectedStrongholdFieldId = fid;
        renderWorldPanels();
      });
      strongholdSwitchGroup.appendChild(btn);
    }

    if (selectedStrongholdFieldId !== null) {
      const detail = worldPayload.fieldDetails[String(selectedStrongholdFieldId)];
      if (detail !== undefined) {
        strongholdView.update(detail);
      }
    }

    contractsAgentsView.update(worldPayload.contractsAgents);
  };

  const fetchWorldState = async (silent = false): Promise<void> => {
    if (worldFetchInFlight) {
      return;
    }
    worldFetchInFlight = true;
    try {
      const resp = await fetch("/api/world/state", {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      const data = (await resp.json()) as WorldApiEnvelope;
      if (!resp.ok || !data.ok || data.state === undefined) {
        if (!silent) {
          showBanner(data.error ?? `Failed to load world state (${resp.status})`, "err");
        }
        return;
      }
      worldPayload = data.state;
      syncClockMetadata(data);
      renderWorldPanels();
    } catch (err) {
      if (!silent) {
        showBanner(err instanceof Error ? err.message : "Network error loading world state", "err");
      }
    } finally {
      worldFetchInFlight = false;
    }
  };

  const sendWorldCommand = async (
    cmd: Record<string, unknown>,
    successMsg: string,
  ): Promise<void> => {
    try {
      const resp = await fetch("/api/world/command", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify(cmd),
      });
      const data = (await resp.json()) as WorldApiEnvelope;
      if (!resp.ok || !data.ok || data.state === undefined) {
        showBanner(data.error ?? `Command refused (${resp.status})`, "err");
        return;
      }
      worldPayload = data.state;
      syncClockMetadata(data);
      renderWorldPanels();
      showBanner(successMsg, "ok");
    } catch (err) {
      showBanner(err instanceof Error ? err.message : "Network error submitting command", "err");
    }
  };

  // === Battle Engine Setup ===
  const net = new EquanimityNetClient({ authToken });
  const hexSurface = new WebGLHexSurface({ container: canvasHost, localPlayerId });
  const juice = new WebGLJuiceDispatcher({
    onVisualVfx: (ev) => hexSurface.emitVfx(ev),
  });
  const hud = new DomBattleHud(hudHost);
  hud.setLocalPlayerId(localPlayerId);
  hud.attachViewControls({
    onCamera: (preset) => hexSurface.setCameraPreset(preset),
    onCameraLock: (locked) => hexSurface.setCameraLocked(locked),
    onRetro: (mode) => hexSurface.setRetroMode(mode),
  });

  const resizeBattleCanvas = (): void => {
    const w = canvasHost.clientWidth || window.innerWidth;
    const h = canvasHost.clientHeight || Math.max(200, window.innerHeight - NAV_HEIGHT_PX);
    hexSurface.resize(w, h);
  };

  const switchTab = (tab: ShellTab): void => {
    activeTab = tab;
    for (const [k, btn] of tabButtons.entries()) {
      btn.setAttribute("aria-selected", k === tab ? "true" : "false");
    }
    battleStage.hidden = tab !== "battle";
    worldPanel.hidden = tab !== "world";
    strongholdPanel.hidden = tab !== "stronghold";
    contractsPanel.hidden = tab !== "contracts";

    if (tab === "battle") {
      requestAnimationFrame(() => resizeBattleCanvas());
    } else {
      if (worldPayload === null) {
        void fetchWorldState();
      } else {
        renderWorldPanels();
      }
    }
  };

  const openBattleMatch = (targetMatchId: number): void => {
    matchId = targetMatchId;
    const url = new URL(window.location.href);
    url.searchParams.set("matchId", String(targetMatchId));
    window.history.replaceState(null, "", url.toString());
    lastSnapshot = null;
    pendingAction = null;
    presentationQueue.length = 0;
    if (playbackTimer !== null) {
      window.clearTimeout(playbackTimer);
      playbackTimer = null;
    }
    switchTab("battle");
    net.connect(buildWsUrl(matchId), matchId);
  };

  // Wire WorldOverviewView events
  worldView.onEvent((ev) => {
    switch (ev.tag) {
      case "filterQuadrant":
        activeQuadrantFilter = ev.quadrant;
        renderWorldPanels();
        return;
      case "selectField":
        selectedWorldFieldId = ev.fieldId;
        if (worldPayload?.fieldDetails[String(ev.fieldId)] !== undefined) {
          selectedStrongholdFieldId = ev.fieldId;
        }
        renderWorldPanels();
        return;
      case "enterField":
        selectedWorldFieldId = ev.fieldId;
        selectedStrongholdFieldId = ev.fieldId;
        switchTab("stronghold");
        return;
      case "moveSquad":
        void sendWorldCommand(
          { tag: "enqueueAttack", fieldId: ev.fieldId },
          `Enqueued attacking squad on Field #${ev.fieldId}.`,
        );
        return;
    }
  });

  // Wire FieldStrongholdView events
  strongholdView.onEvent((ev) => {
    switch (ev.tag) {
      case "backToWorld":
        switchTab("world");
        return;
      case "enterBattle":
        openBattleMatch(ev.fieldId);
        return;
      case "requestFeedGarrison":
        void sendWorldCommand(
          { tag: "feedGarrison", fieldId: ev.fieldId },
          `Fed garrison on Field #${ev.fieldId} via Lean Transmuter.`,
        );
        return;
      case "requestForgeWeapon":
        void sendWorldCommand(
          {
            tag: "forgeWeapon",
            fieldId: ev.fieldId,
            kind: ev.kind,
            primary: ev.primary,
            need: ev.need,
          },
          `Forged ${ev.primary.toUpperCase()} ${ev.kind.toUpperCase()} in Field #${ev.fieldId} Armory.`,
        );
        return;
      case "inspectUnit":
        showBanner(`Inspecting ${ev.unitKind.toUpperCase()} #${ev.unitId}.`, "info");
        return;
    }
  });

  // Wire ContractsAgentsView events
  contractsAgentsView.onEvent((ev) => {
    switch (ev.tag) {
      case "switchTab":
        return;
      case "acceptContract":
        void sendWorldCommand(
          { tag: "acceptContract", contractId: ev.contractId },
          `Accepted contract #${ev.contractId} (queued for next-day ratification).`,
        );
        return;
      case "rejectContract":
        void sendWorldCommand(
          { tag: "rejectContract", contractId: ev.contractId },
          `Rejected contract #${ev.contractId}.`,
        );
        return;
      case "breakContract":
        void sendWorldCommand(
          { tag: "breakContract", contractId: ev.contractId },
          `Requested break on contract #${ev.contractId}.`,
        );
        return;
      case "createAgent":
        void sendWorldCommand(
          { tag: "createAgent", name: ev.name, hostMode: ev.hostMode },
          `Registered agent '${ev.name}' (${ev.hostMode}).`,
        );
        return;
      case "startAgent":
        void sendWorldCommand(
          { tag: "startAgent", agentId: ev.agentId },
          `Started agent #${ev.agentId}.`,
        );
        return;
      case "stopAgent":
        void sendWorldCommand(
          { tag: "stopAgent", agentId: ev.agentId },
          `Stopped agent #${ev.agentId}.`,
        );
        return;
      case "listAgentForSale":
        void sendWorldCommand(
          { tag: "listAgentForSale", agentId: ev.agentId, price: ev.price },
          `Listed agent #${ev.agentId} on the marketplace.`,
        );
        return;
      case "buyAgent":
        void sendWorldCommand(
          { tag: "buyAgent", agentId: ev.agentId },
          `Purchased agent #${ev.agentId} via conserved Lean Transmuter.`,
        );
        return;
    }
  });

  // === Passkey Identity Modal ===
  const applyAuthenticatedSession = (session: AuthSession, persist: boolean): void => {
    currentSession = session;
    authToken = session.token;
    localPlayerId = session.playerId;
    if (persist) {
      writeStoredToken(session.token);
    }
    authLabel.textContent = `#${session.playerId} ${session.username}`;
    hud.setLocalPlayerId(localPlayerId);
    hexSurface.setLocalPlayerId(localPlayerId);
    net.setAuthToken(authToken);
    net.connect(buildWsUrl(matchId), matchId);
    selectedStrongholdFieldId = null;
    void fetchWorldState();
  };

  const authModal = new PasskeyAuthModal({
    onAuthenticated: (session) => {
      applyAuthenticatedSession(session, true);
    },
    onSignOut: () => {
      writeStoredToken(null);
      applyAuthenticatedSession(
        {
          token: "dev-p1",
          playerId: 1,
          username: "DEV-P1",
          kind: "human",
        },
        false,
      );
    },
  });
  root.appendChild(authModal.element);

  authPillBtn.addEventListener("click", () => {
    authModal.open(currentSession);
  });

  const hydrateCurrentIdentity = async (): Promise<void> => {
    try {
      const resp = await fetch("/api/auth/me", {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (!resp.ok) {
        if (authToken !== "dev-p1") {
          writeStoredToken(null);
          applyAuthenticatedSession(
            { token: "dev-p1", playerId: 1, username: "DEV-P1", kind: "human" },
            false,
          );
        }
        return;
      }
      const data = (await resp.json()) as {
        playerId: number;
        username: string;
        kind: "human" | "externalAgent";
      };
      currentSession = {
        token: authToken,
        playerId: data.playerId,
        username: data.username,
        kind: data.kind,
      };
      localPlayerId = data.playerId;
      authLabel.textContent = `#${data.playerId} ${data.username}`;
      hud.setLocalPlayerId(localPlayerId);
      hexSurface.setLocalPlayerId(localPlayerId);
    } catch {
      // keep fallback label if offline
    }
  };

  // === Battle Gameplay Wiring (Preserved Intact) ===
  let selectedUnitId: number | null = null;
  let hoveredHex: HexDto | null = null;
  let hoveredQuickTargetId: number | null = null;
  let presentedState: NetStoreState = net.getState();
  let lastSnapshot: BattleSnapshotView | null = null;
  let pendingAction: PlyAction | null = null;
  let lastLocalSubmitted: PendingLocalActionMeta | null = null;
  let firstBotBeatAfterStrike = false;

  const previewCache = new Map<string, ActionPreviewView>();
  const inflightPreviews = new Set<string>();
  let prefetchedSeq: number | null = null;

  const actionKey = (a: PlyAction): string => {
    switch (a.tag) {
      case "targetSingle":
        return `ts:${hexKey(a.target)}`;
      case "targetBow":
        return `tb:${a.dir}:${a.targets.map(hexKey).join(",")}`;
      case "move":
        return `mv:${hexKey(a.dest)}`;
      case "mount":
        return `mt:${hexKey(a.nescientHex)}`;
      default:
        return a.tag;
    }
  };

  const buildTargetAction = (actor: BattleUnitView, targetHex: HexDto): PlyAction => {
    if (actor.weapon === "bow") {
      const dir = directionToHex(actor.pos, targetHex) ?? "north";
      return { tag: "targetBow", dir, targets: [targetHex] };
    }
    return { tag: "targetSingle", target: targetHex };
  };

  const previewCacheKey = (seq: number, actorId: number, action: PlyAction): string =>
    `${seq}|${actorId}|${actionKey(action)}`;

  const requestAuthoritativePreview = (
    snap: BattleSnapshotView,
    actor: BattleUnitView,
    action: PlyAction,
  ): ActionPreviewView | null => {
    const key = previewCacheKey(snap.seq, actor.id, action);
    const cached = previewCache.get(key);
    if (cached !== undefined) return cached;
    if (!inflightPreviews.has(key)) {
      inflightPreviews.add(key);
      net.sendCommand({
        tag: "previewAction",
        matchId,
        actor: actor.id,
        action,
      });
    }
    return null;
  };

  const prefetchLegalTargetPreviews = (snap: BattleSnapshotView): void => {
    if (prefetchedSeq === snap.seq) return;
    if (snap.outcome !== "inProgress" || presentationQueue.length > 0) return;
    const activeId = getActiveUnitId(snap);
    const actor = activeId !== null ? snap.units.find((u) => u.id === activeId) : undefined;
    if (actor === undefined || actor.owner !== localPlayerId) return;
    prefetchedSeq = snap.seq;
    for (const h of snap.legalTargets) {
      requestAuthoritativePreview(snap, actor, buildTargetAction(actor, h));
    }
  };

  const syncQuickTargetPreviewsToHud = (snap: BattleSnapshotView | null): void => {
    const map = new Map<number, ActionPreviewView>();
    if (snap !== null) {
      const activeId = getActiveUnitId(snap);
      const actor = activeId !== null ? snap.units.find((u) => u.id === activeId) : undefined;
      if (actor !== undefined && actor.owner === localPlayerId) {
        for (const h of snap.legalTargets) {
          const tgt = snap.units.find(
            (u) => u.pos.x === h.x && u.pos.y === h.y && u.pos.z === h.z,
          );
          if (tgt === undefined) continue;
          const pv = previewCache.get(
            previewCacheKey(snap.seq, actor.id, buildTargetAction(actor, h)),
          );
          if (pv !== undefined) {
            map.set(tgt.id, pv);
          }
        }
      }
    }
    hud.setQuickTargetPreviews(map);
  };

  const presentationQueue: QueuedPresentation[] = [];
  let playbackTimer: number | null = null;

  hexSurface.onFrameProject((anchors) => {
    const activeId = getActiveUnitId(lastSnapshot);
    hud.syncWorldHpBars(anchors, activeId);
    if (lastSnapshot !== null && pendingAction !== null && pendingAction.tag === "move") {
      const destTile = findTileAtHex(lastSnapshot, pendingAction.dest);
      const actUnit = activeId !== null ? lastSnapshot.units.find((u) => u.id === activeId) : undefined;
      const origTile = actUnit !== undefined ? findTileAtHex(lastSnapshot, actUnit.pos) : null;
      const proj = hexSurface.projectHexToScreen(pendingAction.dest, 0.95);
      hud.syncWorldTileBadge(proj, destTile, origTile);
    } else {
      hud.syncWorldTileBadge(null, null, null);
    }
  });

  const computeWeaponRangeHexes = (snap: BattleSnapshotView): readonly HexDto[] => {
    const activeId = getActiveUnitId(snap);
    const previewMove = pendingAction !== null && pendingAction.tag === "move" ? pendingAction.dest : null;
    const focusId = previewMove !== null ? activeId : (selectedUnitId ?? activeId);
    const unit = focusId === null ? undefined : snap.units.find((u) => u.id === focusId);
    if (unit === undefined) return [];
    const origin = previewMove !== null && unit.id === activeId ? previewMove : unit.pos;
    const isMelee = unit.weapon === "sword" || unit.weapon === "glove";
    const out: HexDto[] = [];
    for (const t of snap.tiles) {
      const d = hexDistance(origin, t.pos);
      if (isMelee ? d === 1 : d >= 5 && d <= 8) {
        out.push(t.pos);
      }
    }
    return out;
  };

  const buildHoverTargetAction = (actor: BattleUnitView, targetHex: HexDto): PlyAction => {
    if (actor.weapon === "bow") {
      const dir = directionToHex(actor.pos, targetHex) ?? "north";
      if (pendingAction !== null && pendingAction.tag === "targetBow" && pendingAction.dir === dir) {
        const hk = hexKey(targetHex);
        if (pendingAction.targets.some((h) => hexKey(h) === hk)) {
          return pendingAction;
        }
        if (pendingAction.targets.length < 4) {
          return { tag: "targetBow", dir, targets: [...pendingAction.targets, targetHex] };
        }
        return pendingAction;
      }
      return { tag: "targetBow", dir, targets: [targetHex] };
    }
    return { tag: "targetSingle", target: targetHex };
  };

  const resolveActiveTargetPreview = (
    snap: BattleSnapshotView,
  ): { readonly aimHexes: readonly HexDto[]; readonly preview: ActionPreviewView | null } => {
    const activeId = getActiveUnitId(snap);
    const actor = activeId !== null ? snap.units.find((u) => u.id === activeId) : undefined;
    if (actor === undefined || actor.owner !== localPlayerId) {
      return { aimHexes: [], preview: null };
    }

    const extractAimHexes = (act: PlyAction): readonly HexDto[] =>
      act.tag === "targetBow"
        ? act.targets
        : act.tag === "targetSingle"
          ? [act.target]
          : [];

    if (hoveredQuickTargetId !== null) {
      const tgt = snap.units.find((u) => u.id === hoveredQuickTargetId);
      if (tgt !== undefined && snap.legalTargets.some((h) => hexKey(h) === hexKey(tgt.pos))) {
        const action = buildHoverTargetAction(actor, tgt.pos);
        return {
          aimHexes: extractAimHexes(action),
          preview: requestAuthoritativePreview(snap, actor, action),
        };
      }
    }

    if (hoveredHex !== null) {
      const hk = hexKey(hoveredHex);
      if (snap.legalTargets.some((h) => hexKey(h) === hk)) {
        const action = buildHoverTargetAction(actor, hoveredHex);
        return {
          aimHexes: extractAimHexes(action),
          preview: requestAuthoritativePreview(snap, actor, action),
        };
      }
    }

    if (pendingAction !== null && (pendingAction.tag === "targetSingle" || pendingAction.tag === "targetBow")) {
      return {
        aimHexes: extractAimHexes(pendingAction),
        preview: requestAuthoritativePreview(snap, actor, pendingAction),
      };
    }

    return { aimHexes: [], preview: null };
  };

  const refreshHighlights = (): void => {
    const snap = presentedState.snapshot;
    if (snap === null || snap.outcome !== "inProgress" || presentationQueue.length > 0) {
      hexSurface.setHighlightedHexes([], "move");
      hexSurface.setHighlightedHexes([], "attack");
      hexSurface.setMountHexes([]);
      hexSurface.setHighlightedHexes(snap !== null ? computeWeaponRangeHexes(snap) : [], "sextant");
      hexSurface.setImpactPreviewHexes([]);
      hexSurface.setAimTargetHexes([]);
      hud.setActionPreview(null);
      hud.setLocalTurn(false);
      return;
    }
    hexSurface.setHighlightedHexes(computeWeaponRangeHexes(snap), "sextant");

    const activeId = getActiveUnitId(snap);
    const activeUnit = activeId === null ? undefined : snap.units.find((u) => u.id === activeId);
    const isLocalTurn = activeUnit !== undefined && activeUnit.owner === localPlayerId;
    hud.setLocalTurn(isLocalTurn);
    if (!isLocalTurn) {
      hexSurface.setHighlightedHexes([], "move");
      hexSurface.setHighlightedHexes([], "attack");
      hexSurface.setMountHexes([]);
      hexSurface.setImpactPreviewHexes([]);
      hexSurface.setAimTargetHexes([]);
      hud.setActionPreview(null);
      hud.setInspectedTile(hoveredHex !== null ? findTileAtHex(snap, hoveredHex) : null, null, false);
      return;
    }
    hexSurface.setHighlightedHexes(snap.legalMoves, "move");
    hexSurface.setHighlightedHexes(snap.legalTargets, "attack");
    hexSurface.setMountHexes(snap.legalMounts);

    prefetchLegalTargetPreviews(snap);
    const { aimHexes, preview } = resolveActiveTargetPreview(snap);
    hexSurface.setAimTargetHexes(aimHexes);
    hexSurface.setImpactPreviewHexes(preview !== null ? preview.affectedHexes : []);
    hud.setActionPreview(preview);

    const origTile = activeUnit !== undefined ? findTileAtHex(snap, activeUnit.pos) : null;
    if (pendingAction !== null && pendingAction.tag === "move") {
      hud.setInspectedTile(findTileAtHex(snap, pendingAction.dest), origTile, true);
    } else if (hoveredHex !== null) {
      const isMoveHover = snap.legalMoves.some((h) => hexKey(h) === hexKey(hoveredHex!));
      hud.setInspectedTile(findTileAtHex(snap, hoveredHex), isMoveHover ? origTile : null, isMoveHover);
    } else {
      hud.setInspectedTile(null, null, false);
    }
  };

  const refreshHud = (): void => {
    hud.update(presentedState, hoveredQuickTargetId ?? selectedUnitId, pendingAction);
  };

  const spawnPopupAtHex = (
    hex: HexDto,
    text: string,
    tone: "damage" | "dot" | "shield" | "ko" | "heal" | "pass",
    yOff = 2.5,
  ): void => {
    const p = hexSurface.projectHexToScreen(hex, yOff);
    if (p.visible) {
      hud.spawnWorldPopup(p.x, p.y, text, tone);
    }
  };

  const detectAddedDots = (
    prevDots: readonly DotTicketView[],
    nextDots: readonly DotTicketView[],
  ): readonly DotTicketView[] => {
    const unmatchedPrev = prevDots.map((d, idx) => ({ d, used: false, idx }));
    const added: DotTicketView[] = [];
    for (const nd of nextDots) {
      if (nd.remaining <= 0) continue;
      let match = unmatchedPrev.find(
        (p) =>
          !p.used &&
          p.d.targetId === nd.targetId &&
          p.d.kind === nd.kind &&
          p.d.amount === nd.amount &&
          p.d.remaining === nd.remaining,
      );
      if (match === undefined) {
        match = unmatchedPrev.find(
          (p) =>
            !p.used &&
            p.d.targetId === nd.targetId &&
            p.d.kind === nd.kind &&
            p.d.amount === nd.amount &&
            p.d.remaining === nd.remaining + 1,
        );
      }
      if (match !== undefined) {
        match.used = true;
      } else {
        added.push(nd);
      }
    }
    return added;
  };

  const emitCombatDelta = (prev: BattleSnapshotView, next: BattleSnapshotView): void => {
    const prevActorId = getActiveUnitId(prev);
    const prevActor = prevActorId !== null ? prev.units.find((u) => u.id === prevActorId) : undefined;
    const nextActor = prevActorId !== null ? next.units.find((u) => u.id === prevActorId) : undefined;

    const tileByKey = new Map(next.tiles.map((t) => [hexKey(t.pos), t.comp]));
    let sawMove = false;
    let sawMount = false;
    const mountedRiderIds = new Set<number>();
    const mountedWildIds = new Set<number>();

    for (const nextU of next.units) {
      const prevU = prev.units.find((u) => u.id === nextU.id);
      if (prevU !== undefined && prevU.kind === "scient" && nextU.kind === "mounted") {
        sawMount = true;
        mountedRiderIds.add(nextU.id);
        const wild = prev.units.find(
          (w) =>
            w.kind === "wildNescient" &&
            !next.units.some((nu) => nu.id === w.id) &&
            !mountedWildIds.has(w.id),
        );
        if (wild !== undefined) {
          mountedWildIds.add(wild.id);
        }
        juice.emit({ tag: "nescientMove", from: prevU.pos, to: nextU.pos });
        spawnPopupAtHex(nextU.pos, "MOUNTED!", "heal", 2.7);
        hud.pushCombatLog(
          `#${nextU.id} ${nextU.weapon.toUpperCase()} mounted Wild #${wild?.id ?? "?"}!`,
          "heal",
        );
      }
    }

    for (const nextU of next.units) {
      if (mountedRiderIds.has(nextU.id)) continue;
      const prevU = prev.units.find((u) => u.id === nextU.id);
      if (
        prevU !== undefined &&
        (prevU.pos.x !== nextU.pos.x || prevU.pos.y !== nextU.pos.y || prevU.pos.z !== nextU.pos.z)
      ) {
        sawMove = true;
        juice.emit({ tag: "nescientMove", from: prevU.pos, to: nextU.pos });
        hud.pushCombatLog(
          `#${nextU.id} ${nextU.weapon.toUpperCase()} moved (${nextU.pos.x},${nextU.pos.y},${nextU.pos.z})`,
          "info",
        );
      }
    }

    const koUnits: BattleUnitView[] = [];
    for (const prevU of prev.units) {
      if (!next.units.some((u) => u.id === prevU.id) && !mountedWildIds.has(prevU.id)) {
        koUnits.push(prevU);
      }
    }

    const damagedUnits: { readonly prev: BattleUnitView; readonly next: BattleUnitView; readonly diff: number }[] = [];
    const healedUnits: { readonly prev: BattleUnitView; readonly next: BattleUnitView; readonly heal: number }[] = [];
    for (const nextU of next.units) {
      if (mountedRiderIds.has(nextU.id)) continue;
      const prevU = prev.units.find((u) => u.id === nextU.id);
      if (prevU === undefined) continue;
      const diff = prevU.hp - nextU.hp;
      if (diff > 0) {
        damagedUnits.push({ prev: prevU, next: nextU, diff });
      } else if (diff < 0) {
        healedUnits.push({ prev: prevU, next: nextU, heal: -diff });
      }
    }

    const addedDots = detectAddedDots(prev.dots, next.dots);
    const hasCombatEffect =
      koUnits.length > 0 || damagedUnits.length > 0 || healedUnits.length > 0 || addedDots.length > 0;

    const wasExplicitTarget =
      (next.phase.tag === "secondAction" && next.phase.firstKind === "targeted") ||
      (lastLocalSubmitted !== null &&
        lastLocalSubmitted.actorId === prevActorId &&
        (lastLocalSubmitted.action.tag === "targetSingle" ||
          lastLocalSubmitted.action.tag === "targetBow"));

    const isAttackStep =
      wasExplicitTarget ||
      (!sawMove && !sawMount && hasCombatEffect && next.passStreak <= prev.passStreak);

    const attackTargetHexes: HexDto[] = [];
    const seenHexKeys = new Set<string>();
    const addTargetHex = (h: HexDto): void => {
      const k = hexKey(h);
      if (!seenHexKeys.has(k)) {
        seenHexKeys.add(k);
        attackTargetHexes.push(h);
      }
    };

    if (lastLocalSubmitted !== null && lastLocalSubmitted.actorId === prevActorId) {
      if (lastLocalSubmitted.action.tag === "targetBow") {
        for (const h of lastLocalSubmitted.action.targets) addTargetHex(h);
      } else if (lastLocalSubmitted.action.tag === "targetSingle") {
        addTargetHex(lastLocalSubmitted.action.target);
      }
    }
    for (const u of koUnits) addTargetHex(u.pos);
    for (const d of damagedUnits) addTargetHex(d.next.pos);
    for (const h of healedUnits) addTargetHex(h.next.pos);
    for (const dot of addedDots) {
      const tgt = next.units.find((u) => u.id === dot.targetId) ?? prev.units.find((u) => u.id === dot.targetId);
      if (tgt !== undefined) addTargetHex(tgt.pos);
    }
    if (attackTargetHexes.length === 0 && wasExplicitTarget && prev.legalTargets.length > 0) {
      addTargetHex(prev.legalTargets[0]!);
    }

    if (isAttackStep && prevActor !== undefined && attackTargetHexes.length > 0) {
      const primaryTargetHex = attackTargetHexes[0]!;
      hexSurface.triggerUnitLunge(prevActor.id, primaryTargetHex);
      const isHealAttack =
        (healedUnits.length > 0 || addedDots.some((d) => d.kind === "heal")) &&
        damagedUnits.length === 0 &&
        koUnits.length === 0 &&
        !addedDots.some((d) => d.kind === "damage");

      if (prevActor.weapon === "bow") {
        const dir =
          (lastLocalSubmitted !== null &&
          lastLocalSubmitted.actorId === prevActorId &&
          lastLocalSubmitted.action.tag === "targetBow"
            ? lastLocalSubmitted.action.dir
            : directionToHex(prevActor.pos, primaryTargetHex)) ?? prevActor.facing;
        juice.emit({ tag: "bowVolley", origin: prevActor.pos, dir, targets: attackTargetHexes });
      } else if (prevActor.weapon === "wand") {
        const line = sextantLineHexes(prevActor.pos, primaryTargetHex);
        juice.emit({
          tag: "wandSurge",
          origin: prevActor.pos,
          line: line.length > 0 ? line : [primaryTargetHex],
          element: prevActor.primary,
          isHeal: isHealAttack,
        });
      } else if (prevActor.weapon === "glove") {
        juice.emit({
          tag: "gloveEmber",
          origin: prevActor.pos,
          target: primaryTargetHex,
          element: prevActor.primary,
        });
      } else {
        const totalDmg = damagedUnits.reduce((acc, item) => acc + item.diff, 0);
        juice.emit({
          tag: "swordStrike",
          origin: prevActor.pos,
          target: primaryTargetHex,
          damage: totalDmg > 0 ? totalDmg : 1,
        });
      }
    }

    for (const prevU of koUnits) {
      hexSurface.emitKoShatter(prevU.pos, prevU.primary);
      hexSurface.triggerCameraShake(0.72, 340);
      juice.emit({ tag: "stoneShatter", hex: prevU.pos, element: prevU.primary });
      spawnPopupAtHex(prevU.pos, `KO! #${prevU.id}`, "ko", 2.6);
      hud.pushCombatLog(`#${prevU.id} ${prevU.weapon.toUpperCase()} DEFEATED!`, "ko");
    }

    for (const { next: nextU, diff } of damagedUnits) {
      const tileComp = tileByKey.get(hexKey(nextU.pos));
      const tileW = tileComp !== undefined ? stoneWeight(tileComp) : 0;
      const heavyResist = diff < nextU.maxHp * 0.045 && tileW >= 240;

      if (heavyResist) {
        hexSurface.emitTileDefenseShield(nextU.pos, tileComp);
        hexSurface.triggerUnitHit(nextU.id, prevActor?.pos ?? null, [0.35, 0.92, 1.0]);
        hexSurface.triggerCameraShake(0.24, 180);
        spawnPopupAtHex(nextU.pos, `-${diff} · TILE DEF`, "shield", 2.65);
        hud.pushCombatLog(
          `#${prevActor?.id ?? "?"} → #${nextU.id} (-${diff} · strong tile def ${tileW})`,
          "shield",
        );
      } else {
        hexSurface.triggerUnitHit(nextU.id, prevActor?.pos ?? null, [1.0, 0.35, 0.30]);
        hexSurface.triggerCameraShake(0.45, 240);
        spawnPopupAtHex(nextU.pos, `-${diff}`, "damage", 2.6);
        hud.pushCombatLog(
          `#${prevActor?.id ?? "?"} ${prevActor?.weapon.toUpperCase() ?? ""} hits #${nextU.id} for -${diff}`,
          "hit",
        );
      }
    }

    for (const { next: nextU, heal } of healedUnits) {
      hexSurface.triggerUnitHit(nextU.id, null, [0.22, 1.0, 0.56]);
      spawnPopupAtHex(nextU.pos, `+${heal} HEAL`, "heal", 2.6);
      hud.pushCombatLog(`#${nextU.id} healed +${heal} HP`, "heal");
    }

    for (const dot of addedDots) {
      const tgt =
        next.units.find((u) => u.id === dot.targetId) ??
        prev.units.find((u) => u.id === dot.targetId);
      if (tgt === undefined) continue;
      if (dot.kind === "heal") {
        hexSurface.triggerUnitHit(tgt.id, null, [0.22, 1.0, 0.56]);
        spawnPopupAtHex(tgt.pos, `HoT +${dot.amount}×${dot.remaining}`, "heal", 2.65);
        hud.pushCombatLog(
          `#${prevActor?.id ?? "?"} GLOVE → #${tgt.id} HoT +${dot.amount}×${dot.remaining}`,
          "heal",
        );
      } else {
        hexSurface.triggerUnitHit(tgt.id, prevActor?.pos ?? null, [1.0, 0.62, 0.14]);
        hexSurface.triggerCameraShake(0.30, 200);
        spawnPopupAtHex(tgt.pos, `DoT -${dot.amount}×${dot.remaining}`, "dot", 2.65);
        hud.pushCombatLog(
          `#${prevActor?.id ?? "?"} GLOVE → #${tgt.id} DoT -${dot.amount}×${dot.remaining}`,
          "hit",
        );
      }
    }

    if (wasExplicitTarget && !hasCombatEffect && prevActor !== undefined) {
      for (const targetHex of attackTargetHexes) {
        const defender = next.units.find(
          (u) => u.pos.x === targetHex.x && u.pos.y === targetHex.y && u.pos.z === targetHex.z,
        );
        const tileComp = tileByKey.get(hexKey(targetHex));
        const tileW = tileComp !== undefined ? stoneWeight(tileComp) : 0;
        hexSurface.emitTileDefenseShield(targetHex, tileComp);
        if (defender !== undefined) {
          hexSurface.triggerUnitHit(defender.id, prevActor.pos, [0.30, 0.92, 1.0]);
        }
        spawnPopupAtHex(targetHex, `0 · TILE SHIELD`, "shield", 2.75);
        hud.pushCombatLog(
          `#${prevActor.id} ${prevActor.weapon.toUpperCase()} → #${defender?.id ?? "?"} BLOCKED (0 dmg · tile def ${tileW})`,
          "shield",
        );
      }
    } else if (!sawMove && !sawMount && !hasCombatEffect && next.passStreak > prev.passStreak) {
      const u = nextActor ?? prevActor;
      if (u !== undefined) {
        spawnPopupAtHex(u.pos, "PASS", "pass", 2.35);
        hud.pushCombatLog(`#${u.id} ${u.weapon.toUpperCase()} passed`, "info");
      }
    }

    if (next.outcome !== "inProgress" && prev.outcome === "inProgress") {
      hud.pushCombatLog(`BATTLE ENDED: ${next.outcome.toUpperCase()}`, "ko");
      window.setTimeout(() => {
        void fetchWorldState(true);
      }, 500);
    }

    if (lastLocalSubmitted !== null && lastLocalSubmitted.actorId === prevActorId) {
      lastLocalSubmitted = null;
    }
  };

  const applyPresentedState = (state: NetStoreState): void => {
    presentedState = state;
    if (state.snapshot !== null) {
      const prev = lastSnapshot;
      if (prev !== null && state.snapshot.seq !== prev.seq) {
        emitCombatDelta(prev, state.snapshot);
      } else if (prev === null) {
        hud.pushCombatLog(`Match #${state.snapshot.matchId} live (SEQ ${state.snapshot.seq})`, "info");
      }
      hexSurface.renderSnapshot(state.snapshot);
      if (prev === null || state.snapshot.seq !== prev.seq) {
        previewCache.clear();
        inflightPreviews.clear();
        prefetchedSeq = null;
        hoveredQuickTargetId = null;
        if (state.snapshot.actionQueue.length > 0) {
          selectedUnitId = getActiveUnitId(state.snapshot);
        }
      }
      lastSnapshot = state.snapshot;
      syncQuickTargetPreviewsToHud(state.snapshot);
      refreshHighlights();
    }
    refreshHud();
  };

  const pumpQueue = (): void => {
    if (playbackTimer !== null) return;
    const nextItem = presentationQueue.shift();
    if (nextItem === undefined) {
      refreshHighlights();
      refreshHud();
      return;
    }
    const execute = (): void => {
      playbackTimer = null;
      applyPresentedState(nextItem.state);
      pumpQueue();
    };
    if (nextItem.delayMs <= 0) {
      execute();
    } else {
      playbackTimer = window.setTimeout(execute, nextItem.delayMs);
    }
  };

  const submitPlyAction = (action: PlyAction): void => {
    const snap = presentedState.snapshot;
    const actorId = getActiveUnitId(snap) ?? selectedUnitId ?? 1;
    lastLocalSubmitted = { actorId, action };
    firstBotBeatAfterStrike = action.tag === "targetSingle" || action.tag === "targetBow";
    net.sendCommand({
      tag: "submitAction",
      matchId,
      actor: actorId,
      action,
    });
    pendingAction = null;
    hoveredHex = null;
    hoveredQuickTargetId = null;
    hexSurface.setPendingAction(null);
    hexSurface.setAimTargetHexes([]);
    hud.setActionPreview(null);
    hud.setInspectedTile(null, null, false);
    refreshHud();
  };

  net.onActionPreview((preview) => {
    const key = previewCacheKey(preview.seq, preview.actor, preview.action);
    inflightPreviews.delete(key);
    const snap = presentedState.snapshot;
    if (snap === null || preview.seq !== snap.seq) return;
    previewCache.set(key, preview);
    syncQuickTargetPreviewsToHud(snap);
    refreshHighlights();
  });

  net.subscribe((state) => {
    if (state.snapshot === null || lastSnapshot === null) {
      applyPresentedState(state);
      return;
    }
    const tailSnap = presentationQueue.length > 0
      ? presentationQueue[presentationQueue.length - 1]!.state.snapshot
      : lastSnapshot;
    if (tailSnap !== null && state.snapshot.seq === tailSnap.seq) {
      if (presentationQueue.length === 0) {
        applyPresentedState(state);
      }
      return;
    }
    const tailActorId = tailSnap !== null ? getActiveUnitId(tailSnap) : null;
    const tailActor = tailActorId !== null && tailSnap !== null
      ? tailSnap.units.find((u) => u.id === tailActorId)
      : undefined;
    const isBotStep = tailActor !== undefined && tailActor.owner !== localPlayerId;
    let delayMs = 0;
    if (isBotStep) {
      if (firstBotBeatAfterStrike) {
        delayMs = 760;
        firstBotBeatAfterStrike = false;
      } else {
        delayMs = 560;
      }
    } else if (presentationQueue.length > 0) {
      delayMs = 560;
    }
    presentationQueue.push({ state, delayMs });
    pumpQueue();
  });

  hexSurface.onInteraction((ev) => {
    juice.unlockAudio();
    switch (ev.tag) {
      case "hoverHex":
        hoveredHex = ev.hex;
        refreshHighlights();
        return;
      case "selectUnit":
        pendingAction = null;
        selectedUnitId = ev.unitId;
        refreshHighlights();
        refreshHud();
        return;
      case "previewAction":
        pendingAction = ev.action;
        refreshHighlights();
        refreshHud();
        return;
      case "confirmAction":
        submitPlyAction(ev.action);
        return;
    }
  });

  hud.onNewMatch(() => {
    const nextId = Math.floor(Date.now() / 1000) % 900000 + 100;
    openBattleMatch(nextId);
  });

  hud.onHoverQuickTarget((targetUnitId) => {
    hoveredQuickTargetId = targetUnitId;
    if (targetUnitId !== null) {
      hoveredHex = null;
    }
    refreshHighlights();
    refreshHud();
  });

  hud.onQuickMount((nescientHex) => {
    juice.unlockAudio();
    const mk = hexKey(nescientHex);
    if (
      pendingAction !== null &&
      pendingAction.tag === "mount" &&
      hexKey(pendingAction.nescientHex) === mk
    ) {
      submitPlyAction(pendingAction);
    } else {
      hoveredQuickTargetId = null;
      const action: PlyAction = { tag: "mount", nescientHex };
      pendingAction = action;
      hexSurface.setPendingAction(action);
      refreshHighlights();
      refreshHud();
    }
  });

  hud.onQuickTarget((targetUnitId) => {
    juice.unlockAudio();
    const snap = presentedState.snapshot;
    if (snap === null) return;
    const activeId = getActiveUnitId(snap);
    const actor = activeId !== null ? snap.units.find((u) => u.id === activeId) : undefined;
    const tgt = snap.units.find((u) => u.id === targetUnitId);
    if (actor === undefined || tgt === undefined) return;

    if (actor.weapon === "bow") {
      const dir = directionToHex(actor.pos, tgt.pos) ?? "north";
      const decision = resolveBowTargetClick(pendingAction, tgt.pos, dir);
      if (decision.kind === "confirm") {
        submitPlyAction(decision.action);
      } else {
        hoveredQuickTargetId = null;
        pendingAction = decision.action;
        hexSurface.setPendingAction(decision.action);
        refreshHighlights();
        refreshHud();
      }
      return;
    }

    const action: PlyAction = { tag: "targetSingle", target: tgt.pos };
    const samePreview =
      pendingAction !== null &&
      pendingAction.tag === "targetSingle" &&
      pendingAction.target.x === tgt.pos.x &&
      pendingAction.target.y === tgt.pos.y &&
      pendingAction.target.z === tgt.pos.z;
    if (samePreview) {
      submitPlyAction(action);
    } else {
      hoveredQuickTargetId = null;
      pendingAction = action;
      hexSurface.setPendingAction(action);
      refreshHighlights();
      refreshHud();
    }
  });

  hud.onSelectUnit((unitId) => {
    selectedUnitId = unitId;
    refreshHighlights();
    refreshHud();
  });

  hud.onSubmitAction((action) => {
    juice.unlockAudio();
    submitPlyAction(action);
  });

  window.addEventListener("resize", () => {
    if (activeTab === "battle") {
      resizeBattleCanvas();
    }
  });

  // Initial tab: respect optional `?tab=world|stronghold|contracts`, default to `battle`
  const requestedTab = params.get("tab");
  const initialTab: ShellTab =
    requestedTab === "world" || requestedTab === "stronghold" || requestedTab === "contracts"
      ? requestedTab
      : "battle";

  resizeBattleCanvas();
  net.connect(buildWsUrl(matchId), matchId);
  refreshHud();
  switchTab(initialTab);
  void hydrateCurrentIdentity().then(() => fetchWorldState(false));

  // Live second-by-second countdown + automatic rollover fetch when countdown hits 00:00
  window.setInterval(() => {
    updateNavClockBadge();
    if (
      nextTickAtMs !== null &&
      Date.now() >= nextTickAtMs &&
      Date.now() - lastRolloverFetchMs >= 2000
    ) {
      lastRolloverFetchMs = Date.now();
      void fetchWorldState(true);
    }
  }, 1000);

  // Periodic 15s live world refresh while viewing WORLD, STRONGHOLD, or CONTRACTS & AGENTS
  window.setInterval(() => {
    if (activeTab === "world" || activeTab === "stronghold" || activeTab === "contracts") {
      void fetchWorldState(true);
    }
  }, 15_000);
}

boot();
