import type { BattleSnapshotView, HexDto, PlyAction } from "./generated/equanimity_wire";
import { hexDistance } from "./hex/geometry";
import { WebGLHexSurface } from "./hex/renderer";
import { WebGLJuiceDispatcher } from "./juice/effects";
import { EquanimityNetClient } from "./net/client";
import { DomBattleHud } from "./ui/hud";
import { getActiveUnitId } from "./ui/preview";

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
  root.style.background = "#050507";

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
  const authToken = params.get("token") ?? "dev-p1";
  const localPlayerId = authToken === "p2" || authToken === "dev-p2" ? 2 : 1;
  const wsProto = window.location.protocol === "https:" ? "wss:" : "ws:";
  const wsUrl = params.get("ws") ?? `${wsProto}//${window.location.host}/ws/matches/${matchId}`;

  const net = new EquanimityNetClient({ authToken });
  const hexSurface = new WebGLHexSurface({ container: canvasHost, localPlayerId });
  const juice = new WebGLJuiceDispatcher({
    onVisualVfx: (ev) => hexSurface.emitVfx(ev),
  });
  const hud = new DomBattleHud(hudHost);
  hud.setLocalPlayerId(localPlayerId);
  hud.attachViewControls({
    onCamera: (preset) => hexSurface.setCameraPreset(preset),
    onRetro: (mode) => hexSurface.setRetroMode(mode),
  });

  let selectedUnitId: number | null = null;
  let lastSnapshot: BattleSnapshotView | null = null;
  let pendingAction: PlyAction | null = null;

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

  const refreshHighlights = (): void => {
    const snap = net.getState().snapshot;
    if (snap === null || snap.outcome !== "inProgress") {
      hexSurface.setHighlightedHexes([], "move");
      hexSurface.setHighlightedHexes([], "attack");
      hexSurface.setHighlightedHexes([], "sextant");
      hud.setLocalTurn(false);
      return;
    }
    // Always display weapon target range for the selected unit (or projected from a previewed move!)
    hexSurface.setHighlightedHexes(computeWeaponRangeHexes(snap), "sextant");

    const activeId = getActiveUnitId(snap);
    const activeUnit = activeId === null ? undefined : snap.units.find((u) => u.id === activeId);
    const isLocalTurn = activeUnit !== undefined && activeUnit.owner === localPlayerId;
    hud.setLocalTurn(isLocalTurn);
    if (!isLocalTurn) {
      hexSurface.setHighlightedHexes([], "move");
      hexSurface.setHighlightedHexes([], "attack");
      return;
    }
    // Authoritative legal moves and weapon targets computed directly by the Lean kernel.
    hexSurface.setHighlightedHexes(snap.legalMoves, "move");
    hexSurface.setHighlightedHexes(snap.legalTargets, "attack");
  };

  const refreshHud = (): void => {
    hud.update(net.getState(), selectedUnitId, pendingAction);
  };

  const submitPlyAction = (action: PlyAction): void => {
    const snap = net.getState().snapshot;
    const actorId = getActiveUnitId(snap) ?? selectedUnitId ?? 1;
    const actor = snap?.units.find((u) => u.id === actorId);
    if (actor !== undefined) {
      if (action.tag === "targetBow") {
        juice.emit({ tag: "bowVolley", origin: actor.pos, dir: action.dir, targets: action.targets });
      } else if (action.tag === "targetSingle") {
        if (actor.weapon === "wand") {
          juice.emit({ tag: "wandSurge", origin: actor.pos, line: [action.target], element: actor.primary, isHeal: false });
        } else if (actor.weapon === "glove") {
          juice.emit({ tag: "gloveEmber", origin: actor.pos, target: action.target, element: actor.primary });
        } else {
          juice.emit({ tag: "swordStrike", origin: actor.pos, target: action.target, damage: 25 });
        }
      }
    }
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
        selectedUnitId = getActiveUnitId(state.snapshot);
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
    const url = new URL(window.location.href);
    url.searchParams.set("matchId", String(nextId));
    window.location.href = url.toString();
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
    hexSurface.resize(window.innerWidth, window.innerHeight);
  });

  net.connect(wsUrl, matchId);
  refreshHud();
}

boot();
