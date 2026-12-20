import type { BattleSnapshotView, HexDto, PlyAction } from "./generated/equanimity_wire";
import { hexDistance, hexKey } from "./hex/geometry";
import { PixiHexSurface } from "./hex/renderer";
import { PixiJuiceDispatcher } from "./juice/effects";
import { EquanimityNetClient } from "./net/client";
import { DomBattleHud } from "./ui/hud";

const MOVE_RANGE = 4;

function computeHighlights(
  snapshot: BattleSnapshotView | null,
  selectedUnitId: number | null,
): { readonly move: readonly HexDto[]; readonly attack: readonly HexDto[] } {
  if (snapshot === null || snapshot.outcome !== "inProgress") {
    return { move: [], attack: [] };
  }
  const activeId = snapshot.actionQueue[0] ?? null;
  const focusId = selectedUnitId ?? activeId;
  if (focusId === null) {
    return { move: [], attack: [] };
  }
  const unit = snapshot.units.find((u) => u.id === focusId);
  if (unit === undefined || unit.id !== activeId) {
    return { move: [], attack: [] };
  }

  const occupied = new Set<string>(snapshot.units.map((u) => hexKey(u.pos)));
  const alreadyMoved =
    snapshot.phase.tag === "secondAction" &&
    snapshot.phase.unitId === unit.id &&
    snapshot.phase.firstKind === "moved";
  const alreadyTargeted =
    snapshot.phase.tag === "secondAction" &&
    snapshot.phase.unitId === unit.id &&
    snapshot.phase.firstKind === "targeted";

  const move: HexDto[] = [];
  if (!alreadyMoved) {
    for (const tile of snapshot.tiles) {
      const d = hexDistance(unit.pos, tile.pos);
      if (d >= 1 && d <= MOVE_RANGE && !occupied.has(hexKey(tile.pos))) {
        move.push(tile.pos);
      }
    }
  }

  const attack: HexDto[] = [];
  if (!alreadyTargeted) {
    for (const other of snapshot.units) {
      if (other.side !== unit.side) {
        attack.push(other.pos);
      }
    }
  }

  return { move, attack };
}

function boot(): void {
  const root = document.getElementById("app");
  if (root === null) {
    return;
  }

  root.style.position = "relative";
  root.style.width = "100vw";
  root.style.height = "100vh";
  root.style.margin = "0";
  root.style.overflow = "hidden";
  root.style.background = "#0f141c";

  const canvasHost = document.createElement("div");
  canvasHost.style.position = "absolute";
  canvasHost.style.inset = "0";
  root.appendChild(canvasHost);

  const hudHost = document.createElement("div");
  hudHost.style.position = "absolute";
  hudHost.style.inset = "0";
  hudHost.style.pointerEvents = "none";
  root.appendChild(hudHost);

  const params = new URLSearchParams(window.location.search);
  const rawMatchId = Number(params.get("matchId") ?? "1");
  const matchId = Number.isInteger(rawMatchId) && rawMatchId > 0 ? rawMatchId : 1;
  const authToken = params.get("token") ?? undefined;
  const wsProto = window.location.protocol === "https:" ? "wss:" : "ws:";
  const wsUrl = params.get("ws") ?? `${wsProto}//${window.location.host}/ws/matches/${matchId}`;

  const net = new EquanimityNetClient(authToken !== undefined ? { authToken } : {});
  const hexSurface = new PixiHexSurface({ container: canvasHost });
  const juice = new PixiJuiceDispatcher();
  const hud = new DomBattleHud(hudHost);

  let selectedUnitId: number | null = null;
  let lastSnapshot: BattleSnapshotView | null = null;
  let pendingAction: PlyAction | null = null;

  const refreshHighlights = (): void => {
    const hl = computeHighlights(net.getState().snapshot, selectedUnitId);
    hexSurface.setHighlightedHexes(hl.move, "move");
    hexSurface.setHighlightedHexes(hl.attack, "attack");
  };

  const refreshHud = (): void => {
    hud.update(net.getState(), selectedUnitId, pendingAction);
  };

  const submitPlyAction = (action: PlyAction): void => {
    const snap = net.getState().snapshot;
    const actorId = snap?.actionQueue[0] ?? selectedUnitId ?? 1;
    net.sendCommand({
      tag: "submitAction",
      matchId,
      actor: actorId,
      action,
    });
    pendingAction = null;
    refreshHud();
  };

  net.subscribe((state) => {
    if (state.snapshot !== null) {
      if (lastSnapshot !== null && state.snapshot.seq !== lastSnapshot.seq) {
        for (const nextU of state.snapshot.units) {
          const prevU = lastSnapshot.units.find((u) => u.id === nextU.id);
          if (prevU !== undefined) {
            if (prevU.pos.x !== nextU.pos.x || prevU.pos.y !== nextU.pos.y || prevU.pos.z !== nextU.pos.z) {
              juice.emit({ tag: "nescientMove", from: prevU.pos, to: nextU.pos });
            }
            if (nextU.hp < prevU.hp) {
              juice.emit({
                tag: "swordStrike",
                origin: nextU.pos,
                target: nextU.pos,
                damage: prevU.hp - nextU.hp,
              });
            }
          }
        }
      }
      hexSurface.renderSnapshot(state.snapshot);
      if (
        (lastSnapshot === null || state.snapshot.seq !== lastSnapshot.seq) &&
        state.snapshot.actionQueue.length > 0
      ) {
        selectedUnitId = state.snapshot.actionQueue[0] ?? null;
      }
      lastSnapshot = state.snapshot;
      refreshHighlights();
    }
    refreshHud();
  });

  hexSurface.onInteraction((ev) => {
    juice.unlockAudio();
    switch (ev.tag) {
      case "hoverHex":
        return;
      case "selectUnit":
        selectedUnitId = ev.unitId;
        refreshHighlights();
        refreshHud();
        return;
      case "previewAction":
        pendingAction = ev.action;
        refreshHud();
        return;
      case "confirmAction":
        submitPlyAction(ev.action);
        return;
    }
  });

  hud.onSubmitAction((action) => {
    juice.unlockAudio();
    submitPlyAction(action);
  });

  window.addEventListener("resize", () => {
    hexSurface.resize(window.innerWidth, window.innerHeight);
  });

  net.connect(wsUrl, matchId);
  refreshHud();
}

boot();
