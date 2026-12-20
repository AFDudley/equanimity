import Equanimity.Types.Values
import Equanimity.Battle.Step
import Equanimity.Wire.Schema
import Equanimity.Wire.Dispatch

/-!
  Thin, stateless IO-only C-ABI export shell (`EquanimityShell.Ffi`).
  Contains zero global mutable state (`initialize` / `IO.Ref`) and zero pure
  functions so `aspergillus v2` `ModuleRoleAllowlist` and `SourceDoctrine`
  remain clean; the outer C shim owns the mutex-guarded state table pointer.
-/

namespace EquanimityShell.Ffi

open Equanimity.Types.Values
open Equanimity.Battle.Step
open Equanimity.Wire
open Equanimity.Wire.Dispatch

/-- Exported schema-hash query returning canonical UTF-8 bytes of `btSchemaHash`. -/
@[export equanimity_lean_schema_hash]
def leanSchemaHash : IO ByteArray :=
  pure btSchemaHash.raw.toUTF8

/-- Exported stateless single-command step entrypoint over canonical CBOR wire bytes. -/
@[export equanimity_lean_step_battle]
def leanStepBattle (states : List (FieldId × BattleState)) (inBytes : ByteArray) :
    IO (List (FieldId × BattleState) × ByteArray) := do
  match PayloadBytes.parse inBytes with
  | .error _ => pure (states, invalidPayloadBytes.raw)
  | .ok pb =>
    let (states', resp) := stepBattleTable states pb
    pure (states', resp.raw)

/-- Exported deterministic replay entrypoint over a canonical CBOR command array. -/
@[export equanimity_lean_replay_battle]
def leanReplayBattle (inBytes : ByteArray) : IO ByteArray := do
  match PayloadBytes.parse inBytes with
  | .error _ => pure invalidPayloadBytes.raw
  | .ok pb => pure (replayCommandsAuto pb).raw

end EquanimityShell.Ffi
