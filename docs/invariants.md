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

## 2. Elemental Algebra, Geometry, CBOR, Wire Schema, Clock & CLI (Wave 1)

- **INV-ALG-01** (`machine-clause`, rung: `Proof`):
  Cyclic `EFWI` rotation (`Stone.rotateEFWI`) strictly conserves `Stone.weight` and has order 4 (`rotateEFWI⁴ s = s`).
- **INV-ALG-02** (`machine-clause`, rung: `Proof`):
  `Stone.imbue` strictly conserves total weight across updated destination and remainder (`dst'.weight + rem.weight = dst.weight + src.weight`).
- **INV-ALG-03** (`machine-clause`, rung: `Proof`):
  `Stone.split` and `Stone.extractAward` conserve total weight without creating mass (`rem.weight + ext.weight = s.weight`, `2 * award.weight ≤ s.weight`).
- **INV-HEX-01** (`machine-clause`, rung: `Proof`):
  `HexCube.distance` is a metric on radius-8 cube coordinates (`d(a,a)=0`, `d(a,b)=d(b,a)`, `d(a,b)=0 ↔ a=b`, triangle inequality).
- **INV-HEX-02** (`machine-clause`, rung: `Proof`):
  `HexCube.directionTo` partitions every distinct pair of radius-8 hexes into one of the six compass sextants totally.
- **INV-HEX-03** (`machine-clause`, rung: `Proof`):
  `allFieldHexes` enumerates exactly `217` tiles for a radius-8 hexagonal field.
- **INV-CBOR-01** (`machine-clause`, rung: `Proof`):
  Canonical CBOR round-trips cleanly through the well-founded zero-fuel decoder (`v.isCanonical = true → decode (encode v) = .ok v`).
- **INV-CBOR-02** (`machine-clause`, rung: `Proof`):
  `Cbor.decode` rejects empty input (`unexpectedEof`) and non-empty trailing bytes (`trailingBytes`) fail-closed.
- **INV-WIRE-01** (`machine-clause`, rung: `Proof`):
  All declared type names in `btProtocol` are pairwise distinct (`Nodup`).
- **INV-WIRE-02** (`machine-clause`, rung: `Proof`):
  Every `WireTypeRef.named` in `btProtocol` (types and FFI exports) resolves to a declared type in `btProtocol.types`.
- **INV-CLK-01** (`machine-clause`, rung: `Proof`):
  `WorldClock.calendar` derives `totalDays` monotonically with respect to `current.millis`.
- **INV-CLK-02** (`machine-clause`, rung: `Proof`):
  `WorldClock.calendar` satisfies exact positional bounds and base reconstruction (`6` days/wk, `5` wks/mo, `3` mos/season, `4` seasons/yr, `14` yrs/gen).
- **INV-CLI-01** (`machine-clause`, rung: `Proof`):
  `allGlobalFlags` and `allSubcommands` exhaust every constructor with injective CLI tokens.
- **INV-CLI-02** (`machine-clause`, rung: `Proof`):
  `Cli.parseArgs` rejects any non-empty leading token outside `allKnownLeadingTokens` fail-closed.

## 3. Units, Transmuter, Wire Codec, Emitters, Targeting & CLI Machine (Wave 2)

- **INV-UNIT-01** (`machine-clause`, rung: `Proof`):
  `Units.calcRawImpact` heals on magic attacks against a same-primary-element defender and never heals on physical attacks.
- **INV-UNIT-02** (`machine-clause`, rung: `Proof`):
  Every legal `BattleUnit` (`Scient`, `Nescient`, or `mounted`) has strictly positive `maxHp` (`1 ≤ u.stats.maxHp.val`).
- **INV-XMT-01** (`machine-clause`, rung: `Proof`):
  `Transmuter.transmute` partitions every silo component exactly between `spent` and `remaining` with `produced = need`.
- **INV-XMT-02** (`machine-clause`, rung: `Proof`):
  `Transmuter.transmute` never creates elemental mass (`produced.weight ≤ spent.weight` and `spent.weight + remaining.weight = silo.weight`).
- **INV-WIRE-CODEC-01** (`machine-clause`, rung: `Proof`):
  Every `BattleCommand` round-trips losslessly through canonical CBOR (`decodeBattleCommandBytes (encodeBattleCommandBytes cmd) = .ok cmd`).
- **INV-WIRE-CODEC-02** (`machine-clause`, rung: `Proof`):
  Every `ServerEnvelope` round-trips losslessly through canonical CBOR (`decodeServerEnvelopeBytes (encodeServerEnvelopeBytes env) = .ok env`).
- **INV-EMIT-RS-01** (`machine-clause`, rung: `Proof`):
  `EquanimityEmitter.Rust.emitProtocol` is theorem-anchored, always emits non-empty Rust source, and embeds `PROTOCOL_VERSION` and `computeSchemaHash p`.
- **INV-EMIT-TS-01** (`machine-clause`, rung: `Proof`):
  `EquanimityEmitter.TypeScript.emitProtocol` is theorem-anchored and always emits non-empty strict TypeScript source.
- **INV-TGT-01** (`machine-clause`, rung: `Proof`):
  `Targeting.resolveTarget` guarantees weapon range/sextant/Bow-4-target/Wand-sextant-line invariants on every resolved target set.
- **INV-TGT-02** (`machine-clause`, rung: `Proof`):
  `Targeting.scaleImpactAmount` never amplifies single-hit impact above the raw calculated impact (`scaled ≤ raw`).
- **INV-CORE-01** (`machine-clause`, rung: `Proof`):
  Every effectful transition of `Equanimity.Machine.Chart.step` strictly decreases `MachineState.rank`, guaranteeing finite zero-fuel CLI termination.

## 4. Action Queue, World Gen, Stronghold, Contracts & Agent Market (Wave 3A)

- **INV-BQ-01** (`machine-clause`, rung: `Proof`):
  `Battle.Queue.sortQueue` preserves exact membership/length and produces a sorted `Pairwise leKey` action queue in `(weight, 255 - fieldPrimaryComp, squadSlot, side, unitId)` order.
- **INV-BQ-02** (`machine-clause`, rung: `Proof`):
  `Battle.Queue.removeUnit` and `replaceWithMount` guarantee removed dead units and mounted riders never remain in the action queue.
- **INV-GEN-01** (`machine-clause`, rung: `Proof`):
  `World.Gen.generateFieldTiles` emits exactly `217` tiles whose generated compositions all have primary element matching their quadrant.
- **INV-GEN-02** (`machine-clause`, rung: `Proof`):
  `World.Gen.generateWorld` balances field counts equally across all four `EFWI` quadrants.
- **INV-STR-01** (`machine-clause`, rung: `Proof`):
  `World.Stronghold.Silo.withdrawWithTransmute` never creates elemental mass (`produced.weight + remaining.weight ≤ stock.weight`).
- **INV-STR-02** (`machine-clause`, rung: `Proof`):
  `World.Stronghold.feedScients` never increases silo weight and never fabricates units outside the input garrison.
- **INV-CTR-01** (`machine-clause`, rung: `Proof`):
  `Contracts.validateProposal` rejects world participants and any contract touching defending squad units.
- **INV-CTR-02** (`machine-clause`, rung: `Proof`):
  `Contracts.requestBreak` rejects breaking an active contract before at least one game day has elapsed.
- **INV-AGT-01** (`machine-clause`, rung: `Proof`):
  `Agents.buyAgent` conserves stones across buyer, seller, and overflow while transferring ownership and resetting run/listing state.
- **INV-AGT-02** (`machine-clause`, rung: `Proof`):
  `Agents.billHostedAgentDay` halts any running world-hosted agent cleanly without mutating the silo when stones are insufficient.

## 5. Binary Tactics Reducer, Ecology, Visibility & Field Lifecycle (Wave 3B)

- **INV-BT-01** (`machine-clause`, rung: `Proof`):
  `Battle.Step.BattleState.step` rejects actions on ended battles (`battleAlreadyEnded`) and rejects duplicate movement within the same 2-action ply (`duplicateActionInPly`).
- **INV-BT-02** (`machine-clause`, rung: `Proof`):
  Reaching the 8th consecutive passed action in `BattleState.step` is proved to terminate the battle (`outcome ≠ .inProgress`).
- **INV-BT-03** (`machine-clause`, rung: `Proof`):
  `BattleState.toSnapshotView` preserves `matchId` and pins every emitted snapshot to the authoritative `btSchemaHash`.
- **INV-ECO-01** (`machine-clause`, rung: `Proof`):
  `World.Ecology.grazeOne` refuses stones whose primary element is the Nescient's opposite element (`refusedOpposite`).
- **INV-ECO-02** (`machine-clause`, rung: `Proof`):
  `World.Ecology.tickEcology` enforces stronghold capacity (`updated.nescients.length ≤ capacity`) while conserving total Nescient count across stayed and migrated populations.
- **INV-VIS-01** (`machine-clause`, rung: `Proof`):
  `World.Visibility.computeFieldVisibility` always grants `fullDetail` on every field owned by the viewer.
- **INV-VIS-02** (`machine-clause`, rung: `Proof`):
  Fields recorded in `historicallySeenFields` never revert to `hidden`, and visibility lattice join is commutative.
- **INV-FLD-01** (`machine-clause`, rung: `Proof`):
  `World.Field.AttackerQueue.enqueue` rejects peace-treaty blocks, self-attacks, and full queues (`cap = 6`), preserving exact queue length bounds.
- **INV-FLD-02** (`machine-clause`, rung: `Proof`):
  `World.Field.replantExpiredCrop` strictly conserves elemental weight when auto-replanting unharvested crops after one game year.

## 6. Battle Bot, World Reducer & FFI Dispatch (Wave 4)

- **INV-BOT-01** (`machine-clause`, rung: `Proof`):
  `Battle.Bot.runMatchSteps` preserves `matchId` across arbitrary step budgets and is a no-op on ended battles.
- **INV-BOT-02** (`machine-clause`, rung: `Proof`):
  `Battle.Bot.runSymmetryBalanceCheck` partitions every matchup outcome into `(attackerWins, defenderWins, worldWins, unresolved)` summing exactly to `totalMatches`.
- **INV-WLD-01** (`machine-clause`, rung: `Proof`):
  `World.Step.stepWorld` refuses events on ended worlds (`worldAlreadyEnded`) and preserves field count across `advanceDay` rollovers.
- **INV-WLD-02** (`machine-clause`, rung: `Proof`):
  `World.Step.stepWorld` grants `claimMajorityVictory` only to a non-world player holding strictly more than half of all fields.
- **INV-FFI-01** (`machine-clause`, rung: `Proof`):
  `Wire.Dispatch.dispatchCommand` accepts `btSchemaHash` with `handshakeOk` and rejects every mismatched schema digest fail-closed with `schemaMismatch`.

## 7. Domain Assumptions (`D` — External Boundaries)

- **DA-SQLITE-01** (`domain-assumption`, boundary: `SQLite`):
  SQLite WAL mode commits each single-actor event transaction atomically and durably before the Rust shell publishes the new immutable snapshot.
- **DA-CLOCK-01** (`domain-assumption`, boundary: `HostClock`):
  The Rust server stamps monotonic wall-clock `Timestamp` events at the shell boundary before passing them into the pure Lean reducer.
