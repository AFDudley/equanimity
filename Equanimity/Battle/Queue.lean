import Equanimity.Types.Values
import Equanimity.Algebra
import Equanimity.Units
import Equanimity.Wire.Schema

/-!
  Deterministic Action Queue for Binary Tactics (`Equanimity.Battle.Queue`).
  Implements the exact BTEQ 2.5 p. 12 turn ordering rule:
  ascending lexicographic order of
  `(weight, 255 - fieldPrimaryComp, squadSlot, isDefender, unitId)`
  where attackers precede defenders on ties and `unitId` provides a strict
  total tie-break.
-/

namespace Equanimity.Battle.Queue

open Equanimity.Types.Values
open Equanimity.Algebra
open Equanimity.Units
open Equanimity.Wire

/-! ## 1. Closed Action Queue Types -/

/-- Concept: Every QueueEntry is a closed scheduling record capturing a combatant's action-queue sort key and identity. -/
structure QueueEntry where
  unitId           : UnitId
  side             : BattleSide
  weight           : WeightVal
  fieldPrimaryComp : ElemVal
  squadSlot        : SquadSlot
  deriving Repr, BEq, DecidableEq

/-- Concept: Every ActiveLookup is a closed lookup result returning either the active queue entry or an empty queue marker. -/
inductive ActiveLookup where
  | empty
  | active (entry : QueueEntry)
  deriving Repr, BEq, DecidableEq

/-! ## 2. Key Ordering & Pure Queue Operations -/

/-- Numeric team tie-break rank: attackers act before defenders on equal priority keys. -/
private def sideRank : BattleSide → Nat
  | .attacker => 0
  | .defender => 1

/-- Lexicographic combinator over `Ordering` without wildcard branches. -/
private def lexThen (first second : Ordering) : Ordering :=
  match first with
  | .lt => .lt
  | .gt => .gt
  | .eq => second

namespace QueueEntry

/-- Construct a `QueueEntry` from a live `BattleUnit`, its side, the field primary element, and its squad slot. -/
def ofUnit
    (u : BattleUnit) (side : BattleSide)
    (fieldPrimary : Element) (slot : SquadSlot) : QueueEntry :=
  { unitId           := u.id
    side             := side
    weight           := u.weight
    fieldPrimaryComp := u.comp.get fieldPrimary
    squadSlot        := slot }

/-- Ascending lexicographic key comparator:
    `(weight, 255 - fieldPrimaryComp, squadSlot, sideRank, unitId)`. -/
def keyCmp (a b : QueueEntry) : Ordering :=
  lexThen (compare a.weight.val b.weight.val)
    (lexThen (compare a.fieldPrimaryComp.complement.val b.fieldPrimaryComp.complement.val)
      (lexThen (compare a.squadSlot.val b.squadSlot.val)
        (lexThen (compare (sideRank a.side) (sideRank b.side))
          (compare a.unitId.val b.unitId.val))))

/-- Boolean non-strict ordering predicate induced by `keyCmp`. -/
def leKey (a b : QueueEntry) : Bool :=
  keyCmp a b != .gt

end QueueEntry

/-- Insert a single `QueueEntry` into an ascending-ordered queue without fuel. -/
private def insertSorted (x : QueueEntry) : List QueueEntry → List QueueEntry
  | [] => [x]
  | y :: ys =>
    if QueueEntry.leKey x y then
      x :: y :: ys
    else
      y :: insertSorted x ys

/-- Pure structural insertion sort ordering queue entries by ascending `QueueEntry.leKey`. -/
def sortQueue : List QueueEntry → List QueueEntry
  | [] => []
  | x :: xs => insertSorted x (sortQueue xs)

/-- Remove all queue entries matching `id` (used for dead units and mounted riders). -/
def removeUnit (q : List QueueEntry) (id : UnitId) : List QueueEntry :=
  q.filter (fun e => e.unitId != id)

/-- Remove both `riderId` and any prior entry for `mountEntry.unitId`, then insert `mountEntry` in sorted order. -/
def replaceWithMount (q : List QueueEntry) (riderId : UnitId) (mountEntry : QueueEntry) :
    List QueueEntry :=
  insertSorted mountEntry (removeUnit (removeUnit q riderId) mountEntry.unitId)

/-- Retrieve the queue entry at `index` structurally, returning `.empty` when out of bounds. -/
private def nthEntry : List QueueEntry → Nat → ActiveLookup
  | [], _idx => .empty
  | x :: _xs, 0 => .active x
  | _x :: xs, n + 1 => nthEntry xs n

/-- Return the active entry at cyclic `plyIndex`, or `.empty` when the queue is empty. -/
def activeUnitAtPly (q : List QueueEntry) (plyIndex : ActionCount) : ActiveLookup :=
  match q with
  | [] => .empty
  | x :: xs => nthEntry (x :: xs) (plyIndex.val % (x :: xs).length)

/-! ## 3. Kernel Proofs (`INV-BQ-01`, `INV-BQ-02`) -/

private theorem compare_nat_lt_iff (x y : Nat) :
    compare x y = .lt ↔ x < y := by
  change compareOfLessAndEq x y = .lt ↔ x < y
  unfold compareOfLessAndEq
  by_cases h1 : x < y
  · simp [h1]
  · by_cases h2 : x = y <;> simp [h1, h2]

private theorem compare_nat_eq_iff (x y : Nat) :
    compare x y = .eq ↔ x = y := by
  change compareOfLessAndEq x y = .eq ↔ x = y
  unfold compareOfLessAndEq
  by_cases h1 : x < y
  · have hne : x ≠ y := by omega
    simp [h1, hne]
  · by_cases h2 : x = y <;> simp [h1, h2]

private theorem compare_nat_ne_gt_iff (x y : Nat) :
    compare x y ≠ .gt ↔ x ≤ y := by
  change compareOfLessAndEq x y ≠ .gt ↔ x ≤ y
  unfold compareOfLessAndEq
  by_cases h1 : x < y
  · simp [h1]; omega
  · by_cases h2 : x = y <;> simp [h1, h2] <;> omega

private theorem lexThen_ne_gt_iff (a b : Ordering) :
    lexThen a b ≠ .gt ↔ a = .lt ∨ (a = .eq ∧ b ≠ .gt) := by
  cases a <;> cases b <;> simp [lexThen]

private theorem lexCombine_total {x y : Nat} {t1 t2 : Ordering}
    (ht : t1 ≠ .gt ∨ t2 ≠ .gt) :
    lexThen (compare x y) t1 ≠ .gt ∨ lexThen (compare y x) t2 ≠ .gt := by
  rcases Nat.lt_trichotomy x y with h | h | h
  · left
    rw [lexThen_ne_gt_iff]
    exact Or.inl ((compare_nat_lt_iff x y).mpr h)
  · subst h
    rw [lexThen_ne_gt_iff, lexThen_ne_gt_iff]
    have heq : compare x x = .eq := (compare_nat_eq_iff x x).mpr rfl
    rcases ht with h1 | h2
    · exact Or.inl (Or.inr ⟨heq, h1⟩)
    · exact Or.inr (Or.inr ⟨heq, h2⟩)
  · right
    rw [lexThen_ne_gt_iff]
    exact Or.inl ((compare_nat_lt_iff y x).mpr h)

private theorem lexCombine_trans {x y z : Nat} {t1 t2 t3 : Ordering}
    (h12 : lexThen (compare x y) t1 ≠ .gt)
    (h23 : lexThen (compare y z) t2 ≠ .gt)
    (ht : t1 ≠ .gt → t2 ≠ .gt → t3 ≠ .gt) :
    lexThen (compare x z) t3 ≠ .gt := by
  rw [lexThen_ne_gt_iff] at h12 h23 ⊢
  rcases h12 with h12 | ⟨he12, ht1⟩
  · have hxy : x < y := (compare_nat_lt_iff x y).mp h12
    rcases h23 with h23 | ⟨he23, _⟩
    · have hyz : y < z := (compare_nat_lt_iff y z).mp h23
      exact Or.inl ((compare_nat_lt_iff x z).mpr (Nat.lt_trans hxy hyz))
    · have hyz : y = z := (compare_nat_eq_iff y z).mp he23
      exact Or.inl ((compare_nat_lt_iff x z).mpr (by omega))
  · have hxy : x = y := (compare_nat_eq_iff x y).mp he12
    rcases h23 with h23 | ⟨he23, ht2⟩
    · have hyz : y < z := (compare_nat_lt_iff y z).mp h23
      exact Or.inl ((compare_nat_lt_iff x z).mpr (by omega))
    · have hyz : y = z := (compare_nat_eq_iff y z).mp he23
      exact Or.inr ⟨(compare_nat_eq_iff x z).mpr (by omega), ht ht1 ht2⟩

private theorem leKey_eq_true_iff (a b : QueueEntry) :
    QueueEntry.leKey a b = true ↔ QueueEntry.keyCmp a b ≠ .gt := by
  unfold QueueEntry.leKey
  cases QueueEntry.keyCmp a b <;> decide

private theorem leKey_total (a b : QueueEntry) :
    QueueEntry.leKey a b = true ∨ QueueEntry.leKey b a = true := by
  rw [leKey_eq_true_iff, leKey_eq_true_iff]
  unfold QueueEntry.keyCmp
  refine lexCombine_total (lexCombine_total (lexCombine_total (lexCombine_total ?_)))
  rcases Nat.le_total a.unitId.val b.unitId.val with h | h
  · exact Or.inl ((compare_nat_ne_gt_iff a.unitId.val b.unitId.val).mpr h)
  · exact Or.inr ((compare_nat_ne_gt_iff b.unitId.val a.unitId.val).mpr h)

private theorem leKey_trans {a b c : QueueEntry}
    (hab : QueueEntry.leKey a b = true) (hbc : QueueEntry.leKey b c = true) :
    QueueEntry.leKey a c = true := by
  rw [leKey_eq_true_iff] at hab hbc ⊢
  unfold QueueEntry.keyCmp at hab hbc ⊢
  refine lexCombine_trans hab hbc fun hab1 hbc1 => ?_
  refine lexCombine_trans hab1 hbc1 fun hab2 hbc2 => ?_
  refine lexCombine_trans hab2 hbc2 fun hab3 hbc3 => ?_
  refine lexCombine_trans hab3 hbc3 fun hab4 hbc4 => ?_
  have h1 := (compare_nat_ne_gt_iff a.unitId.val b.unitId.val).mp hab4
  have h2 := (compare_nat_ne_gt_iff b.unitId.val c.unitId.val).mp hbc4
  exact (compare_nat_ne_gt_iff a.unitId.val c.unitId.val).mpr (Nat.le_trans h1 h2)

private theorem insertSorted_perm (x : QueueEntry) (ys : List QueueEntry) :
    (insertSorted x ys).Perm (x :: ys) := by
  induction ys with
  | nil =>
    exact List.Perm.refl [x]
  | cons y ys ih =>
    unfold insertSorted
    split
    · exact List.Perm.refl (x :: y :: ys)
    · exact (List.Perm.cons y ih).trans (List.Perm.swap x y ys)

private theorem sortQueue_listPerm (entries : List QueueEntry) :
    (sortQueue entries).Perm entries := by
  induction entries with
  | nil =>
    exact List.Perm.nil
  | cons x xs ih =>
    exact (insertSorted_perm x (sortQueue xs)).trans (List.Perm.cons x ih)

private theorem insertSorted_sorted (x : QueueEntry) (ys : List QueueEntry)
    (hs : List.Pairwise (fun a b => QueueEntry.leKey a b = true) ys) :
    List.Pairwise (fun a b => QueueEntry.leKey a b = true) (insertSorted x ys) := by
  induction ys with
  | nil =>
    simp [insertSorted]
  | cons y ys ih =>
    cases hs with
    | cons hHead hTail =>
      unfold insertSorted
      split
      · rename_i hxy
        refine List.Pairwise.cons ?_ (List.Pairwise.cons hHead hTail)
        intro z hz
        rcases List.mem_cons.mp hz with rfl | hzs
        · exact hxy
        · exact leKey_trans hxy (hHead z hzs)
      · rename_i hnot
        have hfalse : QueueEntry.leKey x y = false := by
          cases hval : QueueEntry.leKey x y
          · rfl
          · exact False.elim (hnot hval)
        have hyx : QueueEntry.leKey y x = true := by
          rcases leKey_total x y with hxy | hyx
          · rw [hfalse] at hxy; cases hxy
          · exact hyx
        refine List.Pairwise.cons ?_ (ih hTail)
        intro z hz
        have hz' : z ∈ x :: ys := (insertSorted_perm x ys).subset hz
        rcases List.mem_cons.mp hz' with rfl | hzs
        · exact hyx
        · exact hHead z hzs

/-- Enforces: INV-BQ-01 -/
theorem sortQueue_perm (entries : List QueueEntry) :
    (sortQueue entries).length = entries.length ∧
      ∀ e, e ∈ sortQueue entries ↔ e ∈ entries := by
  have hp := sortQueue_listPerm entries
  refine ⟨hp.length_eq, ?_⟩
  intro e
  exact hp.mem_iff

/-- Enforces: INV-BQ-01 -/
theorem sortQueue_sorted (entries : List QueueEntry) :
    List.Pairwise (fun a b => QueueEntry.leKey a b = true) (sortQueue entries) := by
  induction entries with
  | nil =>
    simp [sortQueue]
  | cons x xs ih =>
    exact insertSorted_sorted x (sortQueue xs) ih

/-- Enforces: INV-BQ-02 -/
theorem removeUnit_not_mem (q : List QueueEntry) (id : UnitId) (e : QueueEntry)
    (he : e ∈ removeUnit q id) : e.unitId ≠ id := by
  have hf := List.mem_filter.mp he
  intro heq
  have hne : (e.unitId != id) = true := hf.2
  rw [heq] at hne
  change (!(id.val == id.val)) = true at hne
  simp at hne

/-- Enforces: INV-BQ-02 -/
theorem replaceWithMount_removes_rider
    (q : List QueueEntry) (riderId : UnitId) (mountEntry : QueueEntry)
    (hne : riderId ≠ mountEntry.unitId) (e : QueueEntry)
    (he : e ∈ replaceWithMount q riderId mountEntry) : e.unitId ≠ riderId := by
  unfold replaceWithMount at he
  have hmem : e ∈ mountEntry :: removeUnit (removeUnit q riderId) mountEntry.unitId :=
    (insertSorted_perm mountEntry (removeUnit (removeUnit q riderId) mountEntry.unitId)).subset he
  rcases List.mem_cons.mp hmem with rfl | hrest
  · exact Ne.symm hne
  · have hinner : e ∈ removeUnit q riderId := (List.mem_filter.mp hrest).1
    exact removeUnit_not_mem q riderId e hinner

end Equanimity.Battle.Queue
