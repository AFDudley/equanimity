/-!
  Total non-empty list wrapper (`Equanimity.Types.NonEmpty`).
  Eliminates partial `head!` / `getLast!` indexing across `Equanimity.*`.
-/

namespace Equanimity.Types

universe u v

/-- Concept: Every NonEmpty is a structure that carries a head and a tail. -/
structure NonEmpty (α : Type u) where
  head : α
  tail : List α
  deriving Repr, BEq, DecidableEq

namespace NonEmpty

def singleton {α : Type u} (x : α) : NonEmpty α :=
  ⟨x, []⟩

def toList {α : Type u} (xs : NonEmpty α) : List α :=
  xs.head :: xs.tail

def length {α : Type u} (xs : NonEmpty α) : Nat :=
  1 + xs.tail.length

def map {α : Type u} {β : Type v} (f : α → β) (xs : NonEmpty α) : NonEmpty β :=
  ⟨f xs.head, xs.tail.map f⟩

def foldl {α : Type u} {β : Type v} (f : β → α → β) (init : β) (xs : NonEmpty α) : β :=
  xs.tail.foldl f (f init xs.head)

def ofList? {α : Type u} : List α → Option (NonEmpty α)
  | [] => none
  | x :: xs => some ⟨x, xs⟩

@[simp] theorem toList_singleton {α : Type u} (x : α) :
    (singleton x).toList = [x] := rfl

@[simp] theorem length_eq_toList_length {α : Type u} (xs : NonEmpty α) :
    xs.length = xs.toList.length := by
  cases xs
  simp [length, toList]
  omega

/-- Enforces: INV-VAL-04 -/
theorem toList_length_pos {α : Type u} (xs : NonEmpty α) :
    1 ≤ xs.toList.length := by
  cases xs
  simp [toList]

@[simp] theorem map_length {α : Type u} {β : Type v} (f : α → β) (xs : NonEmpty α) :
    (xs.map f).length = xs.length := by
  cases xs
  simp [map, length]

end NonEmpty

end Equanimity.Types
