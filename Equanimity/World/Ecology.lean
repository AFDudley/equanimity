import Equanimity.Types.Values
import Equanimity.Algebra
import Equanimity.Transmuter
import Equanimity.Units
import Equanimity.Clock

/-!
  Pure wild Nescient ecology simulation (`Equanimity.World.Ecology`,
  BTEQ 2.5 p. 8 — the 4th field state, a simulated life game).

  Models wild Nescients inhabiting a world-owned field:
  - Grazing yielded stones with elemental opposition refusal (`INV-ECO-01`).
  - Seasonal mating between distinct compatible opposite-sex Nescients of the
    same primary element when capacity allows.
  - Bounded-capacity overpopulation partitioning into neighbor-field migrations
    with exact population conservation (`INV-ECO-02`).

  Reuses `Element`, `Stone`, `Nescient`, `NescientSpecies`, `Season`, `UnitId`,
  `FieldId`, `TileCount`, and `ActionCount`.
-/

namespace Equanimity.World.Ecology

open Equanimity.Types.Values
open Equanimity.Algebra
open Equanimity.Units
open Equanimity.Clock

/-- Concept: Every GrazeDecision is a closed outcome of a wild Nescient attempting to graze a yielded stone. -/
inductive GrazeDecision where
  | ate (consumed : Stone) (remaining : Stone)
  | refusedOpposite (untouched : Stone)
  | nothingYielded
  deriving Repr, BEq, DecidableEq

/-- Concept: Every EcologyAction is a closed behavioral action selected for a wild Nescient during an ecology tick. -/
inductive EcologyAction where
  | graze (nescientId : UnitId)
  | mate (parentA : UnitId) (parentB : UnitId)
  | migrate (nescientId : UnitId) (targetField : FieldId)
  | wander (nescientId : UnitId)
  deriving Repr, BEq, DecidableEq

/-- Concept: Every WildFieldEcology is a record of a world-owned field's capacity, yielded stones, and wild Nescient population. -/
structure WildFieldEcology where
  fieldId       : FieldId
  capacity      : TileCount
  yieldedStones : List Stone
  nescients     : List Nescient
  deriving Repr, BEq, DecidableEq

/-- Concept: Every EcologyTickResult is a record of updated field ecology, emitted migrations, and per-unit actions after one tick. -/
structure EcologyTickResult where
  updated    : WildFieldEcology
  migrations : List (UnitId × FieldId)
  actions    : List EcologyAction
  deriving Repr, BEq, DecidableEq

/-- Map each cyclic EFWI season to its corresponding primary element. -/
def seasonElement : Season → Element
  | .earth => .earth
  | .fire  => .fire
  | .wind  => .wind
  | .ice   => .ice

/-- Return `true` when `season` matches the given primary `Element`. -/
def seasonMatchesElement (s : Season) (e : Element) : Bool :=
  seasonElement s == e

/-- Return `true` when a yielded stone is non-empty and not primarily of `n`'s opposite element. -/
def canGrazeStone (n : Nescient) (s : Stone) : Bool :=
  s.weight.val > 0 && s.primaryElement != n.primary.opp

/-- Resolve one grazing attempt against a yielded field stone.
    Always refuses stones whose primary element is `n.primary.opp`. -/
def grazeOne (n : Nescient) (s : Stone) : GrazeDecision :=
  match Equanimity.Transmuter.ConversionRatio.between s.primaryElement n.primary with
  | .opposite => .refusedOpposite s
  | .direct | .orthogonal =>
    if s = Stone.zero then
      .nothingYielded
    else
      .ate s Stone.zero

/-- Return `true` when two distinct Nescients share a primary element and have opposite sex. -/
def isCompatibleMate (a b : Nescient) : Bool :=
  a.id != b.id && a.primary == b.primary && a.sex != b.sex

private def chooseMateAction (n : Nescient) : List Nescient → EcologyAction
  | [] => .wander n.id
  | other :: rest =>
    if isCompatibleMate n other then
      .mate n.id other.id
    else
      chooseMateAction n rest

private def inFieldAction
    (season : Season) (eco : WildFieldEcology) (n : Nescient) : EcologyAction :=
  if eco.yieldedStones.any (canGrazeStone n) then
    .graze n.id
  else if seasonMatchesElement season n.primary && eco.nescients.length < eco.capacity.val then
    chooseMateAction n eco.nescients
  else
    .wander n.id

/-- Choose a wild Nescient's ecology action for the current tick:
    migrate if over capacity, else graze an edible yielded stone,
    else mate if in-season with capacity and a compatible mate present, else wander. -/
def decideWildAction
    (season : Season) (eco : WildFieldEcology) (n : Nescient) (neighborField : FieldId) :
    EcologyAction :=
  if eco.nescients.length > eco.capacity.val then
    .migrate n.id neighborField
  else
    inFieldAction season eco n

/-- Advance a wild field ecology by one tick: partition excess Nescients above
    `eco.capacity` into `migrations` to `neighborField` and compute actions for
    both staying and migrating Nescients while preserving every remaining Nescient. -/
def tickEcology
    (season : Season) (eco : WildFieldEcology) (neighborField : FieldId) :
    EcologyTickResult :=
  let staying := eco.nescients.take eco.capacity.val
  let leaving := eco.nescients.drop eco.capacity.val
  let migrations := leaving.map (fun n => (n.id, neighborField))
  let stayEco : WildFieldEcology := { eco with nescients := staying }
  let stayActions := staying.map (fun n => decideWildAction season stayEco n neighborField)
  let migrateActions := leaving.map (fun n => EcologyAction.migrate n.id neighborField)
  { updated    := stayEco
  , migrations := migrations
  , actions    := stayActions ++ migrateActions }

/-- Enforces: INV-ECO-01 -/
theorem grazeOne_refuses_opposite_element (n : Nescient) (s : Stone)
    (hOpp : s.primaryElement = n.primary.opp) :
    grazeOne n s = .refusedOpposite s := by
  unfold grazeOne
  rw [hOpp]
  cases hp : n.primary <;> rfl

/-- Enforces: INV-ECO-02 -/
theorem tickEcology_respects_capacity
    (season : Season) (eco : WildFieldEcology) (neighborField : FieldId) :
    let res := tickEcology season eco neighborField
    res.updated.nescients.length ≤ eco.capacity.val ∧
    res.updated.nescients.length + res.migrations.length = eco.nescients.length := by
  dsimp only [tickEcology]
  simp only [List.length_take, List.length_map, List.length_drop]
  omega

end Equanimity.World.Ecology
