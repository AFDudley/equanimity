# Stratum-1 Invariants (`equanimity` v2)

Formal invariants over `glossary.md`, enforced in strict rung order
(`Construction → Proof → Check`) and verified continuously by `aspergillus` v2.
New `INV-*` clauses are added atomically with each wave so every declared
`machine-clause` is bound 1-to-1 to its enforcing `.olean` declaration via
`/-- Enforces: INV-... -/`.

## 1. Value Wrappers & Non-Empty Containers (Wave 0)

- **INV-VAL-01** (`machine-clause`, rung: `Construction`):
  Every elemental component value (`ElemVal`) is bounded in `0..255` and every positive primary component (`PosElemVal`) is bounded in `1..255` by construction inside `Equanimity.Types.Values`.
- **INV-VAL-02** (`machine-clause`, rung: `Construction`):
  Every grid coordinate (`GridCoord`) lies in `-8..8`, every hex delta coordinate (`HexCoord`) lies in `-16..16`, every hex distance (`HexDist`) lies in `0..16`, and every squad slot (`SquadSlot`) lies in `0..7` by construction inside `Equanimity.Types.Values`.
- **INV-VAL-03** (`machine-clause`, rung: `Construction + Proof`):
  Every atomic text, byte payload, schema digest, and battle counter wrapper (`NonEmptyText`, `PayloadBytes`, `SchemaHash`, `PassStreak`, `StallTurns`, `DotRemaining`) carries a non-trivial constructor proof and total `parse` boundary.
- **INV-VAL-04** (`machine-clause`, rung: `Proof`):
  `NonEmpty.toList` always yields a non-empty list (`length ≥ 1`) and `NonEmpty.map` preserves length exactly.

## 2. Domain Assumptions (`D` — External Boundaries)

- **DA-SQLITE-01** (`domain-assumption`, boundary: `SQLite`):
  SQLite WAL mode commits each single-actor event transaction atomically and durably before the Rust shell publishes the new immutable snapshot.
- **DA-CLOCK-01** (`domain-assumption`, boundary: `HostClock`):
  The Rust server stamps monotonic wall-clock `Timestamp` events at the shell boundary before passing them into the pure Lean reducer.
