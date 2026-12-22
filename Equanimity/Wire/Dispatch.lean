import Equanimity.Types.Values
import Equanimity.Algebra
import Equanimity.Hex
import Equanimity.Cbor
import Equanimity.Units
import Equanimity.Battle.Targeting
import Equanimity.Battle.Step
import Equanimity.Battle.Bot
import Equanimity.Wire.Schema
import Equanimity.Wire.Codec

/-!
  Pure CBOR command dispatcher and deterministic initial battle state
  (`Equanimity.Wire.Dispatch`).

  Routes decoded `BattleCommand` values through `Equanimity.Battle.Step`,
  encodes canonical `ServerEnvelope` responses via `Equanimity.Wire.Codec`,
  and provides pure state-table and replay helpers consumed by the thin
  `EquanimityShell.Ffi` boundary.
-/

namespace Equanimity.Wire.Dispatch

open Equanimity.Types.Values
open Equanimity.Algebra
open Equanimity.Hex
open Equanimity.Cbor
open Equanimity.Units
open Equanimity.Battle.Targeting
open Equanimity.Battle.Step
open Equanimity.Wire
open Equanimity.Wire.Codec

/-! ## 1. Internal Helpers -/

private def ne (s : String) (h : s ≠ "" := by decide) : NonEmptyText :=
  NonEmptyText.ofLiteral s h

private def defaultMatchId : FieldId :=
  FieldId.ofProof 1 (by decide)

private def mkStone (e f w i : Nat)
    (he : e ≤ maxElemVal := by decide)
    (hf : f ≤ maxElemVal := by decide)
    (hw : w ≤ maxElemVal := by decide)
    (hi : i ≤ maxElemVal := by decide) : Stone :=
  { earth := ElemVal.ofProof e he
    fire  := ElemVal.ofProof f hf
    wind  := ElemVal.ofProof w hw
    ice   := ElemVal.ofProof i hi }

private def mkHex (x y z : Int)
    (hx : -fieldRadius ≤ x ∧ x ≤ fieldRadius := by decide)
    (hy : -fieldRadius ≤ y ∧ y ≤ fieldRadius := by decide)
    (hz : -fieldRadius ≤ z ∧ z ≤ fieldRadius := by decide)
    (hsum : x + y + z = 0 := by decide) : HexCube :=
  { x := GridCoord.ofProof x hx
    y := GridCoord.ofProof y hy
    z := GridCoord.ofProof z hz
    sumZero := hsum }

private def mkScient
    (id : Nat) (owner : Nat) (primary : Element) (comp : Stone)
    (sex : UnitSex) (weapon : Weapon)
    (hid : 1 ≤ id ∧ id ≤ maxEntityId := by decide)
    (howner : owner ≤ maxEntityId := by decide)
    (hpos : 1 ≤ (comp.get primary).val := by decide)
    (hopp : (comp.get primary.opp).val = 0 := by decide)
    (hl : 2 * (comp.get primary.orthLeft).val ≤ (comp.get primary).val := by decide)
    (hr : 2 * (comp.get primary.orthRight).val ≤ (comp.get primary).val := by decide) : Scient :=
  { id           := UnitId.ofProof id hid
    owner        := PlayerId.ofProof owner howner
    primary      := primary
    comp         := comp
    sex          := sex
    weapon       := weapon
    primaryPos   := hpos
    oppZero      := hopp
    orthLeftCap  := hl
    orthRightCap := hr }

private def placeScient
    (s : Scient) (side : BattleSide) (pos : HexCube)
    (facing : Direction) (slot : Nat)
    (hslot : slot < maxSquadSize := by decide) : PlacedUnit :=
  let bu := BattleUnit.scient s
  { unit      := bu
    side      := side
    pos       := pos
    facing    := facing
    hp        := bu.stats.maxHp
    squadSlot := SquadSlot.ofProof slot hslot }

private def mkNescient
    (id : Nat) (owner : Nat) (primary : Element) (comp : Stone) (sex : UnitSex)
    (hid : 1 ≤ id ∧ id ≤ maxEntityId := by decide)
    (howner : owner ≤ maxEntityId := by decide)
    (hpos : 1 ≤ (comp.get primary).val := by decide)
    (hopp : (comp.get primary.opp).val = 0 := by decide)
    (hone : (comp.get primary.orthLeft).val = 0 ∨ (comp.get primary.orthRight).val = 0 := by decide)
    (hl : (comp.get primary.orthLeft).val ≤ (comp.get primary).val := by decide)
    (hr : (comp.get primary.orthRight).val ≤ (comp.get primary).val := by decide) : Nescient :=
  { id            := UnitId.ofProof id hid
    owner         := PlayerId.ofProof owner howner
    primary       := primary
    comp          := comp
    sex           := sex
    species       := NescientSpecies.classify primary comp
    primaryPos    := hpos
    oppZero       := hopp
    atMostOneOrth := hone
    orthLeftCap   := hl
    orthRightCap  := hr }

private def placeWildNescient
    (n : Nescient) (pos : HexCube) (facing : Direction) (slot : Nat)
    (hslot : slot < maxSquadSize := by decide) : PlacedUnit :=
  let bu := BattleUnit.wildNescient n
  { unit      := bu
    side      := .attacker
    pos       := pos
    facing    := facing
    hp        := bu.stats.maxHp
    squadSlot := SquadSlot.ofProof slot hslot }

/-! ## 2. Deterministic Initial Battle State -/

private def elemClamp (n : Nat) : ElemVal :=
  if h : n ≤ maxElemVal then ElemVal.ofProof n h
  else ElemVal.ofProof maxElemVal (by decide)

private def demoTileComp (h : HexCube) : Stone :=
  let ax := h.x.val.natAbs
  let ay := h.y.val.natAbs
  let az := h.z.val.natAbs
  let ring := max ax (max ay az)
  -- Deterministic undulating terrain ridges & valleys so every tile has clear visual & tactical contrast
  let ridge := ((ax * 5 + ay * 3 + az * 7) % 5) * 14
  let isValley := ring ≥ 3 && ((ax + az * 2) % 4 == 0)
  -- Central luminous nexus (ring 0..2): all 4 elements converge into tall high-defense white/prismatic monoliths
  let centerBoost := if ring ≤ 1 then 150 else if ring == 2 then 85 else 0
  -- 4 pure elemental quadrant/lobe concentrations (opposites stay near 0 outside center so colors stay vivid!)
  let eLobe := if h.x.val < 0 then 95 + ax * 22 + ridge else if h.x.val == 0 && h.y.val > 0 then 70 else 0
  let wLobe := if h.x.val > 0 then 95 + ax * 22 + ridge else if h.x.val == 0 && h.y.val < 0 then 70 else 0
  let fLobe := if h.z.val > 0 then 95 + az * 22 + ridge else if h.z.val == 0 && h.y.val < 0 then 65 else 0
  let iLobe := if h.z.val < 0 then 95 + az * 22 + ridge else if h.z.val == 0 && h.y.val > 0 then 65 else 0
  let scale (n : Nat) : Nat := if isValley then n / 4 else n
  { earth := elemClamp (scale (centerBoost + eLobe))
    fire  := elemClamp (scale (centerBoost + fLobe))
    wind  := elemClamp (scale (centerBoost + wLobe))
    ice   := elemClamp (scale (centerBoost + iLobe)) }

private def demoTiles : List BattleTile :=
  allFieldHexes.map (fun h => { pos := h, comp := demoTileComp h })

private def demoUnits : List PlacedUnit :=
  let atkEarth : Scient :=
    mkScient 1 1 .earth (mkStone 80 20 0 10) .female
      { kind := .sword, primary := .earth, comp := mkStone 40 10 0 0 }
  let atkFire : Scient :=
    mkScient 2 1 .fire (mkStone 20 80 10 0) .male
      { kind := .wand, primary := .fire, comp := mkStone 10 40 0 0 }
  let defWind : Scient :=
    mkScient 3 2 .wind (mkStone 0 10 80 20) .female
      { kind := .glove, primary := .wind, comp := mkStone 0 0 40 10 }
  let defIce : Scient :=
    mkScient 4 2 .ice (mkStone 10 0 20 80) .male
      { kind := .bow, primary := .ice, comp := mkStone 0 0 10 40 }
  let wildEarth : Nescient :=
    mkNescient 5 0 .earth (mkStone 100 30 0 0) .male
  [ placeScient atkEarth .attacker (mkHex (-3)   3   0)  .southeast 0
  , placeScient atkFire  .attacker (mkHex (-3)   2   1)  .northeast 1
  , placeScient defWind  .defender (mkHex   3  (-3)  0)  .northwest 0
  , placeScient defIce   .defender (mkHex   3  (-2) (-1)) .southwest 1
  , placeWildNescient wildEarth (mkHex 0 (-2) 2) .south 2 ]

/-- Deterministic valid initial 2v2 Binary Tactics battle for any match identifier. -/
def defaultDemoBattle (matchId : FieldId) : BattleState :=
  BattleState.init matchId .earth demoTiles demoUnits

/-! ## 3. Closed Error-to-Wire-Refusal Mapping -/

private def targetErrorReason : TargetError → NonEmptyText
  | .wrongRequestForWeapon => ne "wrong request for weapon"
  | .outOfRange            => ne "target out of range"
  | .wrongSextant          => ne "target in wrong sextant"
  | .tooManyBowTargets     => ne "too many bow targets"
  | .duplicateBowTarget    => ne "duplicate bow target"
  | .sameHexAsOrigin       => ne "target cannot be origin hex"

/-- Map a closed `BattleError` into its canonical wire refusal. -/
def battleErrorToWireRefusal : BattleError → WireRefusal
  | .battleAlreadyEnded         => .battleEnded
  | .noActiveUnit               => .illegalAction (ne "no active unit")
  | .notActiveUnit expected     => .notYourTurn expected
  | .duplicateActionInPly       => .illegalAction (ne "duplicate action in ply")
  | .destinationOutOfMoveRange  => .illegalAction (ne "destination out of move range")
  | .destinationOccupied        => .illegalAction (ne "destination occupied")
  | .targetError te             => .illegalAction (targetErrorReason te)
  | .noTargetAtHex              => .illegalAction (ne "no target at hex")
  | .mountTargetNotWildNescient => .illegalAction (ne "mount target is not a wild nescient")
  | .mountRequiresScient        => .illegalAction (ne "mount requires a scient")

private def cborErrorReason : CborError → NonEmptyText
  | .unexpectedEof          => ne "cbor unexpected eof"
  | .unsupportedMajor       => ne "cbor unsupported major type"
  | .nonCanonicalLength     => ne "cbor non-canonical length"
  | .trailingBytes          => ne "cbor trailing bytes"
  | .valueOutOfRange        => ne "cbor value out of range"
  | .mapKeyNotText          => ne "cbor map key not text"
  | .duplicateOrUnsortedKey => ne "cbor duplicate or unsorted map key"

private def codecErrorReason : WireCodecError → NonEmptyText
  | .cbor e                  => cborErrorReason e
  | .unexpectedShape field   => NonEmptyText.prependLiteral "unexpected shape for " field.raw
  | .unknownTag tag          => NonEmptyText.prependLiteral "unknown tag: " tag.raw
  | .invalidFieldValue field => NonEmptyText.prependLiteral "invalid value for " field.raw

/-! ## 4. Canonical CBOR Encoding Fallback -/

private def fallbackInvalidCommandBytes : PayloadBytes :=
  let bs := Cbor.encode (encodeServerEnvelope (.refusal (.invalidCommand (ne "invalid command"))))
  let ba := ByteArray.mk bs.toArray
  if h : ba.size ≤ maxPayloadBytes then
    PayloadBytes.ofProof ba h
  else
    PayloadBytes.empty

private def encodeEnvelopeBytes (env : ServerEnvelope) : PayloadBytes :=
  match encodeServerEnvelopeBytes env with
  | .ok pb   => pb
  | .error _ => fallbackInvalidCommandBytes

/-- Canonical CBOR `WireRefusal.invalidCommand` bytes for payloads exceeding `maxPayloadBytes`. -/
def invalidPayloadBytes : PayloadBytes :=
  encodeEnvelopeBytes (.refusal (.invalidCommand (ne "payload exceeds maximum size")))

/-! ## 5. Pure Command Dispatch and Replay -/

private def dispatchHandshake (st : BattleState) (expected actual : SchemaHash) :
    BattleState × ServerEnvelope :=
  match decide (actual = expected) with
  | true  => (st, .handshakeOk expected)
  | false => (st, .refusal (.schemaMismatch expected actual))

/-- Dispatch a single decoded `BattleCommand` against `st`, returning updated state and envelope. -/
def dispatchCommand (st : BattleState) (cmd : BattleCommand) : BattleState × ServerEnvelope :=
  match cmd with
  | .handshake h =>
    dispatchHandshake st btSchemaHash h
  | .syncSince _ _ =>
    (st, .snapshot st.toSnapshotView)
  | .tickTimeout _ _ =>
    let st' := BattleState.applyTimeout st
    (st', .snapshot st'.toSnapshotView)
  | .submitAction _ actor action =>
    match BattleState.step st actor action with
    | .ok st'    => (st', .snapshot st'.toSnapshotView)
    | .error err => (st, .refusal (battleErrorToWireRefusal err))
  | .previewAction _ actor action =>
    match BattleState.previewAction st actor action with
    | .ok view   => (st, .actionPreview view)
    | .error err => (st, .refusal (battleErrorToWireRefusal err))
  | .suggestBotAction _ actor =>
    let act := Equanimity.Battle.Bot.chooseBotAction st actor
    (st, .botSuggestion actor act)

/-- Decode one canonical CBOR `BattleCommand`, dispatch it on `st`, and encode the `ServerEnvelope`. -/
def dispatchCommandCbor (st : BattleState) (cmdBytes : PayloadBytes) : BattleState × PayloadBytes :=
  match decodeBattleCommandBytes cmdBytes with
  | .error err => (st, encodeEnvelopeBytes (.refusal (.invalidCommand (codecErrorReason err))))
  | .ok cmd =>
    let (st', env) := dispatchCommand st cmd
    (st', encodeEnvelopeBytes env)

private def decodeCommandsList : List CborVal → Except WireCodecError (List BattleCommand)
  | [] => .ok []
  | v :: vs =>
    match decodeBattleCommand v, decodeCommandsList vs with
    | .ok c, .ok cs => .ok (c :: cs)
    | .error e, _ => .error e
    | .ok _, .error e => .error e

private def decodeCommandsArray (cmdsBytes : PayloadBytes) :
    Except WireCodecError (List BattleCommand) :=
  match Cbor.decodeBytes cmdsBytes with
  | .error e => .error (.cbor e)
  | .ok (.array items) => decodeCommandsList items
  | .ok (.uint _) | .ok (.neg _) | .ok (.bytes _) | .ok (.text _)
  | .ok (.map _) | .ok (.bool _) | .ok .null =>
    .error (.unexpectedShape (ne "BattleCommand[]"))

private def foldCommands (st : BattleState) (last : ServerEnvelope) :
    List BattleCommand → BattleState × ServerEnvelope
  | [] => (st, last)
  | cmd :: rest =>
    let (st', env) := dispatchCommand st cmd
    foldCommands st' env rest

/-- Decode a canonical CBOR array of `BattleCommand`s, fold from `defaultDemoBattle matchId`, and encode the resulting `ServerEnvelope`. -/
def replayCommandsCbor (matchId : FieldId) (cmdsBytes : PayloadBytes) : PayloadBytes :=
  match decodeCommandsArray cmdsBytes with
  | .error err => encodeEnvelopeBytes (.refusal (.invalidCommand (codecErrorReason err)))
  | .ok cmds =>
    let init := defaultDemoBattle matchId
    let (_, env) := foldCommands init (.snapshot init.toSnapshotView) cmds
    encodeEnvelopeBytes env

/-! ## 6. Pure State-Table Helpers for `EquanimityShell.Ffi` -/

private def commandMatchId? : BattleCommand → Option FieldId
  | .submitAction matchId _ _   => some matchId
  | .previewAction matchId _ _  => some matchId
  | .suggestBotAction matchId _ => some matchId
  | .tickTimeout matchId _      => some matchId
  | .syncSince matchId _        => some matchId
  | .handshake _                => none

private def firstMatchId : List BattleCommand → FieldId
  | [] => defaultMatchId
  | cmd :: rest =>
    match commandMatchId? cmd with
    | some mid => mid
    | none     => firstMatchId rest

private def lookupBattle : List (FieldId × BattleState) → FieldId → BattleState
  | [], matchId => defaultDemoBattle matchId
  | (k, v) :: rest, matchId =>
    if k = matchId then v else lookupBattle rest matchId

private def upsertBattle :
    List (FieldId × BattleState) → FieldId → BattleState → List (FieldId × BattleState)
  | [], matchId, st => [(matchId, st)]
  | (k, v) :: rest, matchId, st =>
    if k = matchId then (k, st) :: rest else (k, v) :: upsertBattle rest matchId st

/-- Pure state-table step entrypoint invoked by `EquanimityShell.Ffi.leanStepBattle`. -/
def stepBattleTable
    (states : List (FieldId × BattleState)) (cmdBytes : PayloadBytes) :
    List (FieldId × BattleState) × PayloadBytes :=
  match decodeBattleCommandBytes cmdBytes with
  | .error err =>
    (states, encodeEnvelopeBytes (.refusal (.invalidCommand (codecErrorReason err))))
  | .ok cmd =>
    match commandMatchId? cmd with
    | none =>
      let (_, env) := dispatchCommand (defaultDemoBattle defaultMatchId) cmd
      (states, encodeEnvelopeBytes env)
    | some matchId =>
      let st := lookupBattle states matchId
      let (st', env) := dispatchCommand st cmd
      (upsertBattle states matchId st', encodeEnvelopeBytes env)

/-- Pure replay entrypoint selecting `matchId` from the first match-scoped command in `cmdsBytes`. -/
def replayCommandsAuto (cmdsBytes : PayloadBytes) : PayloadBytes :=
  match decodeCommandsArray cmdsBytes with
  | .error err => encodeEnvelopeBytes (.refusal (.invalidCommand (codecErrorReason err)))
  | .ok cmds =>
    let init := defaultDemoBattle (firstMatchId cmds)
    let (_, env) := foldCommands init (.snapshot init.toSnapshotView) cmds
    encodeEnvelopeBytes env

/-! ## 7. Co-located Kernel Proofs (`INV-FFI-01`) -/

private theorem dispatchHandshake_eq (st : BattleState) (expected : SchemaHash) :
    dispatchHandshake st expected expected = (st, .handshakeOk expected) := by
  unfold dispatchHandshake
  rw [decide_eq_true rfl]

private theorem dispatchHandshake_ne (st : BattleState) (expected actual : SchemaHash)
    (hne : actual ≠ expected) :
    dispatchHandshake st expected actual = (st, .refusal (.schemaMismatch expected actual)) := by
  unfold dispatchHandshake
  rw [decide_eq_false hne]

/-- Enforces: INV-FFI-01 -/
theorem dispatchCommand_handshake_matches (st : BattleState) :
    dispatchCommand st (.handshake btSchemaHash) = (st, .handshakeOk btSchemaHash) :=
  dispatchHandshake_eq st btSchemaHash

/-- Enforces: INV-FFI-01 -/
theorem dispatchCommand_handshake_mismatch
    (st : BattleState) (h : SchemaHash) (hne : h ≠ btSchemaHash) :
    dispatchCommand st (.handshake h) = (st, .refusal (.schemaMismatch btSchemaHash h)) :=
  dispatchHandshake_ne st btSchemaHash h hne

/-- Enforces: INV-BT-PREVIEW-01 (Read-only preview can never mutate battle state) -/
theorem dispatchCommand_preview_preserves_state
    (st : BattleState) (matchId : FieldId) (actor : UnitId) (action : PlyAction) :
    (dispatchCommand st (.previewAction matchId actor action)).1 = st := by
  unfold dispatchCommand
  dsimp only
  cases BattleState.previewAction st actor action <;> rfl

/-- Enforces: INV-BT-BOT-01 (Read-only bot suggestion can never mutate battle state) -/
theorem dispatchCommand_suggestBot_preserves_state
    (st : BattleState) (matchId : FieldId) (actor : UnitId) :
    (dispatchCommand st (.suggestBotAction matchId actor)).1 = st := rfl

end Equanimity.Wire.Dispatch
