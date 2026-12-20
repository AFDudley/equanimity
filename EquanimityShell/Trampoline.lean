import Lean.Data.Json
import Equanimity.Types.Values
import Equanimity.Cli
import Equanimity.Machine.Chart

/-!
  Thin Topology-2 imperative shell trampoline (`EquanimityShell.Trampoline`).
  Executes atomic `MachineEffect` values, feeds closed `MachineEvent`s back into
  `Equanimity.Machine.Chart.step`, terminates by `MachineState.rank`, and maps
  `TerminalOutcome` to stdout/stderr + OS exit code.
-/

namespace EquanimityShell.Trampoline

open Lean (Json)
open Equanimity.Types.Values
open Equanimity.Cli
open Equanimity.Machine.Chart

private def ensureParentDir (path : System.FilePath) : IO Unit := do
  match path.parent with
  | some dir => IO.FS.createDirAll dir
  | none     => pure ()

private def writeFileAtomic (path : NonEmptyText) (body : NonEmptyText) : IO (Except MachineRefusal Unit) := do
  let fp := System.FilePath.mk path.raw
  match ← (do ensureParentDir fp; IO.FS.writeFile fp body.raw).toBaseIO with
  | .ok _    => pure (.ok ())
  | .error e =>
    pure (.error (MachineRefusal.ofPrefixed "write failed: " s!"{path.raw}: {e}"
      "ensure the output directory is writable and rerun"))

private def readNonEmptyFile (path : NonEmptyText) : IO (Except MachineRefusal NonEmptyText) := do
  let fp := System.FilePath.mk path.raw
  match ← (IO.FS.readFile fp).toBaseIO with
  | .error e =>
    pure (.error (MachineRefusal.ofPrefixed "read failed: " s!"{path.raw}: {e}"
      "run `equanimity emit` first to generate the target bindings"))
  | .ok content =>
    match NonEmptyText.parse content with
    | .ok ne   => pure (.ok ne)
    | .error _ =>
      pure (.error (MachineRefusal.ofPrefixed "empty generated file: " path.raw
        "run `equanimity emit` to regenerate the target bindings"))

private def executeEffect : MachineEffect → IO MachineEvent
  | .writeEmitted bundle => do
    match ← writeFileAtomic bundle.paths.rustPath bundle.rustBody with
    | .error r => pure (.ioFailed r)
    | .ok _ =>
      match ← writeFileAtomic bundle.paths.tsPath bundle.tsBody with
      | .error r => pure (.ioFailed r)
      | .ok _    => pure .emitWritten
  | .readForEmitCheck paths => do
    match ← readNonEmptyFile paths.rustPath with
    | .error r => pure (.ioFailed r)
    | .ok rustActual =>
      match ← readNonEmptyFile paths.tsPath with
      | .error r => pure (.ioFailed r)
      | .ok tsActual => pure (.emitCheckFiles rustActual tsActual)

private def drive (exec : MachineEffect → IO MachineEvent)
    (s : MachineState) (ev : MachineEvent) : IO (OutputMode × TerminalOutcome) :=
  match _h : step s ev with
  | .halt mode out => pure (mode, out)
  | .emit next eff => do
    let ev' ← exec eff
    drive exec next ev'
termination_by s.rank
decreasing_by exact step_emit_rank_lt (by assumption)

private def outcomeJson : TerminalOutcome → Json
  | .help =>
    Json.mkObj [("ok", Json.bool true), ("help", Json.str helpText)]
  | .parseError err =>
    Json.mkObj [("ok", Json.bool false), ("error", Json.str err.render)]
  | .emitOk paths hash =>
    Json.mkObj [
      ("ok", Json.bool true),
      ("rustPath", Json.str paths.rustPath.raw),
      ("tsPath", Json.str paths.tsPath.raw),
      ("schemaHash", Json.str hash.raw)
    ]
  | .emitCheckClean paths hash =>
    Json.mkObj [
      ("ok", Json.bool true),
      ("rustPath", Json.str paths.rustPath.raw),
      ("tsPath", Json.str paths.tsPath.raw),
      ("schemaHash", Json.str hash.raw)
    ]
  | .emitCheckDrift target hash =>
    Json.mkObj [
      ("ok", Json.bool false),
      ("drift", Json.str target.label),
      ("schemaHash", Json.str hash.raw)
    ]
  | .balanceOk summary =>
    Json.mkObj [
      ("ok", Json.bool true),
      ("totalMatches", Json.num summary.totalMatches.val),
      ("attackerWins", Json.num summary.attackerWins.val),
      ("defenderWins", Json.num summary.defenderWins.val),
      ("worldWins", Json.num summary.worldWins.val),
      ("unresolved", Json.num summary.unresolved.val)
    ]
  | .refused r =>
    Json.mkObj [
      ("ok", Json.bool false),
      ("error", Json.str r.reason.raw),
      ("remedy", Json.str r.remedy.raw)
    ]

private def renderText : TerminalOutcome → IO Unit
  | .help => IO.println helpText
  | .parseError err => IO.eprintln s!"error: {err.render}\n{helpText}"
  | .emitOk paths hash =>
    IO.println s!"emitted {paths.rustPath.raw} and {paths.tsPath.raw} (schemaHash={hash.raw})"
  | .emitCheckClean paths hash =>
    IO.println s!"emit-check clean: {paths.rustPath.raw} and {paths.tsPath.raw} (schemaHash={hash.raw})"
  | .emitCheckDrift target hash =>
    IO.eprintln s!"emit-check drift detected in {target.label} (expected schemaHash={hash.raw})"
  | .balanceOk summary =>
    IO.println s!"balance: {summary.totalMatches.val} matches (atk={summary.attackerWins.val}, def={summary.defenderWins.val}, world={summary.worldWins.val}, unresolved={summary.unresolved.val})"
  | .refused r =>
    IO.eprintln s!"error: {r.reason.raw}\nremedy: {r.remedy.raw}"

/-- Execute one `equanimity` CLI invocation end-to-end and return its OS exit code. -/
def run (args : List String) : IO UInt32 := do
  let initEvent := match parseArgs args with
    | .ok inv    => MachineEvent.cliParsed inv
    | .error err => MachineEvent.cliParseFailed err
  let (mode, out) ← drive executeEffect .start initEvent
  match mode with
  | .text => renderText out
  | .json => IO.println (outcomeJson out).compress
  pure out.exitCode

end EquanimityShell.Trampoline
