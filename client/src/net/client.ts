import type { BattleNetClient, NetStoreState } from "../contracts";
import {
  type ActionPreviewView,
  type BattleCommand,
  decodeServerEnvelope,
  SCHEMA_HASH,
} from "../generated/equanimity_wire";
import {
  applyServerEnvelope,
  INITIAL_NET_STORE_STATE,
  NetStore,
} from "./store";

const DEFAULT_INITIAL_BACKOFF_MS = 500;
const DEFAULT_MAX_BACKOFF_MS = 10_000;

export interface EquanimityNetClientOptions {
  readonly authToken?: string;
  readonly webSocketConstructor?: typeof WebSocket;
  readonly initialBackoffMs?: number;
  readonly maxBackoffMs?: number;
  readonly onDecodeError?: (error: string) => void;
}

function buildSocketUrl(url: string, authToken: string | undefined): string {
  if (authToken === undefined || authToken.length === 0) {
    return url;
  }
  const parsed = new URL(url);
  parsed.searchParams.set("token", authToken);
  return parsed.toString();
}

export class EquanimityNetClient implements BattleNetClient {
  private readonly store = new NetStore(INITIAL_NET_STORE_STATE);
  private authToken: string | undefined;
  private readonly WebSocketImpl: typeof WebSocket;
  private readonly initialBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly onDecodeError: ((error: string) => void) | undefined;

  private socket: WebSocket | null = null;
  private url: string | null = null;
  private matchId: number | null = null;
  private explicitDisconnect = false;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly pendingCommands: BattleCommand[] = [];
  private readonly actionPreviewListeners = new Set<(preview: ActionPreviewView) => void>();

  constructor(options: EquanimityNetClientOptions = {}) {
    this.authToken = options.authToken;
    this.WebSocketImpl = options.webSocketConstructor ?? globalThis.WebSocket;
    this.initialBackoffMs = options.initialBackoffMs ?? DEFAULT_INITIAL_BACKOFF_MS;
    this.maxBackoffMs = options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS;
    this.onDecodeError = options.onDecodeError;
  }

  setAuthToken(token: string | undefined): void {
    this.authToken = token;
  }

  connect(url: string, matchId: number): void {
    this.clearReconnectTimer();
    const prevSocket = this.socket;
    this.socket = null;
    if (prevSocket !== null) {
      prevSocket.close();
    }

    const switchingMatch = this.matchId !== null && this.matchId !== matchId;
    this.url = url;
    this.matchId = matchId;
    this.explicitDisconnect = false;
    this.reconnectAttempt = 0;

    if (switchingMatch) {
      this.pendingCommands.length = 0;
      this.store.setState({
        status: { tag: "connecting" },
        snapshot: null,
        lastRefusal: null,
      });
    } else {
      const prev = this.store.getState();
      this.store.setState({
        ...prev,
        status: { tag: "connecting" },
      });
    }

    this.openSocket();
  }

  disconnect(): void {
    this.explicitDisconnect = true;
    this.clearReconnectTimer();
    this.pendingCommands.length = 0;
    this.reconnectAttempt = 0;

    const prevSocket = this.socket;
    this.socket = null;
    if (prevSocket !== null) {
      prevSocket.close();
    }

    const prev = this.store.getState();
    if (prev.status.tag !== "schemaMismatch") {
      this.store.setState({
        ...prev,
        status: { tag: "disconnected" },
      });
    }
  }

  sendCommand(cmd: BattleCommand): void {
    const state = this.store.getState();
    if (state.status.tag === "schemaMismatch" || this.explicitDisconnect) {
      return;
    }

    if (
      state.status.tag === "connected" &&
      this.socket !== null &&
      this.socket.readyState === this.WebSocketImpl.OPEN
    ) {
      this.sendRaw(cmd);
      return;
    }

    this.pendingCommands.push(cmd);
  }

  getState(): NetStoreState {
    return this.store.getState();
  }

  subscribe(listener: (state: NetStoreState) => void): () => void {
    return this.store.subscribe(listener);
  }

  onActionPreview(listener: (preview: ActionPreviewView) => void): () => void {
    this.actionPreviewListeners.add(listener);
    return () => {
      this.actionPreviewListeners.delete(listener);
    };
  }

  private openSocket(): void {
    if (this.url === null || this.explicitDisconnect) {
      return;
    }

    const socketUrl = buildSocketUrl(this.url, this.authToken);
    const socket = new this.WebSocketImpl(socketUrl);
    this.socket = socket;

    socket.addEventListener("open", () => {
      if (this.socket !== socket) {
        return;
      }
      const prev = this.store.getState();
      if (prev.status.tag === "schemaMismatch") {
        socket.close();
        return;
      }
      this.store.setState({
        ...prev,
        status: { tag: "handshaking" },
      });
      this.sendRaw({ tag: "handshake", schemaHash: SCHEMA_HASH });
    });

    socket.addEventListener("message", (event: MessageEvent<unknown>) => {
      if (this.socket !== socket) {
        return;
      }
      this.handleMessage(socket, event.data);
    });

    socket.addEventListener("close", () => {
      if (this.socket !== socket) {
        return;
      }
      this.socket = null;
      const state = this.store.getState();
      if (this.explicitDisconnect || state.status.tag === "schemaMismatch") {
        if (state.status.tag !== "schemaMismatch") {
          this.store.setState({
            ...state,
            status: { tag: "disconnected" },
          });
        }
        return;
      }
      this.scheduleReconnect();
    });

    socket.addEventListener("error", () => {
      if (this.socket !== socket) {
        return;
      }
      // Browser/standard WebSocket always emits "close" after a fatal error.
    });
  }

  private handleMessage(socket: WebSocket, rawData: unknown): void {
    if (typeof rawData !== "string") {
      this.onDecodeError?.("Expected text WebSocket frame");
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawData);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Invalid JSON frame";
      this.onDecodeError?.(message);
      return;
    }

    const decoded = decodeServerEnvelope(parsed);
    if (!decoded.ok) {
      this.onDecodeError?.(decoded.error);
      return;
    }

    if (decoded.value.tag === "actionPreview") {
      for (const listener of this.actionPreviewListeners) {
        listener(decoded.value.view);
      }
      return;
    }

    if (decoded.value.tag === "botSuggestion") {
      return;
    }

    const prev = this.store.getState();
    const next = applyServerEnvelope(prev, decoded.value);
    this.store.setState(next);

    if (next.status.tag === "schemaMismatch") {
      if (this.socket === socket) {
        this.clearReconnectTimer();
        this.pendingCommands.length = 0;
        this.socket = null;
        socket.close();
      }
      return;
    }

    if (
      this.socket === socket &&
      decoded.value.tag === "handshakeOk" &&
      next.status.tag === "connected" &&
      this.matchId !== null
    ) {
      this.reconnectAttempt = 0;
      this.sendRaw({
        tag: "syncSince",
        matchId: this.matchId,
        sinceSeq: next.status.lastSeq,
      });
      this.flushPendingCommands();
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer !== null || this.url === null || this.matchId === null) {
      return;
    }
    const delayMs = Math.min(
      this.initialBackoffMs * 2 ** this.reconnectAttempt,
      this.maxBackoffMs,
    );
    this.reconnectAttempt += 1;

    const prev = this.store.getState();
    this.store.setState({
      ...prev,
      status: { tag: "connecting" },
    });

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (
        this.explicitDisconnect ||
        this.url === null ||
        this.matchId === null ||
        this.store.getState().status.tag === "schemaMismatch"
      ) {
        return;
      }
      this.openSocket();
    }, delayMs);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private sendRaw(cmd: BattleCommand): void {
    if (this.socket !== null && this.socket.readyState === this.WebSocketImpl.OPEN) {
      this.socket.send(JSON.stringify(cmd));
    }
  }

  private flushPendingCommands(): void {
    const queued = this.pendingCommands.splice(0);
    for (const cmd of queued) {
      this.sendRaw(cmd);
    }
  }
}
