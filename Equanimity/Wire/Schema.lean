import Equanimity.Types.Values
import Equanimity.Types.NonEmpty
import Equanimity.Algebra
import Equanimity.Hex

/-!
  Authoritative wire protocol schema for Binary Tactics (`Equanimity.Wire.Schema`).
  Defines the closed schema IR consumed by target emitters, the Binary Tactics
  Vertical Slice 1 protocol (`btProtocol`), matching closed Lean wire data types,
  deterministic 64-hex-char `SCHEMA_HASH` computation, and kernel proofs for
  type-name uniqueness (`INV-WIRE-01`) and closed type references (`INV-WIRE-02`).
-/

namespace Equanimity.Wire

open Equanimity.Types
open Equanimity.Types.Values
open Equanimity.Algebra
open Equanimity.Hex

/-! ## 1. Schema IR -/

/-- Concept: Every WirePrim is a closed primitive wire field type. -/
inductive WirePrim where
  | u8
  | u16
  | u32
  | u64
  | i16
  | text
  | bytes
  | schemaHash
  deriving Repr, BEq, DecidableEq

/-- Concept: Every WireTypeRef is a closed reference to a wire type. -/
inductive WireTypeRef where
  | prim (p : WirePrim)
  | named (name : NonEmptyText)
  | list (elem : WireTypeRef)
  deriving Repr, BEq, DecidableEq

/-- Concept: Every WireField is a named typed field in a wire record or variant. -/
structure WireField where
  name : NonEmptyText
  ty   : WireTypeRef
  deriving Repr, BEq, DecidableEq

/-- Concept: Every WireVariant is a tagged variant of a wire sum type. -/
structure WireVariant where
  tag    : NonEmptyText
  fields : List WireField
  deriving Repr, BEq, DecidableEq

/-- Concept: Every WireTypeBody is a closed body definition for a wire type. -/
inductive WireTypeBody where
  | record (fields : List WireField)
  | sum (variants : NonEmpty WireVariant)
  deriving Repr, BEq, DecidableEq

/-- Concept: Every WireTypeDef is a named wire type definition in a protocol schema. -/
structure WireTypeDef where
  name : NonEmptyText
  body : WireTypeBody
  deriving Repr, BEq, DecidableEq

/-- Concept: Every WireFfiFn is an exported FFI function signature in a protocol schema. -/
structure WireFfiFn where
  name    : NonEmptyText
  argType : WireTypeRef
  retType : WireTypeRef
  deriving Repr, BEq, DecidableEq

/-- Concept: Every WireProtocol is a closed wire schema containing types and FFI exports. -/
structure WireProtocol where
  version : NonEmptyText
  types   : NonEmpty WireTypeDef
  ffiFns  : NonEmpty WireFfiFn
  deriving Repr, BEq, DecidableEq

/-! ## 2. Authoritative Binary Tactics Protocol (`btProtocol`) -/

private def nt (s : String) (h : s ≠ "" := by decide) : NonEmptyText :=
  NonEmptyText.ofLiteral s h

private def primRef (p : WirePrim) : WireTypeRef :=
  .prim p

private def namedRef (s : String) (h : s ≠ "" := by decide) : WireTypeRef :=
  .named (nt s h)

private def listRef (r : WireTypeRef) : WireTypeRef :=
  .list r

private def fld (s : String) (ty : WireTypeRef) (h : s ≠ "" := by decide) : WireField :=
  { name := nt s h, ty := ty }

private def unitVariant (s : String) (h : s ≠ "" := by decide) : WireVariant :=
  { tag := nt s h, fields := [] }

private def varDef (s : String) (fields : List WireField) (h : s ≠ "" := by decide) : WireVariant :=
  { tag := nt s h, fields := fields }

private def recordDef (s : String) (fields : List WireField) (h : s ≠ "" := by decide) : WireTypeDef :=
  { name := nt s h, body := .record fields }

private def sumDef (s : String) (variants : NonEmpty WireVariant) (h : s ≠ "" := by decide) : WireTypeDef :=
  { name := nt s h, body := .sum variants }

private def ffiDef (s : String) (argType retType : WireTypeRef) (h : s ≠ "" := by decide) : WireFfiFn :=
  { name := nt s h, argType := argType, retType := retType }

/-- Authoritative Binary Tactics Vertical Slice 1 wire protocol specification. -/
def btProtocol : WireProtocol :=
  { version := nt "1.0.0"
    types :=
      { head :=
          sumDef "Element"
            { head := unitVariant "earth"
              tail := [unitVariant "fire", unitVariant "wind", unitVariant "ice"] }
        tail :=
          [ sumDef "Direction"
              { head := unitVariant "north"
                tail :=
                  [ unitVariant "northeast"
                  , unitVariant "southeast"
                  , unitVariant "south"
                  , unitVariant "southwest"
                  , unitVariant "northwest" ] }
          , sumDef "WeaponKind"
              { head := unitVariant "sword"
                tail := [unitVariant "bow", unitVariant "glove", unitVariant "wand"] }
          , recordDef "StoneDto"
              [ fld "earth" (primRef .u8)
              , fld "fire"  (primRef .u8)
              , fld "wind"  (primRef .u8)
              , fld "ice"   (primRef .u8) ]
          , recordDef "HexDto"
              [ fld "x" (primRef .i16)
              , fld "y" (primRef .i16)
              , fld "z" (primRef .i16) ]
          , sumDef "BattleSide"
              { head := unitVariant "attacker"
                tail := [unitVariant "defender"] }
          , sumDef "BattleUnitKind"
              { head := unitVariant "scient"
                tail := [unitVariant "wildNescient", unitVariant "mounted"] }
          , recordDef "BattleUnitView"
              [ fld "id"        (primRef .u64)
              , fld "owner"     (primRef .u64)
              , fld "side"      (namedRef "BattleSide")
              , fld "kind"      (namedRef "BattleUnitKind")
              , fld "weapon"    (namedRef "WeaponKind")
              , fld "primary"   (namedRef "Element")
              , fld "comp"      (namedRef "StoneDto")
              , fld "hp"        (primRef .u32)
              , fld "maxHp"     (primRef .u32)
              , fld "weight"    (primRef .u16)
              , fld "pos"       (namedRef "HexDto")
              , fld "facing"    (namedRef "Direction")
              , fld "squadSlot" (primRef .u8) ]
          , sumDef "PlyAction"
              { head := varDef "move" [fld "dest" (namedRef "HexDto")]
                tail :=
                  [ varDef "targetSingle" [fld "target" (namedRef "HexDto")]
                  , varDef "targetBow"
                      [ fld "dir"     (namedRef "Direction")
                      , fld "targets" (listRef (namedRef "HexDto")) ]
                  , varDef "mount" [fld "nescientHex" (namedRef "HexDto")]
                  , unitVariant "pass"
                  , unitVariant "retreat"
                  , unitVariant "surrender" ] }
          , sumDef "BattleCommand"
              { head :=
                  varDef "submitAction"
                    [ fld "matchId" (primRef .u64)
                    , fld "actor"   (primRef .u64)
                    , fld "action"  (namedRef "PlyAction") ]
                tail :=
                  [ varDef "tickTimeout"
                      [ fld "matchId" (primRef .u64)
                      , fld "nowMs"   (primRef .u64) ]
                  , varDef "syncSince"
                      [ fld "matchId"  (primRef .u64)
                      , fld "sinceSeq" (primRef .u64) ]
                  , varDef "handshake"
                      [ fld "schemaHash" (primRef .schemaHash) ]
                  , varDef "previewAction"
                      [ fld "matchId" (primRef .u64)
                      , fld "actor"   (primRef .u64)
                      , fld "action"  (namedRef "PlyAction") ]
                  , varDef "suggestBotAction"
                      [ fld "matchId" (primRef .u64)
                      , fld "actor"   (primRef .u64) ] ] }
          , sumDef "ImpactKind"
              { head := unitVariant "damage"
                tail := [unitVariant "heal"] }
          , recordDef "DotTicketView"
              [ fld "targetId"  (primRef .u64)
              , fld "kind"      (namedRef "ImpactKind")
              , fld "amount"    (primRef .u32)
              , fld "remaining" (primRef .u8) ]
          , recordDef "UnitImpactPreview"
              [ fld "unitId"     (primRef .u64)
              , fld "pos"        (namedRef "HexDto")
              , fld "kind"       (namedRef "ImpactKind")
              , fld "amount"     (primRef .u32)
              , fld "turns"      (primRef .u8)
              , fld "prevHp"     (primRef .u32)
              , fld "nextHp"     (primRef .u32)
              , fld "tileWeight" (primRef .u16) ]
          , recordDef "ActionPreviewView"
              [ fld "matchId"       (primRef .u64)
              , fld "seq"           (primRef .u64)
              , fld "actor"         (primRef .u64)
              , fld "action"        (namedRef "PlyAction")
              , fld "affectedHexes" (listRef (namedRef "HexDto"))
              , fld "impacts"       (listRef (namedRef "UnitImpactPreview")) ]
          , sumDef "BattleOutcomeDto"
              { head := unitVariant "inProgress"
                tail :=
                  [ unitVariant "attackerWins"
                  , unitVariant "defenderWins"
                  , unitVariant "worldWins" ] }
          , sumDef "PlyPhaseDto"
              { head := unitVariant "firstAction"
                tail :=
                  [ varDef "secondAction"
                      [ fld "unitId"    (primRef .u64)
                      , fld "firstKind" (primRef .text) ] ] }
          , recordDef "TileView"
              [ fld "pos"  (namedRef "HexDto")
              , fld "comp" (namedRef "StoneDto") ]
          , recordDef "BattleSnapshotView"
              [ fld "matchId"      (primRef .u64)
              , fld "seq"          (primRef .u64)
              , fld "schemaHash"   (primRef .schemaHash)
              , fld "fieldPrimary" (namedRef "Element")
              , fld "phase"        (namedRef "PlyPhaseDto")
              , fld "outcome"      (namedRef "BattleOutcomeDto")
              , fld "passStreak"   (primRef .u8)
              , fld "stallTurns"   (primRef .u8)
              , fld "actionQueue"  (listRef (primRef .u64))
              , fld "units"        (listRef (namedRef "BattleUnitView"))
              , fld "tiles"        (listRef (namedRef "TileView"))
              , fld "dots"         (listRef (namedRef "DotTicketView"))
              , fld "legalMoves"   (listRef (namedRef "HexDto"))
              , fld "legalTargets" (listRef (namedRef "HexDto"))
              , fld "legalMounts"  (listRef (namedRef "HexDto")) ]
          , sumDef "WireRefusal"
              { head :=
                  varDef "schemaMismatch"
                    [ fld "expected" (primRef .schemaHash)
                    , fld "actual"   (primRef .schemaHash) ]
                tail :=
                  [ varDef "invalidCommand" [fld "reason" (primRef .text)]
                  , varDef "illegalAction"  [fld "reason" (primRef .text)]
                  , varDef "notYourTurn"    [fld "activeUnit" (primRef .u64)]
                  , unitVariant "battleEnded" ] }
          , sumDef "ServerEnvelope"
              { head := varDef "handshakeOk" [fld "schemaHash" (primRef .schemaHash)]
                tail :=
                  [ varDef "snapshot" [fld "view" (namedRef "BattleSnapshotView")]
                  , varDef "actionPreview" [fld "view" (namedRef "ActionPreviewView")]
                  , varDef "botSuggestion"
                      [ fld "actor"  (primRef .u64)
                      , fld "action" (namedRef "PlyAction") ]
                  , varDef "refusal"  [fld "err"  (namedRef "WireRefusal")] ] }
          ] }
    ffiFns :=
      { head := ffiDef "equanimity_schema_hash" (primRef .bytes) (primRef .schemaHash)
        tail :=
          [ ffiDef "equanimity_step_battle"
              (namedRef "BattleCommand")
              (namedRef "ServerEnvelope")
          , ffiDef "equanimity_replay_battle"
              (listRef (namedRef "BattleCommand"))
              (namedRef "ServerEnvelope") ] } }

/-! ## 3. Closed Lean Wire Data Types -/

/-- Concept: Every WeaponKind is a closed weapon classification on the wire. -/
inductive WeaponKind where
  | sword
  | bow
  | glove
  | wand
  deriving Repr, BEq, DecidableEq

/-- Concept: Every StoneDto is a four-element stone composition transfer value. -/
structure StoneDto where
  earth : ElemVal
  fire  : ElemVal
  wind  : ElemVal
  ice   : ElemVal
  deriving Repr, BEq, DecidableEq

/-- Concept: Every HexDto is an in-bounds hexagonal grid coordinate transfer value. -/
structure HexDto where
  x : GridCoord
  y : GridCoord
  z : GridCoord
  deriving Repr, BEq, DecidableEq

/-- Concept: Every BattleSide is a closed combatant team identifier on the wire. -/
inductive BattleSide where
  | attacker
  | defender
  deriving Repr, BEq, DecidableEq

/-- Concept: Every BattleUnitKind is a closed battle unit representation tag on the wire. -/
inductive BattleUnitKind where
  | scient
  | wildNescient
  | mounted
  deriving Repr, BEq, DecidableEq

/-- Concept: Every BattleUnitView is a serialized snapshot of a single battle unit. -/
structure BattleUnitView where
  id        : UnitId
  owner     : PlayerId
  side      : BattleSide
  kind      : BattleUnitKind
  weapon    : WeaponKind
  primary   : Element
  comp      : StoneDto
  hp        : StatVal
  maxHp     : StatVal
  weight    : WeightVal
  pos       : HexDto
  facing    : Direction
  squadSlot : SquadSlot
  deriving Repr, BEq, DecidableEq

/-- Concept: Every PlyAction is a closed player combat action payload on the wire. -/
inductive PlyAction where
  | move (dest : HexDto)
  | targetSingle (target : HexDto)
  | targetBow (dir : Direction) (targets : List HexDto)
  | mount (nescientHex : HexDto)
  | pass
  | retreat
  | surrender
  deriving Repr, BEq, DecidableEq

/-- Concept: Every BattleCommand is a closed client-to-engine command envelope on the wire. -/
inductive BattleCommand where
  | submitAction (matchId : FieldId) (actor : UnitId) (action : PlyAction)
  | tickTimeout (matchId : FieldId) (nowMs : Timestamp)
  | syncSince (matchId : FieldId) (sinceSeq : ActionCount)
  | handshake (schemaHash : SchemaHash)
  | previewAction (matchId : FieldId) (actor : UnitId) (action : PlyAction)
  | suggestBotAction (matchId : FieldId) (actor : UnitId)
  deriving Repr, BEq, DecidableEq

/-- Concept: Every ImpactKind is a closed combat impact polarity on the wire. -/
inductive ImpactKind where
  | damage
  | heal
  deriving Repr, BEq, DecidableEq

/-- Concept: Every DotTicketView is a serialized pending damage-over-time or heal-over-time ticket. -/
structure DotTicketView where
  targetId  : UnitId
  kind      : ImpactKind
  amount    : StatVal
  remaining : DotRemaining
  deriving Repr, BEq, DecidableEq

/-- Concept: Every UnitImpactPreview is the exact engine-computed combat impact on one affected unit. -/
structure UnitImpactPreview where
  unitId     : UnitId
  pos        : HexDto
  kind       : ImpactKind
  amount     : StatVal
  turns      : DotRemaining
  prevHp     : StatVal
  nextHp     : StatVal
  tileWeight : WeightVal
  deriving Repr, BEq, DecidableEq

/-- Concept: Every ActionPreviewView is a read-only engine projection of affected hexes and per-unit impacts for an action. -/
structure ActionPreviewView where
  matchId       : FieldId
  seq           : ActionCount
  actor         : UnitId
  action        : PlyAction
  affectedHexes : List HexDto
  impacts       : List UnitImpactPreview
  deriving Repr, BEq, DecidableEq

/-- Concept: Every BattleOutcomeDto is a closed match termination status on the wire. -/
inductive BattleOutcomeDto where
  | inProgress
  | attackerWins
  | defenderWins
  | worldWins
  deriving Repr, BEq, DecidableEq

/-- Concept: Every PlyPhaseDto is a closed within-ply action phase indicator on the wire. -/
inductive PlyPhaseDto where
  | firstAction
  | secondAction (unitId : UnitId) (firstKind : NonEmptyText)
  deriving Repr, BEq, DecidableEq

/-- Concept: Every TileView is a serialized snapshot of a single battle hex tile. -/
structure TileView where
  pos  : HexDto
  comp : StoneDto
  deriving Repr, BEq, DecidableEq

/-- Concept: Every BattleSnapshotView is a serialized state snapshot of a Binary Tactics battle. -/
structure BattleSnapshotView where
  matchId      : FieldId
  seq          : ActionCount
  schemaHash   : SchemaHash
  fieldPrimary : Element
  phase        : PlyPhaseDto
  outcome      : BattleOutcomeDto
  passStreak   : PassStreak
  stallTurns   : StallTurns
  actionQueue  : List UnitId
  units        : List BattleUnitView
  tiles        : List TileView
  dots         : List DotTicketView
  legalMoves   : List HexDto
  legalTargets : List HexDto
  legalMounts  : List HexDto
  deriving Repr, BEq, DecidableEq

/-- Concept: Every WireRefusal is a closed protocol or rule refusal returned by the engine. -/
inductive WireRefusal where
  | schemaMismatch (expected : SchemaHash) (actual : SchemaHash)
  | invalidCommand (reason : NonEmptyText)
  | illegalAction (reason : NonEmptyText)
  | notYourTurn (activeUnit : UnitId)
  | battleEnded
  deriving Repr, BEq, DecidableEq

/-- Concept: Every ServerEnvelope is a closed engine-to-client response envelope on the wire. -/
inductive ServerEnvelope where
  | handshakeOk (schemaHash : SchemaHash)
  | snapshot (view : BattleSnapshotView)
  | actionPreview (view : ActionPreviewView)
  | botSuggestion (actor : UnitId) (action : PlyAction)
  | refusal (err : WireRefusal)
  deriving Repr, BEq, DecidableEq

/-! ## 4. Deterministic 64-hex-char `SCHEMA_HASH` -/

private def lpToken (tag : String) (s : String) : String :=
  tag ++ ":" ++ toString s.utf8ByteSize ++ ":" ++ s ++ ";"

private def serializePrim : WirePrim → String
  | .u8         => "u8"
  | .u16        => "u16"
  | .u32        => "u32"
  | .u64        => "u64"
  | .i16        => "i16"
  | .text       => "text"
  | .bytes      => "bytes"
  | .schemaHash => "schemaHash"

private def serializeTypeRef : WireTypeRef → String
  | .prim p     => lpToken "prim" (serializePrim p)
  | .named name => lpToken "named" name.raw
  | .list elem  => lpToken "list" (serializeTypeRef elem)

private def serializeField (f : WireField) : String :=
  lpToken "F" (lpToken "N" f.name.raw ++ serializeTypeRef f.ty)

private def serializeVariant (v : WireVariant) : String :=
  lpToken "V" (lpToken "T" v.tag.raw ++ String.join (v.fields.map serializeField))

private def serializeTypeBody : WireTypeBody → String
  | .record fields => lpToken "R" (String.join (fields.map serializeField))
  | .sum variants  => lpToken "S" (String.join (variants.toList.map serializeVariant))

private def serializeTypeDef (d : WireTypeDef) : String :=
  lpToken "D" (lpToken "N" d.name.raw ++ serializeTypeBody d.body)

private def serializeFfiFn (fn : WireFfiFn) : String :=
  lpToken "E" (lpToken "N" fn.name.raw ++ serializeTypeRef fn.argType ++ serializeTypeRef fn.retType)

/-- Canonical length-prefixed serialization of a `WireProtocol`. -/
def canonicalSerialize (p : WireProtocol) : String :=
  lpToken "P" (lpToken "V" p.version.raw)
    ++ lpToken "TYPES" (String.join (p.types.toList.map serializeTypeDef))
    ++ lpToken "FFI" (String.join (p.ffiFns.toList.map serializeFfiFn))

private def fnvPrime : UInt64 := 0x00000100000001b3

private def splitMix64 (x : UInt64) : UInt64 :=
  let z1 := (x ^^^ (x >>> 30)) * 0xbf58476d1ce4e5b9
  let z2 := (z1 ^^^ (z1 >>> 27)) * 0x94d049bb133111eb
  z2 ^^^ (z2 >>> 31)

private def hexNibble (n : Nat) : Char :=
  let d := n % 16
  if d < 10 then Char.ofNat (48 + d) else Char.ofNat (87 + d)

private def u64ToHexChars (w : UInt64) : List Char :=
  [ hexNibble (w >>> 60).toNat
  , hexNibble (w >>> 56).toNat
  , hexNibble (w >>> 52).toNat
  , hexNibble (w >>> 48).toNat
  , hexNibble (w >>> 44).toNat
  , hexNibble (w >>> 40).toNat
  , hexNibble (w >>> 36).toNat
  , hexNibble (w >>> 32).toNat
  , hexNibble (w >>> 28).toNat
  , hexNibble (w >>> 24).toNat
  , hexNibble (w >>> 20).toNat
  , hexNibble (w >>> 16).toNat
  , hexNibble (w >>> 12).toNat
  , hexNibble (w >>> 8).toNat
  , hexNibble (w >>> 4).toNat
  , hexNibble w.toNat ]

private def digest256ToHexChars (h0 h1 h2 h3 : UInt64) : List Char :=
  u64ToHexChars h0 ++ u64ToHexChars h1 ++ u64ToHexChars h2 ++ u64ToHexChars h3

private theorem digest256ToHexChars_length (h0 h1 h2 h3 : UInt64) :
    (digest256ToHexChars h0 h1 h2 h3).length = 64 := by
  simp [digest256ToHexChars, u64ToHexChars]

private def mix4Step (acc : UInt64 × UInt64 × UInt64 × UInt64) (b : UInt8) :
    UInt64 × UInt64 × UInt64 × UInt64 :=
  let (h0, h1, h2, h3) := acc
  let x := b.toUInt64
  ( (h0 ^^^ x) * fnvPrime
  , (h1 ^^^ (x + 0x9e3779b97f4a7c15)) * fnvPrime
  , (h2 ^^^ (x + 0xbf58476d1ce4e5b9)) * fnvPrime
  , (h3 ^^^ (x + 0x94d049bb133111eb)) * fnvPrime )

private def digest256Bytes (bs : List UInt8) : UInt64 × UInt64 × UInt64 × UInt64 :=
  let init : UInt64 × UInt64 × UInt64 × UInt64 :=
    ( 0xcbf29ce484222325
    , 0xcbf29ce484222325 ^^^ 0x9e3779b97f4a7c15
    , 0xcbf29ce484222325 ^^^ 0xbf58476d1ce4e5b9
    , 0xcbf29ce484222325 ^^^ 0x94d049bb133111eb )
  let (s0, s1, s2, s3) := bs.foldl mix4Step init
  let len := bs.length.toUInt64
  ( splitMix64 (s0 ^^^ len)
  , splitMix64 (s1 ^^^ (len * 0x9e3779b97f4a7c15))
  , splitMix64 (s2 ^^^ (len * 0xbf58476d1ce4e5b9))
  , splitMix64 (s3 ^^^ (len * 0x94d049bb133111eb)) )

/-- Pure deterministic 256-bit digest over canonical UTF-8 schema bytes as a 64-hex-char `SchemaHash`. -/
def computeSchemaHash (p : WireProtocol) : SchemaHash :=
  let (h0, h1, h2, h3) := digest256Bytes (canonicalSerialize p).toUTF8.toList
  let cs := digest256ToHexChars h0 h1 h2 h3
  SchemaHash.ofProof (String.ofList cs) (by
    rw [String.length_ofList]
    exact digest256ToHexChars_length h0 h1 h2 h3)

/-- Canonical `SCHEMA_HASH` for `btProtocol`. -/
def btSchemaHash : SchemaHash :=
  computeSchemaHash btProtocol

theorem canonicalSerialize_ne_empty (p : WireProtocol) :
    canonicalSerialize p ≠ "" := by
  unfold canonicalSerialize
  intro h
  have hsz := congrArg String.utf8ByteSize h
  simp [String.utf8ByteSize_append, lpToken] at hsz

/-! ## 5. Closed-Schema Proofs (`INV-WIRE-01`, `INV-WIRE-02`) -/

/-- Collect all named type references occurring inside a `WireTypeRef`. -/
def wireTypeRefNames : WireTypeRef → List NonEmptyText
  | .prim _p    => []
  | .named name => [name]
  | .list elem  => wireTypeRefNames elem

/-- Collect all named type references occurring inside a `WireField`. -/
def wireFieldRefs (f : WireField) : List NonEmptyText :=
  wireTypeRefNames f.ty

/-- Collect all named type references occurring inside a `WireVariant`. -/
def wireVariantRefs (v : WireVariant) : List NonEmptyText :=
  v.fields.flatMap wireFieldRefs

/-- Collect all named type references occurring inside a `WireTypeBody`. -/
def wireTypeBodyRefs : WireTypeBody → List NonEmptyText
  | .record fields => fields.flatMap wireFieldRefs
  | .sum variants  => variants.toList.flatMap wireVariantRefs

/-- Collect all named type references occurring inside a `WireTypeDef`. -/
def wireTypeDefRefs (d : WireTypeDef) : List NonEmptyText :=
  wireTypeBodyRefs d.body

/-- Collect all named type references occurring inside a `WireFfiFn`. -/
def wireFfiFnRefs (fn : WireFfiFn) : List NonEmptyText :=
  wireTypeRefNames fn.argType ++ wireTypeRefNames fn.retType

/-- Collect all named type references occurring anywhere in a `WireProtocol`. -/
def wireProtocolRefs (p : WireProtocol) : List NonEmptyText :=
  p.types.toList.flatMap wireTypeDefRefs ++ p.ffiFns.toList.flatMap wireFfiFnRefs

/-- Enforces: INV-WIRE-01 -/
theorem btProtocol_typeNames_nodup :
    (btProtocol.types.toList.map (·.name)).Nodup := by
  decide

/-- Enforces: INV-WIRE-02 -/
theorem btProtocol_allRefs_defined :
    ∀ n ∈ wireProtocolRefs btProtocol,
      n ∈ btProtocol.types.toList.map (·.name) := by
  have h : (wireProtocolRefs btProtocol).all
      (fun n => (btProtocol.types.toList.map (fun d => d.name)).any (fun m => decide (m = n))) = true := by
    decide
  intro n hn
  have hany := List.all_eq_true.mp h n hn
  rcases List.any_eq_true.mp hany with ⟨m, hm, hmn⟩
  rw [← of_decide_eq_true hmn]
  exact hm

end Equanimity.Wire
