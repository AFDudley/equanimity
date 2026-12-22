import type { NetStoreState } from "./contracts";
import type {
  ActionPreviewView,
  BattleSnapshotView,
  BattleUnitView,
  HexDto,
  PlyAction,
} from "./generated/equanimity_wire";
import { directionToHex, hexDistance, hexKey, sextantLineHexes, stoneWeight } from "./hex/geometry";
import { WebGLHexSurface } from "./hex/renderer";
import { WebGLJuiceDispatcher } from "./juice/effects";
import { EquanimityNetClient } from "./net/client";
import { DomBattleHud } from "./ui/hud";
import { findTileAtHex, getActiveUnitId } from "./ui/preview";

interface QueuedPresentation {
  readonly state: NetStoreState;
  readonly delayMs: number;
}

interface PendingLocalActionMeta {
  readonly actorId: number;
  readonly action: PlyAction;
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

function boot(): void {
  registerServiceWorker();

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
  let hoveredHex: HexDto | null = null;
  let hoveredQuickTargetId: number | null = null;
  let presentedState: NetStoreState = net.getState();
  let lastSnapshot: BattleSnapshotView | null = null;
  let pendingAction: PlyAction | null = null;
  let lastLocalSubmitted: PendingLocalActionMeta | null = null;

  // Authoritative Lean preview cache keyed by `${seq}|${actorId}|${actionKey}`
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
          const pv = previewCache.get(previewCacheKey(snap.seq, actor.id, buildTargetAction(actor, h)));
          if (pv !== undefined) {
            map.set(tgt.id, pv);
          }
        }
      }
    }
    hud.setQuickTargetPreviews(map);
  };

  // Paced presentation queue so rapid bot turns play sequentially (~440ms per beat!)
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

  const resolveActiveTargetPreview = (
    snap: BattleSnapshotView,
  ): { readonly aimHex: HexDto | null; readonly preview: ActionPreviewView | null } => {
    const activeId = getActiveUnitId(snap);
    const actor = activeId !== null ? snap.units.find((u) => u.id === activeId) : undefined;
    if (actor === undefined || actor.owner !== localPlayerId) {
      return { aimHex: null, preview: null };
    }

    // 1) Highest priority: hovering an attack option on the bottom action bar ALWAYS overrides board hover & locked preview!
    if (hoveredQuickTargetId !== null) {
      const tgt = snap.units.find((u) => u.id === hoveredQuickTargetId);
      if (tgt !== undefined && snap.legalTargets.some((h) => hexKey(h) === hexKey(tgt.pos))) {
        const action = buildTargetAction(actor, tgt.pos);
        return { aimHex: tgt.pos, preview: requestAuthoritativePreview(snap, actor, action) };
      }
    }

    // 2) Next priority: hovering a legal target hex directly on the 3D board!
    if (hoveredHex !== null) {
      const hk = hexKey(hoveredHex);
      if (snap.legalTargets.some((h) => hexKey(h) === hk)) {
        const action = buildTargetAction(actor, hoveredHex);
        return { aimHex: hoveredHex, preview: requestAuthoritativePreview(snap, actor, action) };
      }
    }

    // 3) Fallback: locked-in pending attack preview (1st click before confirm)
    if (pendingAction !== null && pendingAction.tag === "targetSingle") {
      return {
        aimHex: pendingAction.target,
        preview: requestAuthoritativePreview(snap, actor, pendingAction),
      };
    }
    if (pendingAction !== null && pendingAction.tag === "targetBow") {
      return {
        aimHex: pendingAction.targets[0] ?? null,
        preview: requestAuthoritativePreview(snap, actor, pendingAction),
      };
    }

    return { aimHex: null, preview: null };
  };

  const refreshHighlights = (): void => {
    const snap = presentedState.snapshot;
    if (snap === null || snap.outcome !== "inProgress" || presentationQueue.length > 0) {
      hexSurface.setHighlightedHexes([], "move");
      hexSurface.setHighlightedHexes([], "attack");
      hexSurface.setHighlightedHexes(snap !== null ? computeWeaponRangeHexes(snap) : [], "sextant");
      hexSurface.setImpactPreviewHexes([]);
      hexSurface.setAimTargetHex(null);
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
      hexSurface.setImpactPreviewHexes([]);
      hexSurface.setAimTargetHex(null);
      hud.setActionPreview(null);
      hud.setInspectedTile(hoveredHex !== null ? findTileAtHex(snap, hoveredHex) : null, null, false);
      return;
    }
    hexSurface.setHighlightedHexes(snap.legalMoves, "move");
    hexSurface.setHighlightedHexes(snap.legalTargets, "attack");

    prefetchLegalTargetPreviews(snap);
    const { aimHex, preview } = resolveActiveTargetPreview(snap);
    hexSurface.setAimTargetHex(aimHex);
    hexSurface.setImpactPreviewHexes(preview !== null ? preview.affectedHexes : []);
    hud.setActionPreview(preview);

    // Update authoritative tile defense telemetry for Move preview or hovered/tapped tile!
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
    tone: "damage" | "shield" | "ko" | "heal" | "pass",
    yOff = 2.5,
  ): void => {
    const p = hexSurface.projectHexToScreen(hex, yOff);
    if (p.visible) {
      hud.spawnWorldPopup(p.x, p.y, text, tone);
    }
  };

  const emitCombatDelta = (prev: BattleSnapshotView, next: BattleSnapshotView): void => {
    const prevActorId = getActiveUnitId(prev);
    const prevActor = prevActorId !== null ? prev.units.find((u) => u.id === prevActorId) : undefined;
    const nextActor = prevActorId !== null ? next.units.find((u) => u.id === prevActorId) : undefined;

    const tileByKey = new Map(next.tiles.map((t) => [hexKey(t.pos), t.comp]));
    let sawMove = false;
    let sawDamageOrHeal = false;
    let sawKo = false;

    // 1) Detect movement
    for (const nextU of next.units) {
      const prevU = prev.units.find((u) => u.id === nextU.id);
      if (prevU !== undefined && (prevU.pos.x !== nextU.pos.x || prevU.pos.y !== nextU.pos.y || prevU.pos.z !== nextU.pos.z)) {
        sawMove = true;
        juice.emit({ tag: "nescientMove", from: prevU.pos, to: nextU.pos });
        hud.pushCombatLog(
          `#${nextU.id} ${nextU.weapon.toUpperCase()} moved (${nextU.pos.x},${nextU.pos.y},${nextU.pos.z})`,
          "info",
        );
      }
    }

    // 2) Detect KO (unit removed)
    for (const prevU of prev.units) {
      if (!next.units.some((u) => u.id === prevU.id)) {
        sawKo = true;
        sawDamageOrHeal = true;
        if (prevActor !== undefined && prevActor.id !== prevU.id) {
          hexSurface.triggerUnitLunge(prevActor.id, prevU.pos);
          fireWeaponRibbon(prevActor, prevU.pos);
        }
        hexSurface.emitKoShatter(prevU.pos, prevU.primary);
        juice.emit({ tag: "stoneShatter", hex: prevU.pos, element: prevU.primary });
        spawnPopupAtHex(prevU.pos, `KO! #${prevU.id}`, "ko", 2.6);
        hud.pushCombatLog(`#${prevU.id} ${prevU.weapon.toUpperCase()} DEFEATED!`, "ko");
      }
    }

    // 3) Detect HP damage or heal
    for (const nextU of next.units) {
      const prevU = prev.units.find((u) => u.id === nextU.id);
      if (prevU === undefined) continue;
      const diff = prevU.hp - nextU.hp;
      if (diff > 0) {
        sawDamageOrHeal = true;
        if (prevActor !== undefined && prevActor.id !== nextU.id) {
          hexSurface.triggerUnitLunge(prevActor.id, nextU.pos);
          fireWeaponRibbon(prevActor, nextU.pos);
        }
        const tileComp = tileByKey.get(hexKey(nextU.pos));
        const tileW = tileComp !== undefined ? stoneWeight(tileComp) : 0;
        const heavyResist = diff < nextU.maxHp * 0.045 && tileW >= 240;

        if (heavyResist) {
          hexSurface.emitTileDefenseShield(nextU.pos, tileComp);
          hexSurface.triggerUnitHit(nextU.id, prevActor?.pos ?? null, [0.35, 0.92, 1.0]);
          spawnPopupAtHex(nextU.pos, `-${diff} · TILE DEF`, "shield", 2.65);
          hud.pushCombatLog(
            `#${prevActor?.id ?? "?"} → #${nextU.id} (-${diff} · strong tile def ${tileW})`,
            "shield",
          );
        } else {
          hexSurface.triggerUnitHit(nextU.id, prevActor?.pos ?? null, [1.0, 0.35, 0.30]);
          spawnPopupAtHex(nextU.pos, `-${diff}`, "damage", 2.6);
          hud.pushCombatLog(
            `#${prevActor?.id ?? "?"} ${prevActor?.weapon.toUpperCase() ?? ""} hits #${nextU.id} for -${diff}`,
            "hit",
          );
        }
        juice.emit({ tag: "swordStrike", origin: prevActor?.pos ?? nextU.pos, target: nextU.pos, damage: diff });
      } else if (diff < 0) {
        sawDamageOrHeal = true;
        const heal = -diff;
        spawnPopupAtHex(nextU.pos, `+${heal} HEAL`, "heal", 2.6);
        hud.pushCombatLog(`#${nextU.id} healed +${heal} HP`, "heal");
      }
    }

    // 4) Detect 0-DAMAGE BLOCKED ATTACK (strong tile defense + MDEF/PDEF absorbed 100%!)
    const wasTargetedStep =
      (next.phase.tag === "secondAction" && next.phase.firstKind === "targeted") ||
      (lastLocalSubmitted !== null &&
        lastLocalSubmitted.actorId === prevActorId &&
        (lastLocalSubmitted.action.tag === "targetSingle" || lastLocalSubmitted.action.tag === "targetBow"));

    if (wasTargetedStep && !sawDamageOrHeal && !sawKo && prevActor !== undefined) {
      let targetHex: HexDto | null = null;
      if (lastLocalSubmitted !== null && lastLocalSubmitted.actorId === prevActor.id) {
        if (lastLocalSubmitted.action.tag === "targetSingle") {
          targetHex = lastLocalSubmitted.action.target;
        } else if (lastLocalSubmitted.action.tag === "targetBow") {
          targetHex = lastLocalSubmitted.action.targets[0] ?? null;
        }
      }
      if (targetHex === null && prev.legalTargets.length > 0) {
        targetHex = prev.legalTargets[0] ?? null;
      }
      if (targetHex !== null) {
        const defender = next.units.find(
          (u) => u.pos.x === targetHex!.x && u.pos.y === targetHex!.y && u.pos.z === targetHex!.z,
        );
        const tileComp = tileByKey.get(hexKey(targetHex));
        const tileW = tileComp !== undefined ? stoneWeight(tileComp) : 0;
        hexSurface.triggerUnitLunge(prevActor.id, targetHex);
        fireWeaponRibbon(prevActor, targetHex);
        hexSurface.emitTileDefenseShield(targetHex, tileComp);
        if (defender !== undefined) {
          hexSurface.triggerUnitHit(defender.id, prevActor.pos, [0.30, 0.92, 1.0]);
        }
        juice.emit({ tag: "stoneShatter", hex: targetHex, element: defender?.primary ?? prevActor.primary });
        spawnPopupAtHex(targetHex, `0 · TILE SHIELD`, "shield", 2.75);
        hud.pushCombatLog(
          `#${prevActor.id} ${prevActor.weapon.toUpperCase()} → #${defender?.id ?? "?"} BLOCKED (0 dmg · tile def ${tileW})`,
          "shield",
        );
      }
    } else if (!sawMove && !sawDamageOrHeal && !sawKo && next.passStreak > prev.passStreak) {
      const u = nextActor ?? prevActor;
      if (u !== undefined) {
        spawnPopupAtHex(u.pos, "PASS", "pass", 2.35);
        hud.pushCombatLog(`#${u.id} ${u.weapon.toUpperCase()} passed`, "info");
      }
    }

    if (next.outcome !== "inProgress" && prev.outcome === "inProgress") {
      hud.pushCombatLog(`BATTLE ENDED: ${next.outcome.toUpperCase()}`, "ko");
    }

    if (lastLocalSubmitted !== null && lastLocalSubmitted.actorId === prevActorId) {
      lastLocalSubmitted = null;
    }
  };

  const fireWeaponRibbon = (
    actor: BattleSnapshotView["units"][number],
    targetHex: HexDto,
  ): void => {
    if (actor.weapon === "bow") {
      hexSurface.emitVfx({ tag: "bowVolley", origin: actor.pos, dir: actor.facing, targets: [targetHex] });
    } else if (actor.weapon === "wand") {
      const line = sextantLineHexes(actor.pos, targetHex);
      hexSurface.emitVfx({ tag: "wandSurge", origin: actor.pos, line: line.length > 0 ? line : [targetHex], element: actor.primary, isHeal: false });
    } else if (actor.weapon === "glove") {
      hexSurface.emitVfx({ tag: "gloveEmber", origin: actor.pos, target: targetHex, element: actor.primary });
    } else {
      hexSurface.emitVfx({ tag: "swordStrike", origin: actor.pos, target: targetHex, damage: 1 });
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
    net.sendCommand({
      tag: "submitAction",
      matchId,
      actor: actorId,
      action,
    });
    pendingAction = null;
    hoveredHex = null;
    hoveredQuickTargetId = null;
    hexSurface.setAimTargetHex(null);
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
    // Immediate presentation for non-snapshot status changes or initial load
    if (state.snapshot === null || lastSnapshot === null) {
      applyPresentedState(state);
      return;
    }
    // Check if this snapshot is a new seq relative to the latest queued/presented snapshot
    const tailSnap = presentationQueue.length > 0
      ? presentationQueue[presentationQueue.length - 1]!.state.snapshot
      : lastSnapshot;
    if (tailSnap !== null && state.snapshot.seq === tailSnap.seq) {
      // Refusal or metadata update — apply immediately if queue empty
      if (presentationQueue.length === 0) {
        applyPresentedState(state);
      }
      return;
    }
    // Pace bot turns and rapid sequential steps (~460ms per beat) so every move & strike is readable!
    const tailActorId = tailSnap !== null ? getActiveUnitId(tailSnap) : null;
    const tailActor = tailActorId !== null && tailSnap !== null
      ? tailSnap.units.find((u) => u.id === tailActorId)
      : undefined;
    const isBotStep = tailActor !== undefined && tailActor.owner !== localPlayerId;
    const delayMs = isBotStep || presentationQueue.length > 0 ? 480 : 0;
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
    const url = new URL(window.location.href);
    url.searchParams.set("matchId", String(nextId));
    window.location.href = url.toString();
  });

  hud.onHoverQuickTarget((targetUnitId) => {
    hoveredQuickTargetId = targetUnitId;
    if (targetUnitId !== null) {
      hoveredHex = null;
    }
    refreshHighlights();
    refreshHud();
  });

  hud.onQuickTarget((targetUnitId) => {
    juice.unlockAudio();
    const snap = presentedState.snapshot;
    if (snap === null) return;
    const activeId = getActiveUnitId(snap);
    const actor = activeId !== null ? snap.units.find((u) => u.id === activeId) : undefined;
    const tgt = snap.units.find((u) => u.id === targetUnitId);
    if (actor === undefined || tgt === undefined) return;
    let action: PlyAction = { tag: "targetSingle", target: tgt.pos };
    if (actor.weapon === "bow") {
      const dir = directionToHex(actor.pos, tgt.pos) ?? "north";
      action = { tag: "targetBow", dir, targets: [tgt.pos] };
    }
    // If already previewing this exact target, 2nd click fires immediately; 1st click previews with green 3D arc!
    const samePreview =
      pendingAction !== null &&
      ((pendingAction.tag === "targetSingle" &&
        pendingAction.target.x === tgt.pos.x &&
        pendingAction.target.y === tgt.pos.y &&
        pendingAction.target.z === tgt.pos.z) ||
        (pendingAction.tag === "targetBow" &&
          pendingAction.targets[0]?.x === tgt.pos.x &&
          pendingAction.targets[0]?.y === tgt.pos.y &&
          pendingAction.targets[0]?.z === tgt.pos.z));
    if (samePreview) {
      submitPlyAction(action);
    } else {
      hoveredQuickTargetId = null;
      pendingAction = action;
      hexSurface.previewActionOnHex(tgt.pos, action);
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
    hexSurface.resize(window.innerWidth, window.innerHeight);
  });

  net.connect(wsUrl, matchId);
  refreshHud();
}

boot();
