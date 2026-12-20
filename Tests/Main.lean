import Equanimity.Cli
import Equanimity.Wire.Schema
import Tests.Harness

/-!
  Outer-loop real-binary E2E test suite (`Tests.Main`).
  Exercises the compiled `.lake/build/bin/equanimity` binary exclusively through
  `Tests.Harness` — zero pure-core unit tests, zero mocks, zero direct `IO.Process`
  calls (`aspergillus v2` `TestDoctrine`).
-/

namespace Tests.Main

open Equanimity.Cli
open Tests.Harness

private def checkCliBoundary : IO Unit := do
  -- --help → exit 0, stdout contains every Subcommand and GlobalFlag token
  let rHelp ← runEquanimity [GlobalFlag.helpLong.token]
  check "cli --help exit 0" (rHelp.exitCode == 0)
    s!"expected exit 0, got {rHelp.exitCode} (stderr={rHelp.stderr})"
  for cmd in [Subcommand.emit, Subcommand.emitCheck, Subcommand.replay, Subcommand.balance] do
    check s!"cli --help lists {cmd.token}" (containsSubstr rHelp.stdout cmd.token)
      s!"stdout missing '{cmd.token}': {rHelp.stdout}"
  for flag in [GlobalFlag.json, GlobalFlag.helpShort, GlobalFlag.helpLong] do
    check s!"cli --help lists {flag.token}" (containsSubstr rHelp.stdout flag.token)
      s!"stdout missing '{flag.token}': {rHelp.stdout}"

  -- -h → exit 0
  let rShortHelp ← runEquanimity [GlobalFlag.helpShort.token]
  check "cli -h exit 0" (rShortHelp.exitCode == 0)
    s!"expected exit 0, got {rShortHelp.exitCode} (stderr={rShortHelp.stderr})"

  -- --json --help → exit 0, stdout contains "ok":true
  let rJsonHelp ← runEquanimity [GlobalFlag.json.token, GlobalFlag.helpLong.token]
  check "cli --json --help exit 0" (rJsonHelp.exitCode == 0)
    s!"expected exit 0, got {rJsonHelp.exitCode} (stderr={rJsonHelp.stderr})"
  check "cli --json --help ok:true" (containsSubstr rJsonHelp.stdout "\"ok\":true")
    s!"expected '\"ok\":true' in stdout, got: {rJsonHelp.stdout}"

  -- --json balance → exit 0, 64/64 matches resolved
  let rBal ← runEquanimity [GlobalFlag.json.token, Subcommand.balance.token]
  check "cli --json balance exit 0" (rBal.exitCode == 0)
    s!"expected exit 0, got {rBal.exitCode} (stderr={rBal.stderr})"
  check "cli --json balance 64 resolved" (containsSubstr rBal.stdout "\"totalMatches\":64")
    s!"expected 64 matches in stdout, got: {rBal.stdout}"

  -- empty args [] → exit 2
  let rEmpty ← runEquanimity []
  check "cli empty args exit 2" (rEmpty.exitCode == 2)
    s!"expected exit 2, got {rEmpty.exitCode} (stdout={rEmpty.stdout}, stderr={rEmpty.stderr})"

  -- unknown token ["--bogus"] → exit 2
  let rBogus ← runEquanimity ["--bogus"]
  check "cli --bogus exit 2" (rBogus.exitCode == 2)
    s!"expected exit 2, got {rBogus.exitCode} (stdout={rBogus.stdout}, stderr={rBogus.stderr})"

  -- emit with missing path → exit 2
  let rEmitMissing ← runEquanimity ["emit", "only-one-path.rs"]
  check "cli emit missing path exit 2" (rEmitMissing.exitCode == 2)
    s!"expected exit 2, got {rEmitMissing.exitCode} (stdout={rEmitMissing.stdout}, stderr={rEmitMissing.stderr})"

  -- emit-check on missing files → exit 1
  withTempDir "emit-check-missing" fun tmp => do
    let missingRs := (tmp / "missing.rs").toString
    let missingTs := (tmp / "missing.ts").toString
    let rMissing ← runEquanimity ["--json", "emit-check", missingRs, missingTs]
    check "cli emit-check missing files exit 1" (rMissing.exitCode == 1)
      s!"expected exit 1, got {rMissing.exitCode} (stdout={rMissing.stdout}, stderr={rMissing.stderr})"

private def expectedRustMarker : Equanimity.Wire.WirePrim → String
  | .u8         => ": u8,"
  | .u16        => ": u16,"
  | .u32        => ": u32,"
  | .u64        => ": u64,"
  | .i16        => ": i16,"
  | .text       => ": String,"
  | .bytes      => "*const u8"
  | .schemaHash => "SCHEMA_HASH"

private def expectedRustRefMarker : Equanimity.Wire.WireTypeRef → String
  | .prim p   => expectedRustMarker p
  | .named n  => n.raw
  | .list inner => s!"Vec<{expectedRustRefMarker inner}>"

private def checkEmitAndDriftTour : IO Unit := do
  let expectedHash := Equanimity.Wire.btSchemaHash.raw
  withTempDir "emit-drift-tour" fun tmp => do
    let rsPath := tmp / "wire.rs"
    let tsPath := tmp / "wire.ts"
    let rsStr := rsPath.toString
    let tsStr := tsPath.toString

    -- Real emit
    let rEmit ← runEquanimity ["--json", "emit", rsStr, tsStr]
    check "emit exit 0" (rEmit.exitCode == 0)
      s!"expected exit 0, got {rEmit.exitCode} (stdout={rEmit.stdout}, stderr={rEmit.stderr})"
    check "emit stdout contains btSchemaHash" (containsSubstr rEmit.stdout expectedHash)
      s!"expected schemaHash '{expectedHash}' in stdout, got: {rEmit.stdout}"

    let rsOrig ← readTextFile rsPath
    let tsOrig ← readTextFile tsPath
    check "emit wrote non-empty rust file" (!rsOrig.isEmpty)
      s!"emitted rust file '{rsStr}' was empty"
    check "emit wrote non-empty typescript file" (!tsOrig.isEmpty)
      s!"emitted typescript file '{tsStr}' was empty"

    let hexName : Equanimity.Types.Values.NonEmptyText :=
      Equanimity.Types.Values.NonEmptyText.ofLiteral "HexDto" (by decide)
    let wireRefs : List Equanimity.Wire.WireTypeRef :=
      [ .prim .u8, .prim .u16, .prim .u32, .prim .u64
      , .prim .i16, .prim .text, .prim .bytes, .prim .schemaHash
      , .named hexName
      , .list (.named hexName) ]
    for ref in wireRefs do
      let marker := expectedRustRefMarker ref
      check s!"emit rust contains {marker}" (containsSubstr rsOrig marker)
        s!"emitted rust file missing expected wire marker '{marker}'"

    -- Clean emit-check
    let rClean ← runEquanimity ["--json", "emit-check", rsStr, tsStr]
    check "emit-check clean exit 0" (rClean.exitCode == 0)
      s!"expected exit 0, got {rClean.exitCode} (stdout={rClean.stdout}, stderr={rClean.stderr})"
    check "emit-check clean ok:true" (containsSubstr rClean.stdout "\"ok\":true")
      s!"expected '\"ok\":true' in stdout, got: {rClean.stdout}"

    -- Tamper Rust only → drift: rust
    writeTextFile rsPath (rsOrig ++ "\n// drift-rust\n")
    let rDriftRs ← runEquanimity ["--json", "emit-check", rsStr, tsStr]
    check "emit-check rust tamper exit 1" (rDriftRs.exitCode == 1)
      s!"expected exit 1, got {rDriftRs.exitCode} (stdout={rDriftRs.stdout}, stderr={rDriftRs.stderr})"
    check "emit-check rust tamper drift label" (containsSubstr rDriftRs.stdout "\"drift\":\"rust\"")
      s!"expected '\"drift\":\"rust\"' in stdout, got: {rDriftRs.stdout}"

    -- Restore Rust, tamper TypeScript only → drift: typescript
    writeTextFile rsPath rsOrig
    writeTextFile tsPath (tsOrig ++ "\n// drift-ts\n")
    let rDriftTs ← runEquanimity ["--json", "emit-check", rsStr, tsStr]
    check "emit-check ts tamper exit 1" (rDriftTs.exitCode == 1)
      s!"expected exit 1, got {rDriftTs.exitCode} (stdout={rDriftTs.stdout}, stderr={rDriftTs.stderr})"
    check "emit-check ts tamper drift label" (containsSubstr rDriftTs.stdout "\"drift\":\"typescript\"")
      s!"expected '\"drift\":\"typescript\"' in stdout, got: {rDriftTs.stdout}"

    -- Tamper both → drift: rust+typescript
    writeTextFile rsPath (rsOrig ++ "\n// drift-rust\n")
    let rDriftBoth ← runEquanimity ["--json", "emit-check", rsStr, tsStr]
    check "emit-check both tamper exit 1" (rDriftBoth.exitCode == 1)
      s!"expected exit 1, got {rDriftBoth.exitCode} (stdout={rDriftBoth.stdout}, stderr={rDriftBoth.stderr})"
    check "emit-check both tamper drift label" (containsSubstr rDriftBoth.stdout "\"drift\":\"rust+typescript\"")
      s!"expected '\"drift\":\"rust+typescript\"' in stdout, got: {rDriftBoth.stdout}"

private def checkRepoGeneratedBindings : IO Unit := do
  let rsRepo := "server/src/generated/equanimity_wire.rs"
  let tsRepo := "client/src/generated/equanimity_wire.ts"
  let rRepo ← runEquanimity ["--json", "emit-check", rsRepo, tsRepo]
  check "repo generated bindings emit-check exit 0" (rRepo.exitCode == 0)
    s!"expected exit 0, got {rRepo.exitCode} (stdout={rRepo.stdout}, stderr={rRepo.stderr})"
  check "repo generated bindings emit-check ok:true" (containsSubstr rRepo.stdout "\"ok\":true")
    s!"expected '\"ok\":true' in stdout, got: {rRepo.stdout}"

end Tests.Main

/-- Outer-loop E2E test entrypoint running all checks against `.lake/build/bin/equanimity`. -/
def main : IO UInt32 := do
  Tests.Main.checkCliBoundary
  Tests.Main.checkEmitAndDriftTour
  Tests.Main.checkRepoGeneratedBindings
  IO.println "ALL E2E CHECKS PASSED"
  pure 0
