import type {
  BattleCommand,
  BattleSnapshotView,
  Direction,
  Element,
  HexDto,
  PlyAction,
  ServerEnvelope,
  WireRefusal
} from "./generated/equanimity_wire";

export type ConnectionStatus =
  | { readonly tag: "disconnected" }
  | { readonly tag: "connecting" }
  | { readonly tag: "handshaking" }
  | { readonly tag: "connected"; readonly lastSeq: number }
  | { readonly tag: "schemaMismatch"; readonly expected: string; readonly actual: string };

export interface NetStoreState {
  readonly status: ConnectionStatus;
  readonly snapshot: BattleSnapshotView | null;
  readonly lastRefusal: WireRefusal | null;
}

export interface BattleNetClient {
  connect(url: string, matchId: number): void;
  disconnect(): void;
  sendCommand(cmd: BattleCommand): void;
  getState(): NetStoreState;
  subscribe(listener: (state: NetStoreState) => void): () => void;
}

export type HexInteractionEvent =
  | { readonly tag: "hoverHex"; readonly hex: HexDto | null }
  | { readonly tag: "previewAction"; readonly action: PlyAction }
  | { readonly tag: "confirmAction"; readonly action: PlyAction }
  | { readonly tag: "selectUnit"; readonly unitId: number | null };

export type JuiceEvent =
  | { readonly tag: "wandSurge"; readonly origin: HexDto; readonly line: readonly HexDto[]; readonly element: Element; readonly isHeal: boolean }
  | { readonly tag: "bowVolley"; readonly origin: HexDto; readonly dir: Direction; readonly targets: readonly HexDto[] }
  | { readonly tag: "gloveEmber"; readonly origin: HexDto; readonly target: HexDto; readonly element: Element }
  | { readonly tag: "swordStrike"; readonly origin: HexDto; readonly target: HexDto; readonly damage: number }
  | { readonly tag: "nescientMove"; readonly from: HexDto; readonly to: HexDto }
  | { readonly tag: "stoneShatter"; readonly hex: HexDto; readonly element: Element };

export interface JuiceDispatcher {
  emit(event: JuiceEvent): void;
  update(deltaMs: number): void;
  setMuted(muted: boolean): void;
}

export interface BattleHexSurface {
  renderSnapshot(snapshot: BattleSnapshotView): void;
  setHighlightedHexes(hexes: readonly HexDto[], kind: "move" | "attack" | "sextant"): void;
  onInteraction(listener: (ev: HexInteractionEvent) => void): () => void;
  resize(width: number, height: number): void;
  destroy(): void;
}

export interface BattleHudSurface {
  update(state: NetStoreState, selectedUnitId: number | null, pendingAction: PlyAction | null): void;
  onSubmitAction(listener: (action: PlyAction) => void): () => void;
  destroy(): void;
}

export type { ServerEnvelope };
