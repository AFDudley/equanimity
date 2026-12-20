import Equanimity.Types.Values

/-!
  Elemental algebra and conserved stone operations (`Equanimity.Algebra`).
  Defines the closed EFWI cyclic element type, the 4-component conserved `Stone`,
  and kernel-checked conservation theorems for `imbue`, `split`, and `extractAward`.
-/

namespace Equanimity.Algebra

open Equanimity.Types.Values

/-- Concept: Every Element is a closed value representing one of the four cyclic EFWI elements. -/
inductive Element where
  | earth
  | fire
  | wind
  | ice
  deriving Repr, BEq, DecidableEq

namespace Element

/-- All four elements in canonical EFWI cyclic order. -/
def all : List Element := [.earth, .fire, .wind, .ice]

/-- Opposite element across the EFWI cycle (`earth ↔ wind`, `fire ↔ ice`). -/
def opp : Element → Element
  | .earth => .wind
  | .fire  => .ice
  | .wind  => .earth
  | .ice   => .fire

/-- Previous adjacent element in the EFWI cycle. -/
def orthLeft : Element → Element
  | .earth => .ice
  | .fire  => .earth
  | .wind  => .fire
  | .ice   => .wind

/-- Next adjacent element in the EFWI cycle. -/
def orthRight : Element → Element
  | .earth => .fire
  | .fire  => .wind
  | .wind  => .ice
  | .ice   => .earth

/-- Single-letter canonical code for an element (`E`, `F`, `W`, `I`). -/
def code : Element → NonEmptyText
  | .earth => NonEmptyText.ofLiteral "E"
  | .fire  => NonEmptyText.ofLiteral "F"
  | .wind  => NonEmptyText.ofLiteral "W"
  | .ice   => NonEmptyText.ofLiteral "I"

theorem mem_all (e : Element) : e ∈ all := by
  cases e <;> simp [all]

theorem opp_ne_self (e : Element) : e.opp ≠ e := by
  cases e <;> decide

theorem orthLeft_ne_self (e : Element) : e.orthLeft ≠ e := by
  cases e <;> decide

theorem orthRight_ne_self (e : Element) : e.orthRight ≠ e := by
  cases e <;> decide

end Element

/-- Concept: Every SplitError is a closed failure reason when splitting a stone exceeds an element component. -/
inductive SplitError where
  | insufficientElement (elem : Element)
  deriving Repr, BEq, DecidableEq

/-- Concept: Every Stone is a value carrying four bounded elemental components in EFWI order. -/
structure Stone where
  earth : ElemVal
  fire  : ElemVal
  wind  : ElemVal
  ice   : ElemVal
  deriving Repr, BEq, DecidableEq

namespace Stone

/-- The empty stone with all four elemental components equal to zero. -/
def zero : Stone :=
  ⟨ElemVal.zero, ElemVal.zero, ElemVal.zero, ElemVal.zero⟩

/-- Read the component value for element `e`. -/
def get (s : Stone) : Element → ElemVal
  | .earth => s.earth
  | .fire  => s.fire
  | .wind  => s.wind
  | .ice   => s.ice

/-- Return a stone with element `e` updated to `v`. -/
def set (s : Stone) (e : Element) (v : ElemVal) : Stone :=
  match e with
  | .earth => { s with earth := v }
  | .fire  => { s with fire  := v }
  | .wind  => { s with wind  := v }
  | .ice   => { s with ice   := v }

/-- Total stone weight (sum of all four components, proved `≤ 1020`). -/
def weight (s : Stone) : WeightVal :=
  WeightVal.ofProof
    (s.earth.val + s.fire.val + s.wind.val + s.ice.val)
    (by
      have he := s.earth.valid
      have hf := s.fire.valid
      have hw := s.wind.valid
      have hi := s.ice.valid
      unfold maxElemVal maxWeightVal at *
      omega)

@[simp] theorem weight_val (s : Stone) :
    s.weight.val = s.earth.val + s.fire.val + s.wind.val + s.ice.val := rfl

/-- Rotate a stone's components one step around the cyclic `EFWI` ring. -/
def rotateEFWI (s : Stone) : Stone :=
  ⟨s.ice, s.earth, s.fire, s.wind⟩

/-- Enforces: INV-ALG-01 -/
theorem rotateEFWI_conserves_weight (s : Stone) :
    s.rotateEFWI.weight = s.weight ∧ s.rotateEFWI.rotateEFWI.rotateEFWI.rotateEFWI = s := by
  constructor
  · cases s
    have hv : ∀ a b : WeightVal, a.val = b.val → a = b := by
      intro a b h
      cases a; cases b; simp_all
    apply hv
    simp [weight, rotateEFWI]
    omega
  · cases s
    rfl

/-- Deterministic primary element: first element in EFWI order achieving maximum component value. -/
def primaryElement (s : Stone) : Element :=
  if s.earth.val ≥ s.fire.val ∧ s.earth.val ≥ s.wind.val ∧ s.earth.val ≥ s.ice.val then
    .earth
  else if s.fire.val ≥ s.wind.val ∧ s.fire.val ≥ s.ice.val then
    .fire
  else if s.wind.val ≥ s.ice.val then
    .wind
  else
    .ice

theorem primaryElement_ge (s : Stone) (e : Element) :
    (s.get e).val ≤ (s.get s.primaryElement).val := by
  unfold primaryElement
  by_cases h1 : s.earth.val ≥ s.fire.val ∧ s.earth.val ≥ s.wind.val ∧ s.earth.val ≥ s.ice.val
  · simp [h1]
    cases e <;> simp [get] <;> omega
  · simp [h1]
    by_cases h2 : s.fire.val ≥ s.wind.val ∧ s.fire.val ≥ s.ice.val
    · simp [h2]
      cases e <;> simp [get] <;> omega
    · simp [h2]
      by_cases h3 : s.wind.val ≥ s.ice.val
      · simp [h3]
        cases e <;> simp [get] <;> omega
      · simp [h3]
        cases e <;> simp [get] <;> omega

/-- Component-wise capped addition, returning `(updatedDst, remainder)`. -/
def imbue (dst src : Stone) : Stone × Stone :=
  let e := ElemVal.addCapped dst.earth src.earth
  let f := ElemVal.addCapped dst.fire  src.fire
  let w := ElemVal.addCapped dst.wind  src.wind
  let i := ElemVal.addCapped dst.ice   src.ice
  (⟨e.1, f.1, w.1, i.1⟩, ⟨e.2, f.2, w.2, i.2⟩)

/-- Split `req` out of `s`, failing closed if any requested component exceeds `s`. -/
def split (s req : Stone) : Except SplitError (Stone × Stone) :=
  if req.earth.val > s.earth.val then
    .error (.insufficientElement .earth)
  else if req.fire.val > s.fire.val then
    .error (.insufficientElement .fire)
  else if req.wind.val > s.wind.val then
    .error (.insufficientElement .wind)
  else if req.ice.val > s.ice.val then
    .error (.insufficientElement .ice)
  else
    let rem : Stone :=
      ⟨s.earth.subClamp req.earth,
       s.fire.subClamp  req.fire,
       s.wind.subClamp  req.wind,
       s.ice.subClamp   req.ice⟩
    .ok (rem, req)

/-- Extract half (floor division per element) of `s` as an award, returning `(remaining, award)`. -/
def extractAward (s : Stone) : Stone × Stone :=
  let ae := s.earth.half
  let af := s.fire.half
  let aw := s.wind.half
  let ai := s.ice.half
  let rem : Stone :=
    ⟨s.earth.subClamp ae,
     s.fire.subClamp  af,
     s.wind.subClamp  aw,
     s.ice.subClamp   ai⟩
  let award : Stone := ⟨ae, af, aw, ai⟩
  (rem, award)

/-- Enforces: INV-ALG-02 -/
theorem imbue_conserves_weight (dst src : Stone) :
    (imbue dst src).1.weight.val + (imbue dst src).2.weight.val =
      dst.weight.val + src.weight.val := by
  unfold imbue
  have he := ElemVal.addCapped_conserves dst.earth src.earth
  have hf := ElemVal.addCapped_conserves dst.fire  src.fire
  have hw := ElemVal.addCapped_conserves dst.wind  src.wind
  have hi := ElemVal.addCapped_conserves dst.ice   src.ice
  simp only [weight_val]
  omega

/-- Enforces: INV-ALG-03 -/
theorem split_conserves_weight (s req rem ext : Stone)
    (h : split s req = .ok (rem, ext)) :
    rem.weight.val + ext.weight.val = s.weight.val ∧ ext = req := by
  unfold split at h
  split at h
  · cases h
  · split at h
    · cases h
    · split at h
      · cases h
      · split at h
        · cases h
        · cases h
          refine ⟨?_, rfl⟩
          simp only [weight_val, ElemVal.subClamp]
          omega

/-- Enforces: INV-ALG-03 -/
theorem extractAward_conserves_weight (s : Stone) :
    (extractAward s).1.weight.val + (extractAward s).2.weight.val = s.weight.val ∧
    2 * (extractAward s).2.weight.val ≤ s.weight.val := by
  unfold extractAward
  simp only [weight_val, ElemVal.subClamp, ElemVal.half_val]
  omega

end Stone

end Equanimity.Algebra
