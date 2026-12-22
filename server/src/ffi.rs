use crate::generated::equanimity_wire::{
    equanimity_free_buf, equanimity_replay_battle, equanimity_schema_hash, equanimity_step_battle,
    verify_schema_hash, WireRefusal, SCHEMA_HASH,
};
use crate::traits::LeanKernelBridge;

#[link(name = "equanimity")]
extern "C" {
    fn equanimity_step_world(
        in_ptr: *const u8,
        in_len: usize,
        out_ptr: *mut *mut u8,
        out_len: *mut usize,
    ) -> i32;
}

type RawFfiFn = unsafe extern "C" fn(
    in_ptr: *const u8,
    in_len: usize,
    out_ptr: *mut *mut u8,
    out_len: *mut usize,
) -> i32;

/// RAII guard guaranteeing that any non-null buffer returned by `libequanimity.so`
/// is released via `equanimity_free_buf` exactly once on scope exit.
struct OwnedFfiBuf {
    ptr: *mut u8,
    len: usize,
}

impl OwnedFfiBuf {
    fn as_slice(&self) -> Result<&[u8], WireRefusal> {
        if self.ptr.is_null() {
            return Err(WireRefusal::InvalidCommand {
                reason: "FFI returned null output buffer".to_string(),
            });
        }
        if isize::try_from(self.len).is_err() {
            return Err(WireRefusal::InvalidCommand {
                reason: format!("FFI returned oversized output length {}", self.len),
            });
        }
        // SAFETY: `self.ptr` is non-null, `self.len <= isize::MAX`, and the buffer
        // remains exclusively owned by `self` until `Drop` calls `equanimity_free_buf`.
        Ok(unsafe { std::slice::from_raw_parts(self.ptr, self.len) })
    }
}

impl Drop for OwnedFfiBuf {
    fn drop(&mut self) {
        if !self.ptr.is_null() {
            // SAFETY: `self.ptr` and `self.len` were returned by `libequanimity.so`
            // and have not been freed before.
            unsafe {
                equanimity_free_buf(self.ptr, self.len);
            }
            self.ptr = std::ptr::null_mut();
            self.len = 0;
        }
    }
}

fn call_ffi(label: &'static str, f: RawFfiFn, input: &[u8]) -> Result<Vec<u8>, WireRefusal> {
    let mut out_ptr: *mut u8 = std::ptr::null_mut();
    let mut out_len: usize = 0;

    // SAFETY: `input.as_ptr()` is valid for reads of `input.len()` bytes (and aligned
    // non-null even when `input` is empty). `out_ptr` and `out_len` are valid writable
    // stack slots. Any non-null allocation stored in `out_ptr` is immediately adopted
    // by `OwnedFfiBuf` for deterministic release via `equanimity_free_buf`.
    let status = unsafe { f(input.as_ptr(), input.len(), &mut out_ptr, &mut out_len) };
    let out_buf = OwnedFfiBuf {
        ptr: out_ptr,
        len: out_len,
    };

    if status != 0 {
        let detail = out_buf
            .as_slice()
            .ok()
            .filter(|bytes| !bytes.is_empty())
            .map(|bytes| String::from_utf8_lossy(bytes).into_owned());
        let reason = match detail {
            Some(msg) => format!("{label} failed with status {status}: {msg}"),
            None => format!("{label} failed with status {status}"),
        };
        return Err(WireRefusal::InvalidCommand { reason });
    }

    let bytes = out_buf.as_slice().map_err(|_| WireRefusal::InvalidCommand {
        reason: format!("{label} returned invalid output buffer"),
    })?;
    Ok(bytes.to_vec())
}

/// Safe C-ABI wrapper around the generated `libequanimity.so` kernel entrypoints.
/// Contains zero game logic; all state transitions occur inside the Lean kernel.
#[derive(Debug, Default, Clone, Copy)]
pub struct LeanFfiBridge;

impl LeanKernelBridge for LeanFfiBridge {
    fn verify_kernel_schema_hash(&self) -> Result<(), WireRefusal> {
        let bytes = call_ffi("equanimity_schema_hash", equanimity_schema_hash, &[])?;
        let actual = String::from_utf8(bytes).map_err(|e| WireRefusal::InvalidCommand {
            reason: format!("equanimity_schema_hash returned invalid UTF-8: {e}"),
        })?;
        if !verify_schema_hash(&actual) {
            return Err(WireRefusal::SchemaMismatch {
                expected: SCHEMA_HASH.to_string(),
                actual,
            });
        }
        Ok(())
    }

    fn step_battle_cbor(&self, command_cbor: &[u8]) -> Result<Vec<u8>, WireRefusal> {
        call_ffi("equanimity_step_battle", equanimity_step_battle, command_cbor)
    }

    fn replay_battle_cbor(&self, commands_cbor: &[u8]) -> Result<Vec<u8>, WireRefusal> {
        call_ffi(
            "equanimity_replay_battle",
            equanimity_replay_battle,
            commands_cbor,
        )
    }

    fn step_world_json(
        &self,
        actor_player_id: u64,
        command_json: &str,
    ) -> Result<String, WireRefusal> {
        let envelope = serde_json::json!({
            "actorPlayerId": actor_player_id,
            "cmd": command_json,
        });
        let input = serde_json::to_vec(&envelope).map_err(|e| WireRefusal::InvalidCommand {
            reason: format!("failed to encode world FFI envelope: {e}"),
        })?;
        let bytes = call_ffi("equanimity_step_world", equanimity_step_world, &input)?;
        String::from_utf8(bytes).map_err(|e| WireRefusal::InvalidCommand {
            reason: format!("equanimity_step_world returned invalid UTF-8: {e}"),
        })
    }
}
