import Equanimity.Types.Values
import Equanimity.Algebra

/-!
  Exact deterministic 4-element integer transmuter (`Equanimity.Transmuter`).
  Replaces the legacy backtracking CSP solver with a pure, zero-fuel,
  3-phase greedy-optimal integer algorithm (`1:1` direct, `2:1` orthogonal,
  `4:1` opposite) backed by kernel-checked conservation theorems.
-/

namespace Equanimity.Transmuter

open Equanimity.Types.Values
open Equanimity.Algebra

/-- Concept: Every ConversionRatio is a closed integer conversion cost from source element to destination element. -/
inductive ConversionRatio where
  | direct
  | orthogonal
  | opposite
  deriving Repr, BEq, DecidableEq

namespace ConversionRatio

/-- Exact number of source element units required to produce one destination unit. -/
def units : ConversionRatio → Nat
  | .direct     => 1
  | .orthogonal => 2
  | .opposite   => 4

/-- Conversion ratio between two elements on the EFWI cyclic ring. -/
def between (src dst : Element) : ConversionRatio :=
  if src = dst then .direct
  else if src = dst.orthLeft ∨ src = dst.orthRight then .orthogonal
  else .opposite

end ConversionRatio

/-- Concept: Every TransmuteError is a closed failure reason when a silo cannot cover a transmutation request. -/
inductive TransmuteError where
  | insufficientSilo
  deriving Repr, BEq, DecidableEq

/-- Concept: Every TransmuteResult is a value recording the spent, remaining, and produced stones of a transmutation. -/
structure TransmuteResult where
  spent     : Stone
  remaining : Stone
  produced  : Stone
  deriving Repr, BEq, DecidableEq

private theorem elemVal_ext {a b : ElemVal} (h : a.val = b.val) : a = b := by
  cases a; cases b; simp_all

private theorem stone_ext_get {a b : Stone} (h : ∀ e : Element, a.get e = b.get e) : a = b := by
  cases a with | mk ae af aw ai =>
  cases b with | mk be bf bw bi =>
  have he := h .earth
  have hf := h .fire
  have hw := h .wind
  have hi := h .ice
  simp only [Stone.get] at he hf hw hi
  subst he hf hw hi
  rfl

private theorem stone_get_set_ne (s : Stone) (e₁ e₂ : Element) (v : ElemVal) (h : e₁ ≠ e₂) :
    (s.set e₁ v).get e₂ = s.get e₂ := by
  cases e₁ <;> cases e₂ <;> first | exact absurd rfl h | rfl

private theorem stone_weight_set (s : Stone) (e : Element) (v : ElemVal) :
    (s.set e v).weight.val + (s.get e).val = s.weight.val + v.val := by
  cases e <;> simp only [Stone.set, Stone.get, Stone.weight_val] <;> omega

private def minElem (a b : ElemVal) : ElemVal :=
  if a.val ≤ b.val then a else b

/-- Concept: Every ValidState is a value carrying remaining silo, remaining need, and spent stones with conservation proofs. -/
private structure ValidState (silo need : Stone) where
  remSilo : Stone
  remNeed : Stone
  spent   : Stone
  part    : ∀ e : Element, (spent.get e).val + (remSilo.get e).val = (silo.get e).val
  needLe  : ∀ e : Element, (remNeed.get e).val ≤ (need.get e).val
  massGe  : need.weight.val ≤ spent.weight.val + remNeed.weight.val

@[ext]
private theorem ValidState.ext {silo need : Stone} {a b : ValidState silo need}
    (h1 : a.remSilo = b.remSilo) (h2 : a.remNeed = b.remNeed) (h3 : a.spent = b.spent) :
    a = b := by
  cases a; cases b; simp_all

/-- Phase 1: direct 1:1 matching of `min(silo[e], need[e])` per element. -/
private def directPhase (silo need : Stone) : ValidState silo need :=
  let spent : Stone :=
    ⟨minElem silo.earth need.earth,
     minElem silo.fire  need.fire,
     minElem silo.wind  need.wind,
     minElem silo.ice   need.ice⟩
  let remSilo : Stone :=
    ⟨silo.earth.subClamp spent.earth,
     silo.fire.subClamp  spent.fire,
     silo.wind.subClamp  spent.wind,
     silo.ice.subClamp   spent.ice⟩
  let remNeed : Stone :=
    ⟨need.earth.subClamp spent.earth,
     need.fire.subClamp  spent.fire,
     need.wind.subClamp  spent.wind,
     need.ice.subClamp   spent.ice⟩
  { remSilo := remSilo
    remNeed := remNeed
    spent   := spent
    part := by
      intro e
      cases e <;> simp only [remSilo, spent, minElem, Stone.get, ElemVal.subClamp] <;> split <;> omega
    needLe := by
      intro e
      cases e <;> simp only [remNeed, Stone.get, ElemVal.subClamp] <;> omega
    massGe := by
      have he : (spent.earth.val + remNeed.earth.val) = need.earth.val := by
        simp only [remNeed, spent, minElem, ElemVal.subClamp]; split <;> omega
      have hf : (spent.fire.val + remNeed.fire.val) = need.fire.val := by
        simp only [remNeed, spent, minElem, ElemVal.subClamp]; split <;> omega
      have hw : (spent.wind.val + remNeed.wind.val) = need.wind.val := by
        simp only [remNeed, spent, minElem, ElemVal.subClamp]; split <;> omega
      have hi : (spent.ice.val + remNeed.ice.val) = need.ice.val := by
        simp only [remNeed, spent, minElem, ElemVal.subClamp]; split <;> omega
      simp only [Stone.weight_val]
      omega }

/-- Consume an exact integer multiple of `r.units` from `src` to satisfy `dst`. -/
private def drawEdge {silo need : Stone}
    (st : ValidState silo need) (r : ConversionRatio) (src dst : Element) :
    ValidState silo need :=
  let units := r.units
  let availPairs := (st.remSilo.get src).val / units
  let k := Nat.min (st.remNeed.get dst).val availPairs
  let cost := units * k
  have hk_need : k ≤ (st.remNeed.get dst).val := Nat.min_le_left _ _
  have hk_avail : k ≤ availPairs := Nat.min_le_right _ _
  have hcost_le_silo : cost ≤ (st.remSilo.get src).val :=
    Nat.le_trans (Nat.mul_le_mul_left units hk_avail) (Nat.mul_div_le (st.remSilo.get src).val units)
  have hk_le_cost : k ≤ cost := by
    have hpos : 1 ≤ units := by cases r <;> decide
    have hmul : 1 * k ≤ units * k := Nat.mul_le_mul_right k hpos
    rw [Nat.one_mul] at hmul
    exact hmul
  have hspent_bound : (st.spent.get src).val + cost ≤ maxElemVal := by
    have hpart := st.part src
    have hsilo := (silo.get src).valid
    omega
  let newSiloVal : ElemVal := (st.remSilo.get src).subClamp (ElemVal.ofProof cost (by
    have hvalid := (st.remSilo.get src).valid
    omega))
  let newNeedVal : ElemVal := (st.remNeed.get dst).subClamp (ElemVal.ofProof k (by
    have hvalid := (st.remNeed.get dst).valid
    omega))
  let newSpentVal : ElemVal := ElemVal.ofProof ((st.spent.get src).val + cost) hspent_bound
  let newRemSilo := st.remSilo.set src newSiloVal
  let newRemNeed := st.remNeed.set dst newNeedVal
  let newSpent := st.spent.set src newSpentVal
  { remSilo := newRemSilo
    remNeed := newRemNeed
    spent   := newSpent
    part := by
      intro e
      by_cases he : src = e
      · subst he
        have hpart := st.part src
        have h1 : newSpent.get src = newSpentVal := by cases src <;> rfl
        have h2 : newRemSilo.get src = newSiloVal := by cases src <;> rfl
        rw [h1, h2]
        simp only [newSpentVal, newSiloVal, ElemVal.ofProof_val, ElemVal.subClamp]
        omega
      · simp only [newSpent, newRemSilo, stone_get_set_ne _ _ _ _ he]
        exact st.part e
    needLe := by
      intro e
      by_cases he : dst = e
      · subst he
        have hle := st.needLe dst
        have h3 : newRemNeed.get dst = newNeedVal := by cases dst <;> rfl
        rw [h3]
        simp only [newNeedVal, ElemVal.subClamp, ElemVal.ofProof_val]
        omega
      · simp only [newRemNeed, stone_get_set_ne _ _ _ _ he]
        exact st.needLe e
    massGe := by
      have hwSpent : newSpent.weight.val = st.spent.weight.val + cost := by
        have h := stone_weight_set st.spent src newSpentVal
        simp only [newSpent, newSpentVal, ElemVal.ofProof_val] at h ⊢
        omega
      have hwNeed : newRemNeed.weight.val + k = st.remNeed.weight.val := by
        have h := stone_weight_set st.remNeed dst newNeedVal
        simp only [newRemNeed, newNeedVal, ElemVal.subClamp, ElemVal.ofProof_val] at h ⊢
        omega
      have hge := st.massGe
      omega }

private theorem drawEdge_remNeed_zero {silo need : Stone}
    (st : ValidState silo need) (r : ConversionRatio) (src dst : Element)
    (hZero : st.remNeed = Stone.zero) :
    drawEdge st r src dst = st := by
  have hdst : (st.remNeed.get dst).val = 0 := by
    rw [hZero]; cases dst <;> rfl
  have hk0 : Nat.min (st.remNeed.get dst).val ((st.remSilo.get src).val / r.units) = 0 := by
    rw [hdst]; exact Nat.zero_min _
  apply ValidState.ext
  · simp only [drawEdge, hk0, Nat.mul_zero]
    have hval : (st.remSilo.get src).subClamp (ElemVal.ofProof 0 (by decide)) = st.remSilo.get src := by
      apply elemVal_ext
      simp only [ElemVal.subClamp, ElemVal.ofProof_val, Nat.sub_zero]
    rw [hval]; cases src <;> rfl
  · simp only [drawEdge, hk0]
    have hval : (st.remNeed.get dst).subClamp (ElemVal.ofProof 0 (by decide)) = st.remNeed.get dst := by
      apply elemVal_ext
      simp only [ElemVal.subClamp, ElemVal.ofProof_val, Nat.sub_zero]
    rw [hval]; cases dst <;> rfl
  · simp only [drawEdge, hk0, Nat.mul_zero]
    have hval : ElemVal.ofProof ((st.spent.get src).val + 0) (by
      have hpart := st.part src
      have hsilo := (silo.get src).valid
      omega) = st.spent.get src := by
      apply elemVal_ext
      simp only [ElemVal.ofProof_val, Nat.add_zero]
    rw [hval]; cases src <;> rfl

/-- Phase 2: greedy orthogonal `2:1` matching for every element (left then right). -/
private def orthPhase {silo need : Stone} (st : ValidState silo need) : ValidState silo need :=
  Element.all.foldl
    (fun acc dst =>
      drawEdge (drawEdge acc .orthogonal dst.orthLeft dst) .orthogonal dst.orthRight dst)
    st

/-- Phase 3: opposite `4:1` matching for any remaining unmet need. -/
private def oppPhase {silo need : Stone} (st : ValidState silo need) : ValidState silo need :=
  Element.all.foldl
    (fun acc dst => drawEdge acc .opposite dst.opp dst)
    st

private theorem orthPhase_remNeed_zero {silo need : Stone}
    (st : ValidState silo need) (hZero : st.remNeed = Stone.zero) :
    orthPhase st = st := by
  unfold orthPhase Element.all
  simp only [List.foldl_cons, List.foldl_nil, drawEdge_remNeed_zero _ _ _ _ hZero]

private theorem oppPhase_remNeed_zero {silo need : Stone}
    (st : ValidState silo need) (hZero : st.remNeed = Stone.zero) :
    oppPhase st = st := by
  unfold oppPhase Element.all
  simp only [List.foldl_cons, List.foldl_nil, drawEdge_remNeed_zero _ _ _ _ hZero]

/-- Exact, pure, deterministic 4-element integer transmuter.
    Runs direct `1:1`, then orthogonal `2:1`, then opposite `4:1` matching. -/
def transmute (silo need : Stone) : Except TransmuteError TransmuteResult :=
  let final := oppPhase (orthPhase (directPhase silo need))
  if final.remNeed = Stone.zero then
    .ok ⟨final.spent, final.remSilo, need⟩
  else
    .error .insufficientSilo

/-- Enforces: INV-XMT-01 -/
theorem transmute_exact_partition (silo need : Stone) (res : TransmuteResult)
    (h : transmute silo need = .ok res) :
    (∀ e : Element, (res.spent.get e).val + (res.remaining.get e).val = (silo.get e).val) ∧
    res.produced = need := by
  unfold transmute at h
  dsimp only at h
  split at h
  · cases h
    exact ⟨(oppPhase (orthPhase (directPhase silo need))).part, rfl⟩
  · cases h

/-- Enforces: INV-XMT-02 -/
theorem transmute_never_creates_mass (silo need : Stone) (res : TransmuteResult)
    (h : transmute silo need = .ok res) :
    res.produced.weight.val ≤ res.spent.weight.val ∧
    res.spent.weight.val + res.remaining.weight.val = silo.weight.val := by
  unfold transmute at h
  dsimp only at h
  split at h
  · rename_i hZero
    cases h
    have hZeroWt : (oppPhase (orthPhase (directPhase silo need))).remNeed.weight.val = 0 := by
      rw [hZero]; rfl
    have hMass := (oppPhase (orthPhase (directPhase silo need))).massGe
    have hE := (oppPhase (orthPhase (directPhase silo need))).part .earth
    have hF := (oppPhase (orthPhase (directPhase silo need))).part .fire
    have hW := (oppPhase (orthPhase (directPhase silo need))).part .wind
    have hI := (oppPhase (orthPhase (directPhase silo need))).part .ice
    simp only [Stone.get] at hE hF hW hI
    constructor
    · dsimp only
      omega
    · simp only [Stone.weight_val]
      omega
  · cases h

/-- Direct `1:1` extraction when the silo already covers every component pays zero transmutation tax. -/
theorem transmute_direct_zero_tax (silo need : Stone)
    (hCover : ∀ e : Element, (need.get e).val ≤ (silo.get e).val) :
    ∃ rem : Stone, transmute silo need = .ok ⟨need, rem, need⟩ := by
  have hE := hCover .earth
  have hF := hCover .fire
  have hW := hCover .wind
  have hI := hCover .ice
  simp only [Stone.get] at hE hF hW hI
  have hRemZero : (directPhase silo need).remNeed = Stone.zero := by
    apply stone_ext_get
    intro e
    apply elemVal_ext
    cases e <;> simp only [directPhase, Stone.get, Stone.zero, ElemVal.zero_val,
      ElemVal.subClamp, minElem] <;> split <;> omega
  have hSpentEq : (directPhase silo need).spent = need := by
    apply stone_ext_get
    intro e
    apply elemVal_ext
    cases e <;> simp only [directPhase, Stone.get, minElem] <;> split <;> omega
  have hFinal : oppPhase (orthPhase (directPhase silo need)) = directPhase silo need := by
    rw [orthPhase_remNeed_zero _ hRemZero, oppPhase_remNeed_zero _ hRemZero]
  refine ⟨(directPhase silo need).remSilo, ?_⟩
  unfold transmute
  dsimp only
  rw [hFinal]
  simp [hRemZero, hSpentEq]

end Equanimity.Transmuter
