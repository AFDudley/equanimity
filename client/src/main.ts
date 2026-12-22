import type { NetStoreState } from "./contracts";
import type {
  ActionPreviewView,
  BattleSnapshotView,
  BattleUnitView,
  DotTicketView,
  HexDto,
  PlyAction,
} from "./generated/equanimity_wire";
import { directionToHex, hexDistance, hexKey, sextantLineHexes, stoneWeight } from "./hex/geometry";
import { WebGLHexSurface } from "./hex/renderer";
import { WebGLJuiceDispatcher } from "./juice/effects";
import { EquanimityNetClient } from "./net/client";
import { DomBattleHud } from "./ui/hud";
import { findTileAtHex, getActiveUnitId, resolveBowTargetClick } from "./ui/preview";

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
    onCameraLock: (locked) => hexSurface.setCameraLocked(locked),
    onRetro: (mode) => hexSurface.setRetroMode(mode),
  });

  let selectedUnitId: number | null = null;
  let hoveredHex: HexDto | null = null;
  let hoveredQuickTargetId: number | null = null;
  let presentedState: NetStoreState = net.getState();
  let lastSnapshot: BattleSnapshotView | null = null;
  let pendingAction: PlyAction | null = null;
  let lastLocalSubmitted: PendingLocalActionMeta | null = null;
  let firstBotBeatAfterStrike = false;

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

    // 1) Highest priority: hovering an attack/heal option on the bottom action bar overrides board hover & locked preview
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

    // 2) Next priority: hovering a legal target hex directly on the 3D board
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

    // 3) Fallback: locked-in pending attack preview (including multi-target Bow volleys!)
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
      // Match unchanged ticket first, then ticked ticket (prev.remaining - 1)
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

    // 0) Detect Wild Nescient mounting (Scient transitions to "mounted" while Wild Nescient merges in)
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

    // 1) Detect movement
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

    // 2) Collect KOs, damage, heals, and newly applied Glove DoTs/HoTs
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

    // 3) Fire cohesive weapon VFX + attacker lunge ONCE per attack (local AND bot!)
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

    // 4) Per-unit KO effects & strong camera micro-shake
    for (const prevU of koUnits) {
      hexSurface.emitKoShatter(prevU.pos, prevU.primary);
      hexSurface.triggerCameraShake(0.72, 340);
      juice.emit({ tag: "stoneShatter", hex: prevU.pos, element: prevU.primary });
      spawnPopupAtHex(prevU.pos, `KO! #${prevU.id}`, "ko", 2.6);
      hud.pushCombatLog(`#${prevU.id} ${prevU.weapon.toUpperCase()} DEFEATED!`, "ko");
    }

    // 5) Per-unit HP damage & heal feedback + punchy camera micro-shake on real hits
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

    // 6) Newly applied Glove DoT / HoT tickets (never misclassified as 0 · TILE SHIELD!)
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

    // 7) 0-DAMAGE BLOCKED ATTACK: crystalline 3D hex prism aegis rises cleanly (NO camera shake!)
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
    // Pace bot turns: 760ms for the first bot beat after a player strike so player VFX/lunge/popups
    // finish visibly before the bot moves, then 560ms for subsequent bot beats.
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
    // If already previewing this exact target, 2nd click fires immediately; 1st click previews with green 3D arc!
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
    hexSurface.resize(window.innerWidth, window.innerHeight);
  });

  net.connect(wsUrl, matchId);
  refreshHud();
}

boot();
