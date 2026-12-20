import Equanimity.Types.Values

/-!
  Derived CLI surface (`Equanimity.Cli`, `INV-CLI-01`, `INV-CLI-02`).
  - One closed token table (`allGlobalFlags`, `allSubcommands`) is the single source of truth for
    both `helpText` and `parseArgs`; kernel completeness and injectivity proofs sit beside each enum.
  - `parseArgs` is total and pure; unknown leading tokens are proved refused
    (`parseArgs_unknown_leading_refused`, quantified over `allKnownLeadingTokens`).
  - Zero `IO`, zero `Lean.Json`; zero raw primitives in any `structure` or `inductive` field.
-/

namespace Equanimity.Cli

open Equanimity.Types.Values

/-- Concept: Every OutputMode is a closed rendering mode for CLI output. -/
inductive OutputMode where
  | text
  | json
  deriving Repr, BEq, DecidableEq

/-- Concept: Every GlobalFlag is a closed leading flag recognized by the CLI parser. -/
inductive GlobalFlag where
  | json
  | helpShort
  | helpLong
  deriving Repr, BEq, DecidableEq

/-- Concept: Every Subcommand is a closed command supported by the equanimity binary. -/
inductive Subcommand where
  | emit
  | emitCheck
  | replay
  | balance
  deriving Repr, BEq, DecidableEq

namespace GlobalFlag

/-- Non-empty canonical spelling of a global flag. -/
def nonEmptyToken : GlobalFlag → NonEmptyText
  | .json      => NonEmptyText.ofLiteral "--json"
  | .helpShort => NonEmptyText.ofLiteral "-h"
  | .helpLong  => NonEmptyText.ofLiteral "--help"

/-- Canonical string token for a global flag. -/
def token (f : GlobalFlag) : String :=
  f.nonEmptyToken.raw

/-- Human-readable description of a global flag. -/
def summary : GlobalFlag → String
  | .json      => "Emit deterministic machine-readable JSON output"
  | .helpShort => "Show this help text and exit 0"
  | .helpLong  => "Show this help text and exit 0"

end GlobalFlag

namespace Subcommand

/-- Non-empty canonical spelling of a subcommand. -/
def nonEmptyToken : Subcommand → NonEmptyText
  | .emit      => NonEmptyText.ofLiteral "emit"
  | .emitCheck => NonEmptyText.ofLiteral "emit-check"
  | .replay    => NonEmptyText.ofLiteral "replay"
  | .balance   => NonEmptyText.ofLiteral "balance"

/-- Canonical string token for a subcommand. -/
def token (c : Subcommand) : String :=
  c.nonEmptyToken.raw

/-- Synopsis of a subcommand's positional arguments derived from its token. -/
def usage (c : Subcommand) : String :=
  match c with
  | .emit      => s!"{c.token} <rustPath> <tsPath>"
  | .emitCheck => s!"{c.token} <rustPath> <tsPath>"
  | .replay    => s!"{c.token} <logPath>"
  | .balance   => c.token

/-- Human-readable description of a subcommand. -/
def summary : Subcommand → String
  | .emit      => "Emit Rust and TypeScript wire bindings"
  | .emitCheck => "Verify emitted Rust and TypeScript wire bindings match schema"
  | .replay    => "Replay a battle or world command log"
  | .balance   => "Print elemental and balance diagnostics"

end Subcommand

/-- Single-source closed table of all global flags. -/
def allGlobalFlags : List GlobalFlag := [.json, .helpShort, .helpLong]

/-- Single-source closed table of all subcommands. -/
def allSubcommands : List Subcommand := [.emit, .emitCheck, .replay, .balance]

/-- Every token that may begin an invocation, derived from the two closed tables. -/
def allKnownLeadingTokens : List String :=
  allGlobalFlags.map GlobalFlag.token ++ allSubcommands.map Subcommand.token

/-- Enforces: INV-CLI-01 -/
theorem GlobalFlag.mem_all (f : GlobalFlag) : f ∈ allGlobalFlags := by
  cases f <;> simp [allGlobalFlags]

/-- Enforces: INV-CLI-01 -/
theorem Subcommand.mem_all (c : Subcommand) : c ∈ allSubcommands := by
  cases c <;> simp [allSubcommands]

/-- Enforces: INV-CLI-01 -/
theorem GlobalFlag.token_injective : Function.Injective GlobalFlag.token := by
  intro a b h
  cases a <;> cases b <;> first | rfl | exact absurd h (by decide)

/-- Enforces: INV-CLI-01 -/
theorem Subcommand.token_injective : Function.Injective Subcommand.token := by
  intro a b h
  cases a <;> cases b <;> first | rfl | exact absurd h (by decide)

theorem allGlobalFlags_nodup : allGlobalFlags.Nodup := by decide

theorem allSubcommands_nodup : allSubcommands.Nodup := by decide

/-- Look up a token in a closed table by its canonical string spelling. -/
def lookupToken {α : Type} (tokenOf : α → String) (table : List α) (tok : String) : Option α :=
  table.find? fun x => tokenOf x == tok

theorem lookupToken_eq_none {α : Type} {tokenOf : α → String} {table : List α} {tok : String}
    (h : tok ∉ table.map tokenOf) : lookupToken tokenOf table tok = none := by
  simp only [lookupToken, List.find?_eq_none]
  intro x hx hbeq
  exact h (List.mem_map.2 ⟨x, hx, by simpa using hbeq⟩)

@[simp] theorem lookupToken_global (f : GlobalFlag) :
    lookupToken GlobalFlag.token allGlobalFlags f.token = some f := by
  cases f <;> decide

@[simp] theorem lookupToken_subcommand (c : Subcommand) :
    lookupToken Subcommand.token allSubcommands c.token = some c := by
  cases c <;> decide

/-- Help text derived directly from `allGlobalFlags` and `allSubcommands`. -/
def helpText : String :=
  String.intercalate "\n" (
    [ "equanimity — pure Lean 4.35.0 BTEQ 2.5 core CLI"
    , ""
    , "Usage:"
    , s!"  equanimity [{GlobalFlag.json.token}] <command> [args]"
    , s!"  equanimity {GlobalFlag.helpShort.token} | {GlobalFlag.helpLong.token}"
    , ""
    , "Commands:" ]
    ++ allSubcommands.map (fun c => s!"  {c.usage}  — {c.summary}")
    ++ ["", "Flags:"]
    ++ allGlobalFlags.map (fun f => s!"  {f.token}  — {f.summary}"))

/-- Concept: Every EmitPaths is a pair of non-empty output paths for Rust and TypeScript emission. -/
structure EmitPaths where
  rustPath : NonEmptyText
  tsPath   : NonEmptyText
  deriving Repr, BEq, DecidableEq

/-- Concept: Every CliCommand is a validated command payload parsed from CLI arguments. -/
inductive CliCommand where
  | showHelp
  | runEmit (paths : EmitPaths)
  | runEmitCheck (paths : EmitPaths)
  | runReplay (logPath : NonEmptyText)
  | runBalance
  deriving Repr, BEq, DecidableEq

/-- Concept: Every CliInvocation is a validated output mode paired with a parsed CLI command. -/
structure CliInvocation where
  mode    : OutputMode
  command : CliCommand
  deriving Repr, BEq, DecidableEq

/-- Concept: Every CliParseError is a closed parse refusal produced by `parseArgs`. -/
inductive CliParseError where
  | emptyArgs
  | unknownToken (tok : NonEmptyText)
  | missingArg (flagName : NonEmptyText)
  | unexpectedExtraArg (tok : NonEmptyText)
  | emptyArgValue (flagName : NonEmptyText)
  deriving Repr, BEq, DecidableEq

namespace CliParseError

/-- Render a parse error into a deterministic diagnostic message. -/
def render : CliParseError → String
  | .emptyArgs              => "missing command (run with --help for usage)"
  | .unknownToken tok       => s!"unrecognized token '{tok.raw}'"
  | .missingArg flagName    => s!"missing required argument for '{flagName.raw}'"
  | .unexpectedExtraArg tok => s!"unexpected extra argument '{tok.raw}'"
  | .emptyArgValue flagName => s!"empty argument value for '{flagName.raw}'"

theorem render_ne_empty (e : CliParseError) : e.render ≠ "" := by
  cases e with
  | emptyArgs => decide
  | unknownToken tok =>
    intro h
    have hsz := congrArg String.utf8ByteSize h
    simp [render, String.utf8ByteSize_append] at hsz
    exact absurd hsz.2 (by decide)
  | missingArg flagName =>
    intro h
    have hsz := congrArg String.utf8ByteSize h
    simp [render, String.utf8ByteSize_append] at hsz
    exact absurd hsz.2 (by decide)
  | unexpectedExtraArg tok =>
    intro h
    have hsz := congrArg String.utf8ByteSize h
    simp [render, String.utf8ByteSize_append] at hsz
    exact absurd hsz.2 (by decide)
  | emptyArgValue flagName =>
    intro h
    have hsz := congrArg String.utf8ByteSize h
    simp [render, String.utf8ByteSize_append] at hsz
    exact absurd hsz.2 (by decide)

end CliParseError

private def refuseToken (ctor : NonEmptyText → CliParseError) (context : NonEmptyText)
    (tok : String) : CliParseError :=
  match NonEmptyText.parse tok with
  | .ok t    => ctor t
  | .error _ => .emptyArgValue context

private def parseNoArgsTail (mode : OutputMode) (cmd : CliCommand) (context : NonEmptyText) :
    List String → Except CliParseError CliInvocation
  | []     => .ok ⟨mode, cmd⟩
  | x :: _ => .error (refuseToken .unexpectedExtraArg context x)

private def parseEmitTail (mode : OutputMode) (context : NonEmptyText)
    (ctor : EmitPaths → CliCommand) : List String → Except CliParseError CliInvocation
  | []               => .error (.missingArg context)
  | [_]              => .error (.missingArg context)
  | [rustRaw, tsRaw] =>
    match NonEmptyText.parse rustRaw, NonEmptyText.parse tsRaw with
    | .ok rustPath, .ok tsPath => .ok ⟨mode, ctor ⟨rustPath, tsPath⟩⟩
    | .error _, _              => .error (.emptyArgValue context)
    | .ok _, .error _          => .error (.emptyArgValue context)
  | _ :: _ :: x :: _ => .error (refuseToken .unexpectedExtraArg context x)

private def parseReplayTail (mode : OutputMode) (context : NonEmptyText) :
    List String → Except CliParseError CliInvocation
  | []       => .error (.missingArg context)
  | [logRaw] =>
    match NonEmptyText.parse logRaw with
    | .ok logPath => .ok ⟨mode, .runReplay logPath⟩
    | .error _    => .error (.emptyArgValue context)
  | _ :: x :: _ => .error (refuseToken .unexpectedExtraArg context x)

private def parseFrom (mode : OutputMode) : List String → Except CliParseError CliInvocation
  | []          => .error (.missingArg GlobalFlag.json.nonEmptyToken)
  | tok :: rest =>
    match lookupToken GlobalFlag.token allGlobalFlags tok with
    | some .json      => parseFrom .json rest
    | some .helpShort => parseNoArgsTail mode .showHelp GlobalFlag.helpShort.nonEmptyToken rest
    | some .helpLong  => parseNoArgsTail mode .showHelp GlobalFlag.helpLong.nonEmptyToken rest
    | none =>
      match lookupToken Subcommand.token allSubcommands tok with
      | some .emit      => parseEmitTail mode Subcommand.emit.nonEmptyToken .runEmit rest
      | some .emitCheck => parseEmitTail mode Subcommand.emitCheck.nonEmptyToken .runEmitCheck rest
      | some .replay    => parseReplayTail mode Subcommand.replay.nonEmptyToken rest
      | some .balance   => parseNoArgsTail mode .runBalance Subcommand.balance.nonEmptyToken rest
      | none            => .error (refuseToken .unknownToken (NonEmptyText.ofLiteral "command") tok)

/-- Total pure parser for `equanimity` command-line invocations. -/
def parseArgs : List String → Except CliParseError CliInvocation
  | []   => .error .emptyArgs
  | args => parseFrom .text args

/-- Enforces: INV-CLI-02 -/
theorem parseArgs_unknown_leading_refused (tok : String) (rest : List String)
    (hne : tok ≠ "") (h : tok ∉ allKnownLeadingTokens) :
    ∃ e, parseArgs (tok :: rest) = .error e := by
  have hf : tok ∉ allGlobalFlags.map GlobalFlag.token := fun hm =>
    h (List.mem_append_left _ hm)
  have hs : tok ∉ allSubcommands.map Subcommand.token := fun hm =>
    h (List.mem_append_right _ hm)
  match hp : NonEmptyText.parse tok with
  | .ok t =>
    exact ⟨.unknownToken t, by
      simp only [parseArgs, parseFrom, lookupToken_eq_none hf, lookupToken_eq_none hs,
        refuseToken, hp]⟩
  | .error _ =>
    simp [NonEmptyText.parse, hne] at hp

end Equanimity.Cli
