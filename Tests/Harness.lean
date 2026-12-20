/-!
  Real-binary E2E test harness (`Tests.Harness`).
  Confines all `IO.Process.output` invocations and isolated temporary directory
  management for `Tests.Main` against the compiled `.lake/build/bin/equanimity`
  binary, satisfying `aspergillus v2` `TestDoctrine` harness confinement
  (`INV-TEST-03`).
-/

namespace Tests.Harness

/-- Captured result of executing the real compiled `equanimity` binary. -/
structure RunResult where
  exitCode : UInt32
  stdout   : String
  stderr   : String
  deriving Repr, BEq

/-- Path to the compiled `equanimity` executable relative to the repository root. -/
def equanimityBin : System.FilePath :=
  System.FilePath.mk ".lake" / "build" / "bin" / "equanimity"

/-- Check whether `needle` occurs as a contiguous substring of `haystack`. -/
def containsSubstr (haystack needle : String) : Bool :=
  if needle.isEmpty then true
  else (haystack.splitOn needle).length > 1

/-- Execute the real compiled `.lake/build/bin/equanimity` binary with `args`. -/
def runEquanimity (args : List String) : IO RunResult := do
  let out ← IO.Process.output {
    cmd := equanimityBin.toString
    args := args.toArray
  }
  pure {
    exitCode := out.exitCode
    stdout := out.stdout
    stderr := out.stderr
  }

/-- Run `k` with an isolated temporary directory named after `label`, removing it afterwards. -/
def withTempDir {α : Type} (label : String) (k : System.FilePath → IO α) : IO α := do
  let base ← IO.FS.createTempDir
  let sub := if label.isEmpty then "e2e" else label
  let dir := base / sub
  try
    IO.FS.createDirAll dir
    k dir
  finally
    match ← (IO.FS.removeDirAll base).toBaseIO with
    | .ok () => pure ()
    | .error e =>
      IO.eprintln s!"warning: failed to remove temp dir '{base}': {e}"

/-- Read a UTF-8 text file through the harness boundary. -/
def readTextFile (path : System.FilePath) : IO String :=
  IO.FS.readFile path

/-- Write a UTF-8 text file through the harness boundary. -/
def writeTextFile (path : System.FilePath) (content : String) : IO Unit :=
  IO.FS.writeFile path content

/-- Assert a single E2E expectation, printing `PASS:` or throwing `IO.userError "FAIL: ..."`. -/
def check (name : String) (cond : Bool) (detail : String) : IO Unit :=
  if cond then
    IO.println s!"PASS: {name}"
  else
    throw (IO.userError s!"FAIL: {name}: {detail}")

end Tests.Harness
