/-!
  Proof-carrying atomic leaf wrappers (`Equanimity.Types.Values`).
  These single-constructor structures (each with `private mk ::` and a
  non-trivial `Prop` proof field) are the sole permitted carriers of raw
  primitives in `Equanimity.*`, enforced structurally by `aspergillus` v2.
-/

namespace Equanimity.Types.Values

/-- Maximum component value of any elemental coordinate (`255`). -/
def maxElemVal : Nat := 255

/-- Maximum total stone weight (`4 * 255 = 1020`). -/
def maxWeightVal : Nat := 1020

/-- Maximum derived combat stat or HP magnitude (`2^18`). -/
def maxStatVal : Nat := 262144

/-- Maximum axial/cube radius of a Binary Tactics field (`8`). -/
def fieldRadius : Int := 8

/-- Maximum relative hex coordinate delta on a radius-8 field (`16`). -/
def maxHexDelta : Int := 16

/-- Maximum hex distance between any two tiles on a radius-8 field (`16`). -/
def maxHexDist : Nat := 16

/-- Maximum number of tiles on a radius-8 hexagonal field (`217`). -/
def maxFieldTiles : Nat := 217

/-- Maximum squad size in Binary Tactics (`8`). -/
def maxSquadSize : Nat := 8

/-- Maximum consecutive passed actions before defender victory (`8`). -/
def maxPassStreak : Nat := 8

/-- Maximum consecutive turns without defender HP drop before surrender (`4`). -/
def maxStallTurns : Nat := 4

/-- Maximum damage-over-time duration in turns (`3`). -/
def maxDotTurns : Nat := 3

/-- Maximum entity identifier (`10^9`). -/
def maxEntityId : Nat := 1000000000

/-- Maximum field identifier (`10^6`). -/
def maxFieldId : Nat := 1000000

/-- Maximum wire payload size in bytes (`16 MiB`). -/
def maxPayloadBytes : Nat := 16777216

/-- Maximum Unix timestamp in milliseconds (year 2100). -/
def maxTimestampMs : Nat := 4102444800000

/-- Maximum game-year lifespan of a Scient (`127`). -/
def maxScientYears : Nat := 127

/-- Maximum game-year lifespan of a Nescient (`63`). -/
def maxNescientYears : Nat := 63

/-- Concept: Every NonEmptyText is a value-wrapper for non-empty validated text.
    Enforces: INV-VAL-03 -/
structure NonEmptyText where
  private mk ::
  raw   : String
  valid : raw ≠ ""
  deriving Repr, DecidableEq

namespace NonEmptyText

def parse (s : String) : Except String NonEmptyText :=
  if h : s ≠ "" then .ok ⟨s, h⟩
  else .error "empty text is not a valid NonEmptyText"

def ofLiteral (s : String) (h : s ≠ "" := by decide) : NonEmptyText :=
  ⟨s, h⟩

private theorem append_left_ne_empty (pfx s : String) (h : pfx ≠ "") : pfx ++ s ≠ "" := by
  intro heq
  have hsz := congrArg String.utf8ByteSize heq
  simp [String.utf8ByteSize_append] at hsz
  exact h hsz.1

def prepend (pfx : NonEmptyText) (s : String) : NonEmptyText :=
  ⟨pfx.raw ++ s, append_left_ne_empty pfx.raw s pfx.valid⟩

def prependLiteral (pfx : String) (s : String) (h : pfx ≠ "" := by decide) : NonEmptyText :=
  ⟨pfx ++ s, append_left_ne_empty pfx s h⟩

@[simp] theorem prepend_raw (pfx : NonEmptyText) (s : String) :
    (pfx.prepend s).raw = pfx.raw ++ s := rfl

@[simp] theorem prependLiteral_raw (pfx s : String) (h : pfx ≠ "" := by decide) :
    (prependLiteral pfx s h).raw = pfx ++ s := rfl

instance : ToString NonEmptyText := ⟨fun t => t.raw⟩
instance : BEq NonEmptyText := ⟨fun a b => a.raw == b.raw⟩
instance : Ord NonEmptyText := ⟨fun a b => compare a.raw b.raw⟩

end NonEmptyText

/-- Concept: Every ElemVal is a value-wrapper for an elemental component in 0..255.
    Enforces: INV-VAL-01 -/
structure ElemVal where
  private mk ::
  val   : Nat
  valid : val ≤ maxElemVal
  deriving Repr, DecidableEq

namespace ElemVal

def zero : ElemVal := ⟨0, by decide⟩
def one : ElemVal := ⟨1, by decide⟩
def max : ElemVal := ⟨maxElemVal, by decide⟩

def ofProof (n : Nat) (h : n ≤ maxElemVal) : ElemVal := ⟨n, h⟩

def parse (n : Nat) : Except String ElemVal :=
  if h : n ≤ maxElemVal then .ok ⟨n, h⟩
  else .error s!"element value {n} exceeds {maxElemVal}"

def addCapped (a b : ElemVal) : ElemVal × ElemVal :=
  if h : a.val + b.val ≤ maxElemVal then
    (⟨a.val + b.val, h⟩, zero)
  else
    let used := maxElemVal - a.val
    (max, ⟨b.val - used, by have := b.valid; omega⟩)

def subClamp (a b : ElemVal) : ElemVal :=
  ⟨a.val - b.val, by have := a.valid; omega⟩

def half (a : ElemVal) : ElemVal :=
  ⟨a.val / 2, by have := a.valid; omega⟩

def complement (a : ElemVal) : ElemVal :=
  ⟨maxElemVal - a.val, by omega⟩

@[simp] theorem zero_val : zero.val = 0 := rfl
@[simp] theorem one_val : one.val = 1 := rfl
@[simp] theorem max_val : max.val = maxElemVal := rfl
@[simp] theorem ofProof_val (n : Nat) (h : n ≤ maxElemVal) : (ofProof n h).val = n := rfl
@[simp] theorem half_val (a : ElemVal) : a.half.val = a.val / 2 := rfl
@[simp] theorem complement_val (a : ElemVal) : a.complement.val = maxElemVal - a.val := rfl

theorem addCapped_conserves (a b : ElemVal) :
    (addCapped a b).1.val + (addCapped a b).2.val = a.val + b.val := by
  unfold addCapped
  split
  · simp [zero]
  · have ha := a.valid
    have hb := b.valid
    simp [max]
    omega

instance : BEq ElemVal := ⟨fun a b => a.val == b.val⟩
instance : Ord ElemVal := ⟨fun a b => compare a.val b.val⟩

end ElemVal

/-- Concept: Every PosElemVal is a value-wrapper for a strictly positive primary element component. -/
structure PosElemVal where
  private mk ::
  val   : Nat
  valid : 1 ≤ val ∧ val ≤ maxElemVal
  deriving Repr, DecidableEq

namespace PosElemVal

def one : PosElemVal := ⟨1, by decide⟩
def max : PosElemVal := ⟨maxElemVal, by decide⟩

def ofProof (n : Nat) (h : 1 ≤ n ∧ n ≤ maxElemVal) : PosElemVal := ⟨n, h⟩

def parse (n : Nat) : Except String PosElemVal :=
  if h : 1 ≤ n ∧ n ≤ maxElemVal then .ok ⟨n, h⟩
  else .error s!"primary element value {n} must be in 1..{maxElemVal}"

def toElemVal (p : PosElemVal) : ElemVal :=
  ElemVal.ofProof p.val p.valid.2

@[simp] theorem toElemVal_val (p : PosElemVal) : p.toElemVal.val = p.val := rfl

instance : BEq PosElemVal := ⟨fun a b => a.val == b.val⟩
instance : Ord PosElemVal := ⟨fun a b => compare a.val b.val⟩

end PosElemVal

/-- Concept: Every WeightVal is a value-wrapper for a stone weight in 0..1020. -/
structure WeightVal where
  private mk ::
  val   : Nat
  valid : val ≤ maxWeightVal
  deriving Repr, DecidableEq

namespace WeightVal

def zero : WeightVal := ⟨0, by decide⟩

def ofProof (n : Nat) (h : n ≤ maxWeightVal) : WeightVal := ⟨n, h⟩

def parse (n : Nat) : Except String WeightVal :=
  if h : n ≤ maxWeightVal then .ok ⟨n, h⟩
  else .error s!"weight {n} exceeds {maxWeightVal}"

@[simp] theorem zero_val : zero.val = 0 := rfl
@[simp] theorem ofProof_val (n : Nat) (h : n ≤ maxWeightVal) : (ofProof n h).val = n := rfl

instance : BEq WeightVal := ⟨fun a b => a.val == b.val⟩
instance : Ord WeightVal := ⟨fun a b => compare a.val b.val⟩

end WeightVal

/-- Concept: Every StatVal is a value-wrapper for a bounded combat stat or HP value. -/
structure StatVal where
  private mk ::
  val   : Nat
  valid : val ≤ maxStatVal
  deriving Repr, DecidableEq

namespace StatVal

def zero : StatVal := ⟨0, by decide⟩

def ofProof (n : Nat) (h : n ≤ maxStatVal) : StatVal := ⟨n, h⟩

def parse (n : Nat) : Except String StatVal :=
  if h : n ≤ maxStatVal then .ok ⟨n, h⟩
  else .error s!"stat value {n} exceeds {maxStatVal}"

def addClamped (a b : StatVal) : StatVal :=
  if h : a.val + b.val ≤ maxStatVal then ⟨a.val + b.val, h⟩
  else ⟨maxStatVal, by decide⟩

def subClamp (a b : StatVal) : StatVal :=
  ⟨a.val - b.val, by have := a.valid; omega⟩

def minVal (a b : StatVal) : StatVal :=
  if a.val ≤ b.val then a else b

@[simp] theorem zero_val : zero.val = 0 := rfl
@[simp] theorem ofProof_val (n : Nat) (h : n ≤ maxStatVal) : (ofProof n h).val = n := rfl
@[simp] theorem subClamp_val (a b : StatVal) : (subClamp a b).val = a.val - b.val := rfl

instance : BEq StatVal := ⟨fun a b => a.val == b.val⟩
instance : Ord StatVal := ⟨fun a b => compare a.val b.val⟩

end StatVal

/-- Concept: Every GridCoord is a value-wrapper for an in-bounds field grid coordinate.
    Enforces: INV-VAL-02 -/
structure GridCoord where
  private mk ::
  val   : Int
  valid : -fieldRadius ≤ val ∧ val ≤ fieldRadius
  deriving Repr, DecidableEq

namespace GridCoord

def zero : GridCoord := ⟨0, by decide⟩

def ofProof (z : Int) (h : -fieldRadius ≤ z ∧ z ≤ fieldRadius) : GridCoord := ⟨z, h⟩

def parse (z : Int) : Except String GridCoord :=
  if h : -fieldRadius ≤ z ∧ z ≤ fieldRadius then .ok ⟨z, h⟩
  else .error s!"grid coordinate {z} outside -{fieldRadius}..{fieldRadius}"

@[simp] theorem zero_val : zero.val = 0 := rfl
@[simp] theorem ofProof_val (z : Int) (h : -fieldRadius ≤ z ∧ z ≤ fieldRadius) :
    (ofProof z h).val = z := rfl

instance : BEq GridCoord := ⟨fun a b => a.val == b.val⟩
instance : Ord GridCoord := ⟨fun a b => compare a.val b.val⟩

end GridCoord

/-- Concept: Every HexCoord is a value-wrapper for a relative hex coordinate delta. -/
structure HexCoord where
  private mk ::
  val   : Int
  valid : -maxHexDelta ≤ val ∧ val ≤ maxHexDelta
  deriving Repr, DecidableEq

namespace HexCoord

def zero : HexCoord := ⟨0, by decide⟩

def ofProof (z : Int) (h : -maxHexDelta ≤ z ∧ z ≤ maxHexDelta) : HexCoord := ⟨z, h⟩

def ofGridCoord (g : GridCoord) : HexCoord :=
  ⟨g.val, by have := g.valid; unfold fieldRadius maxHexDelta at *; omega⟩

def parse (z : Int) : Except String HexCoord :=
  if h : -maxHexDelta ≤ z ∧ z ≤ maxHexDelta then .ok ⟨z, h⟩
  else .error s!"hex coordinate {z} outside -{maxHexDelta}..{maxHexDelta}"

@[simp] theorem zero_val : zero.val = 0 := rfl
@[simp] theorem ofProof_val (z : Int) (h : -maxHexDelta ≤ z ∧ z ≤ maxHexDelta) :
    (ofProof z h).val = z := rfl
@[simp] theorem ofGridCoord_val (g : GridCoord) : (ofGridCoord g).val = g.val := rfl

instance : BEq HexCoord := ⟨fun a b => a.val == b.val⟩
instance : Ord HexCoord := ⟨fun a b => compare a.val b.val⟩

end HexCoord

/-- Concept: Every HexDist is a value-wrapper for a hex distance on a radius-8 field. -/
structure HexDist where
  private mk ::
  val   : Nat
  valid : val ≤ maxHexDist
  deriving Repr, DecidableEq

namespace HexDist

def zero : HexDist := ⟨0, by decide⟩

def ofProof (n : Nat) (h : n ≤ maxHexDist) : HexDist := ⟨n, h⟩

def parse (n : Nat) : Except String HexDist :=
  if h : n ≤ maxHexDist then .ok ⟨n, h⟩
  else .error s!"hex distance {n} exceeds {maxHexDist}"

@[simp] theorem zero_val : zero.val = 0 := rfl
@[simp] theorem ofProof_val (n : Nat) (h : n ≤ maxHexDist) : (ofProof n h).val = n := rfl

instance : BEq HexDist := ⟨fun a b => a.val == b.val⟩
instance : Ord HexDist := ⟨fun a b => compare a.val b.val⟩

end HexDist

/-- Concept: Every SquadSlot is a value-wrapper for a squad slot index. -/
structure SquadSlot where
  private mk ::
  val   : Nat
  valid : val < maxSquadSize
  deriving Repr, DecidableEq

namespace SquadSlot

def zero : SquadSlot := ⟨0, by decide⟩

def ofProof (n : Nat) (h : n < maxSquadSize) : SquadSlot := ⟨n, h⟩

def parse (n : Nat) : Except String SquadSlot :=
  if h : n < maxSquadSize then .ok ⟨n, h⟩
  else .error s!"squad slot {n} must be < {maxSquadSize}"

@[simp] theorem zero_val : zero.val = 0 := rfl
@[simp] theorem ofProof_val (n : Nat) (h : n < maxSquadSize) : (ofProof n h).val = n := rfl

instance : BEq SquadSlot := ⟨fun a b => a.val == b.val⟩
instance : Ord SquadSlot := ⟨fun a b => compare a.val b.val⟩

end SquadSlot

/-- Concept: Every PassStreak is a value-wrapper for a consecutive pass counter. -/
structure PassStreak where
  private mk ::
  val   : Nat
  valid : val ≤ maxPassStreak
  deriving Repr, DecidableEq

namespace PassStreak

def zero : PassStreak := ⟨0, by decide⟩

def ofProof (n : Nat) (h : n ≤ maxPassStreak) : PassStreak := ⟨n, h⟩

def incCapped (p : PassStreak) : PassStreak :=
  if h : p.val + 1 ≤ maxPassStreak then ⟨p.val + 1, h⟩ else ⟨maxPassStreak, by decide⟩

@[simp] theorem zero_val : zero.val = 0 := rfl

instance : BEq PassStreak := ⟨fun a b => a.val == b.val⟩
instance : Ord PassStreak := ⟨fun a b => compare a.val b.val⟩

end PassStreak

/-- Concept: Every StallTurns is a value-wrapper for consecutive turns without defender HP decrease. -/
structure StallTurns where
  private mk ::
  val   : Nat
  valid : val ≤ maxStallTurns
  deriving Repr, DecidableEq

namespace StallTurns

def zero : StallTurns := ⟨0, by decide⟩

def ofProof (n : Nat) (h : n ≤ maxStallTurns) : StallTurns := ⟨n, h⟩

def incCapped (s : StallTurns) : StallTurns :=
  if h : s.val + 1 ≤ maxStallTurns then ⟨s.val + 1, h⟩ else ⟨maxStallTurns, by decide⟩

@[simp] theorem zero_val : zero.val = 0 := rfl

instance : BEq StallTurns := ⟨fun a b => a.val == b.val⟩
instance : Ord StallTurns := ⟨fun a b => compare a.val b.val⟩

end StallTurns

/-- Concept: Every DotRemaining is a value-wrapper for remaining damage-over-time turns. -/
structure DotRemaining where
  private mk ::
  val   : Nat
  valid : 1 ≤ val ∧ val ≤ maxDotTurns
  deriving Repr, DecidableEq

namespace DotRemaining

def full : DotRemaining := ⟨maxDotTurns, by decide⟩

def ofProof (n : Nat) (h : 1 ≤ n ∧ n ≤ maxDotTurns) : DotRemaining := ⟨n, h⟩

def parse (n : Nat) : Except String DotRemaining :=
  if h : 1 ≤ n ∧ n ≤ maxDotTurns then .ok ⟨n, h⟩
  else .error s!"DoT remaining turns {n} must be in 1..{maxDotTurns}"

def dec? (d : DotRemaining) : Option DotRemaining :=
  if h : 1 ≤ d.val - 1 then
    some ⟨d.val - 1, ⟨h, by have := d.valid.2; omega⟩⟩
  else
    none

@[simp] theorem full_val : full.val = maxDotTurns := rfl

instance : BEq DotRemaining := ⟨fun a b => a.val == b.val⟩
instance : Ord DotRemaining := ⟨fun a b => compare a.val b.val⟩

end DotRemaining

/-- Concept: Every UnitId is a value-wrapper for a 1-based unit identifier. -/
structure UnitId where
  private mk ::
  val   : Nat
  valid : 1 ≤ val ∧ val ≤ maxEntityId
  deriving Repr, DecidableEq

namespace UnitId

def ofProof (n : Nat) (h : 1 ≤ n ∧ n ≤ maxEntityId) : UnitId := ⟨n, h⟩

def parse (n : Nat) : Except String UnitId :=
  if h : 1 ≤ n ∧ n ≤ maxEntityId then .ok ⟨n, h⟩
  else .error s!"unit id {n} must be in 1..{maxEntityId}"

instance : BEq UnitId := ⟨fun a b => a.val == b.val⟩
instance : Ord UnitId := ⟨fun a b => compare a.val b.val⟩

end UnitId

/-- Concept: Every PlayerId is a value-wrapper for a player identifier. -/
structure PlayerId where
  private mk ::
  val   : Nat
  valid : val ≤ maxEntityId
  deriving Repr, DecidableEq

namespace PlayerId

def world : PlayerId := ⟨0, by decide⟩

def ofProof (n : Nat) (h : n ≤ maxEntityId) : PlayerId := ⟨n, h⟩

def parse (n : Nat) : Except String PlayerId :=
  if h : n ≤ maxEntityId then .ok ⟨n, h⟩
  else .error s!"player id {n} exceeds {maxEntityId}"

@[simp] theorem world_val : world.val = 0 := rfl

instance : BEq PlayerId := ⟨fun a b => a.val == b.val⟩
instance : Ord PlayerId := ⟨fun a b => compare a.val b.val⟩

end PlayerId

/-- Concept: Every FieldId is a value-wrapper for a 1-based field identifier. -/
structure FieldId where
  private mk ::
  val   : Nat
  valid : 1 ≤ val ∧ val ≤ maxFieldId
  deriving Repr, DecidableEq

namespace FieldId

def ofProof (n : Nat) (h : 1 ≤ n ∧ n ≤ maxFieldId) : FieldId := ⟨n, h⟩

def parse (n : Nat) : Except String FieldId :=
  if h : 1 ≤ n ∧ n ≤ maxFieldId then .ok ⟨n, h⟩
  else .error s!"field id {n} must be in 1..{maxFieldId}"

instance : BEq FieldId := ⟨fun a b => a.val == b.val⟩
instance : Ord FieldId := ⟨fun a b => compare a.val b.val⟩

end FieldId

/-- Concept: Every ActionCount is a value-wrapper for a bounded action or sequence counter. -/
structure ActionCount where
  private mk ::
  val   : Nat
  valid : val ≤ maxEntityId
  deriving Repr, DecidableEq

namespace ActionCount

def zero : ActionCount := ⟨0, by decide⟩

def ofProof (n : Nat) (h : n ≤ maxEntityId) : ActionCount := ⟨n, h⟩

def parse (n : Nat) : Except String ActionCount :=
  if h : n ≤ maxEntityId then .ok ⟨n, h⟩
  else .error s!"action count {n} exceeds {maxEntityId}"

def nextCapped (c : ActionCount) : ActionCount :=
  if h : c.val + 1 ≤ maxEntityId then ⟨c.val + 1, h⟩ else ⟨maxEntityId, by decide⟩

@[simp] theorem zero_val : zero.val = 0 := rfl

instance : BEq ActionCount := ⟨fun a b => a.val == b.val⟩
instance : Ord ActionCount := ⟨fun a b => compare a.val b.val⟩

end ActionCount

/-- Concept: Every TileCount is a value-wrapper for a bounded tile or unit count on a radius-8 grid. -/
structure TileCount where
  private mk ::
  val   : Nat
  valid : val ≤ maxFieldTiles
  deriving Repr, DecidableEq

namespace TileCount

def zero : TileCount := ⟨0, by decide⟩

def ofProof (n : Nat) (h : n ≤ maxFieldTiles) : TileCount := ⟨n, h⟩

def parse (n : Nat) : Except String TileCount :=
  if h : n ≤ maxFieldTiles then .ok ⟨n, h⟩
  else .error s!"tile count {n} exceeds {maxFieldTiles}"

@[simp] theorem zero_val : zero.val = 0 := rfl

instance : BEq TileCount := ⟨fun a b => a.val == b.val⟩
instance : Ord TileCount := ⟨fun a b => compare a.val b.val⟩

end TileCount

/-- Concept: Every Timestamp is a value-wrapper for a Unix timestamp in milliseconds. -/
structure Timestamp where
  private mk ::
  millis : Nat
  valid  : millis ≤ maxTimestampMs
  deriving Repr, DecidableEq

namespace Timestamp

def zero : Timestamp := ⟨0, by decide⟩

def ofProof (ms : Nat) (h : ms ≤ maxTimestampMs) : Timestamp := ⟨ms, h⟩

def parse (ms : Nat) : Except String Timestamp :=
  if h : ms ≤ maxTimestampMs then .ok ⟨ms, h⟩
  else .error s!"timestamp {ms} exceeds {maxTimestampMs}"

@[simp] theorem zero_millis : zero.millis = 0 := rfl

instance : BEq Timestamp := ⟨fun a b => a.millis == b.millis⟩
instance : Ord Timestamp := ⟨fun a b => compare a.millis b.millis⟩

end Timestamp

/-- Concept: Every PayloadBytes is a value-wrapper for a bounded CBOR or wire byte buffer. -/
structure PayloadBytes where
  private mk ::
  raw   : ByteArray
  valid : raw.size ≤ maxPayloadBytes

namespace PayloadBytes

def empty : PayloadBytes := ⟨ByteArray.empty, by decide⟩

def ofProof (bs : ByteArray) (h : bs.size ≤ maxPayloadBytes) : PayloadBytes := ⟨bs, h⟩

def parse (bs : ByteArray) : Except String PayloadBytes :=
  if h : bs.size ≤ maxPayloadBytes then .ok ⟨bs, h⟩
  else .error s!"payload size {bs.size} exceeds {maxPayloadBytes}"

def size (pb : PayloadBytes) : Nat := pb.raw.size

@[simp] theorem empty_raw : empty.raw = ByteArray.empty := rfl
@[simp] theorem size_eq (pb : PayloadBytes) : pb.size = pb.raw.size := rfl

@[ext] theorem ext {a b : PayloadBytes} (h : a.raw = b.raw) : a = b := by
  cases a; cases b; simp_all

instance : BEq PayloadBytes := ⟨fun a b => a.raw.data == b.raw.data⟩

instance : DecidableEq PayloadBytes := fun a b =>
  if h : a.raw.data = b.raw.data then
    isTrue (by
      rcases a with ⟨ra, _⟩
      rcases b with ⟨rb, _⟩
      have hba : ra = rb := by cases ra; cases rb; simp_all
      subst hba
      rfl)
  else
    isFalse (fun heq => h (by cases heq; rfl))

end PayloadBytes

/-- Concept: Every BytePos is a value-wrapper for a bounded byte offset inside PayloadBytes. -/
structure BytePos where
  private mk ::
  val   : Nat
  valid : val ≤ maxPayloadBytes
  deriving Repr, DecidableEq

namespace BytePos

def zero : BytePos := ⟨0, by decide⟩

def ofProof (n : Nat) (h : n ≤ maxPayloadBytes) : BytePos := ⟨n, h⟩

def parse (n : Nat) : Except String BytePos :=
  if h : n ≤ maxPayloadBytes then .ok ⟨n, h⟩
  else .error s!"byte offset {n} exceeds {maxPayloadBytes}"

@[simp] theorem zero_val : zero.val = 0 := rfl

instance : BEq BytePos := ⟨fun a b => a.val == b.val⟩
instance : Ord BytePos := ⟨fun a b => compare a.val b.val⟩

end BytePos

/-- Concept: Every SchemaHash is a value-wrapper for a 64-character canonical schema hash digest. -/
structure SchemaHash where
  private mk ::
  raw   : String
  valid : raw.length = 64
  deriving Repr, DecidableEq

namespace SchemaHash

def ofProof (s : String) (h : s.length = 64) : SchemaHash := ⟨s, h⟩

def parse (s : String) : Except String SchemaHash :=
  if h : s.length = 64 then .ok ⟨s, h⟩
  else .error s!"schema hash length {s.length} must equal 64"

instance : ToString SchemaHash := ⟨fun h => h.raw⟩
instance : BEq SchemaHash := ⟨fun a b => a.raw == b.raw⟩
instance : Ord SchemaHash := ⟨fun a b => compare a.raw b.raw⟩

end SchemaHash

end Equanimity.Types.Values
