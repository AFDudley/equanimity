import type { NetStoreState } from "../contracts";
import {
  SCHEMA_HASH,
  type ServerEnvelope,
  verifySchemaHash,
} from "../generated/equanimity_wire";

export const INITIAL_NET_STORE_STATE: NetStoreState = {
  status: { tag: "disconnected" },
  snapshot: null,
  lastRefusal: null,
};

function assertNever(value: never): never {
  throw new Error(`Unhandled ServerEnvelope variant: ${JSON.stringify(value)}`);
}

function getLastSeq(state: NetStoreState): number {
  if (state.snapshot !== null) {
    return state.snapshot.seq;
  }
  if (state.status.tag === "connected") {
    return state.status.lastSeq;
  }
  return 0;
}

export function applyServerEnvelope(
  state: NetStoreState,
  env: ServerEnvelope,
): NetStoreState {
  switch (env.tag) {
    case "handshakeOk": {
      if (state.status.tag === "schemaMismatch") {
        return state;
      }
      if (!verifySchemaHash(env.schemaHash)) {
        return {
          ...state,
          status: {
            tag: "schemaMismatch",
            expected: SCHEMA_HASH,
            actual: env.schemaHash,
          },
        };
      }
      const lastSeq = getLastSeq(state);
      if (state.status.tag === "connected" && state.status.lastSeq === lastSeq) {
        return state;
      }
      return {
        ...state,
        status: { tag: "connected", lastSeq },
      };
    }

    case "snapshot": {
      if (state.status.tag === "schemaMismatch") {
        return state;
      }
      if (!verifySchemaHash(env.view.schemaHash)) {
        return {
          ...state,
          status: {
            tag: "schemaMismatch",
            expected: SCHEMA_HASH,
            actual: env.view.schemaHash,
          },
        };
      }
      if (state.snapshot !== null && env.view.seq <= state.snapshot.seq) {
        return state;
      }
      return {
        status: { tag: "connected", lastSeq: env.view.seq },
        snapshot: env.view,
        lastRefusal: null,
      };
    }

    case "actionPreview": {
      return state;
    }

    case "botSuggestion": {
      return state;
    }

    case "refusal": {
      if (env.err.tag === "schemaMismatch") {
        return {
          ...state,
          status: {
            tag: "schemaMismatch",
            expected: env.err.expected,
            actual: env.err.actual,
          },
          lastRefusal: env.err,
        };
      }
      return {
        ...state,
        lastRefusal: env.err,
      };
    }

    default:
      return assertNever(env);
  }
}

export type NetStoreListener = (state: NetStoreState) => void;

export class NetStore {
  private state: NetStoreState;
  private readonly listeners = new Set<NetStoreListener>();

  constructor(initialState: NetStoreState = INITIAL_NET_STORE_STATE) {
    this.state = initialState;
  }

  getState(): NetStoreState {
    return this.state;
  }

  setState(next: NetStoreState): void {
    if (Object.is(next, this.state)) {
      return;
    }
    this.state = next;
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }

  subscribe(listener: NetStoreListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}
