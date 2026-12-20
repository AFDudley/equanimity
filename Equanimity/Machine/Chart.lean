import Equanimity.Types.Values
import Equanimity.Cli
import Equanimity.Wire.Schema
import Equanimity.Battle.Bot
import EquanimityEmitter.Rust
import EquanimityEmitter.TypeScript

/-!
  Pure explicit CLI state machine (`Equanimity.Machine.Chart`).
  - Zero `IO`, zero `Lean.Json`, zero raw primitives in domain records.
  - Terminates strictly by `State.rank` (`step_emit_rank_lt`), zero fuel.
-/

namespace Equanimity.Machine.Chart

open Equanimity.Types.Values
open Equanimity.Cli
open Equanimity.Wire
open Equanimity.Battle.Bot
open EquanimityEmitter.Rust
open EquanimityEmitter.TypeScript

/-- Concept: Every MachineRefusal is a closed failure payload emitted by the CLI machine. -/
structure MachineRefusal where
  reason : NonEmptyText
  remedy : NonEmptyText
  deriving Repr, BEq, DecidableEq

/-- Concept: Every EmittedBundle is the pair of rendered Rust and TypeScript wire artifacts. -/
structure EmittedBundle where
  paths      : EmitPaths
  schemaHash : SchemaHash
  rustBody   : NonEmptyText
  tsBody     : NonEmptyText
  deriving Repr, BEq, DecidableEq

/-- Concept: Every DriftTarget names which generated target drifted from the authoritative Lean schema. -/
inductive DriftTarget where
  | rustOnly
  | tsOnly
  | both
  deriving Repr, BEq, DecidableEq

/-- Canonical label for a drift target. -/
def DriftTarget.label : DriftTarget → String
  | .rustOnly => "rust"
  | .tsOnly   => "typescript"
  | .both     => "rust+typescript"

/-- Build a prefixed refusal from compile-time non-empty prefix and remedy strings. -/
def MachineRefusal.ofPrefixed (pfx detail remedy : String)
    (hp : pfx ≠ "" := by decide) (hr : remedy ≠ "" := by decide) : MachineRefusal :=
  ⟨NonEmptyText.prependLiteral pfx detail hp, NonEmptyText.ofLiteral remedy hr⟩

/-- Concept: Every MachineState is an explicit phase of one CLI execution. -/
inductive MachineState where
  | start
  | awaitingEmitWrite (mode : OutputMode) (bundle : EmittedBundle)
  | awaitingEmitCheckRead (mode : OutputMode) (bundle : EmittedBundle)
  | done
  deriving Repr, BEq, DecidableEq

/-- Concept: Every MachineEffect is one atomic I/O operation executed by the shell trampoline. -/
inductive MachineEffect where
  | writeEmitted (bundle : EmittedBundle)
  | readForEmitCheck (paths : EmitPaths)
  deriving Repr, BEq, DecidableEq

/-- Concept: Every MachineEvent is a closed observation returned by the shell trampoline. -/
inductive MachineEvent where
  | cliParsed (inv : CliInvocation)
  | cliParseFailed (err : CliParseError)
  | emitWritten
  | emitCheckFiles (rustActual : NonEmptyText) (tsActual : NonEmptyText)
  | ioFailed (refusal : MachineRefusal)
  deriving Repr, BEq, DecidableEq

/-- Concept: Every TerminalOutcome is the closed result of one CLI invocation. -/
inductive TerminalOutcome where
  | help
  | parseError (err : CliParseError)
  | emitOk (paths : EmitPaths) (schemaHash : SchemaHash)
  | emitCheckClean (paths : EmitPaths) (schemaHash : SchemaHash)
  | emitCheckDrift (target : DriftTarget) (schemaHash : SchemaHash)
  | balanceOk (summary : BalanceSummary)
  | refused (err : MachineRefusal)
  deriving Repr, BEq, DecidableEq

/-- Process exit code corresponding to each terminal CLI outcome. -/
def TerminalOutcome.exitCode : TerminalOutcome → UInt32
  | .help               => 0
  | .emitOk _ _         => 0
  | .emitCheckClean _ _ => 0
  | .balanceOk _        => 0
  | .emitCheckDrift _ _ => 1
  | .refused _          => 1
  | .parseError _       => 2

/-- Concept: Every StepResult is either a further effectful transition or a terminal halt. -/
inductive StepResult where
  | emit (next : MachineState) (eff : MachineEffect)
  | halt (mode : OutputMode) (out : TerminalOutcome)
  deriving Repr, BEq, DecidableEq

/-- Strict well-founded rank decreasing on every `StepResult.emit` transition. -/
def MachineState.rank : MachineState → Nat
  | .start                     => 2
  | .awaitingEmitWrite _ _     => 1
  | .awaitingEmitCheckRead _ _ => 1
  | .done                      => 0

/-- Construct the authoritative Binary Tactics emitted artifact bundle. -/
def buildBtBundle (paths : EmitPaths) : EmittedBundle :=
  let rustText := NonEmptyText.ofLiteral emitBtRust (EquanimityEmitter.Rust.emitProtocol_ne_empty btProtocol)
  let tsText := NonEmptyText.ofLiteral emitBtTypeScript (EquanimityEmitter.TypeScript.emitProtocol_ne_empty btProtocol)
  ⟨paths, btSchemaHash, rustText, tsText⟩

private def unexpectedEventRefusal : MachineRefusal :=
  ⟨ NonEmptyText.ofLiteral "unexpected event for current machine state"
  , NonEmptyText.ofLiteral "drive transitions sequentially from MachineState.start" ⟩

private def notYetWiredRefusal (cmd : NonEmptyText) : MachineRefusal :=
  ⟨ cmd.prepend " command is wired in Wave 3 after Battle.Step lands"
  , NonEmptyText.ofLiteral "run `equanimity emit` or `equanimity emit-check` in Wave 2" ⟩

/-- Pure total state transition function for the `equanimity` CLI machine. -/
def step (s : MachineState) (ev : MachineEvent) : StepResult :=
  match s, ev with
  | .start, .cliParseFailed err =>
    .halt .text (.parseError err)
  | .start, .cliParsed inv =>
    match inv.command with
    | .showHelp =>
      .halt inv.mode .help
    | .runEmit paths =>
      let bundle := buildBtBundle paths
      .emit (.awaitingEmitWrite inv.mode bundle) (.writeEmitted bundle)
    | .runEmitCheck paths =>
      let bundle := buildBtBundle paths
      .emit (.awaitingEmitCheckRead inv.mode bundle) (.readForEmitCheck paths)
    | .runReplay _ =>
      .halt inv.mode (.refused (notYetWiredRefusal (NonEmptyText.ofLiteral "replay")))
    | .runBalance =>
      let summary := runSymmetryBalanceCheck (ActionCount.ofProof 400 (by decide))
      .halt inv.mode (.balanceOk summary)
  | .start, .emitWritten => .halt .text (.refused unexpectedEventRefusal)
  | .start, .emitCheckFiles _ _ => .halt .text (.refused unexpectedEventRefusal)
  | .start, .ioFailed r => .halt .text (.refused r)
  | .awaitingEmitWrite mode bundle, .emitWritten =>
    .halt mode (.emitOk bundle.paths bundle.schemaHash)
  | .awaitingEmitWrite mode _, .ioFailed r =>
    .halt mode (.refused r)
  | .awaitingEmitWrite mode _, .cliParsed _ => .halt mode (.refused unexpectedEventRefusal)
  | .awaitingEmitWrite mode _, .cliParseFailed _ => .halt mode (.refused unexpectedEventRefusal)
  | .awaitingEmitWrite mode _, .emitCheckFiles _ _ => .halt mode (.refused unexpectedEventRefusal)
  | .awaitingEmitCheckRead mode bundle, .emitCheckFiles rustActual tsActual =>
    let rustOk := rustActual == bundle.rustBody
    let tsOk := tsActual == bundle.tsBody
    match rustOk, tsOk with
    | true,  true  => .halt mode (.emitCheckClean bundle.paths bundle.schemaHash)
    | false, true  => .halt mode (.emitCheckDrift .rustOnly bundle.schemaHash)
    | true,  false => .halt mode (.emitCheckDrift .tsOnly bundle.schemaHash)
    | false, false => .halt mode (.emitCheckDrift .both bundle.schemaHash)
  | .awaitingEmitCheckRead mode _, .ioFailed r =>
    .halt mode (.refused r)
  | .awaitingEmitCheckRead mode _, .cliParsed _ => .halt mode (.refused unexpectedEventRefusal)
  | .awaitingEmitCheckRead mode _, .cliParseFailed _ => .halt mode (.refused unexpectedEventRefusal)
  | .awaitingEmitCheckRead mode _, .emitWritten => .halt mode (.refused unexpectedEventRefusal)
  | .done, .cliParsed _ => .halt .text (.refused unexpectedEventRefusal)
  | .done, .cliParseFailed _ => .halt .text (.refused unexpectedEventRefusal)
  | .done, .emitWritten => .halt .text (.refused unexpectedEventRefusal)
  | .done, .emitCheckFiles _ _ => .halt .text (.refused unexpectedEventRefusal)
  | .done, .ioFailed r => .halt .text (.refused r)

/-- Enforces: INV-CORE-01 -/
theorem step_emit_rank_lt {s next : MachineState} {ev : MachineEvent} {eff : MachineEffect}
    (h : step s ev = .emit next eff) : next.rank < s.rank := by
  cases s with
  | start =>
    cases ev with
    | cliParsed inv =>
      cases hcmd : inv.command <;> simp [step, hcmd] at h
      · rcases h with ⟨rfl, _⟩; simp [MachineState.rank]
      · rcases h with ⟨rfl, _⟩; simp [MachineState.rank]
    | cliParseFailed _ | emitWritten | emitCheckFiles _ _ | ioFailed _ =>
      simp [step] at h
  | awaitingEmitWrite _ _ =>
    cases ev <;> simp [step] at h
  | awaitingEmitCheckRead _ _ =>
    cases ev with
    | emitCheckFiles _ _ =>
      simp only [step] at h
      split at h <;> simp at h
    | cliParsed _ | cliParseFailed _ | emitWritten | ioFailed _ =>
      simp [step] at h
  | done =>
    cases ev <;> simp [step] at h

end Equanimity.Machine.Chart
