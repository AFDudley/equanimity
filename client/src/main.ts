import type { PlyAction } from "./generated/equanimity_wire";
import { PixiHexSurface } from "./hex/renderer";
import { PixiJuiceDispatcher } from "./juice/effects";
import { EquanimityNetClient } from "./net/client";
import { DomBattleHud } from "./ui/hud";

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
  let lastSnapshotSeq: number | null = null;
  let pendingAction: PlyAction | null = null;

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
      hexSurface.renderSnapshot(state.snapshot);
      if (
        state.snapshot.seq !== lastSnapshotSeq &&
        state.snapshot.actionQueue.length > 0
      ) {
        lastSnapshotSeq = state.snapshot.seq;
        selectedUnitId = state.snapshot.actionQueue[0] ?? null;
      }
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
