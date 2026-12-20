import Equanimity.Types.Values
import Equanimity.Algebra
import Equanimity.Contracts.Model

/-!
  Pure 3-tier fog-of-war visibility algebra (`Equanimity.World.Visibility`,
  BTEQ 2.5 p. 15).

  Reuses `Equanimity.Contracts.DetailLevel`, `FieldId`, `PlayerId`,
  `WeightVal`, and `Element`. Forms a join-semilattice over
  `hidden < existence < adjacentDetail < fullDetail`:
  1. Own fields are always visible at `fullDetail` (`INV-VIS-01`).
  2. Fields adjacent to own fields are visible at least at `adjacentDetail`.
  3. Historically seen fields (via squad travel or intel contracts) remain
     permanently visible at least at `existence` (`INV-VIS-02`).
  4. Active `intelView` grants raise visibility to at least the granted level.
  5. All other fields are `hidden`.
-/

namespace Equanimity.World.Visibility

open Equanimity.Types.Values
open Equanimity.Algebra
open Equanimity.Contracts

/-- Concept: Every FieldVisibility is a closed visibility state ranging from hidden to a DetailLevel. -/
inductive FieldVisibility where
  | hidden
  | visible (level : DetailLevel)
  deriving Repr, BEq, DecidableEq

/-- Concept: Every IntelGrant is a structure recording an active intel-view visibility grant for a player on a field. -/
structure IntelGrant where
  grantee : PlayerId
  fieldId : FieldId
  level   : DetailLevel
  deriving Repr, BEq, DecidableEq

/-- Concept: Every VisibilityFacts is a structure bundling all visibility inputs for a single viewing player. -/
structure VisibilityFacts where
  viewer                 : PlayerId
  ownedFields            : List FieldId
  adjacentFields         : List FieldId
  historicallySeenFields : List FieldId
  activeGrants           : List IntelGrant
  deriving Repr, BEq, DecidableEq

/-- Concept: Every FieldIntelInput is a structure holding raw field intelligence prior to fog-of-war projection. -/
structure FieldIntelInput where
  fieldId              : FieldId
  owner                : PlayerId
  fieldPrimary         : Element
  totalTileWeight      : WeightVal
  defendingSquadWeight : WeightVal
  deriving Repr, BEq, DecidableEq

/-- Concept: Every ProjectedFieldView is a closed redacted view of a field matching the viewer's visibility tier. -/
inductive ProjectedFieldView where
  | hidden
  | existenceOnly (fieldId : FieldId)
  | adjacentSummary
      (fieldId              : FieldId)
      (owner                : PlayerId)
      (totalTileWeight      : WeightVal)
      (defendingSquadWeight : WeightVal)
  | fullAccess
      (fieldId              : FieldId)
      (owner                : PlayerId)
      (fieldPrimary         : Element)
      (totalTileWeight      : WeightVal)
      (defendingSquadWeight : WeightVal)
  deriving Repr, BEq, DecidableEq

/-- Numeric lattice rank for `DetailLevel` (`existence = 0 < adjacentDetail = 1 < fullDetail = 2`). -/
def DetailLevel.rank : DetailLevel → Nat
  | .existence      => 0
  | .adjacentDetail => 1
  | .fullDetail     => 2

/-- Lattice maximum of two `DetailLevel` values ordered by `DetailLevel.rank`. -/
def DetailLevel.max (a b : DetailLevel) : DetailLevel :=
  if DetailLevel.rank a ≥ DetailLevel.rank b then a else b

/-- Lattice join of two `FieldVisibility` values (`hidden < existence < adjacentDetail < fullDetail`). -/
def FieldVisibility.join (a b : FieldVisibility) : FieldVisibility :=
  match a, b with
  | .hidden, .hidden       => .hidden
  | .hidden, .visible lb   => .visible lb
  | .visible la, .hidden   => .visible la
  | .visible la, .visible lb => .visible (DetailLevel.max la lb)

/-- Concept: Every FieldPresence is a closed membership witness indicating whether a field appears in a list. -/
private inductive FieldPresence where
  | absent
  | present
  deriving Repr, BEq, DecidableEq

private def findField (target : FieldId) : List FieldId → FieldPresence
  | [] => .absent
  | f :: fs => if target = f then .present else findField target fs

private theorem findField_present_of_mem {target : FieldId} {fs : List FieldId} (h : target ∈ fs) :
    findField target fs = .present := by
  induction fs with
  | nil => cases h
  | cons f fs ih =>
    unfold findField
    rcases List.mem_cons.mp h with rfl | htail
    · simp
    · by_cases heq : target = f
      · simp [heq]
      · simp [heq, ih htail]

private def tierIfPresent (level : DetailLevel) (presence : FieldPresence) : FieldVisibility :=
  match presence with
  | .absent  => .hidden
  | .present => .visible level

private def grantContribution (viewer : PlayerId) (fieldId : FieldId) (grant : IntelGrant) :
    FieldVisibility :=
  if grant.grantee = viewer ∧ grant.fieldId = fieldId then
    .visible grant.level
  else
    .hidden

private def foldGrantVisibility (viewer : PlayerId) (fieldId : FieldId) :
    List IntelGrant → FieldVisibility
  | [] => .hidden
  | g :: gs =>
    FieldVisibility.join
      (grantContribution viewer fieldId g)
      (foldGrantVisibility viewer fieldId gs)

/-- Compute the viewer's effective fog-of-war visibility for `fieldId` from `facts`. -/
def computeFieldVisibility (facts : VisibilityFacts) (fieldId : FieldId) : FieldVisibility :=
  let ownedVis : FieldVisibility :=
    tierIfPresent .fullDetail (findField fieldId facts.ownedFields)
  let adjacentVis : FieldVisibility :=
    tierIfPresent .adjacentDetail (findField fieldId facts.adjacentFields)
  let seenVis : FieldVisibility :=
    tierIfPresent .existence (findField fieldId facts.historicallySeenFields)
  let grantVis : FieldVisibility :=
    foldGrantVisibility facts.viewer fieldId facts.activeGrants
  FieldVisibility.join
    (FieldVisibility.join ownedVis adjacentVis)
    (FieldVisibility.join seenVis grantVis)

/-- Project raw field intel through the viewer's computed visibility tier without leaking redacted fields. -/
def projectFieldView (facts : VisibilityFacts) (input : FieldIntelInput) : ProjectedFieldView :=
  match computeFieldVisibility facts input.fieldId with
  | .hidden => .hidden
  | .visible .existence =>
    .existenceOnly input.fieldId
  | .visible .adjacentDetail =>
    .adjacentSummary
      input.fieldId
      input.owner
      input.totalTileWeight
      input.defendingSquadWeight
  | .visible .fullDetail =>
    .fullAccess
      input.fieldId
      input.owner
      input.fieldPrimary
      input.totalTileWeight
      input.defendingSquadWeight

/-- Record `fieldId` in permanent existence memory without removing any previously seen field. -/
def recordContractSeen (seen : List FieldId) (fieldId : FieldId) : List FieldId :=
  match findField fieldId seen with
  | .present => seen
  | .absent  => fieldId :: seen

private theorem detailLevel_max_comm (a b : DetailLevel) :
    DetailLevel.max a b = DetailLevel.max b a := by
  unfold DetailLevel.max DetailLevel.rank
  cases a <;> cases b <;> decide

private theorem detailLevel_max_full_left (l : DetailLevel) :
    DetailLevel.max .fullDetail l = .fullDetail := by
  unfold DetailLevel.max DetailLevel.rank
  cases l <;> decide

private theorem join_full_left (v : FieldVisibility) :
    FieldVisibility.join (.visible .fullDetail) v = .visible .fullDetail := by
  cases v with
  | hidden => rfl
  | visible l =>
    simp only [FieldVisibility.join, detailLevel_max_full_left]

private theorem join_ne_hidden_left {a b : FieldVisibility} (h : a ≠ .hidden) :
    FieldVisibility.join a b ≠ .hidden := by
  cases a with
  | hidden => exact False.elim (h rfl)
  | visible la =>
    cases b with
    | hidden => simp [FieldVisibility.join]
    | visible lb => simp [FieldVisibility.join]

private theorem join_ne_hidden_right {a b : FieldVisibility} (h : b ≠ .hidden) :
    FieldVisibility.join a b ≠ .hidden := by
  cases b with
  | hidden => exact False.elim (h rfl)
  | visible lb =>
    cases a with
    | hidden => simp [FieldVisibility.join]
    | visible la => simp [FieldVisibility.join]

/-- Enforces: INV-VIS-02 -/
theorem FieldVisibility.join_comm (a b : FieldVisibility) :
    FieldVisibility.join a b = FieldVisibility.join b a := by
  cases a with
  | hidden =>
    cases b with
    | hidden => rfl
    | visible lb => rfl
  | visible la =>
    cases b with
    | hidden => rfl
    | visible lb =>
      simp only [FieldVisibility.join, detailLevel_max_comm la lb]

/-- Enforces: INV-VIS-01 -/
theorem computeFieldVisibility_owned_is_full
    (facts : VisibilityFacts) (fieldId : FieldId)
    (hOwned : fieldId ∈ facts.ownedFields) :
    computeFieldVisibility facts fieldId = .visible .fullDetail := by
  unfold computeFieldVisibility
  have hp := findField_present_of_mem hOwned
  simp only [hp, tierIfPresent, join_full_left]

/-- Enforces: INV-VIS-02 -/
theorem computeFieldVisibility_seen_never_hidden
    (facts : VisibilityFacts) (fieldId : FieldId)
    (hSeen : fieldId ∈ facts.historicallySeenFields) :
    computeFieldVisibility facts fieldId ≠ .hidden := by
  unfold computeFieldVisibility
  have hp := findField_present_of_mem hSeen
  simp only [hp, tierIfPresent]
  apply join_ne_hidden_right
  apply join_ne_hidden_left
  simp

end Equanimity.World.Visibility
