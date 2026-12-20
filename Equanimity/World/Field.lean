import Equanimity.Types.Values
import Equanimity.Algebra
import Equanimity.Clock
import Equanimity.World.Stronghold

/-!
  Pure field state machine, bounded attacker queue, seasonal harvest yield,
  and annual unharvested crop replanting (`Equanimity.World.Field`, BTEQ 2.5 pp. 4–6).

  Every field occupies one closed `FieldPhase`: `produce`, `yield`,
  `battle (battleSeq : ActionCount)`, or `wildEcology`. Attacker queues are
  capped at `maxAttackerQueue` (`6`) squads, reject peace-blocked and self-owned
  enqueues, and pop at most one squad per game-day rollover.
-/

namespace Equanimity.World.Field

open Equanimity.Types.Values
open Equanimity.Algebra
open Equanimity.Clock
open Equanimity.World.Stronghold

/-- Maximum number of attacking squads allowed in a field's attacker queue (`6`). -/
def maxAttackerQueue : Nat := 6

/-- Concept: Every FieldPhase is a closed state of a world field (`produce`, `yield`, `battle`, or `wildEcology`). -/
inductive FieldPhase where
  | produce
  | yield
  | battle (battleSeq : ActionCount)
  | wildEcology
  deriving Repr, BEq, DecidableEq

/-- Concept: Every QueuedSquad is an attacking squad entry waiting in a field's attacker queue. -/
structure QueuedSquad where
  owner       : PlayerId
  squadId     : ActionCount
  enqueuedDay : ActionCount
  deriving Repr, BEq, DecidableEq

/-- Concept: Every AttackerQueue is a FIFO queue of attacking squads bounded to at most 6 entries. -/
structure AttackerQueue where
  entries  : List QueuedSquad
  capBound : entries.length ≤ maxAttackerQueue
  deriving Repr, DecidableEq

instance : BEq AttackerQueue := ⟨fun a b => a.entries == b.entries⟩

/-- Concept: Every QueueError is a closed rejection reason when enqueueing a squad onto a field's attacker queue. -/
inductive QueueError where
  | queueFull
  | blockedByPeaceTreaty
  | cannotAttackOwnField
  deriving Repr, BEq, DecidableEq

/-- Concept: Every PeaceBlock is a closed status indicating whether a peace treaty blocks an attack. -/
inductive PeaceBlock where
  | allowed
  | blockedByTreaty
  deriving Repr, BEq, DecidableEq

/-- Concept: Every QueuePop is a closed result of dequeuing at most one squad from an attacker queue. -/
inductive QueuePop where
  | empty
  | popped (head : QueuedSquad) (rest : AttackerQueue)
  deriving Repr, BEq, DecidableEq

/-- Concept: Every YieldedTileCrop is a tile's underlying stone paired with its unharvested yielded stone and emergence day. -/
structure YieldedTileCrop where
  tileStone    : Stone
  yieldedStone : Stone
  emergedDay   : ActionCount
  deriving Repr, BEq, DecidableEq

/-- Concept: Every FieldRecord is the authoritative state record of a single world field. -/
structure FieldRecord where
  id             : FieldId
  owner          : PlayerId
  primaryElement : Element
  phase          : FieldPhase
  stronghold     : StrongholdState
  attackerQueue  : AttackerQueue
  crops          : List YieldedTileCrop
  deriving Repr, BEq, DecidableEq

/-- Concept: Every DayRolloverOutcome is the closed outcome of advancing a field by one game day. -/
inductive DayRolloverOutcome where
  | staysIdle (field : FieldRecord)
  | conqueredUnopposed (field : FieldRecord) (newOwner : PlayerId)
  | battleStarted (field : FieldRecord) (attacker : QueuedSquad)
  deriving Repr, BEq, DecidableEq

namespace AttackerQueue

/-- The empty attacker queue. -/
def empty : AttackerQueue :=
  { entries := [], capBound := by unfold maxAttackerQueue; decide }

/-- Enqueue an attacking squad onto the back of the queue, rejecting peace treaties,
    self-attacks, and queues already at `maxAttackerQueue`. -/
def enqueue
    (q : AttackerQueue) (fieldOwner : PlayerId) (sq : QueuedSquad) (peace : PeaceBlock) :
    Except QueueError AttackerQueue :=
  match peace with
  | .blockedByTreaty => .error .blockedByPeaceTreaty
  | .allowed =>
    if _ : sq.owner = fieldOwner then
      .error .cannotAttackOwnField
    else if h : q.entries.length < maxAttackerQueue then
      .ok {
        entries := q.entries ++ [sq]
        capBound := by
          rw [List.length_append, List.length_singleton]
          omega
      }
    else
      .error .queueFull

/-- Pop the head squad from the attacker queue, preserving the queue capacity bound. -/
def popNext (q : AttackerQueue) : QueuePop :=
  match h : q.entries with
  | [] => .empty
  | head :: rest =>
    .popped head {
      entries := rest
      capBound := by
        have hb := q.capBound
        rw [h, List.length_cons] at hb
        omega
    }

end AttackerQueue

/-- Compute the seasonal harvest yield (`1/8` floor per elemental component, proved `≤ 255`). -/
def tileHarvestYield (tile : Stone) : Stone :=
  let eighth (v : ElemVal) : ElemVal :=
    ElemVal.ofProof (v.val / 8) (by have := v.valid; omega)
  ⟨eighth tile.earth, eighth tile.fire, eighth tile.wind, eighth tile.ice⟩

/-- Re-plant unharvested yielded stone back into its tile after `daysPerYear` (360) game days. -/
def replantExpiredCrop (currentDay : ActionCount) (crop : YieldedTileCrop) : YieldedTileCrop :=
  if currentDay.val ≥ crop.emergedDay.val + daysPerYear then
    let (newTile, remainder) := Stone.imbue crop.tileStone crop.yieldedStone
    { tileStone := newTile, yieldedStone := remainder, emergedDay := currentDay }
  else
    crop

/-- Return `true` when a field's primary element matches the current elemental season. -/
def elementMatchesSeason (elem : Element) (season : Season) : Bool :=
  match elem, season with
  | .earth, .earth => true
  | .fire,  .fire  => true
  | .wind,  .wind  => true
  | .ice,   .ice   => true
  | .earth, .fire  | .earth, .wind | .earth, .ice
  | .fire,  .earth | .fire,  .wind | .fire,  .ice
  | .wind,  .earth | .wind,  .fire | .wind,  .ice
  | .ice,   .earth | .ice,   .fire | .ice,   .wind => false

/-- Derive the non-battle phase of a field from its owner, primary element, and current season. -/
def deriveIdlePhase (owner : PlayerId) (primary : Element) (season : Season) : FieldPhase :=
  if owner = PlayerId.world then
    .wildEcology
  else if elementMatchesSeason primary season then
    .yield
  else
    .produce

/-- Advance a field by one game day: replant expired crops, refresh the idle phase,
    and pop at most one queued attacker squad when not already in `.battle`. -/
def rolloverFieldDay
    (f : FieldRecord) (season : Season) (currentDay : ActionCount) : DayRolloverOutcome :=
  let updatedCrops := f.crops.map (replantExpiredCrop currentDay)
  match f.phase with
  | .battle seq =>
    .staysIdle { f with crops := updatedCrops, phase := .battle seq }
  | .produce | .yield | .wildEcology =>
    let idlePhase := deriveIdlePhase f.owner f.primaryElement season
    match f.attackerQueue.popNext with
    | .empty =>
      .staysIdle { f with phase := idlePhase, crops := updatedCrops }
    | .popped attacker rest =>
      if f.stronghold.garrisonScients.isEmpty && f.stronghold.garrisonNescients.isEmpty then
        let conqueredPhase := deriveIdlePhase attacker.owner f.primaryElement season
        let conqueredField : FieldRecord := {
          f with
          owner := attacker.owner
          phase := conqueredPhase
          stronghold := { f.stronghold with owner := attacker.owner }
          attackerQueue := rest
          crops := updatedCrops
        }
        .conqueredUnopposed conqueredField attacker.owner
      else
        let battleField : FieldRecord := {
          f with
          phase := .battle attacker.squadId
          attackerQueue := rest
          crops := updatedCrops
        }
        .battleStarted battleField attacker

/-- Enforces: INV-FLD-01 -/
theorem enqueue_rejects_peace_and_full
    (q : AttackerQueue) (fieldOwner : PlayerId) (sq : QueuedSquad) (peace : PeaceBlock) :
    ((peace = .blockedByTreaty ∨ q.entries.length = maxAttackerQueue ∨ sq.owner = fieldOwner) →
      ∃ err, AttackerQueue.enqueue q fieldOwner sq peace = .error err) ∧
    (∀ q', AttackerQueue.enqueue q fieldOwner sq peace = .ok q' →
      q'.entries.length = q.entries.length + 1 ∧ q'.entries.length ≤ maxAttackerQueue) := by
  constructor
  · intro hRej
    cases peace with
    | blockedByTreaty =>
      exact ⟨.blockedByPeaceTreaty, rfl⟩
    | allowed =>
      unfold AttackerQueue.enqueue
      dsimp only
      split
      · exact ⟨.cannotAttackOwnField, rfl⟩
      · rename_i hOwn
        split
        · rename_i hLt
          exfalso
          rcases hRej with hP | hF | hO
          · cases hP
          · omega
          · exact hOwn hO
        · exact ⟨.queueFull, rfl⟩
  · intro q' hOk
    cases peace with
    | blockedByTreaty =>
      cases hOk
    | allowed =>
      unfold AttackerQueue.enqueue at hOk
      dsimp only at hOk
      split at hOk
      · cases hOk
      · split at hOk
        · cases hOk
          refine ⟨?_, ?_⟩
          · simp only [List.length_append, List.length_singleton]
          · simp only [List.length_append, List.length_singleton]
            omega
        · cases hOk

/-- Enforces: INV-FLD-02 -/
theorem replantExpiredCrop_conserves_weight
    (currentDay : ActionCount) (crop : YieldedTileCrop) :
    let c' := replantExpiredCrop currentDay crop
    c'.tileStone.weight.val + c'.yieldedStone.weight.val =
      crop.tileStone.weight.val + crop.yieldedStone.weight.val := by
  dsimp only
  unfold replantExpiredCrop
  split
  · exact Stone.imbue_conserves_weight crop.tileStone crop.yieldedStone
  · rfl

end Equanimity.World.Field
