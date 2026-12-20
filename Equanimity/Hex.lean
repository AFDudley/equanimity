import Equanimity.Types.Values

/-!
  Radius-8 hexagonal cube geometry (`Equanimity.Hex`).
  Provides closed compass directions, proof-carrying cube coordinates and
  relative deltas, exact cube distance with metric-space proofs, the
  total 6-sextant direction partition, the 217-tile field enumeration,
  cross-sectional sextant lines, donut bands, and 4-hex Nescient footprints.
-/

namespace Equanimity.Hex

open Equanimity.Types.Values

/-- Concept: Every HexError is a closed error tag for invalid hex coordinate operations. -/
inductive HexError where
  | outOfBounds
  | sameHex
  deriving Repr, BEq, DecidableEq

/-- Concept: Every Direction is a closed hexagonal compass heading partitioning the grid into six sextants. -/
inductive Direction where
  | north
  | northeast
  | southeast
  | south
  | southwest
  | northwest
  deriving Repr, BEq, DecidableEq

namespace Direction

/-- All six compass directions ordered clockwise starting from `north`. -/
def all : List Direction :=
  [.north, .northeast, .southeast, .south, .southwest, .northwest]

/-- Rotate a direction 60 degrees clockwise. -/
def rotateCW : Direction → Direction
  | .north     => .northeast
  | .northeast => .southeast
  | .southeast => .south
  | .south     => .southwest
  | .southwest => .northwest
  | .northwest => .north

/-- Rotate a direction 60 degrees counterclockwise. -/
def rotateCCW : Direction → Direction
  | .north     => .northwest
  | .northeast => .north
  | .southeast => .northeast
  | .south     => .southeast
  | .southwest => .south
  | .northwest => .southwest

/-- Return the direction 180 degrees opposite. -/
def opposite : Direction → Direction
  | .north     => .south
  | .northeast => .southwest
  | .southeast => .northwest
  | .south     => .north
  | .southwest => .northeast
  | .northwest => .southeast

theorem mem_all (d : Direction) : d ∈ all := by
  cases d <;> simp [all]

end Direction

/-- Concept: Every HexDelta is a relative cube coordinate vector on a radius-8 field that satisfies zero sum. -/
structure HexDelta where
  dx      : HexCoord
  dy      : HexCoord
  dz      : HexCoord
  sumZero : dx.val + dy.val + dz.val = 0
  deriving Repr, DecidableEq

namespace HexDelta

def zero : HexDelta :=
  { dx := HexCoord.zero
    dy := HexCoord.zero
    dz := HexCoord.zero
    sumZero := rfl }

def ofProof (dx dy dz : Int)
    (hx : -maxHexDelta ≤ dx ∧ dx ≤ maxHexDelta)
    (hy : -maxHexDelta ≤ dy ∧ dy ≤ maxHexDelta)
    (hz : -maxHexDelta ≤ dz ∧ dz ≤ maxHexDelta)
    (hsum : dx + dy + dz = 0) : HexDelta :=
  { dx := HexCoord.ofProof dx hx
    dy := HexCoord.ofProof dy hy
    dz := HexCoord.ofProof dz hz
    sumZero := hsum }

@[ext] theorem ext {a b : HexDelta}
    (hx : a.dx.val = b.dx.val)
    (hy : a.dy.val = b.dy.val)
    (hz : a.dz.val = b.dz.val) : a = b := by
  rcases a with ⟨⟨ax, hax⟩, ⟨ay, hay⟩, ⟨az, haz⟩, has⟩
  rcases b with ⟨⟨bx, hbx⟩, ⟨by_, hby⟩, ⟨bz, hbz⟩, hbs⟩
  dsimp at hx hy hz
  subst hx; subst hy; subst hz
  rfl

instance : BEq HexDelta := ⟨fun a b => a.dx == b.dx && a.dy == b.dy && a.dz == b.dz⟩

instance : Ord HexDelta := ⟨fun a b =>
  match compare a.dx b.dx with
  | .lt => .lt
  | .gt => .gt
  | .eq =>
    match compare a.dy b.dy with
    | .lt => .lt
    | .gt => .gt
    | .eq => compare a.dz b.dz⟩

end HexDelta

namespace Direction

/-- Unit axial/cube step vector for each compass direction. -/
def stepVector : Direction → HexDelta
  | .north     => HexDelta.ofProof   0   1 (-1) (by decide) (by decide) (by decide) (by decide)
  | .northeast => HexDelta.ofProof   1   0 (-1) (by decide) (by decide) (by decide) (by decide)
  | .southeast => HexDelta.ofProof   1 (-1)  0  (by decide) (by decide) (by decide) (by decide)
  | .south     => HexDelta.ofProof   0 (-1)  1  (by decide) (by decide) (by decide) (by decide)
  | .southwest => HexDelta.ofProof (-1)  0   1  (by decide) (by decide) (by decide) (by decide)
  | .northwest => HexDelta.ofProof (-1)  1   0  (by decide) (by decide) (by decide) (by decide)

end Direction

/-- Concept: Every HexCube is an in-bounds radius-8 cube coordinate that satisfies zero sum. -/
structure HexCube where
  x       : GridCoord
  y       : GridCoord
  z       : GridCoord
  sumZero : x.val + y.val + z.val = 0
  deriving Repr, DecidableEq

namespace HexCube

@[ext] theorem ext {a b : HexCube}
    (hx : a.x.val = b.x.val)
    (hy : a.y.val = b.y.val)
    (hz : a.z.val = b.z.val) : a = b := by
  rcases a with ⟨⟨ax, hax⟩, ⟨ay, hay⟩, ⟨az, haz⟩, has⟩
  rcases b with ⟨⟨bx, hbx⟩, ⟨by_, hby⟩, ⟨bz, hbz⟩, hbs⟩
  dsimp at hx hy hz
  subst hx; subst hy; subst hz
  rfl

instance : BEq HexCube := ⟨fun a b => a.x == b.x && a.y == b.y && a.z == b.z⟩

instance : Ord HexCube := ⟨fun a b =>
  match compare a.x b.x with
  | .lt => .lt
  | .gt => .gt
  | .eq =>
    match compare a.y b.y with
    | .lt => .lt
    | .gt => .gt
    | .eq => compare a.z b.z⟩

/-- The center tile `(0, 0, 0)` of the radius-8 hex field. -/
def origin : HexCube :=
  { x := GridCoord.zero
    y := GridCoord.zero
    z := GridCoord.zero
    sumZero := rfl }

/-- Parse axial coordinates `(q, r)` into a bounded cube coordinate `(q, -q - r, r)`. -/
def mkChecked (q r : Int) : Except HexError HexCube :=
  let y := -q - r
  if hx : -fieldRadius ≤ q ∧ q ≤ fieldRadius then
    if hy : -fieldRadius ≤ y ∧ y ≤ fieldRadius then
      if hz : -fieldRadius ≤ r ∧ r ≤ fieldRadius then
        .ok { x := GridCoord.ofProof q hx
              y := GridCoord.ofProof y hy
              z := GridCoord.ofProof r hz
              sumZero := by simp only [GridCoord.ofProof_val]; omega }
      else .error .outOfBounds
    else .error .outOfBounds
  else .error .outOfBounds

/-- Compute the relative cube vector `a - b` (always bounded in `-16..16` with zero sum). -/
def sub (a b : HexCube) : HexDelta :=
  HexDelta.ofProof
    (a.x.val - b.x.val)
    (a.y.val - b.y.val)
    (a.z.val - b.z.val)
    (by have := a.x.valid; have := b.x.valid; unfold fieldRadius maxHexDelta at *; omega)
    (by have := a.y.valid; have := b.y.valid; unfold fieldRadius maxHexDelta at *; omega)
    (by have := a.z.valid; have := b.z.valid; unfold fieldRadius maxHexDelta at *; omega)
    (by have := a.sumZero; have := b.sumZero; omega)

/-- Translate a hex coordinate by a relative delta, failing with `.outOfBounds` if outside radius 8. -/
def addDelta? (h : HexCube) (d : HexDelta) : Except HexError HexCube :=
  let nx := h.x.val + d.dx.val
  let ny := h.y.val + d.dy.val
  let nz := h.z.val + d.dz.val
  if hx : -fieldRadius ≤ nx ∧ nx ≤ fieldRadius then
    if hy : -fieldRadius ≤ ny ∧ ny ≤ fieldRadius then
      if hz : -fieldRadius ≤ nz ∧ nz ≤ fieldRadius then
        .ok { x := GridCoord.ofProof nx hx
              y := GridCoord.ofProof ny hy
              z := GridCoord.ofProof nz hz
              sumZero := by simp only [GridCoord.ofProof_val]; have := h.sumZero; have := d.sumZero; omega }
      else .error .outOfBounds
    else .error .outOfBounds
  else .error .outOfBounds

/-- Step one tile in the given compass direction. -/
def step (h : HexCube) (dir : Direction) : Except HexError HexCube :=
  h.addDelta? dir.stepVector

/-- Exact cube distance `(|a.x - b.x| + |a.y - b.y| + |a.z - b.z|) / 2`, bounded in `0..16`. -/
def distance (a b : HexCube) : HexDist :=
  let d := a.sub b
  HexDist.ofProof
    ((d.dx.val.natAbs + d.dy.val.natAbs + d.dz.val.natAbs) / 2)
    (by
      have hdx := d.dx.valid
      have hdy := d.dy.valid
      have hdz := d.dz.valid
      have hsum := d.sumZero
      unfold maxHexDelta maxHexDist at *
      omega)

private theorem hexDist_ext {a b : HexDist} (h : a.val = b.val) : a = b := by
  rcases a with ⟨av, ha⟩
  rcases b with ⟨bv, hb⟩
  dsimp at h
  subst h
  rfl

/-- Enforces: INV-HEX-01 -/
theorem distance_self (a : HexCube) : distance a a = HexDist.zero := by
  apply hexDist_ext
  simp [distance, sub, HexDelta.ofProof]

/-- Enforces: INV-HEX-01 -/
theorem distance_symm (a b : HexCube) : distance a b = distance b a := by
  apply hexDist_ext
  simp only [distance, sub, HexDist.ofProof_val, HexDelta.ofProof, HexCoord.ofProof_val]
  omega

/-- Enforces: INV-HEX-01 -/
theorem distance_eq_zero_iff (a b : HexCube) : (distance a b).val = 0 ↔ a = b := by
  constructor
  · intro h
    simp only [distance, sub, HexDist.ofProof_val, HexDelta.ofProof, HexCoord.ofProof_val] at h
    have hsumA := a.sumZero
    have hsumB := b.sumZero
    apply ext <;> omega
  · intro h
    subst h
    simp [distance, sub, HexDelta.ofProof]

/-- Enforces: INV-HEX-01 -/
theorem distance_triangle (a b c : HexCube) :
    (distance a c).val ≤ (distance a b).val + (distance b c).val := by
  simp only [distance, sub, HexDist.ofProof_val, HexDelta.ofProof, HexCoord.ofProof_val]
  have hsumA := a.sumZero
  have hsumB := b.sumZero
  have hsumC := c.sumZero
  omega

/-- Partition `dst - src` into one of the six compass sextants (from `BTEQ/grid.py`). -/
def directionTo (src dst : HexCube) : Except HexError Direction :=
  let d := dst.sub src
  let x := d.dx.val
  let y := d.dy.val
  let z := d.dz.val
  if z < 0 && x ≥ 0 && y > 0 then .ok .north
  else if x > 0 && y ≤ 0 && z < 0 then .ok .northeast
  else if y < 0 && x > 0 && z ≥ 0 then .ok .southeast
  else if z > 0 && x ≤ 0 && y < 0 then .ok .south
  else if x < 0 && y ≥ 0 && z > 0 then .ok .southwest
  else if y > 0 && x < 0 && z ≤ 0 then .ok .northwest
  else .error .sameHex

/-- Enforces: INV-HEX-02 -/
theorem directionTo_total_of_ne (src dst : HexCube) (hne : src ≠ dst) :
    ∃ d, directionTo src dst = .ok d := by
  have hsum : (dst.sub src).dx.val + (dst.sub src).dy.val + (dst.sub src).dz.val = 0 :=
    (dst.sub src).sumZero
  have hnz : (dst.sub src).dx.val ≠ 0 ∨ (dst.sub src).dy.val ≠ 0 ∨ (dst.sub src).dz.val ≠ 0 := by
    by_cases hx : (dst.sub src).dx.val = 0
    · by_cases hy : (dst.sub src).dy.val = 0
      · by_cases hz : (dst.sub src).dz.val = 0
        · exfalso
          apply hne
          apply ext
          · change dst.x.val - src.x.val = 0 at hx; omega
          · change dst.y.val - src.y.val = 0 at hy; omega
          · change dst.z.val - src.z.val = 0 at hz; omega
        · exact Or.inr (Or.inr hz)
      · exact Or.inr (Or.inl hy)
    · exact Or.inl hx
  unfold directionTo
  dsimp only
  split
  · exact ⟨.north, rfl⟩
  · split
    · exact ⟨.northeast, rfl⟩
    · split
      · exact ⟨.southeast, rfl⟩
      · split
        · exact ⟨.south, rfl⟩
        · split
          · exact ⟨.southwest, rfl⟩
          · split
            · exact ⟨.northwest, rfl⟩
            · exfalso
              simp only [Bool.and_eq_true, decide_eq_true_eq] at *
              omega

/-- All valid in-bounds tiles adjacent to `h` in clockwise direction order. -/
def neighbors (h : HexCube) : List HexCube :=
  Direction.all.flatMap fun dir =>
    match h.step dir with
    | .ok next => [next]
    | .error .outOfBounds => []
    | .error .sameHex => []

/-- Cross-sectional line across the sextant containing `target` relative to `origin`,
    with constant primary cube coordinate `pval` and non-primary coordinates stepping
    from `(0, -pval)` to `(-pval, 0)`, filtered to in-bounds `HexCube`s. -/
def sextantLine (origin target : HexCube) : List HexCube :=
  match origin.directionTo target with
  | .error .sameHex => []
  | .error .outOfBounds => []
  | .ok dir =>
    let d := target.sub origin
    let pval : Int :=
      match dir with
      | .north | .south => d.dz.val
      | .northeast | .southwest => d.dx.val
      | .southeast | .northwest => d.dy.val
    let sgn : Int := if pval < 0 then 1 else -1
    (List.range (pval.natAbs + 1)).flatMap fun (i : Nat) =>
      let a : Int := sgn * (i : Int)
      let b : Int := -pval - a
      let (ox, oz) :=
        match dir with
        | .north | .south => (a, pval)
        | .northeast | .southwest => (pval, b)
        | .southeast | .northwest => (b, a)
      match mkChecked (origin.x.val + ox) (origin.z.val + oz) with
      | .ok hex => [hex]
      | .error .outOfBounds => []
      | .error .sameHex => []

end HexCube

private def allFieldRowCoords : List GridCoord :=
  (List.range 17).attach.map fun ⟨ri, hri⟩ =>
    GridCoord.ofProof ((ri : Int) - fieldRadius)
      (by have := List.mem_range.mp hri; unfold fieldRadius; omega)

private def fieldRowHexes (r : GridCoord) : List HexCube :=
  let lo : Int := max (-fieldRadius) (-fieldRadius - r.val)
  let hi : Int := min fieldRadius (fieldRadius - r.val)
  let count : Nat := (hi - lo + 1).toNat
  (List.range count).attach.map fun ⟨i, hi_mem⟩ =>
    let q : Int := lo + (i : Int)
    let y : Int := -q - r.val
    { x := GridCoord.ofProof q (by
        have hlt : i < count := List.mem_range.mp hi_mem
        have hr := r.valid
        dsimp only [q, count, hi, lo] at *
        unfold fieldRadius at *
        omega)
      y := GridCoord.ofProof y (by
        have hlt : i < count := List.mem_range.mp hi_mem
        have hr := r.valid
        dsimp only [y, q, count, hi, lo] at *
        unfold fieldRadius at *
        omega)
      z := r
      sumZero := by simp only [GridCoord.ofProof_val, y, q]; omega }

private theorem fieldRowHexes_length (r : GridCoord) :
    (fieldRowHexes r).length = 17 - r.val.natAbs := by
  simp only [fieldRowHexes, List.length_map, List.length_attach, List.length_range]
  have := r.valid
  unfold fieldRadius at *
  omega

/-- All 217 valid tiles on the radius-8 hexagonal field. -/
def allFieldHexes : List HexCube :=
  allFieldRowCoords.flatMap fieldRowHexes

/-- Enforces: INV-HEX-03 -/
theorem allFieldHexes_length : allFieldHexes.length = maxFieldTiles := by
  unfold allFieldHexes
  rw [List.length_flatMap]
  have hmap : allFieldRowCoords.map (fun r => (fieldRowHexes r).length) =
      (List.range 17).map (fun (ri : Nat) => 17 - ((ri : Int) - fieldRadius).natAbs) := by
    simp only [allFieldRowCoords, fieldRowHexes_length, List.map_attach_eq_pmap, List.map_pmap,
      GridCoord.ofProof_val, List.pmap_eq_map]
  rw [hmap]
  decide

namespace HexCube

/-- All in-bounds field hexes at distance `minD.val ≤ d ≤ maxD.val` from `origin`. -/
def donutBand (origin : HexCube) (minD maxD : HexDist) : List HexCube :=
  allFieldHexes.filter fun h =>
    let d := (origin.distance h).val
    minD.val ≤ d && d ≤ maxD.val

end HexCube

/-- Concept: Every NescientFootprint is a four-hex diamond body of pairwise distinct tiles anchored at a head hex. -/
structure NescientFootprint where
  head          : HexCube
  left          : HexCube
  right         : HexCube
  tail          : HexCube
  head_ne_left  : head ≠ left
  head_ne_right : head ≠ right
  head_ne_tail  : head ≠ tail
  left_ne_right : left ≠ right
  left_ne_tail  : left ≠ tail
  right_ne_tail : right ≠ tail
  deriving Repr, DecidableEq

namespace NescientFootprint

/-- Return the four occupied hexes in `(head, left, right, tail)` order. -/
def tiles (f : NescientFootprint) : List HexCube :=
  [f.head, f.left, f.right, f.tail]

theorem tiles_nodup (f : NescientFootprint) : f.tiles.Nodup := by
  simp [tiles, f.head_ne_left, f.head_ne_right, f.head_ne_tail,
    f.left_ne_right, f.left_ne_tail, f.right_ne_tail]

end NescientFootprint

private theorem addDelta_val_of_ok {h next : HexCube} {d : HexDelta}
    (hok : h.addDelta? d = .ok next) :
    next.x.val = h.x.val + d.dx.val ∧
    next.y.val = h.y.val + d.dy.val ∧
    next.z.val = h.z.val + d.dz.val := by
  unfold HexCube.addDelta? at hok
  dsimp at hok
  split at hok
  · split at hok
    · split at hok
      · injection hok with heq
        subst heq
        exact ⟨rfl, rfl, rfl⟩
      · cases hok
    · cases hok
  · cases hok

private theorem backStep_distinct (dir : Direction) :
    let bl := dir.rotateCCW.rotateCCW.stepVector
    let br := dir.rotateCW.rotateCW.stepVector
    let tx := bl.dx.val + br.dx.val
    let ty := bl.dy.val + br.dy.val
    let tz := bl.dz.val + br.dz.val
    (bl.dx.val ≠ 0 ∨ bl.dy.val ≠ 0 ∨ bl.dz.val ≠ 0) ∧
    (br.dx.val ≠ 0 ∨ br.dy.val ≠ 0 ∨ br.dz.val ≠ 0) ∧
    (tx ≠ 0 ∨ ty ≠ 0 ∨ tz ≠ 0) ∧
    (bl.dx.val ≠ br.dx.val ∨ bl.dy.val ≠ br.dy.val ∨ bl.dz.val ≠ br.dz.val) ∧
    (bl.dx.val ≠ tx ∨ bl.dy.val ≠ ty ∨ bl.dz.val ≠ tz) ∧
    (br.dx.val ≠ tx ∨ br.dy.val ≠ ty ∨ br.dz.val ≠ tz) := by
  cases dir <;> decide

private theorem hexCube_ne_of_delta_ne {a b : HexCube}
    (h : a.x.val ≠ b.x.val ∨ a.y.val ≠ b.y.val ∨ a.z.val ≠ b.z.val) : a ≠ b := by
  intro heq
  subst heq
  simp at h

/-- Construct the 4-hex diamond footprint anchored at `head` facing `facing`.
    `left` is one step back-left (`facing.rotateCCW.rotateCCW`),
    `right` is one step back-right (`facing.rotateCW.rotateCW`), and
    `tail` is `left` stepped back-right (equivalently `head` stepped `facing.opposite`). -/
def nescientFootprint (head : HexCube) (facing : Direction) : Except HexError NescientFootprint :=
  let backLeft := facing.rotateCCW.rotateCCW
  let backRight := facing.rotateCW.rotateCW
  match hL : head.step backLeft with
  | .error e => .error e
  | .ok left =>
    match hR : head.step backRight with
    | .error e => .error e
    | .ok right =>
      match hT : left.step backRight with
      | .error e => .error e
      | .ok tail =>
        have hvL := addDelta_val_of_ok hL
        have hvR := addDelta_val_of_ok hR
        have hvT := addDelta_val_of_ok hT
        have hdist := backStep_distinct facing
        .ok { head := head
              left := left
              right := right
              tail := tail
              head_ne_left := hexCube_ne_of_delta_ne (by
                dsimp only [backLeft, backRight] at hvL hvR hvT hdist; omega)
              head_ne_right := hexCube_ne_of_delta_ne (by
                dsimp only [backLeft, backRight] at hvL hvR hvT hdist; omega)
              head_ne_tail := hexCube_ne_of_delta_ne (by
                dsimp only [backLeft, backRight] at hvL hvR hvT hdist; omega)
              left_ne_right := hexCube_ne_of_delta_ne (by
                dsimp only [backLeft, backRight] at hvL hvR hvT hdist; omega)
              left_ne_tail := hexCube_ne_of_delta_ne (by
                dsimp only [backLeft, backRight] at hvL hvR hvT hdist; omega)
              right_ne_tail := hexCube_ne_of_delta_ne (by
                dsimp only [backLeft, backRight] at hvL hvR hvT hdist; omega) }

end Equanimity.Hex
