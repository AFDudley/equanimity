import Equanimity.Types.Values
import Equanimity.Algebra
import Equanimity.Hex
import Equanimity.Cbor
import Equanimity.Wire.Schema

/-!
  Canonical RFC 8949 CBOR codec for the Binary Tactics wire schema (`Equanimity.Wire.Codec`).

  Encodes and decodes every closed wire data type in `Equanimity.Wire.Schema`
  using `Equanimity.Cbor.CborVal`. Records encode as canonical maps sorted by
  `Cbor.keyLt`; pure unit-variant sum types encode as canonical CBOR text strings
  matching their exact variant names in `btProtocol`; tagged sum types with fields
  encode as canonical maps carrying `"tag"` plus all variant fields sorted by
  `Cbor.keyLt`; signed `GridCoord` values encode as RFC 8949 major type 0 (`≥ 0`)
  or major type 1 (`< 0`, magnitude `-1 - z`).
-/

namespace Equanimity.Wire.Codec

open Equanimity.Types.Values
open Equanimity.Algebra
open Equanimity.Hex
open Equanimity.Cbor
open Equanimity.Wire

/-! ## 1. Closed Error Type and Helpers -/

/-- Concept: Every WireCodecError is a closed failure reason produced by canonical wire CBOR encoding or decoding. -/
inductive WireCodecError where
  | cbor (err : CborError)
  | unexpectedShape (expected : NonEmptyText)
  | unknownTag (tag : NonEmptyText)
  | invalidFieldValue (field : NonEmptyText)
  deriving Repr, BEq, DecidableEq

private def ne (s : String) (h : s ≠ "" := by decide) : NonEmptyText :=
  NonEmptyText.ofLiteral s h

private def key (s : String) (h : s ≠ "" := by decide) : CborText :=
  .nonEmpty (NonEmptyText.ofLiteral s h)

private def textVal (s : String) (h : s ≠ "" := by decide) : CborVal :=
  .text (key s h)

private def asMapEntries (expected : NonEmptyText) :
    CborVal → Except WireCodecError (List (CborText × CborVal))
  | .map entries => .ok entries
  | .uint _ | .neg _ | .bytes _ | .text _ | .array _ | .bool _ | .null =>
    .error (.unexpectedShape expected)

private def asNonEmptyText (field : NonEmptyText) :
    CborVal → Except WireCodecError NonEmptyText
  | .text (.nonEmpty t) => .ok t
  | .text .empty => .error (.invalidFieldValue field)
  | .uint _ | .neg _ | .bytes _ | .array _ | .map _ | .bool _ | .null =>
    .error (.unexpectedShape field)

private def asEntryKey (expected : NonEmptyText) :
    CborText → Except WireCodecError NonEmptyText
  | .nonEmpty k => .ok k
  | .empty => .error (.unexpectedShape expected)

private def expectField (expected : NonEmptyText) (name : String)
    (entry : CborText × CborVal) : Except WireCodecError CborVal := do
  let k ← asEntryKey expected entry.1
  if k.raw == name then .ok entry.2 else .error (.unexpectedShape expected)

@[simp] private theorem expectField_key (expected : NonEmptyText) (name : String)
    (h : name ≠ "") (v : CborVal) :
    expectField expected name (key name h, v) = .ok v := by
  simp [expectField, asEntryKey, key, bind, Except.bind, NonEmptyText.ofLiteral]

private def popField (expected : NonEmptyText) (name : String)
    (entries : List (CborText × CborVal)) :
    Except WireCodecError (CborVal × List (CborText × CborVal)) :=
  match entries with
  | [] => .error (.unexpectedShape expected)
  | e :: rest => do
    let v ← expectField expected name e
    .ok (v, rest)

private def expectEnd (expected : NonEmptyText) (entries : List (CborText × CborVal)) :
    Except WireCodecError Unit :=
  match entries with
  | [] => .ok ()
  | _ :: _ => .error (.unexpectedShape expected)

@[simp] private theorem popField_key (expected : NonEmptyText) (name : String)
    (h : name ≠ "") (v : CborVal) (rest : List (CborText × CborVal)) :
    popField expected name ((key name h, v) :: rest) = .ok (v, rest) := by
  simp only [popField, bind, Except.bind, expectField_key]

@[simp] private theorem expectEnd_nil (expected : NonEmptyText) :
    expectEnd expected [] = .ok () := rfl

private def decodeUnitTag (expected : NonEmptyText) (v : CborVal) :
    Except WireCodecError NonEmptyText :=
  asNonEmptyText expected v

@[simp] private theorem asEntryKey_key (expected : NonEmptyText) (s : String) (h : s ≠ "") :
    asEntryKey expected (key s h) = .ok (ne s h) := rfl

@[simp] private theorem asNonEmptyText_textVal (field : NonEmptyText) (s : String) (h : s ≠ "") :
    asNonEmptyText field (textVal s h) = .ok (NonEmptyText.ofLiteral s h) := by
  simp [asNonEmptyText, textVal, key]

@[simp] private theorem decodeUnitTag_mk (expected : NonEmptyText) (tag : String)
    (h : tag ≠ "") :
    decodeUnitTag expected (textVal tag h) = .ok (ne tag h) := by
  simp [decodeUnitTag, ne]

private def encodeList {α : Type} (f : α → CborVal) (xs : List α) : CborVal :=
  .array (xs.map f)

private def decodeListItems {α : Type} (f : CborVal → Except WireCodecError α) :
    List CborVal → Except WireCodecError (List α)
  | [] => .ok []
  | x :: xs =>
    match f x, decodeListItems f xs with
    | .ok a, .ok as => .ok (a :: as)
    | .error e, _ => .error e
    | .ok _, .error e => .error e

private def decodeList {α : Type} (expected : NonEmptyText)
    (f : CborVal → Except WireCodecError α) (v : CborVal) :
    Except WireCodecError (List α) :=
  match v with
  | .array items => decodeListItems f items
  | .uint _ | .neg _ | .bytes _ | .text _ | .map _ | .bool _ | .null =>
    .error (.unexpectedShape expected)

private theorem decodeListItems_map {α : Type} (f : α → CborVal)
    (g : CborVal → Except WireCodecError α)
    (hfg : ∀ a, g (f a) = .ok a) (xs : List α) :
    decodeListItems g (xs.map f) = .ok xs := by
  induction xs with
  | nil => rfl
  | cons x xs ih => simp [decodeListItems, hfg x, ih]

private theorem decodeList_encodeList {α : Type} (expected : NonEmptyText)
    (f : α → CborVal) (g : CborVal → Except WireCodecError α)
    (hfg : ∀ a, g (f a) = .ok a) (xs : List α) :
    decodeList expected g (encodeList f xs) = .ok xs := by
  simp [decodeList, encodeList, decodeListItems_map f g hfg xs]

private theorem itemsCanonical_map {α : Type} (f : α → CborVal) (xs : List α)
    (hf : ∀ a ∈ xs, (f a).isCanonical = true) :
    itemsCanonical (xs.map f) = true := by
  induction xs with
  | nil => rfl
  | cons x xs ih =>
    simp [itemsCanonical, hf x (List.mem_cons_self ..),
      ih (fun a ha => hf a (List.mem_cons_of_mem _ ha))]

/-! ## 2. Proof-Carrying Leaf Codecs -/

private theorem schemaHash_ne_empty (h : SchemaHash) : h.raw ≠ "" := by
  intro heq
  have hv := h.valid
  rw [heq] at hv
  simp at hv

private theorem utf8ByteSize_le_four_mul_length (s : String) :
    s.toUTF8.data.toList.length ≤ 4 * s.length := by
  have h1 : s.toUTF8.data.toList.length = s.toByteArray.size := by
    rw [Array.length_toList, String.toUTF8_eq_toByteArray]; rfl
  rw [h1, ← String.ofList_toList (s := s), String.toByteArray_ofList, String.length_ofList]
  have hlist : ∀ l : List Char, l.utf8Encode.size ≤ 4 * l.length := by
    intro l
    induction l with
    | nil => decide
    | cons c cs ih =>
      rw [List.utf8Encode_cons, ByteArray.size_append, List.length_cons]
      have hchar : [c].utf8Encode.size ≤ 4 := by
        have hEq : [c].utf8Encode = (String.singleton c).toByteArray := by
          rw [← String.toByteArray_ofList]; rfl
        rw [hEq, String.size_toByteArray, String.utf8ByteSize_singleton]
        exact Char.utf8Size_le_four c
      omega
  exact hlist s.toList

private theorem schemaHash_bytes_lt (h : SchemaHash) :
    (CborText.nonEmpty (NonEmptyText.ofLiteral h.raw (schemaHash_ne_empty h))).toBytes.length <
      maxCborUint64 := by
  have hle := utf8ByteSize_le_four_mul_length h.raw
  have hlen := h.valid
  change h.raw.toUTF8.data.toList.length < maxCborUint64
  unfold maxCborUint64
  omega

private def encodeSchemaHash (h : SchemaHash) : CborVal :=
  .text (.nonEmpty (NonEmptyText.ofLiteral h.raw (schemaHash_ne_empty h)))

@[simp] private theorem encodeSchemaHash_isCanonical (h : SchemaHash) :
    (encodeSchemaHash h).isCanonical = true := by
  simp [encodeSchemaHash, CborVal.isCanonical, schemaHash_bytes_lt h]

private def decodeSchemaHash (field : NonEmptyText) (v : CborVal) :
    Except WireCodecError SchemaHash := do
  let t ← asNonEmptyText field v
  match SchemaHash.parse t.raw with
  | .ok h => .ok h
  | .error _ => .error (.invalidFieldValue field)

private theorem decodeSchemaHash_encodeSchemaHash (field : NonEmptyText) (h : SchemaHash) :
    decodeSchemaHash field (encodeSchemaHash h) = .ok h := by
  unfold decodeSchemaHash encodeSchemaHash
  simp only [asNonEmptyText, bind, Except.bind, NonEmptyText.ofLiteral, SchemaHash.parse,
    h.valid, dite_true]

private def decodeUintNat (field : NonEmptyText) : CborVal → Except WireCodecError Nat
  | .uint ts => .ok ts.millis
  | .neg _ | .bytes _ | .text _ | .array _ | .map _ | .bool _ | .null =>
    .error (.unexpectedShape field)

private def encodeElemVal (e : ElemVal) : CborVal :=
  .uint (Timestamp.ofProof e.val (by
    have := e.valid; unfold maxElemVal maxTimestampMs at *; omega))

private def decodeElemVal (field : NonEmptyText) (v : CborVal) : Except WireCodecError ElemVal := do
  let n ← decodeUintNat field v
  match ElemVal.parse n with
  | .ok e => .ok e
  | .error _ => .error (.invalidFieldValue field)

private def encodeWeightVal (w : WeightVal) : CborVal :=
  .uint (Timestamp.ofProof w.val (by
    have := w.valid; unfold maxWeightVal maxTimestampMs at *; omega))

private def decodeWeightVal (field : NonEmptyText) (v : CborVal) : Except WireCodecError WeightVal := do
  let n ← decodeUintNat field v
  match WeightVal.parse n with
  | .ok w => .ok w
  | .error _ => .error (.invalidFieldValue field)

private def encodeStatVal (s : StatVal) : CborVal :=
  .uint (Timestamp.ofProof s.val (by
    have := s.valid; unfold maxStatVal maxTimestampMs at *; omega))

private def decodeStatVal (field : NonEmptyText) (v : CborVal) : Except WireCodecError StatVal := do
  let n ← decodeUintNat field v
  match StatVal.parse n with
  | .ok s => .ok s
  | .error _ => .error (.invalidFieldValue field)

private def encodeSquadSlot (s : SquadSlot) : CborVal :=
  .uint (Timestamp.ofProof s.val (by
    have := s.valid; unfold maxSquadSize maxTimestampMs at *; omega))

private def decodeSquadSlot (field : NonEmptyText) (v : CborVal) : Except WireCodecError SquadSlot := do
  let n ← decodeUintNat field v
  match SquadSlot.parse n with
  | .ok s => .ok s
  | .error _ => .error (.invalidFieldValue field)

private def encodePassStreak (p : PassStreak) : CborVal :=
  .uint (Timestamp.ofProof p.val (by
    have := p.valid; unfold maxPassStreak maxTimestampMs at *; omega))

private def decodePassStreak (field : NonEmptyText) (v : CborVal) : Except WireCodecError PassStreak := do
  let n ← decodeUintNat field v
  if h : n ≤ maxPassStreak then .ok (PassStreak.ofProof n h)
  else .error (.invalidFieldValue field)

private def encodeStallTurns (s : StallTurns) : CborVal :=
  .uint (Timestamp.ofProof s.val (by
    have := s.valid; unfold maxStallTurns maxTimestampMs at *; omega))

private def decodeStallTurns (field : NonEmptyText) (v : CborVal) : Except WireCodecError StallTurns := do
  let n ← decodeUintNat field v
  if h : n ≤ maxStallTurns then .ok (StallTurns.ofProof n h)
  else .error (.invalidFieldValue field)

private def encodeDotRemaining (d : DotRemaining) : CborVal :=
  .uint (Timestamp.ofProof d.val (by
    have := d.valid; unfold maxDotTurns maxTimestampMs at *; omega))

private def decodeDotRemaining (field : NonEmptyText) (v : CborVal) : Except WireCodecError DotRemaining := do
  let n ← decodeUintNat field v
  match DotRemaining.parse n with
  | .ok d => .ok d
  | .error _ => .error (.invalidFieldValue field)

private def encodeUnitId (u : UnitId) : CborVal :=
  .uint (Timestamp.ofProof u.val (by
    have := u.valid; unfold maxEntityId maxTimestampMs at *; omega))

private def decodeUnitId (field : NonEmptyText) (v : CborVal) : Except WireCodecError UnitId := do
  let n ← decodeUintNat field v
  match UnitId.parse n with
  | .ok u => .ok u
  | .error _ => .error (.invalidFieldValue field)

private def encodePlayerId (p : PlayerId) : CborVal :=
  .uint (Timestamp.ofProof p.val (by
    have := p.valid; unfold maxEntityId maxTimestampMs at *; omega))

private def decodePlayerId (field : NonEmptyText) (v : CborVal) : Except WireCodecError PlayerId := do
  let n ← decodeUintNat field v
  match PlayerId.parse n with
  | .ok p => .ok p
  | .error _ => .error (.invalidFieldValue field)

private def encodeFieldId (f : FieldId) : CborVal :=
  .uint (Timestamp.ofProof f.val (by
    have := f.valid; unfold maxFieldId maxTimestampMs at *; omega))

private def decodeFieldId (field : NonEmptyText) (v : CborVal) : Except WireCodecError FieldId := do
  let n ← decodeUintNat field v
  match FieldId.parse n with
  | .ok f => .ok f
  | .error _ => .error (.invalidFieldValue field)

private def encodeActionCount (c : ActionCount) : CborVal :=
  .uint (Timestamp.ofProof c.val (by
    have := c.valid; unfold maxEntityId maxTimestampMs at *; omega))

private def decodeActionCount (field : NonEmptyText) (v : CborVal) : Except WireCodecError ActionCount := do
  let n ← decodeUintNat field v
  match ActionCount.parse n with
  | .ok c => .ok c
  | .error _ => .error (.invalidFieldValue field)

private def encodeTimestamp (ts : Timestamp) : CborVal :=
  .uint ts

private def decodeTimestamp (field : NonEmptyText) (v : CborVal) : Except WireCodecError Timestamp := do
  let n ← decodeUintNat field v
  match Timestamp.parse n with
  | .ok ts => .ok ts
  | .error _ => .error (.invalidFieldValue field)

private def encodeGridCoord (g : GridCoord) : CborVal :=
  if _ : 0 ≤ g.val then
    .uint (Timestamp.ofProof g.val.toNat (by
      have := g.valid; unfold fieldRadius maxTimestampMs at *; omega))
  else
    .neg (Timestamp.ofProof (-1 - g.val).toNat (by
      have := g.valid; unfold fieldRadius maxTimestampMs at *; omega))

private def decodeGridCoord (field : NonEmptyText) (v : CborVal) : Except WireCodecError GridCoord :=
  match v with
  | .uint ts =>
    match GridCoord.parse (Int.ofNat ts.millis) with
    | .ok g => .ok g
    | .error _ => .error (.invalidFieldValue field)
  | .neg mag =>
    match GridCoord.parse (-1 - Int.ofNat mag.millis) with
    | .ok g => .ok g
    | .error _ => .error (.invalidFieldValue field)
  | .bytes _ | .text _ | .array _ | .map _ | .bool _ | .null =>
    .error (.unexpectedShape field)

private theorem decodeElemVal_encodeElemVal (field : NonEmptyText) (e : ElemVal) :
    decodeElemVal field (encodeElemVal e) = .ok e := by
  simp only [decodeElemVal, encodeElemVal, decodeUintNat, bind, Except.bind,
    Timestamp.ofProof, ElemVal.parse, e.valid, dite_true]

private theorem decodeWeightVal_encodeWeightVal (field : NonEmptyText) (w : WeightVal) :
    decodeWeightVal field (encodeWeightVal w) = .ok w := by
  simp only [decodeWeightVal, encodeWeightVal, decodeUintNat, bind, Except.bind,
    Timestamp.ofProof, WeightVal.parse, w.valid, dite_true]

private theorem decodeStatVal_encodeStatVal (field : NonEmptyText) (s : StatVal) :
    decodeStatVal field (encodeStatVal s) = .ok s := by
  simp only [decodeStatVal, encodeStatVal, decodeUintNat, bind, Except.bind,
    Timestamp.ofProof, StatVal.parse, s.valid, dite_true]

private theorem decodeSquadSlot_encodeSquadSlot (field : NonEmptyText) (s : SquadSlot) :
    decodeSquadSlot field (encodeSquadSlot s) = .ok s := by
  simp only [decodeSquadSlot, encodeSquadSlot, decodeUintNat, bind, Except.bind,
    Timestamp.ofProof, SquadSlot.parse, s.valid, dite_true]

private theorem decodePassStreak_encodePassStreak (field : NonEmptyText) (p : PassStreak) :
    decodePassStreak field (encodePassStreak p) = .ok p := by
  simp only [decodePassStreak, encodePassStreak, decodeUintNat, bind, Except.bind,
    Timestamp.ofProof, p.valid, dite_true, PassStreak.ofProof]

private theorem decodeStallTurns_encodeStallTurns (field : NonEmptyText) (s : StallTurns) :
    decodeStallTurns field (encodeStallTurns s) = .ok s := by
  simp only [decodeStallTurns, encodeStallTurns, decodeUintNat, bind, Except.bind,
    Timestamp.ofProof, s.valid, dite_true, StallTurns.ofProof]

private theorem decodeDotRemaining_encodeDotRemaining (field : NonEmptyText) (d : DotRemaining) :
    decodeDotRemaining field (encodeDotRemaining d) = .ok d := by
  simp only [decodeDotRemaining, encodeDotRemaining, decodeUintNat, bind, Except.bind,
    Timestamp.ofProof, DotRemaining.parse, d.valid]
  simp

private theorem decodeUnitId_encodeUnitId (field : NonEmptyText) (u : UnitId) :
    decodeUnitId field (encodeUnitId u) = .ok u := by
  simp only [decodeUnitId, encodeUnitId, decodeUintNat, bind, Except.bind,
    Timestamp.ofProof, UnitId.parse, u.valid]
  simp

private theorem decodePlayerId_encodePlayerId (field : NonEmptyText) (p : PlayerId) :
    decodePlayerId field (encodePlayerId p) = .ok p := by
  simp only [decodePlayerId, encodePlayerId, decodeUintNat, bind, Except.bind,
    Timestamp.ofProof, PlayerId.parse, p.valid, dite_true]

private theorem decodeFieldId_encodeFieldId (field : NonEmptyText) (f : FieldId) :
    decodeFieldId field (encodeFieldId f) = .ok f := by
  simp only [decodeFieldId, encodeFieldId, decodeUintNat, bind, Except.bind,
    Timestamp.ofProof, FieldId.parse, f.valid]
  simp

private theorem decodeActionCount_encodeActionCount (field : NonEmptyText) (c : ActionCount) :
    decodeActionCount field (encodeActionCount c) = .ok c := by
  simp only [decodeActionCount, encodeActionCount, decodeUintNat, bind, Except.bind,
    Timestamp.ofProof, ActionCount.parse, c.valid, dite_true]

private theorem decodeTimestamp_encodeTimestamp (field : NonEmptyText) (ts : Timestamp) :
    decodeTimestamp field (encodeTimestamp ts) = .ok ts := by
  simp only [decodeTimestamp, encodeTimestamp, decodeUintNat, bind, Except.bind,
    Timestamp.parse, ts.valid, dite_true]

private theorem decodeGridCoord_encodeGridCoord (field : NonEmptyText) (g : GridCoord) :
    decodeGridCoord field (encodeGridCoord g) = .ok g := by
  unfold encodeGridCoord
  split
  · rename_i hge
    have heq : Int.ofNat g.val.toNat = g.val := Int.toNat_of_nonneg hge
    simp only [decodeGridCoord, Timestamp.ofProof, heq, GridCoord.parse, g.valid]
    simp
  · rename_i hlt
    have heq : -1 - Int.ofNat (-1 - g.val).toNat = g.val := by
      have hnn : 0 ≤ -1 - g.val := by omega
      change -1 - ((-1 - g.val).toNat : Int) = g.val
      rw [Int.toNat_of_nonneg hnn]
      omega
    simp only [decodeGridCoord, Timestamp.ofProof, heq, GridCoord.parse, g.valid]
    simp

private theorem encodeGridCoord_isCanonical (g : GridCoord) :
    (encodeGridCoord g).isCanonical = true := by
  unfold encodeGridCoord
  split <;> rfl

/-! ## 3. Canonical Codecs for Every Closed Wire Type in `btProtocol` -/

/-! ### `Element` -/

/-- Encode `Element` as a canonical CBOR text string matching `btProtocol`. -/
def encodeElement : Element → CborVal
  | .earth => textVal "earth"
  | .fire  => textVal "fire"
  | .wind  => textVal "wind"
  | .ice   => textVal "ice"

@[simp] private def lookupTag {α : Type} (tbl : List (String × α)) (tag : NonEmptyText) :
    Except WireCodecError α :=
  match tbl.find? (fun p => p.1 == tag.raw) with
  | some (_, v) => .ok v
  | none        => .error (.unknownTag tag)

@[simp] private def elementTags : List (String × Element) :=
  [("earth", .earth), ("fire", .fire), ("wind", .wind), ("ice", .ice)]

/-- Decode `Element` from a canonical tagged CBOR map. -/
def decodeElement (v : CborVal) : Except WireCodecError Element := do
  let tag ← decodeUnitTag (ne "Element") v
  lookupTag elementTags tag

/-! ### `Direction` -/

/-- Encode `Direction` as a canonical CBOR text string matching `btProtocol`. -/
def encodeDirection : Direction → CborVal
  | .north     => textVal "north"
  | .northeast => textVal "northeast"
  | .southeast => textVal "southeast"
  | .south     => textVal "south"
  | .southwest => textVal "southwest"
  | .northwest => textVal "northwest"

@[simp] private def directionTags : List (String × Direction) :=
  [ ("north", .north), ("northeast", .northeast), ("southeast", .southeast)
  , ("south", .south), ("southwest", .southwest), ("northwest", .northwest) ]

/-- Decode `Direction` from a canonical tagged CBOR map. -/
def decodeDirection (v : CborVal) : Except WireCodecError Direction := do
  let tag ← decodeUnitTag (ne "Direction") v
  lookupTag directionTags tag

/-! ### `WeaponKind` -/

/-- Encode `WeaponKind` as a canonical CBOR text string matching `btProtocol`. -/
def encodeWeaponKind : WeaponKind → CborVal
  | .sword => textVal "sword"
  | .bow   => textVal "bow"
  | .glove => textVal "glove"
  | .wand  => textVal "wand"

@[simp] private def weaponKindTags : List (String × WeaponKind) :=
  [("sword", .sword), ("bow", .bow), ("glove", .glove), ("wand", .wand)]

/-- Decode `WeaponKind` from a canonical tagged CBOR map. -/
def decodeWeaponKind (v : CborVal) : Except WireCodecError WeaponKind := do
  let tag ← decodeUnitTag (ne "WeaponKind") v
  lookupTag weaponKindTags tag

/-! ### `StoneDto` (key order under `Cbor.keyLt`: `"ice"`, `"fire"`, `"wind"`, `"earth"`) -/

/-- Encode `StoneDto` as a canonical CBOR map sorted by `Cbor.keyLt`. -/
def encodeStoneDto (s : StoneDto) : CborVal :=
  .map
    [ (key "ice",   encodeElemVal s.ice)
    , (key "fire",  encodeElemVal s.fire)
    , (key "wind",  encodeElemVal s.wind)
    , (key "earth", encodeElemVal s.earth) ]

/-- Decode `StoneDto` from a canonical CBOR map sorted by `Cbor.keyLt`. -/
def decodeStoneDto (v : CborVal) : Except WireCodecError StoneDto := do
  let entries ← asMapEntries (ne "StoneDto") v
  match entries with
  | [eIce, eFire, eWind, eEarth] =>
    let vIce   ← expectField (ne "StoneDto") "ice" eIce
    let vFire  ← expectField (ne "StoneDto") "fire" eFire
    let vWind  ← expectField (ne "StoneDto") "wind" eWind
    let vEarth ← expectField (ne "StoneDto") "earth" eEarth
    let ice   ← decodeElemVal (ne "StoneDto.ice") vIce
    let fire  ← decodeElemVal (ne "StoneDto.fire") vFire
    let wind  ← decodeElemVal (ne "StoneDto.wind") vWind
    let earth ← decodeElemVal (ne "StoneDto.earth") vEarth
    .ok { earth := earth, fire := fire, wind := wind, ice := ice }
  | [] | [_] | [_, _] | [_, _, _] | _ :: _ :: _ :: _ :: _ :: _ =>
    .error (.unexpectedShape (ne "StoneDto"))

/-! ### `HexDto` (key order under `Cbor.keyLt`: `"x"`, `"y"`, `"z"`) -/

/-- Encode `HexDto` as a canonical CBOR map sorted by `Cbor.keyLt`. -/
def encodeHexDto (h : HexDto) : CborVal :=
  .map
    [ (key "x", encodeGridCoord h.x)
    , (key "y", encodeGridCoord h.y)
    , (key "z", encodeGridCoord h.z) ]

/-- Decode `HexDto` from a canonical CBOR map sorted by `Cbor.keyLt`. -/
def decodeHexDto (v : CborVal) : Except WireCodecError HexDto := do
  let entries ← asMapEntries (ne "HexDto") v
  match entries with
  | [eX, eY, eZ] =>
    let vX ← expectField (ne "HexDto") "x" eX
    let vY ← expectField (ne "HexDto") "y" eY
    let vZ ← expectField (ne "HexDto") "z" eZ
    let x ← decodeGridCoord (ne "HexDto.x") vX
    let y ← decodeGridCoord (ne "HexDto.y") vY
    let z ← decodeGridCoord (ne "HexDto.z") vZ
    .ok { x := x, y := y, z := z }
  | [] | [_] | [_, _] | _ :: _ :: _ :: _ :: _ =>
    .error (.unexpectedShape (ne "HexDto"))

/-! ### `BattleSide` -/

/-- Encode `BattleSide` as a canonical CBOR text string matching `btProtocol`. -/
def encodeBattleSide : BattleSide → CborVal
  | .attacker => textVal "attacker"
  | .defender => textVal "defender"

/-- Decode `BattleSide` from a canonical tagged CBOR map. -/
def decodeBattleSide (v : CborVal) : Except WireCodecError BattleSide := do
  let tag ← decodeUnitTag (ne "BattleSide") v
  match tag.raw with
  | "attacker" => .ok .attacker
  | "defender" => .ok .defender
  | _          => .error (.unknownTag tag)

/-! ### `BattleUnitKind` -/

/-- Encode `BattleUnitKind` as a canonical CBOR text string matching `btProtocol`. -/
def encodeBattleUnitKind : BattleUnitKind → CborVal
  | .scient       => textVal "scient"
  | .wildNescient => textVal "wildNescient"
  | .mounted      => textVal "mounted"

@[simp] private def battleUnitKindTags : List (String × BattleUnitKind) :=
  [("scient", .scient), ("wildNescient", .wildNescient), ("mounted", .mounted)]

/-- Decode `BattleUnitKind` from a canonical tagged CBOR map. -/
def decodeBattleUnitKind (v : CborVal) : Except WireCodecError BattleUnitKind := do
  let tag ← decodeUnitTag (ne "BattleUnitKind") v
  lookupTag battleUnitKindTags tag

/-! ### `BattleUnitView` -/

/-- Encode `BattleUnitView` as a canonical CBOR map sorted by `Cbor.keyLt`. -/
def encodeBattleUnitView (u : BattleUnitView) : CborVal :=
  .map
    [ (key "hp",        encodeStatVal u.hp)
    , (key "id",        encodeUnitId u.id)
    , (key "pos",       encodeHexDto u.pos)
    , (key "comp",      encodeStoneDto u.comp)
    , (key "kind",      encodeBattleUnitKind u.kind)
    , (key "side",      encodeBattleSide u.side)
    , (key "maxHp",     encodeStatVal u.maxHp)
    , (key "owner",     encodePlayerId u.owner)
    , (key "facing",    encodeDirection u.facing)
    , (key "weapon",    encodeWeaponKind u.weapon)
    , (key "weight",    encodeWeightVal u.weight)
    , (key "primary",   encodeElement u.primary)
    , (key "squadSlot", encodeSquadSlot u.squadSlot) ]

/-- Decode `BattleUnitView` from a canonical CBOR map sorted by `Cbor.keyLt`. -/
def decodeBattleUnitView (v : CborVal) : Except WireCodecError BattleUnitView := do
  let r0 ← asMapEntries (ne "BattleUnitView") v
  let (vHp, r1)         ← popField (ne "BattleUnitView") "hp" r0
  let (vId, r2)         ← popField (ne "BattleUnitView") "id" r1
  let (vPos, r3)        ← popField (ne "BattleUnitView") "pos" r2
  let (vComp, r4)       ← popField (ne "BattleUnitView") "comp" r3
  let (vKind, r5)       ← popField (ne "BattleUnitView") "kind" r4
  let (vSide, r6)       ← popField (ne "BattleUnitView") "side" r5
  let (vMaxHp, r7)      ← popField (ne "BattleUnitView") "maxHp" r6
  let (vOwner, r8)      ← popField (ne "BattleUnitView") "owner" r7
  let (vFacing, r9)     ← popField (ne "BattleUnitView") "facing" r8
  let (vWeapon, r10)    ← popField (ne "BattleUnitView") "weapon" r9
  let (vWeight, r11)    ← popField (ne "BattleUnitView") "weight" r10
  let (vPrimary, r12)   ← popField (ne "BattleUnitView") "primary" r11
  let (vSquadSlot, r13) ← popField (ne "BattleUnitView") "squadSlot" r12
  let () ← expectEnd (ne "BattleUnitView") r13
  let hp        ← decodeStatVal (ne "BattleUnitView.hp") vHp
  let id        ← decodeUnitId (ne "BattleUnitView.id") vId
  let pos       ← decodeHexDto vPos
  let comp      ← decodeStoneDto vComp
  let kind      ← decodeBattleUnitKind vKind
  let side      ← decodeBattleSide vSide
  let maxHp     ← decodeStatVal (ne "BattleUnitView.maxHp") vMaxHp
  let owner     ← decodePlayerId (ne "BattleUnitView.owner") vOwner
  let facing    ← decodeDirection vFacing
  let weapon    ← decodeWeaponKind vWeapon
  let weight    ← decodeWeightVal (ne "BattleUnitView.weight") vWeight
  let primary   ← decodeElement vPrimary
  let squadSlot ← decodeSquadSlot (ne "BattleUnitView.squadSlot") vSquadSlot
  .ok { id := id
        owner := owner
        side := side
        kind := kind
        weapon := weapon
        primary := primary
        comp := comp
        hp := hp
        maxHp := maxHp
        weight := weight
        pos := pos
        facing := facing
        squadSlot := squadSlot }

/-! ### `PlyAction` -/

/-- Encode `PlyAction` as a canonical tagged CBOR map sorted by `Cbor.keyLt`. -/
def encodePlyAction : PlyAction → CborVal
  | .move dest =>
    .map [ (key "tag", textVal "move"), (key "dest", encodeHexDto dest) ]
  | .targetSingle target =>
    .map [ (key "tag", textVal "targetSingle"), (key "target", encodeHexDto target) ]
  | .targetBow dir targets =>
    .map
      [ (key "dir", encodeDirection dir)
      , (key "tag", textVal "targetBow")
      , (key "targets", encodeList encodeHexDto targets) ]
  | .mount nescientHex =>
    .map [ (key "tag", textVal "mount"), (key "nescientHex", encodeHexDto nescientHex) ]
  | .pass =>
    .map [ (key "tag", textVal "pass") ]
  | .retreat =>
    .map [ (key "tag", textVal "retreat") ]
  | .surrender =>
    .map [ (key "tag", textVal "surrender") ]

@[simp] private def plyUnitTags : List (String × PlyAction) :=
  [("pass", .pass), ("retreat", .retreat), ("surrender", .surrender)]

private inductive PlyUnaryTag where
  | move
  | targetSingle
  | mount
  deriving Repr, BEq, DecidableEq

@[simp] private def plyUnaryTags : List (String × PlyUnaryTag) :=
  [("move", .move), ("targetSingle", .targetSingle), ("mount", .mount)]

/-- Decode `PlyAction` from a canonical tagged CBOR map sorted by `Cbor.keyLt`. -/
def decodePlyAction (v : CborVal) : Except WireCodecError PlyAction := do
  let entries ← asMapEntries (ne "PlyAction") v
  match entries with
  | [eTag] =>
    let vTag ← expectField (ne "PlyAction") "tag" eTag
    let tag ← asNonEmptyText (ne "PlyAction") vTag
    lookupTag plyUnitTags tag
  | [eTag, eArg] =>
    let vTag ← expectField (ne "PlyAction") "tag" eTag
    let tag ← asNonEmptyText (ne "PlyAction") vTag
    match ← lookupTag plyUnaryTags tag with
    | .move =>
      let vDest ← expectField (ne "PlyAction.move") "dest" eArg
      let dest ← decodeHexDto vDest
      .ok (.move dest)
    | .targetSingle =>
      let vTarget ← expectField (ne "PlyAction.targetSingle") "target" eArg
      let target ← decodeHexDto vTarget
      .ok (.targetSingle target)
    | .mount =>
      let vHex ← expectField (ne "PlyAction.mount") "nescientHex" eArg
      let hex ← decodeHexDto vHex
      .ok (.mount hex)
  | [eDir, eTag, eTargets] =>
    let vTag ← expectField (ne "PlyAction") "tag" eTag
    let tag ← asNonEmptyText (ne "PlyAction") vTag
    match tag.raw with
    | "targetBow" =>
      let vDir ← expectField (ne "PlyAction.targetBow") "dir" eDir
      let vTargets ← expectField (ne "PlyAction.targetBow") "targets" eTargets
      let dir ← decodeDirection vDir
      let targets ← decodeList (ne "PlyAction.targetBow.targets") decodeHexDto vTargets
      .ok (.targetBow dir targets)
    | _ => .error (.unknownTag tag)
  | [] | _ :: _ :: _ :: _ :: _ =>
    .error (.unexpectedShape (ne "PlyAction"))

/-! ### `BattleCommand` -/

/-- Encode `BattleCommand` as a canonical tagged CBOR map sorted by `Cbor.keyLt`. -/
def encodeBattleCommand : BattleCommand → CborVal
  | .submitAction matchId actor action =>
    .map
      [ (key "tag",     textVal "submitAction")
      , (key "actor",   encodeUnitId actor)
      , (key "action",  encodePlyAction action)
      , (key "matchId", encodeFieldId matchId) ]
  | .tickTimeout matchId nowMs =>
    .map
      [ (key "tag",     textVal "tickTimeout")
      , (key "nowMs",   encodeTimestamp nowMs)
      , (key "matchId", encodeFieldId matchId) ]
  | .syncSince matchId sinceSeq =>
    .map
      [ (key "tag",      textVal "syncSince")
      , (key "matchId",  encodeFieldId matchId)
      , (key "sinceSeq", encodeActionCount sinceSeq) ]
  | .handshake schemaHash =>
    .map
      [ (key "tag",        textVal "handshake")
      , (key "schemaHash", encodeSchemaHash schemaHash) ]
  | .previewAction matchId actor action =>
    .map
      [ (key "tag",     textVal "previewAction")
      , (key "actor",   encodeUnitId actor)
      , (key "action",  encodePlyAction action)
      , (key "matchId", encodeFieldId matchId) ]
  | .suggestBotAction matchId actor =>
    .map
      [ (key "tag",     textVal "suggestBotAction")
      , (key "actor",   encodeUnitId actor)
      , (key "matchId", encodeFieldId matchId) ]

/-- Decode `BattleCommand` from a canonical tagged CBOR map sorted by `Cbor.keyLt`. -/
def decodeBattleCommand (v : CborVal) : Except WireCodecError BattleCommand := do
  let entries ← asMapEntries (ne "BattleCommand") v
  match entries with
  | [eTag, eHash] =>
    let vTag ← expectField (ne "BattleCommand") "tag" eTag
    let tag ← asNonEmptyText (ne "BattleCommand") vTag
    match tag.raw with
    | "handshake" =>
      let vHash ← expectField (ne "BattleCommand.handshake") "schemaHash" eHash
      let h ← decodeSchemaHash (ne "BattleCommand.handshake.schemaHash") vHash
      .ok (.handshake h)
    | _ => .error (.unknownTag tag)
  | [eTag, e1, e2] =>
    let vTag ← expectField (ne "BattleCommand") "tag" eTag
    let tag ← asNonEmptyText (ne "BattleCommand") vTag
    match tag.raw with
    | "tickTimeout" =>
      let vNow ← expectField (ne "BattleCommand.tickTimeout") "nowMs" e1
      let vMatch ← expectField (ne "BattleCommand.tickTimeout") "matchId" e2
      let nowMs ← decodeTimestamp (ne "BattleCommand.tickTimeout.nowMs") vNow
      let matchId ← decodeFieldId (ne "BattleCommand.tickTimeout.matchId") vMatch
      .ok (.tickTimeout matchId nowMs)
    | "syncSince" =>
      let vMatch ← expectField (ne "BattleCommand.syncSince") "matchId" e1
      let vSeq ← expectField (ne "BattleCommand.syncSince") "sinceSeq" e2
      let matchId ← decodeFieldId (ne "BattleCommand.syncSince.matchId") vMatch
      let sinceSeq ← decodeActionCount (ne "BattleCommand.syncSince.sinceSeq") vSeq
      .ok (.syncSince matchId sinceSeq)
    | "suggestBotAction" =>
      let vActor ← expectField (ne "BattleCommand.suggestBotAction") "actor" e1
      let vMatch ← expectField (ne "BattleCommand.suggestBotAction") "matchId" e2
      let actor ← decodeUnitId (ne "BattleCommand.suggestBotAction.actor") vActor
      let matchId ← decodeFieldId (ne "BattleCommand.suggestBotAction.matchId") vMatch
      .ok (.suggestBotAction matchId actor)
    | _ => .error (.unknownTag tag)
  | [eTag, eActor, eAction, eMatch] =>
    let vTag ← expectField (ne "BattleCommand") "tag" eTag
    let tag ← asNonEmptyText (ne "BattleCommand") vTag
    match tag.raw with
    | "submitAction" =>
      let vActor ← expectField (ne "BattleCommand.submitAction") "actor" eActor
      let vAction ← expectField (ne "BattleCommand.submitAction") "action" eAction
      let vMatch ← expectField (ne "BattleCommand.submitAction") "matchId" eMatch
      let actor ← decodeUnitId (ne "BattleCommand.submitAction.actor") vActor
      let action ← decodePlyAction vAction
      let matchId ← decodeFieldId (ne "BattleCommand.submitAction.matchId") vMatch
      .ok (.submitAction matchId actor action)
    | "previewAction" =>
      let vActor ← expectField (ne "BattleCommand.previewAction") "actor" eActor
      let vAction ← expectField (ne "BattleCommand.previewAction") "action" eAction
      let vMatch ← expectField (ne "BattleCommand.previewAction") "matchId" eMatch
      let actor ← decodeUnitId (ne "BattleCommand.previewAction.actor") vActor
      let action ← decodePlyAction vAction
      let matchId ← decodeFieldId (ne "BattleCommand.previewAction.matchId") vMatch
      .ok (.previewAction matchId actor action)
    | _ => .error (.unknownTag tag)
  | [] | [_] | _ :: _ :: _ :: _ :: _ :: _ =>
    .error (.unexpectedShape (ne "BattleCommand"))

/-! ### `BattleOutcomeDto` -/

/-- Encode `BattleOutcomeDto` as a canonical CBOR text string matching `btProtocol`. -/
def encodeBattleOutcomeDto : BattleOutcomeDto → CborVal
  | .inProgress   => textVal "inProgress"
  | .attackerWins => textVal "attackerWins"
  | .defenderWins => textVal "defenderWins"
  | .worldWins    => textVal "worldWins"

@[simp] private def battleOutcomeTags : List (String × BattleOutcomeDto) :=
  [ ("inProgress", .inProgress), ("attackerWins", .attackerWins)
  , ("defenderWins", .defenderWins), ("worldWins", .worldWins) ]

/-- Decode `BattleOutcomeDto` from a canonical tagged CBOR map. -/
def decodeBattleOutcomeDto (v : CborVal) : Except WireCodecError BattleOutcomeDto := do
  let tag ← decodeUnitTag (ne "BattleOutcomeDto") v
  lookupTag battleOutcomeTags tag

/-! ### `PlyPhaseDto` -/

/-- Encode `PlyPhaseDto` as a canonical tagged CBOR map sorted by `Cbor.keyLt`. -/
def encodePlyPhaseDto : PlyPhaseDto → CborVal
  | .firstAction =>
    .map [ (key "tag", textVal "firstAction") ]
  | .secondAction unitId firstKind =>
    .map
      [ (key "tag",       textVal "secondAction")
      , (key "unitId",    encodeUnitId unitId)
      , (key "firstKind", .text (.nonEmpty firstKind)) ]

/-- Decode `PlyPhaseDto` from a canonical tagged CBOR map sorted by `Cbor.keyLt`. -/
def decodePlyPhaseDto (v : CborVal) : Except WireCodecError PlyPhaseDto := do
  let entries ← asMapEntries (ne "PlyPhaseDto") v
  match entries with
  | [eTag] =>
    let vTag ← expectField (ne "PlyPhaseDto") "tag" eTag
    let tag ← asNonEmptyText (ne "PlyPhaseDto") vTag
    match tag.raw with
    | "firstAction" => .ok .firstAction
    | _             => .error (.unknownTag tag)
  | [eTag, eUnit, eKind] =>
    let vTag ← expectField (ne "PlyPhaseDto") "tag" eTag
    let tag ← asNonEmptyText (ne "PlyPhaseDto") vTag
    match tag.raw with
    | "secondAction" =>
      let vUnit ← expectField (ne "PlyPhaseDto.secondAction") "unitId" eUnit
      let vKind ← expectField (ne "PlyPhaseDto.secondAction") "firstKind" eKind
      let unitId ← decodeUnitId (ne "PlyPhaseDto.secondAction.unitId") vUnit
      let firstKind ← asNonEmptyText (ne "PlyPhaseDto.secondAction.firstKind") vKind
      .ok (.secondAction unitId firstKind)
    | _ => .error (.unknownTag tag)
  | [] | [_, _] | _ :: _ :: _ :: _ :: _ =>
    .error (.unexpectedShape (ne "PlyPhaseDto"))

/-! ### `TileView` -/

/-- Encode `TileView` as a canonical CBOR map sorted by `Cbor.keyLt`. -/
def encodeTileView (t : TileView) : CborVal :=
  .map
    [ (key "pos",  encodeHexDto t.pos)
    , (key "comp", encodeStoneDto t.comp) ]

/-- Decode `TileView` from a canonical CBOR map sorted by `Cbor.keyLt`. -/
def decodeTileView (v : CborVal) : Except WireCodecError TileView := do
  let entries ← asMapEntries (ne "TileView") v
  match entries with
  | [ePos, eComp] =>
    let vPos ← expectField (ne "TileView") "pos" ePos
    let vComp ← expectField (ne "TileView") "comp" eComp
    let pos ← decodeHexDto vPos
    let comp ← decodeStoneDto vComp
    .ok { pos := pos, comp := comp }
  | [] | [_] | _ :: _ :: _ :: _ =>
    .error (.unexpectedShape (ne "TileView"))

/-! ### `ImpactKind` and `DotTicketView` -/

/-- Encode `ImpactKind` as a canonical CBOR text string matching `btProtocol`. -/
def encodeImpactKind : ImpactKind → CborVal
  | .damage => textVal "damage"
  | .heal   => textVal "heal"

/-- Decode `ImpactKind` from a canonical CBOR text string. -/
def decodeImpactKind (v : CborVal) : Except WireCodecError ImpactKind := do
  let tag ← decodeUnitTag (ne "ImpactKind") v
  match tag.raw with
  | "damage" => .ok .damage
  | "heal"   => .ok .heal
  | _        => .error (.unknownTag tag)

/-- Encode `DotTicketView` as a canonical CBOR map sorted by `Cbor.keyLt`. -/
def encodeDotTicketView (d : DotTicketView) : CborVal :=
  .map
    [ (key "kind",      encodeImpactKind d.kind)
    , (key "amount",    encodeStatVal d.amount)
    , (key "targetId",  encodeUnitId d.targetId)
    , (key "remaining", encodeDotRemaining d.remaining) ]

/-- Decode `DotTicketView` from a canonical CBOR map sorted by `Cbor.keyLt`. -/
def decodeDotTicketView (v : CborVal) : Except WireCodecError DotTicketView := do
  let entries ← asMapEntries (ne "DotTicketView") v
  let (vKind, r1)      ← popField (ne "DotTicketView") "kind" entries
  let (vAmount, r2)    ← popField (ne "DotTicketView") "amount" r1
  let (vTargetId, r3)  ← popField (ne "DotTicketView") "targetId" r2
  let (vRemaining, r4) ← popField (ne "DotTicketView") "remaining" r3
  let () ← expectEnd (ne "DotTicketView") r4
  let kind      ← decodeImpactKind vKind
  let amount    ← decodeStatVal (ne "DotTicketView.amount") vAmount
  let targetId  ← decodeUnitId (ne "DotTicketView.targetId") vTargetId
  let remaining ← decodeDotRemaining (ne "DotTicketView.remaining") vRemaining
  .ok { targetId := targetId, kind := kind, amount := amount, remaining := remaining }

/-! ### `BattleSnapshotView` -/

/-- Encode `BattleSnapshotView` as a canonical CBOR map sorted by `Cbor.keyLt`. -/
def encodeBattleSnapshotView (s : BattleSnapshotView) : CborVal :=
  .map
    [ (key "seq",          encodeActionCount s.seq)
    , (key "dots",         encodeList encodeDotTicketView s.dots)
    , (key "phase",        encodePlyPhaseDto s.phase)
    , (key "tiles",        encodeList encodeTileView s.tiles)
    , (key "units",        encodeList encodeBattleUnitView s.units)
    , (key "matchId",      encodeFieldId s.matchId)
    , (key "outcome",      encodeBattleOutcomeDto s.outcome)
    , (key "legalMoves",   encodeList encodeHexDto s.legalMoves)
    , (key "passStreak",   encodePassStreak s.passStreak)
    , (key "schemaHash",   encodeSchemaHash s.schemaHash)
    , (key "stallTurns",   encodeStallTurns s.stallTurns)
    , (key "actionQueue",  encodeList encodeUnitId s.actionQueue)
    , (key "legalMounts",  encodeList encodeHexDto s.legalMounts)
    , (key "fieldPrimary", encodeElement s.fieldPrimary)
    , (key "legalTargets", encodeList encodeHexDto s.legalTargets) ]

/-- Decode `BattleSnapshotView` from a canonical CBOR map sorted by `Cbor.keyLt`. -/
def decodeBattleSnapshotView (v : CborVal) : Except WireCodecError BattleSnapshotView := do
  let r0 ← asMapEntries (ne "BattleSnapshotView") v
  let (vSeq, r1)      ← popField (ne "BattleSnapshotView") "seq" r0
  let (vDots, r2)     ← popField (ne "BattleSnapshotView") "dots" r1
  let (vPhase, r3)    ← popField (ne "BattleSnapshotView") "phase" r2
  let (vTiles, r4)    ← popField (ne "BattleSnapshotView") "tiles" r3
  let (vUnits, r5)    ← popField (ne "BattleSnapshotView") "units" r4
  let (vMatch, r6)    ← popField (ne "BattleSnapshotView") "matchId" r5
  let (vOutcome, r7)  ← popField (ne "BattleSnapshotView") "outcome" r6
  let (vMoves, r8)    ← popField (ne "BattleSnapshotView") "legalMoves" r7
  let (vPass, r9)     ← popField (ne "BattleSnapshotView") "passStreak" r8
  let (vHash, r10)    ← popField (ne "BattleSnapshotView") "schemaHash" r9
  let (vStall, r11)   ← popField (ne "BattleSnapshotView") "stallTurns" r10
  let (vQueue, r12)   ← popField (ne "BattleSnapshotView") "actionQueue" r11
  let (vMounts, r13)  ← popField (ne "BattleSnapshotView") "legalMounts" r12
  let (vPrimary, r14) ← popField (ne "BattleSnapshotView") "fieldPrimary" r13
  let (vTargets, r15) ← popField (ne "BattleSnapshotView") "legalTargets" r14
  let () ← expectEnd (ne "BattleSnapshotView") r15
  let seq          ← decodeActionCount (ne "BattleSnapshotView.seq") vSeq
  let dots         ← decodeList (ne "BattleSnapshotView.dots") decodeDotTicketView vDots
  let phase        ← decodePlyPhaseDto vPhase
  let tiles        ← decodeList (ne "BattleSnapshotView.tiles") decodeTileView vTiles
  let units        ← decodeList (ne "BattleSnapshotView.units") decodeBattleUnitView vUnits
  let matchId      ← decodeFieldId (ne "BattleSnapshotView.matchId") vMatch
  let outcome      ← decodeBattleOutcomeDto vOutcome
  let legalMoves   ← decodeList (ne "BattleSnapshotView.legalMoves") decodeHexDto vMoves
  let passStreak   ← decodePassStreak (ne "BattleSnapshotView.passStreak") vPass
  let schemaHash   ← decodeSchemaHash (ne "BattleSnapshotView.schemaHash") vHash
  let stallTurns   ← decodeStallTurns (ne "BattleSnapshotView.stallTurns") vStall
  let actionQueue  ← decodeList (ne "BattleSnapshotView.actionQueue") (decodeUnitId (ne "BattleSnapshotView.actionQueue[]")) vQueue
  let legalMounts  ← decodeList (ne "BattleSnapshotView.legalMounts") decodeHexDto vMounts
  let fieldPrimary ← decodeElement vPrimary
  let legalTargets ← decodeList (ne "BattleSnapshotView.legalTargets") decodeHexDto vTargets
  .ok { matchId := matchId
        seq := seq
        schemaHash := schemaHash
        fieldPrimary := fieldPrimary
        phase := phase
        outcome := outcome
        passStreak := passStreak
        stallTurns := stallTurns
        actionQueue := actionQueue
        units := units
        tiles := tiles
        dots := dots
        legalMoves := legalMoves
        legalTargets := legalTargets
        legalMounts := legalMounts }

/-! ### `WireRefusal` -/

/-- Encode `WireRefusal` as a canonical tagged CBOR map sorted by `Cbor.keyLt`. -/
def encodeWireRefusal : WireRefusal → CborVal
  | .schemaMismatch expected actual =>
    .map
      [ (key "tag",      textVal "schemaMismatch")
      , (key "actual",   encodeSchemaHash actual)
      , (key "expected", encodeSchemaHash expected) ]
  | .invalidCommand reason =>
    .map [ (key "tag", textVal "invalidCommand"), (key "reason", .text (.nonEmpty reason)) ]
  | .illegalAction reason =>
    .map [ (key "tag", textVal "illegalAction"), (key "reason", .text (.nonEmpty reason)) ]
  | .notYourTurn activeUnit =>
    .map [ (key "tag", textVal "notYourTurn"), (key "activeUnit", encodeUnitId activeUnit) ]
  | .battleEnded =>
    .map [ (key "tag", textVal "battleEnded") ]

private inductive RefusalUnaryTag where
  | invalidCommand
  | illegalAction
  | notYourTurn
  deriving Repr, BEq, DecidableEq

@[simp] private def refusalUnaryTags : List (String × RefusalUnaryTag) :=
  [("invalidCommand", .invalidCommand), ("illegalAction", .illegalAction), ("notYourTurn", .notYourTurn)]

/-- Decode `WireRefusal` from a canonical tagged CBOR map sorted by `Cbor.keyLt`. -/
def decodeWireRefusal (v : CborVal) : Except WireCodecError WireRefusal := do
  let entries ← asMapEntries (ne "WireRefusal") v
  match entries with
  | [eTag] =>
    let vTag ← expectField (ne "WireRefusal") "tag" eTag
    let tag ← asNonEmptyText (ne "WireRefusal") vTag
    match tag.raw with
    | "battleEnded" => .ok .battleEnded
    | _             => .error (.unknownTag tag)
  | [eTag, eArg] =>
    let vTag ← expectField (ne "WireRefusal") "tag" eTag
    let tag ← asNonEmptyText (ne "WireRefusal") vTag
    match ← lookupTag refusalUnaryTags tag with
    | .invalidCommand =>
      let vReason ← expectField (ne "WireRefusal.invalidCommand") "reason" eArg
      let reason ← asNonEmptyText (ne "WireRefusal.invalidCommand.reason") vReason
      .ok (.invalidCommand reason)
    | .illegalAction =>
      let vReason ← expectField (ne "WireRefusal.illegalAction") "reason" eArg
      let reason ← asNonEmptyText (ne "WireRefusal.illegalAction.reason") vReason
      .ok (.illegalAction reason)
    | .notYourTurn =>
      let vUnit ← expectField (ne "WireRefusal.notYourTurn") "activeUnit" eArg
      let activeUnit ← decodeUnitId (ne "WireRefusal.notYourTurn.activeUnit") vUnit
      .ok (.notYourTurn activeUnit)
  | [eTag, eActual, eExpected] =>
    let vTag ← expectField (ne "WireRefusal") "tag" eTag
    let tag ← asNonEmptyText (ne "WireRefusal") vTag
    match tag.raw with
    | "schemaMismatch" =>
      let vActual ← expectField (ne "WireRefusal.schemaMismatch") "actual" eActual
      let vExpected ← expectField (ne "WireRefusal.schemaMismatch") "expected" eExpected
      let actual ← decodeSchemaHash (ne "WireRefusal.schemaMismatch.actual") vActual
      let expected ← decodeSchemaHash (ne "WireRefusal.schemaMismatch.expected") vExpected
      .ok (.schemaMismatch expected actual)
    | _ => .error (.unknownTag tag)
  | [] | _ :: _ :: _ :: _ :: _ =>
    .error (.unexpectedShape (ne "WireRefusal"))

/-! ### `UnitImpactPreview` and `ActionPreviewView` -/

/-- Encode `UnitImpactPreview` as a canonical CBOR map sorted by `Cbor.keyLt`. -/
def encodeUnitImpactPreview (u : UnitImpactPreview) : CborVal :=
  .map
    [ (key "pos",        encodeHexDto u.pos)
    , (key "kind",       encodeImpactKind u.kind)
    , (key "turns",      encodeDotRemaining u.turns)
    , (key "amount",     encodeStatVal u.amount)
    , (key "nextHp",     encodeStatVal u.nextHp)
    , (key "prevHp",     encodeStatVal u.prevHp)
    , (key "unitId",     encodeUnitId u.unitId)
    , (key "tileWeight", encodeWeightVal u.tileWeight) ]

/-- Decode `UnitImpactPreview` from a canonical CBOR map sorted by `Cbor.keyLt`. -/
def decodeUnitImpactPreview (v : CborVal) : Except WireCodecError UnitImpactPreview := do
  let entries ← asMapEntries (ne "UnitImpactPreview") v
  let (vPos, r1)        ← popField (ne "UnitImpactPreview") "pos" entries
  let (vKind, r2)       ← popField (ne "UnitImpactPreview") "kind" r1
  let (vTurns, r3)      ← popField (ne "UnitImpactPreview") "turns" r2
  let (vAmount, r4)     ← popField (ne "UnitImpactPreview") "amount" r3
  let (vNextHp, r5)     ← popField (ne "UnitImpactPreview") "nextHp" r4
  let (vPrevHp, r6)     ← popField (ne "UnitImpactPreview") "prevHp" r5
  let (vUnitId, r7)     ← popField (ne "UnitImpactPreview") "unitId" r6
  let (vTileWeight, r8) ← popField (ne "UnitImpactPreview") "tileWeight" r7
  expectEnd (ne "UnitImpactPreview") r8
  let pos        ← decodeHexDto vPos
  let kind       ← decodeImpactKind vKind
  let turns      ← decodeDotRemaining (ne "UnitImpactPreview.turns") vTurns
  let amount     ← decodeStatVal (ne "UnitImpactPreview.amount") vAmount
  let nextHp     ← decodeStatVal (ne "UnitImpactPreview.nextHp") vNextHp
  let prevHp     ← decodeStatVal (ne "UnitImpactPreview.prevHp") vPrevHp
  let unitId     ← decodeUnitId (ne "UnitImpactPreview.unitId") vUnitId
  let tileWeight ← decodeWeightVal (ne "UnitImpactPreview.tileWeight") vTileWeight
  .ok
    { unitId     := unitId
      pos        := pos
      kind       := kind
      amount     := amount
      turns      := turns
      prevHp     := prevHp
      nextHp     := nextHp
      tileWeight := tileWeight }

/-- Encode `ActionPreviewView` as a canonical CBOR map sorted by `Cbor.keyLt`. -/
def encodeActionPreviewView (p : ActionPreviewView) : CborVal :=
  .map
    [ (key "seq",           encodeActionCount p.seq)
    , (key "actor",         encodeUnitId p.actor)
    , (key "action",        encodePlyAction p.action)
    , (key "impacts",       encodeList encodeUnitImpactPreview p.impacts)
    , (key "matchId",       encodeFieldId p.matchId)
    , (key "affectedHexes", encodeList encodeHexDto p.affectedHexes) ]

/-- Decode `ActionPreviewView` from a canonical CBOR map sorted by `Cbor.keyLt`. -/
def decodeActionPreviewView (v : CborVal) : Except WireCodecError ActionPreviewView := do
  let entries ← asMapEntries (ne "ActionPreviewView") v
  let (vSeq, r1)           ← popField (ne "ActionPreviewView") "seq" entries
  let (vActor, r2)         ← popField (ne "ActionPreviewView") "actor" r1
  let (vAction, r3)        ← popField (ne "ActionPreviewView") "action" r2
  let (vImpacts, r4)       ← popField (ne "ActionPreviewView") "impacts" r3
  let (vMatchId, r5)       ← popField (ne "ActionPreviewView") "matchId" r4
  let (vAffectedHexes, r6) ← popField (ne "ActionPreviewView") "affectedHexes" r5
  expectEnd (ne "ActionPreviewView") r6
  let seq           ← decodeActionCount (ne "ActionPreviewView.seq") vSeq
  let actor         ← decodeUnitId (ne "ActionPreviewView.actor") vActor
  let action        ← decodePlyAction vAction
  let impacts       ← decodeList (ne "ActionPreviewView.impacts") decodeUnitImpactPreview vImpacts
  let matchId       ← decodeFieldId (ne "ActionPreviewView.matchId") vMatchId
  let affectedHexes ← decodeList (ne "ActionPreviewView.affectedHexes") decodeHexDto vAffectedHexes
  .ok
    { matchId       := matchId
      seq           := seq
      actor         := actor
      action        := action
      affectedHexes := affectedHexes
      impacts       := impacts }

/-! ### `ServerEnvelope` -/

/-- Encode `ServerEnvelope` as a canonical tagged CBOR map sorted by `Cbor.keyLt`. -/
def encodeServerEnvelope : ServerEnvelope → CborVal
  | .handshakeOk schemaHash =>
    .map [ (key "tag", textVal "handshakeOk"), (key "schemaHash", encodeSchemaHash schemaHash) ]
  | .snapshot view =>
    .map [ (key "tag", textVal "snapshot"), (key "view", encodeBattleSnapshotView view) ]
  | .actionPreview view =>
    .map [ (key "tag", textVal "actionPreview"), (key "view", encodeActionPreviewView view) ]
  | .botSuggestion actor action =>
    .map
      [ (key "tag",    textVal "botSuggestion")
      , (key "actor",  encodeUnitId actor)
      , (key "action", encodePlyAction action) ]
  | .refusal err =>
    .map [ (key "err", encodeWireRefusal err), (key "tag", textVal "refusal") ]

/-- Decode `ServerEnvelope` from a canonical tagged CBOR map sorted by `Cbor.keyLt`. -/
def decodeServerEnvelope (v : CborVal) : Except WireCodecError ServerEnvelope := do
  let entries ← asMapEntries (ne "ServerEnvelope") v
  match entries with
  | [e0, e1] =>
    match asEntryKey (ne "ServerEnvelope") e0.1 with
    | .error e => .error e
    | .ok k0 =>
      match k0.raw with
      | "err" =>
        let vTag ← expectField (ne "ServerEnvelope") "tag" e1
        let tag ← asNonEmptyText (ne "ServerEnvelope") vTag
        match tag.raw with
        | "refusal" =>
          let err ← decodeWireRefusal e0.2
          .ok (.refusal err)
        | _ => .error (.unknownTag tag)
      | "tag" =>
        let tag ← asNonEmptyText (ne "ServerEnvelope") e0.2
        match tag.raw with
        | "handshakeOk" =>
          let vHash ← expectField (ne "ServerEnvelope.handshakeOk") "schemaHash" e1
          let h ← decodeSchemaHash (ne "ServerEnvelope.handshakeOk.schemaHash") vHash
          .ok (.handshakeOk h)
        | "snapshot" =>
          let vView ← expectField (ne "ServerEnvelope.snapshot") "view" e1
          let view ← decodeBattleSnapshotView vView
          .ok (.snapshot view)
        | "actionPreview" =>
          let vView ← expectField (ne "ServerEnvelope.actionPreview") "view" e1
          let view ← decodeActionPreviewView vView
          .ok (.actionPreview view)
        | _ => .error (.unknownTag tag)
      | _ => .error (.unexpectedShape (ne "ServerEnvelope"))
  | [eTag, eActor, eAction] =>
    let vTag ← expectField (ne "ServerEnvelope") "tag" eTag
    let tag ← asNonEmptyText (ne "ServerEnvelope") vTag
    match tag.raw with
    | "botSuggestion" =>
      let vActor ← expectField (ne "ServerEnvelope.botSuggestion") "actor" eActor
      let vAction ← expectField (ne "ServerEnvelope.botSuggestion") "action" eAction
      let actor ← decodeUnitId (ne "ServerEnvelope.botSuggestion.actor") vActor
      let action ← decodePlyAction vAction
      .ok (.botSuggestion actor action)
    | _ => .error (.unknownTag tag)
  | [] | [_] | _ :: _ :: _ :: _ :: _ =>
    .error (.unexpectedShape (ne "ServerEnvelope"))

/-! ## 4. Byte-Level Entrypoints -/

/-- Encode a `BattleCommand` into canonical bounded `PayloadBytes`. -/
def encodeBattleCommandBytes (cmd : BattleCommand) : Except WireCodecError PayloadBytes :=
  match Cbor.encodeBytes (encodeBattleCommand cmd) with
  | .ok pb => .ok pb
  | .error e => .error (.cbor e)

/-- Decode a `BattleCommand` from a raw RFC 8949 canonical CBOR byte list. -/
def decodeBattleCommandFromList (bs : List UInt8) : Except WireCodecError BattleCommand :=
  match Cbor.decode bs with
  | .ok v => decodeBattleCommand v
  | .error e => .error (.cbor e)

/-- Decode a `BattleCommand` from bounded canonical `PayloadBytes`. -/
def decodeBattleCommandBytes (pb : PayloadBytes) : Except WireCodecError BattleCommand :=
  decodeBattleCommandFromList pb.raw.data.toList

/-- Encode a `ServerEnvelope` into canonical bounded `PayloadBytes`. -/
def encodeServerEnvelopeBytes (env : ServerEnvelope) : Except WireCodecError PayloadBytes :=
  match Cbor.encodeBytes (encodeServerEnvelope env) with
  | .ok pb => .ok pb
  | .error e => .error (.cbor e)

/-- Decode a `ServerEnvelope` from a raw RFC 8949 canonical CBOR byte list. -/
def decodeServerEnvelopeFromList (bs : List UInt8) : Except WireCodecError ServerEnvelope :=
  match Cbor.decode bs with
  | .ok v => decodeServerEnvelope v
  | .error e => .error (.cbor e)

/-- Decode a `ServerEnvelope` from bounded canonical `PayloadBytes`. -/
def decodeServerEnvelopeBytes (pb : PayloadBytes) : Except WireCodecError ServerEnvelope :=
  decodeServerEnvelopeFromList pb.raw.data.toList

/-! ## 5. RFC 8949 Length-Bound Predicates for Unbounded Schema Fields -/

/-- Check that a `NonEmptyText` fits in an RFC 8949 64-bit UTF-8 byte-length header (`< 2^64`). -/
def fitsCborText (t : NonEmptyText) : Bool :=
  decide ((CborText.nonEmpty t).toBytes.length < maxCborUint64)

/-- Check that every unbounded list field in a `PlyAction` fits in an RFC 8949 64-bit header. -/
def plyActionWithinCborBounds : PlyAction → Bool
  | .targetBow _ targets => decide (targets.length < maxCborUint64)
  | .move _ | .targetSingle _ | .mount _ | .pass | .retreat | .surrender => true

/-- Check that every unbounded list field in a `BattleCommand` fits in an RFC 8949 64-bit header. -/
def battleCommandWithinCborBounds : BattleCommand → Bool
  | .submitAction _ _ action => plyActionWithinCborBounds action
  | .previewAction _ _ action => plyActionWithinCborBounds action
  | .suggestBotAction _ _ | .tickTimeout _ _ | .syncSince _ _ | .handshake _ => true

/-- Check that every unbounded text field in a `PlyPhaseDto` fits in an RFC 8949 64-bit header. -/
def plyPhaseWithinCborBounds : PlyPhaseDto → Bool
  | .firstAction => true
  | .secondAction _ firstKind => fitsCborText firstKind

/-- Check that every unbounded text field in a `WireRefusal` fits in an RFC 8949 64-bit header. -/
def wireRefusalWithinCborBounds : WireRefusal → Bool
  | .invalidCommand reason => fitsCborText reason
  | .illegalAction reason  => fitsCborText reason
  | .schemaMismatch _ _ | .notYourTurn _ | .battleEnded => true

/-- Check that every unbounded list and text field in a `BattleSnapshotView` fits in RFC 8949 headers. -/
def battleSnapshotWithinCborBounds (s : BattleSnapshotView) : Bool :=
  plyPhaseWithinCborBounds s.phase
    && decide (s.dots.length < maxCborUint64)
    && decide (s.tiles.length < maxCborUint64)
    && decide (s.units.length < maxCborUint64)
    && decide (s.actionQueue.length < maxCborUint64)
    && decide (s.legalMoves.length < maxCborUint64)
    && decide (s.legalTargets.length < maxCborUint64)
    && decide (s.legalMounts.length < maxCborUint64)

/-- Check that every unbounded list field in an `ActionPreviewView` fits in RFC 8949 headers. -/
def actionPreviewWithinCborBounds (p : ActionPreviewView) : Bool :=
  plyActionWithinCborBounds p.action
    && decide (p.impacts.length < maxCborUint64)
    && decide (p.affectedHexes.length < maxCborUint64)

/-- Check that every unbounded list and text field in a `ServerEnvelope` fits in RFC 8949 headers. -/
def serverEnvelopeWithinCborBounds : ServerEnvelope → Bool
  | .handshakeOk _         => true
  | .snapshot view         => battleSnapshotWithinCborBounds view
  | .actionPreview view    => actionPreviewWithinCborBounds view
  | .botSuggestion _ act   => plyActionWithinCborBounds act
  | .refusal err           => wireRefusalWithinCborBounds err

/-! ## 6. Co-located Kernel Proofs (`INV-WIRE-CODEC-01`, `INV-WIRE-CODEC-02`) -/

private theorem encodeElement_isCanonical (e : Element) :
    (encodeElement e).isCanonical = true := by
  cases e <;> decide

private theorem encodeDirection_isCanonical (d : Direction) :
    (encodeDirection d).isCanonical = true := by
  cases d <;> decide

private theorem encodeWeaponKind_isCanonical (w : WeaponKind) :
    (encodeWeaponKind w).isCanonical = true := by
  cases w <;> decide

private theorem encodeBattleSide_isCanonical (s : BattleSide) :
    (encodeBattleSide s).isCanonical = true := by
  cases s <;> decide

private theorem encodeBattleUnitKind_isCanonical (k : BattleUnitKind) :
    (encodeBattleUnitKind k).isCanonical = true := by
  cases k <;> decide

private theorem encodeBattleOutcomeDto_isCanonical (o : BattleOutcomeDto) :
    (encodeBattleOutcomeDto o).isCanonical = true := by
  cases o <;> decide

private theorem encodeStoneDto_isCanonical (s : StoneDto) :
    (encodeStoneDto s).isCanonical = true := by
  simp only [encodeStoneDto, CborVal.isCanonical, entriesCanonical, checkMapOrder,
    List.length_cons, List.length_nil, encodeElemVal, key, NonEmptyText.ofLiteral,
    Bool.and_true]
  rfl

private theorem encodeHexDto_isCanonical (h : HexDto) :
    (encodeHexDto h).isCanonical = true := by
  simp only [encodeHexDto, CborVal.isCanonical, entriesCanonical, checkMapOrder,
    List.length_cons, List.length_nil, encodeGridCoord_isCanonical, key, NonEmptyText.ofLiteral,
    Bool.and_true]
  rfl

private theorem encodeTileView_isCanonical (t : TileView) :
    (encodeTileView t).isCanonical = true := by
  simp only [encodeTileView, CborVal.isCanonical, entriesCanonical, checkMapOrder,
    List.length_cons, List.length_nil, encodeHexDto_isCanonical, encodeStoneDto_isCanonical,
    key, NonEmptyText.ofLiteral, Bool.and_true]
  rfl

private theorem encodeBattleUnitView_isCanonical (u : BattleUnitView) :
    (encodeBattleUnitView u).isCanonical = true := by
  simp only [encodeBattleUnitView, CborVal.isCanonical, entriesCanonical, checkMapOrder,
    List.length_cons, List.length_nil, encodeStatVal, encodeUnitId, encodeHexDto_isCanonical,
    encodeStoneDto_isCanonical, encodeBattleUnitKind_isCanonical, encodeBattleSide_isCanonical,
    encodePlayerId, encodeDirection_isCanonical, encodeWeaponKind_isCanonical, encodeWeightVal,
    encodeElement_isCanonical, encodeSquadSlot, key, NonEmptyText.ofLiteral, Bool.and_true]
  rfl

private theorem encodePlyAction_isCanonical (a : PlyAction)
    (hb : plyActionWithinCborBounds a = true) :
    (encodePlyAction a).isCanonical = true := by
  cases a with
  | move dest =>
    simp only [encodePlyAction, CborVal.isCanonical, entriesCanonical, checkMapOrder,
      List.length_cons, List.length_nil, encodeHexDto_isCanonical, textVal, key,
      NonEmptyText.ofLiteral, Bool.and_true]
    rfl
  | targetSingle target =>
    simp only [encodePlyAction, CborVal.isCanonical, entriesCanonical, checkMapOrder,
      List.length_cons, List.length_nil, encodeHexDto_isCanonical, textVal, key,
      NonEmptyText.ofLiteral, Bool.and_true]
    rfl
  | targetBow dir targets =>
    have hlen : decide (targets.length < maxCborUint64) = true := by
      simpa [plyActionWithinCborBounds] using hb
    have hitems : itemsCanonical (targets.map encodeHexDto) = true :=
      itemsCanonical_map encodeHexDto targets (fun h _ => encodeHexDto_isCanonical h)
    simp only [encodePlyAction, CborVal.isCanonical, entriesCanonical, checkMapOrder,
      List.length_cons, List.length_nil, encodeDirection_isCanonical, encodeList, List.length_map,
      hlen, hitems, textVal, key, NonEmptyText.ofLiteral, Bool.and_true]
    rfl
  | mount nescientHex =>
    simp only [encodePlyAction, CborVal.isCanonical, entriesCanonical, checkMapOrder,
      List.length_cons, List.length_nil, encodeHexDto_isCanonical, textVal, key,
      NonEmptyText.ofLiteral, Bool.and_true]
    rfl
  | pass | retreat | surrender => decide

private theorem encodePlyPhaseDto_isCanonical (p : PlyPhaseDto)
    (hb : plyPhaseWithinCborBounds p = true) :
    (encodePlyPhaseDto p).isCanonical = true := by
  cases p with
  | firstAction => decide
  | secondAction unitId firstKind =>
    have hfk : decide ((CborText.nonEmpty firstKind).toBytes.length < maxCborUint64) = true := by
      simpa [plyPhaseWithinCborBounds, fitsCborText] using hb
    simp only [encodePlyPhaseDto, CborVal.isCanonical, entriesCanonical, checkMapOrder,
      List.length_cons, List.length_nil, encodeUnitId, hfk, textVal, key,
      NonEmptyText.ofLiteral, Bool.and_true]
    rfl

private theorem encodeWireRefusal_isCanonical (r : WireRefusal)
    (hb : wireRefusalWithinCborBounds r = true) :
    (encodeWireRefusal r).isCanonical = true := by
  cases r with
  | schemaMismatch expected actual =>
    simp only [encodeWireRefusal, CborVal.isCanonical, entriesCanonical, checkMapOrder,
      List.length_cons, List.length_nil, encodeSchemaHash_isCanonical,
      textVal, key, NonEmptyText.ofLiteral, Bool.and_true]
    rfl
  | invalidCommand reason =>
    have hr : decide ((CborText.nonEmpty reason).toBytes.length < maxCborUint64) = true := by
      simpa [wireRefusalWithinCborBounds, fitsCborText] using hb
    simp only [encodeWireRefusal, CborVal.isCanonical, entriesCanonical, checkMapOrder,
      List.length_cons, List.length_nil, hr, textVal, key, NonEmptyText.ofLiteral,
      Bool.and_true]
    rfl
  | illegalAction reason =>
    have hr : decide ((CborText.nonEmpty reason).toBytes.length < maxCborUint64) = true := by
      simpa [wireRefusalWithinCborBounds, fitsCborText] using hb
    simp only [encodeWireRefusal, CborVal.isCanonical, entriesCanonical, checkMapOrder,
      List.length_cons, List.length_nil, hr, textVal, key, NonEmptyText.ofLiteral,
      Bool.and_true]
    rfl
  | notYourTurn activeUnit =>
    simp only [encodeWireRefusal, CborVal.isCanonical, entriesCanonical, checkMapOrder,
      List.length_cons, List.length_nil, encodeUnitId, textVal, key, NonEmptyText.ofLiteral,
      Bool.and_true]
    rfl
  | battleEnded => decide

private theorem encodeImpactKind_isCanonical (k : ImpactKind) :
    (encodeImpactKind k).isCanonical = true := by
  cases k <;> decide

private theorem encodeDotTicketView_isCanonical (d : DotTicketView) :
    (encodeDotTicketView d).isCanonical = true := by
  simp only [encodeDotTicketView, CborVal.isCanonical, entriesCanonical, checkMapOrder,
    List.length_cons, List.length_nil, encodeImpactKind_isCanonical, encodeStatVal,
    encodeUnitId, encodeDotRemaining, key, NonEmptyText.ofLiteral, Bool.and_true]
  rfl

private theorem encodeBattleSnapshotView_isCanonical (s : BattleSnapshotView)
    (hb : battleSnapshotWithinCborBounds s = true) :
    (encodeBattleSnapshotView s).isCanonical = true := by
  simp only [battleSnapshotWithinCborBounds, Bool.and_eq_true] at hb
  rcases hb with ⟨⟨⟨⟨⟨⟨⟨hphase, hdots⟩, htiles⟩, hunits⟩, hqueue⟩, hmoves⟩, htargets⟩, hmounts⟩
  have hDotsCan : itemsCanonical (s.dots.map encodeDotTicketView) = true :=
    itemsCanonical_map encodeDotTicketView s.dots (fun d _ => encodeDotTicketView_isCanonical d)
  have hTilesCan : itemsCanonical (s.tiles.map encodeTileView) = true :=
    itemsCanonical_map encodeTileView s.tiles (fun t _ => encodeTileView_isCanonical t)
  have hUnitsCan : itemsCanonical (s.units.map encodeBattleUnitView) = true :=
    itemsCanonical_map encodeBattleUnitView s.units (fun u _ => encodeBattleUnitView_isCanonical u)
  have hQueueCan : itemsCanonical (s.actionQueue.map encodeUnitId) = true :=
    itemsCanonical_map encodeUnitId s.actionQueue (fun _ _ => rfl)
  have hMovesCan : itemsCanonical (s.legalMoves.map encodeHexDto) = true :=
    itemsCanonical_map encodeHexDto s.legalMoves (fun h _ => encodeHexDto_isCanonical h)
  have hTargetsCan : itemsCanonical (s.legalTargets.map encodeHexDto) = true :=
    itemsCanonical_map encodeHexDto s.legalTargets (fun h _ => encodeHexDto_isCanonical h)
  have hMountsCan : itemsCanonical (s.legalMounts.map encodeHexDto) = true :=
    itemsCanonical_map encodeHexDto s.legalMounts (fun h _ => encodeHexDto_isCanonical h)
  simp only [encodeBattleSnapshotView, CborVal.isCanonical, entriesCanonical, checkMapOrder,
    List.length_cons, List.length_nil, encodeActionCount,
    encodePlyPhaseDto_isCanonical s.phase hphase, encodeList, List.length_map,
    hdots, htiles, hunits, hqueue, hmoves, htargets, hmounts,
    hDotsCan, hTilesCan, hUnitsCan, hQueueCan, hMovesCan, hTargetsCan, hMountsCan,
    encodeFieldId, encodeBattleOutcomeDto_isCanonical, encodePassStreak,
    encodeSchemaHash_isCanonical, encodeStallTurns, encodeElement_isCanonical,
    key, NonEmptyText.ofLiteral, Bool.and_true]
  rfl

private theorem encodeUnitImpactPreview_isCanonical (u : UnitImpactPreview) :
    (encodeUnitImpactPreview u).isCanonical = true := by
  simp only [encodeUnitImpactPreview, CborVal.isCanonical, entriesCanonical, checkMapOrder,
    List.length_cons, List.length_nil, encodeHexDto_isCanonical, encodeImpactKind_isCanonical,
    encodeDotRemaining, encodeStatVal, encodeUnitId, encodeWeightVal,
    key, NonEmptyText.ofLiteral, Bool.and_true]
  rfl

private theorem encodeActionPreviewView_isCanonical (p : ActionPreviewView)
    (hb : actionPreviewWithinCborBounds p = true) :
    (encodeActionPreviewView p).isCanonical = true := by
  simp only [actionPreviewWithinCborBounds, Bool.and_eq_true] at hb
  rcases hb with ⟨⟨hact, himp⟩, hhex⟩
  have hImpCan : itemsCanonical (p.impacts.map encodeUnitImpactPreview) = true :=
    itemsCanonical_map encodeUnitImpactPreview p.impacts (fun u _ => encodeUnitImpactPreview_isCanonical u)
  have hHexCan : itemsCanonical (p.affectedHexes.map encodeHexDto) = true :=
    itemsCanonical_map encodeHexDto p.affectedHexes (fun h _ => encodeHexDto_isCanonical h)
  simp only [encodeActionPreviewView, CborVal.isCanonical, entriesCanonical, checkMapOrder,
    List.length_cons, List.length_nil, encodeActionCount, encodeUnitId,
    encodePlyAction_isCanonical p.action hact, encodeList, List.length_map,
    himp, hhex, hImpCan, hHexCan, encodeFieldId,
    key, NonEmptyText.ofLiteral, Bool.and_true]
  rfl

/-- Enforces: INV-WIRE-CODEC-01 -/
theorem encodeBattleCommand_isCanonical (cmd : BattleCommand)
    (hb : battleCommandWithinCborBounds cmd = true) :
    (encodeBattleCommand cmd).isCanonical = true := by
  cases cmd with
  | submitAction matchId actor action =>
    have ha : plyActionWithinCborBounds action = true := hb
    simp only [encodeBattleCommand, CborVal.isCanonical, entriesCanonical, checkMapOrder,
      List.length_cons, List.length_nil, encodeUnitId, encodePlyAction_isCanonical action ha,
      encodeFieldId, textVal, key, NonEmptyText.ofLiteral, Bool.and_true]
    rfl
  | previewAction matchId actor action =>
    have ha : plyActionWithinCborBounds action = true := hb
    simp only [encodeBattleCommand, CborVal.isCanonical, entriesCanonical, checkMapOrder,
      List.length_cons, List.length_nil, encodeUnitId, encodePlyAction_isCanonical action ha,
      encodeFieldId, textVal, key, NonEmptyText.ofLiteral, Bool.and_true]
    rfl
  | suggestBotAction matchId actor =>
    simp only [encodeBattleCommand, CborVal.isCanonical, entriesCanonical, checkMapOrder,
      List.length_cons, List.length_nil, encodeUnitId, encodeFieldId, textVal, key,
      NonEmptyText.ofLiteral, Bool.and_true]
    rfl
  | tickTimeout matchId nowMs =>
    simp only [encodeBattleCommand, CborVal.isCanonical, entriesCanonical, checkMapOrder,
      List.length_cons, List.length_nil, encodeTimestamp, encodeFieldId, textVal, key,
      NonEmptyText.ofLiteral, Bool.and_true]
    rfl
  | syncSince matchId sinceSeq =>
    simp only [encodeBattleCommand, CborVal.isCanonical, entriesCanonical, checkMapOrder,
      List.length_cons, List.length_nil, encodeFieldId, encodeActionCount, textVal, key,
      NonEmptyText.ofLiteral, Bool.and_true]
    rfl
  | handshake schemaHash =>
    simp only [encodeBattleCommand, CborVal.isCanonical, entriesCanonical, checkMapOrder,
      List.length_cons, List.length_nil, encodeSchemaHash_isCanonical,
      textVal, key, NonEmptyText.ofLiteral, Bool.and_true]
    rfl

/-- Enforces: INV-WIRE-CODEC-02 -/
theorem encodeServerEnvelope_isCanonical (env : ServerEnvelope)
    (hb : serverEnvelopeWithinCborBounds env = true) :
    (encodeServerEnvelope env).isCanonical = true := by
  cases env with
  | handshakeOk schemaHash =>
    simp only [encodeServerEnvelope, CborVal.isCanonical, entriesCanonical, checkMapOrder,
      List.length_cons, List.length_nil, encodeSchemaHash_isCanonical,
      textVal, key, NonEmptyText.ofLiteral, Bool.and_true]
    rfl
  | snapshot view =>
    have hv : battleSnapshotWithinCborBounds view = true := hb
    simp only [encodeServerEnvelope, CborVal.isCanonical, entriesCanonical, checkMapOrder,
      List.length_cons, List.length_nil, encodeBattleSnapshotView_isCanonical view hv,
      textVal, key, NonEmptyText.ofLiteral, Bool.and_true]
    rfl
  | actionPreview view =>
    have hv : actionPreviewWithinCborBounds view = true := hb
    simp only [encodeServerEnvelope, CborVal.isCanonical, entriesCanonical, checkMapOrder,
      List.length_cons, List.length_nil, encodeActionPreviewView_isCanonical view hv,
      textVal, key, NonEmptyText.ofLiteral, Bool.and_true]
    rfl
  | botSuggestion actor action =>
    have ha : plyActionWithinCborBounds action = true := hb
    simp only [encodeServerEnvelope, CborVal.isCanonical, entriesCanonical, checkMapOrder,
      List.length_cons, List.length_nil, encodeUnitId, encodePlyAction_isCanonical action ha,
      textVal, key, NonEmptyText.ofLiteral, Bool.and_true]
    rfl
  | refusal err =>
    have he : wireRefusalWithinCborBounds err = true := hb
    simp only [encodeServerEnvelope, CborVal.isCanonical, entriesCanonical, checkMapOrder,
      List.length_cons, List.length_nil, encodeWireRefusal_isCanonical err he,
      textVal, key, NonEmptyText.ofLiteral, Bool.and_true]
    rfl

private theorem decodeElement_encodeElement (e : Element) :
    decodeElement (encodeElement e) = .ok e := by
  cases e <;> simp [decodeElement, encodeElement, bind, Except.bind, ne, NonEmptyText.ofLiteral]

private theorem decodeDirection_encodeDirection (d : Direction) :
    decodeDirection (encodeDirection d) = .ok d := by
  cases d <;> simp [decodeDirection, encodeDirection, bind, Except.bind, ne, NonEmptyText.ofLiteral]

private theorem decodeBattleSide_encodeBattleSide (s : BattleSide) :
    decodeBattleSide (encodeBattleSide s) = .ok s := by
  cases s <;> simp [decodeBattleSide, encodeBattleSide, bind, Except.bind, ne, NonEmptyText.ofLiteral]

private theorem decodeBattleUnitKind_encodeBattleUnitKind (k : BattleUnitKind) :
    decodeBattleUnitKind (encodeBattleUnitKind k) = .ok k := by
  cases k <;> simp [decodeBattleUnitKind, encodeBattleUnitKind, bind, Except.bind, ne,
    NonEmptyText.ofLiteral]

private theorem decodeBattleOutcomeDto_encodeBattleOutcomeDto (o : BattleOutcomeDto) :
    decodeBattleOutcomeDto (encodeBattleOutcomeDto o) = .ok o := by
  cases o <;> simp [decodeBattleOutcomeDto, encodeBattleOutcomeDto, bind, Except.bind, ne,
    NonEmptyText.ofLiteral]

private theorem decodeStoneDto_encodeStoneDto (s : StoneDto) :
    decodeStoneDto (encodeStoneDto s) = .ok s := by
  cases s
  simp [decodeStoneDto, encodeStoneDto, asMapEntries, bind, Except.bind,
    decodeElemVal_encodeElemVal]

private theorem decodeHexDto_encodeHexDto (h : HexDto) :
    decodeHexDto (encodeHexDto h) = .ok h := by
  cases h
  simp [decodeHexDto, encodeHexDto, asMapEntries, bind, Except.bind,
    decodeGridCoord_encodeGridCoord]

private theorem decodeTileView_encodeTileView (t : TileView) :
    decodeTileView (encodeTileView t) = .ok t := by
  cases t
  simp [decodeTileView, encodeTileView, asMapEntries, bind, Except.bind,
    decodeHexDto_encodeHexDto, decodeStoneDto_encodeStoneDto]

private theorem decodeWeaponKind_encodeWeaponKind (w : WeaponKind) :
    decodeWeaponKind (encodeWeaponKind w) = .ok w := by
  cases w <;> simp [decodeWeaponKind, encodeWeaponKind, bind, Except.bind, ne, NonEmptyText.ofLiteral]

private theorem decodeBattleUnitView_encodeBattleUnitView (u : BattleUnitView) :
    decodeBattleUnitView (encodeBattleUnitView u) = .ok u := by
  cases u
  simp [decodeBattleUnitView, encodeBattleUnitView, asMapEntries, bind, Except.bind,
    decodeStatVal_encodeStatVal, decodeUnitId_encodeUnitId, decodeHexDto_encodeHexDto,
    decodeStoneDto_encodeStoneDto, decodeBattleUnitKind_encodeBattleUnitKind,
    decodeBattleSide_encodeBattleSide, decodePlayerId_encodePlayerId,
    decodeDirection_encodeDirection, decodeWeaponKind_encodeWeaponKind,
    decodeWeightVal_encodeWeightVal, decodeElement_encodeElement, decodeSquadSlot_encodeSquadSlot]

private theorem decodePlyAction_encodePlyAction (a : PlyAction) :
    decodePlyAction (encodePlyAction a) = .ok a := by
  cases a with
  | move dest =>
    simp [decodePlyAction, encodePlyAction, asMapEntries, bind, Except.bind,
      NonEmptyText.ofLiteral, decodeHexDto_encodeHexDto]
  | targetSingle target =>
    simp [decodePlyAction, encodePlyAction, asMapEntries, bind, Except.bind,
      NonEmptyText.ofLiteral, decodeHexDto_encodeHexDto]
  | targetBow dir targets =>
    simp [decodePlyAction, encodePlyAction, asMapEntries, bind, Except.bind,
      NonEmptyText.ofLiteral, decodeDirection_encodeDirection,
      decodeList_encodeList _ encodeHexDto decodeHexDto decodeHexDto_encodeHexDto]
  | mount nescientHex =>
    simp [decodePlyAction, encodePlyAction, asMapEntries, bind, Except.bind,
      NonEmptyText.ofLiteral, decodeHexDto_encodeHexDto]
  | pass | retreat | surrender =>
    simp [decodePlyAction, encodePlyAction, asMapEntries, bind, Except.bind,
      NonEmptyText.ofLiteral]

private theorem decodePlyPhaseDto_encodePlyPhaseDto (p : PlyPhaseDto) :
    decodePlyPhaseDto (encodePlyPhaseDto p) = .ok p := by
  cases p with
  | firstAction =>
    simp [decodePlyPhaseDto, encodePlyPhaseDto, asMapEntries, bind, Except.bind,
      NonEmptyText.ofLiteral]
  | secondAction unitId firstKind =>
    simp only [decodePlyPhaseDto, encodePlyPhaseDto, asMapEntries, expectField_key,
      asNonEmptyText_textVal, bind, Except.bind, NonEmptyText.ofLiteral,
      decodeUnitId_encodeUnitId]
    rfl

private theorem decodeWireRefusal_encodeWireRefusal (r : WireRefusal) :
    decodeWireRefusal (encodeWireRefusal r) = .ok r := by
  cases r with
  | schemaMismatch expected actual =>
    simp [decodeWireRefusal, encodeWireRefusal, asMapEntries, bind, Except.bind,
      NonEmptyText.ofLiteral, decodeSchemaHash_encodeSchemaHash]
  | invalidCommand reason =>
    simp only [decodeWireRefusal, encodeWireRefusal, asMapEntries, expectField_key,
      asNonEmptyText_textVal, bind, Except.bind, NonEmptyText.ofLiteral]
    rfl
  | illegalAction reason =>
    simp only [decodeWireRefusal, encodeWireRefusal, asMapEntries, expectField_key,
      asNonEmptyText_textVal, bind, Except.bind, NonEmptyText.ofLiteral]
    rfl
  | notYourTurn activeUnit =>
    simp [decodeWireRefusal, encodeWireRefusal, asMapEntries, bind, Except.bind,
      NonEmptyText.ofLiteral, decodeUnitId_encodeUnitId]
  | battleEnded =>
    simp [decodeWireRefusal, encodeWireRefusal, asMapEntries, bind, Except.bind,
      NonEmptyText.ofLiteral]

private theorem decodeImpactKind_encodeImpactKind (k : ImpactKind) :
    decodeImpactKind (encodeImpactKind k) = .ok k := by
  cases k <;> simp [decodeImpactKind, encodeImpactKind, bind, Except.bind, ne, NonEmptyText.ofLiteral]

private theorem decodeDotTicketView_encodeDotTicketView (d : DotTicketView) :
    decodeDotTicketView (encodeDotTicketView d) = .ok d := by
  cases d
  simp [decodeDotTicketView, encodeDotTicketView, asMapEntries, bind, Except.bind,
    decodeImpactKind_encodeImpactKind, decodeStatVal_encodeStatVal,
    decodeUnitId_encodeUnitId, decodeDotRemaining_encodeDotRemaining]

private theorem decodeBattleSnapshotView_encodeBattleSnapshotView (s : BattleSnapshotView) :
    decodeBattleSnapshotView (encodeBattleSnapshotView s) = .ok s := by
  cases s
  simp [decodeBattleSnapshotView, encodeBattleSnapshotView, asMapEntries, bind, Except.bind,
    decodeActionCount_encodeActionCount, decodePlyPhaseDto_encodePlyPhaseDto,
    decodeList_encodeList _ encodeDotTicketView decodeDotTicketView decodeDotTicketView_encodeDotTicketView,
    decodeList_encodeList _ encodeTileView decodeTileView decodeTileView_encodeTileView,
    decodeList_encodeList _ encodeBattleUnitView decodeBattleUnitView decodeBattleUnitView_encodeBattleUnitView,
    decodeFieldId_encodeFieldId, decodeBattleOutcomeDto_encodeBattleOutcomeDto,
    decodeList_encodeList _ encodeHexDto decodeHexDto decodeHexDto_encodeHexDto,
    decodePassStreak_encodePassStreak, decodeSchemaHash_encodeSchemaHash,
    decodeStallTurns_encodeStallTurns,
    decodeList_encodeList _ encodeUnitId (decodeUnitId _) (decodeUnitId_encodeUnitId _),
    decodeElement_encodeElement]

private theorem decodeUnitImpactPreview_encodeUnitImpactPreview (u : UnitImpactPreview) :
    decodeUnitImpactPreview (encodeUnitImpactPreview u) = .ok u := by
  cases u
  simp [decodeUnitImpactPreview, encodeUnitImpactPreview, asMapEntries, bind, Except.bind,
    decodeHexDto_encodeHexDto, decodeImpactKind_encodeImpactKind,
    decodeDotRemaining_encodeDotRemaining, decodeStatVal_encodeStatVal,
    decodeUnitId_encodeUnitId, decodeWeightVal_encodeWeightVal]

private theorem decodeActionPreviewView_encodeActionPreviewView (p : ActionPreviewView) :
    decodeActionPreviewView (encodeActionPreviewView p) = .ok p := by
  cases p
  simp [decodeActionPreviewView, encodeActionPreviewView, asMapEntries, bind, Except.bind,
    decodeActionCount_encodeActionCount, decodeUnitId_encodeUnitId, decodePlyAction_encodePlyAction,
    decodeList_encodeList _ encodeUnitImpactPreview decodeUnitImpactPreview decodeUnitImpactPreview_encodeUnitImpactPreview,
    decodeFieldId_encodeFieldId,
    decodeList_encodeList _ encodeHexDto decodeHexDto decodeHexDto_encodeHexDto]

/-- Enforces: INV-WIRE-CODEC-01 -/
theorem decodeBattleCommand_encodeBattleCommand (cmd : BattleCommand) :
    decodeBattleCommand (encodeBattleCommand cmd) = .ok cmd := by
  cases cmd with
  | submitAction matchId actor action =>
    simp [decodeBattleCommand, encodeBattleCommand, asMapEntries, bind, Except.bind,
      NonEmptyText.ofLiteral, decodeUnitId_encodeUnitId, decodePlyAction_encodePlyAction,
      decodeFieldId_encodeFieldId]
  | previewAction matchId actor action =>
    simp [decodeBattleCommand, encodeBattleCommand, asMapEntries, bind, Except.bind,
      NonEmptyText.ofLiteral, decodeUnitId_encodeUnitId, decodePlyAction_encodePlyAction,
      decodeFieldId_encodeFieldId]
  | suggestBotAction matchId actor =>
    simp [decodeBattleCommand, encodeBattleCommand, asMapEntries, bind, Except.bind,
      NonEmptyText.ofLiteral, decodeUnitId_encodeUnitId, decodeFieldId_encodeFieldId]
  | tickTimeout matchId nowMs =>
    simp [decodeBattleCommand, encodeBattleCommand, asMapEntries, bind, Except.bind,
      NonEmptyText.ofLiteral, decodeTimestamp_encodeTimestamp, decodeFieldId_encodeFieldId]
  | syncSince matchId sinceSeq =>
    simp [decodeBattleCommand, encodeBattleCommand, asMapEntries, bind, Except.bind,
      NonEmptyText.ofLiteral, decodeFieldId_encodeFieldId, decodeActionCount_encodeActionCount]
  | handshake schemaHash =>
    simp [decodeBattleCommand, encodeBattleCommand, asMapEntries, bind, Except.bind,
      NonEmptyText.ofLiteral, decodeSchemaHash_encodeSchemaHash]

/-- Enforces: INV-WIRE-CODEC-01 -/
theorem decodeBattleCommand_cbor_roundtrip (cmd : BattleCommand)
    (hb : battleCommandWithinCborBounds cmd = true) :
    decodeBattleCommandFromList (Cbor.encode (encodeBattleCommand cmd)) = .ok cmd := by
  unfold decodeBattleCommandFromList
  rw [Cbor.decode_encode _ (encodeBattleCommand_isCanonical cmd hb)]
  exact decodeBattleCommand_encodeBattleCommand cmd

/-- Enforces: INV-WIRE-CODEC-01 -/
theorem decodeBattleCommandBytes_encodeBattleCommandBytes
    (cmd : BattleCommand) (pb : PayloadBytes)
    (h : encodeBattleCommandBytes cmd = .ok pb) :
    decodeBattleCommandBytes pb = .ok cmd := by
  unfold encodeBattleCommandBytes at h
  cases hc : Cbor.encodeBytes (encodeBattleCommand cmd) with
  | error e => simp [hc] at h
  | ok p =>
    simp [hc] at h
    subst h
    unfold Cbor.encodeBytes at hc
    split at hc
    · cases hc
    · rename_i hncan
      have hcan : (encodeBattleCommand cmd).isCanonical = true := by
        cases hv : (encodeBattleCommand cmd).isCanonical <;> simp_all
      dsimp only at hc
      split at hc
      · rename_i p' hp
        cases hc
        unfold decodeBattleCommandBytes decodeBattleCommandFromList
        have hba : p.raw.data.toList = Cbor.encode (encodeBattleCommand cmd) := by
          unfold PayloadBytes.parse at hp
          split at hp
          · cases hp; simp
          · cases hp
        rw [hba, Cbor.decode_encode _ hcan]
        exact decodeBattleCommand_encodeBattleCommand cmd
      · cases hc

/-- Enforces: INV-WIRE-CODEC-02 -/
theorem decodeServerEnvelope_encodeServerEnvelope (env : ServerEnvelope) :
    decodeServerEnvelope (encodeServerEnvelope env) = .ok env := by
  cases env with
  | handshakeOk schemaHash =>
    simp only [decodeServerEnvelope, encodeServerEnvelope, asMapEntries, asEntryKey_key,
      expectField_key, asNonEmptyText_textVal, bind, Except.bind, ne, NonEmptyText.ofLiteral,
      decodeSchemaHash_encodeSchemaHash]
  | snapshot view =>
    simp only [decodeServerEnvelope, encodeServerEnvelope, asMapEntries, asEntryKey_key,
      expectField_key, asNonEmptyText_textVal, bind, Except.bind, ne, NonEmptyText.ofLiteral,
      decodeBattleSnapshotView_encodeBattleSnapshotView]
  | actionPreview view =>
    simp only [decodeServerEnvelope, encodeServerEnvelope, asMapEntries, asEntryKey_key,
      expectField_key, asNonEmptyText_textVal, bind, Except.bind, ne, NonEmptyText.ofLiteral,
      decodeActionPreviewView_encodeActionPreviewView]
  | botSuggestion actor action =>
    simp only [decodeServerEnvelope, encodeServerEnvelope, asMapEntries,
      expectField_key, asNonEmptyText_textVal, bind, Except.bind, ne, NonEmptyText.ofLiteral,
      decodeUnitId_encodeUnitId, decodePlyAction_encodePlyAction]
  | refusal err =>
    simp only [decodeServerEnvelope, encodeServerEnvelope, asMapEntries, asEntryKey_key,
      expectField_key, asNonEmptyText_textVal, bind, Except.bind, ne, NonEmptyText.ofLiteral,
      decodeWireRefusal_encodeWireRefusal]

/-- Enforces: INV-WIRE-CODEC-02 -/
theorem decodeServerEnvelope_cbor_roundtrip (env : ServerEnvelope)
    (hb : serverEnvelopeWithinCborBounds env = true) :
    decodeServerEnvelopeFromList (Cbor.encode (encodeServerEnvelope env)) = .ok env := by
  unfold decodeServerEnvelopeFromList
  rw [Cbor.decode_encode _ (encodeServerEnvelope_isCanonical env hb)]
  exact decodeServerEnvelope_encodeServerEnvelope env

/-- Enforces: INV-WIRE-CODEC-02 -/
theorem decodeServerEnvelopeBytes_encodeServerEnvelopeBytes
    (env : ServerEnvelope) (pb : PayloadBytes)
    (h : encodeServerEnvelopeBytes env = .ok pb) :
    decodeServerEnvelopeBytes pb = .ok env := by
  unfold encodeServerEnvelopeBytes at h
  cases hc : Cbor.encodeBytes (encodeServerEnvelope env) with
  | error e => simp [hc] at h
  | ok p =>
    simp [hc] at h
    subst h
    unfold Cbor.encodeBytes at hc
    split at hc
    · cases hc
    · rename_i hncan
      have hcan : (encodeServerEnvelope env).isCanonical = true := by
        cases hv : (encodeServerEnvelope env).isCanonical <;> simp_all
      dsimp only at hc
      split at hc
      · rename_i p' hp
        cases hc
        unfold decodeServerEnvelopeBytes decodeServerEnvelopeFromList
        have hba : p.raw.data.toList = Cbor.encode (encodeServerEnvelope env) := by
          unfold PayloadBytes.parse at hp
          split at hp
          · cases hp; simp
          · cases hp
        rw [hba, Cbor.decode_encode _ hcan]
        exact decodeServerEnvelope_encodeServerEnvelope env
      · cases hc

end Equanimity.Wire.Codec
