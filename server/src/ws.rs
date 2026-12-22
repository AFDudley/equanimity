use crate::auth::AuthContext;
use crate::generated::equanimity_wire::{
    verify_schema_hash, BattleCommand, ServerEnvelope, WireRefusal,
};
use crate::http::{validate_command_scope, AppState};
use crate::traits::BattleActorHandle;
use axum::extract::ws::{close_code, CloseFrame, Message, WebSocket};
use tokio::sync::broadcast;

/// Handles a single authenticated WebSocket connection scoped to `match_id`.
///
/// Protocol lifecycle:
/// 1. Fail-closed schema handshake: the first non-control message MUST be
///    `BattleCommand::Handshake { schema_hash }`. Any mismatch, invalid payload,
///    or out-of-order command returns `ServerEnvelope::Refusal` and closes the socket.
/// 2. Active duplex loop: accepts rate-limited `SubmitAction`, `SyncSince`, and
///    `TickTimeout` commands while pushing matching `match_id` snapshot broadcasts.
///    On broadcast lag, automatically resyncs the latest snapshot from the actor.
pub async fn handle_ws<A: BattleActorHandle>(
    mut socket: WebSocket,
    match_id: u64,
    auth_ctx: AuthContext,
    state: AppState<A>,
) {
    let mut rx = match perform_handshake(&mut socket, match_id, auth_ctx, &state).await {
        Some(rx) => rx,
        None => return,
    };

    loop {
        tokio::select! {
            incoming = socket.recv() => {
                match incoming {
                    Some(Ok(Message::Text(text))) => {
                        let cmd: BattleCommand = match serde_json::from_str(text.as_str()) {
                            Ok(cmd) => cmd,
                            Err(err) => {
                                let refusal = invalid_command_envelope(format!("invalid command JSON: {err}"));
                                if !send_envelope(&mut socket, &refusal).await {
                                    break;
                                }
                                continue;
                            }
                        };

                        // Read-only previews skip command rate-limiting so hovering across targets stays instant.
                        let is_preview = matches!(cmd, BattleCommand::PreviewAction { .. });
                        if !is_preview && state.rate_limiter.check(auth_ctx.player_id).is_err() {
                            let refusal = invalid_command_envelope("rate limit exceeded");
                            if !send_envelope(&mut socket, &refusal).await {
                                break;
                            }
                            continue;
                        }

                        match cmd {
                            BattleCommand::Handshake { .. } => {
                                let refusal = invalid_command_envelope("handshake already completed");
                                if !send_envelope(&mut socket, &refusal).await {
                                    break;
                                }
                            }
                            BattleCommand::SubmitAction { .. }
                            | BattleCommand::PreviewAction { .. }
                            | BattleCommand::SuggestBotAction { .. }
                            | BattleCommand::SyncSince { .. }
                            | BattleCommand::TickTimeout { .. } => {
                                if let Err(reason) =
                                    validate_command_scope(&state.actor, &cmd, match_id, auth_ctx)
                                        .await
                                {
                                    let refusal = invalid_command_envelope(reason);
                                    if !send_envelope(&mut socket, &refusal).await {
                                        break;
                                    }
                                    continue;
                                }

                                let response = state.actor.submit_command(cmd).await;
                                if !send_envelope(&mut socket, &response).await {
                                    break;
                                }
                            }
                        }
                    }
                    Some(Ok(Message::Binary(_))) => {
                        let refusal = invalid_command_envelope("JSON text frames required");
                        if !send_envelope(&mut socket, &refusal).await {
                            break;
                        }
                    }
                    Some(Ok(Message::Ping(payload))) => {
                        if socket.send(Message::Pong(payload)).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(Message::Pong(_))) => {}
                    Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                }
            }
            broadcast_msg = rx.recv() => {
                match broadcast_msg {
                    Ok(ref env @ ServerEnvelope::Snapshot { ref view }) => {
                        if view.match_id == match_id && !send_envelope(&mut socket, env).await {
                            break;
                        }
                    }
                    Ok(_) => {}
                    Err(broadcast::error::RecvError::Lagged(skipped)) => {
                        tracing::warn!(
                            match_id,
                            player_id = auth_ctx.player_id,
                            skipped,
                            "websocket broadcast lagged; resyncing latest snapshot"
                        );
                        // Drain stale queued items before fetching the latest snapshot so the
                        // client does not receive out-of-order older broadcasts after resync.
                        loop {
                            match rx.try_recv() {
                                Ok(_) | Err(broadcast::error::TryRecvError::Lagged(_)) => continue,
                                Err(broadcast::error::TryRecvError::Empty) => break,
                                Err(broadcast::error::TryRecvError::Closed) => return,
                            }
                        }
                        if let Some(view) = state.actor.latest_snapshot(match_id).await {
                            let resync = ServerEnvelope::Snapshot { view };
                            if !send_envelope(&mut socket, &resync).await {
                                break;
                            }
                        }
                    }
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
        }
    }
}

async fn perform_handshake<A: BattleActorHandle>(
    socket: &mut WebSocket,
    match_id: u64,
    auth_ctx: AuthContext,
    state: &AppState<A>,
) -> Option<broadcast::Receiver<ServerEnvelope>> {
    loop {
        let msg = match socket.recv().await {
            Some(Ok(msg)) => msg,
            Some(Err(_)) | None => return None,
        };

        match msg {
            Message::Ping(payload) => {
                if socket.send(Message::Pong(payload)).await.is_err() {
                    return None;
                }
            }
            Message::Pong(_) => continue,
            Message::Close(_) => return None,
            Message::Binary(_) => {
                let refusal = invalid_command_envelope("handshake required before commands");
                let _ = send_envelope(socket, &refusal).await;
                close_policy_violation(socket, "handshake required").await;
                return None;
            }
            Message::Text(text) => {
                let cmd: BattleCommand = match serde_json::from_str(text.as_str()) {
                    Ok(cmd) => cmd,
                    Err(err) => {
                        let refusal =
                            invalid_command_envelope(format!("invalid handshake JSON: {err}"));
                        let _ = send_envelope(socket, &refusal).await;
                        close_policy_violation(socket, "invalid handshake").await;
                        return None;
                    }
                };

                match cmd {
                    BattleCommand::Handshake { schema_hash } => {
                        let response = state
                            .actor
                            .submit_command(BattleCommand::Handshake { schema_hash })
                            .await;

                        let ok = matches!(
                            &response,
                            ServerEnvelope::HandshakeOk { schema_hash: ok_hash }
                                if verify_schema_hash(ok_hash)
                        );

                        if ok {
                            // Subscribe before sending HandshakeOk so no snapshot emitted right
                            // after the client receives HandshakeOk can be missed.
                            let rx = state.actor.subscribe();
                            if !send_envelope(socket, &response).await {
                                return None;
                            }
                            return Some(rx);
                        }

                        tracing::warn!(
                            match_id,
                            player_id = auth_ctx.player_id,
                            "websocket schema handshake rejected"
                        );
                        let _ = send_envelope(socket, &response).await;
                        close_policy_violation(socket, "schema handshake failed").await;
                        return None;
                    }
                    _ => {
                        let refusal =
                            invalid_command_envelope("first message must be handshake");
                        let _ = send_envelope(socket, &refusal).await;
                        close_policy_violation(socket, "handshake required").await;
                        return None;
                    }
                }
            }
        }
    }
}

fn invalid_command_envelope(reason: impl Into<String>) -> ServerEnvelope {
    ServerEnvelope::Refusal {
        err: WireRefusal::InvalidCommand {
            reason: reason.into(),
        },
    }
}

async fn send_envelope(socket: &mut WebSocket, env: &ServerEnvelope) -> bool {
    let payload = match serde_json::to_string(env) {
        Ok(json) => json,
        Err(err) => {
            tracing::error!("failed to serialize ServerEnvelope: {err}");
            return false;
        }
    };
    socket.send(Message::Text(payload.into())).await.is_ok()
}

async fn close_policy_violation(socket: &mut WebSocket, reason: &'static str) {
    let _ = socket
        .send(Message::Close(Some(CloseFrame {
            code: close_code::POLICY,
            reason: reason.into(),
        })))
        .await;
}
