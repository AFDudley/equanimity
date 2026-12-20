import Equanimity.Types.Values
import Equanimity.Algebra
import Equanimity.Clock

/-!
  Pure signed capability Contracts (`Equanimity.Contracts.Model`).
  Implements BTEQ 2.5 (pp. 12–14) contract proposals, four unified capability
  clauses (`trade`, `road`, `peaceTreaty`, `intelView`), atomic next-day
  ratification, and minimum one-day break semantics.

  World players and defending squad units can never enter a valid contract,
  and active contracts cannot be broken on the same game day they activate.
-/

namespace Equanimity.Contracts

open Equanimity.Types.Values
open Equanimity.Algebra
open Equanimity.Clock

/-- Concept: Every DetailLevel is a closed value specifying visibility granted by an intel-view clause. -/
inductive DetailLevel where
  | existence
  | adjacentDetail
  | fullDetail
  deriving Repr, BEq, DecidableEq

/-- Concept: Every TradeAsset is a closed value naming a stone amount, field, or reserve unit offered in trade. -/
inductive TradeAsset where
  | stones (amount : Stone)
  | field (fieldId : FieldId)
  | reserveUnit (unitId : UnitId)
  deriving Repr, BEq, DecidableEq

/-- Concept: Every ContractClause is a closed value specifying one of the four contract capabilities. -/
inductive ContractClause where
  | trade (offer : TradeAsset) (request : TradeAsset)
  | road (fieldId : FieldId)
  | peaceTreaty (fieldId : FieldId)
  | intelView (fieldId : FieldId) (level : DetailLevel)
  deriving Repr, BEq, DecidableEq

/-- Concept: Every ContractProposal is a structure recording the terms and author signature of a proposed contract. -/
structure ContractProposal where
  id             : ActionCount
  name           : NonEmptyText
  author         : PlayerId
  recipient      : PlayerId
  clause         : ContractClause
  durationDays   : ActionCount
  proposedDay    : ActionCount
  authorSignedAt : Timestamp
  deriving Repr, BEq, DecidableEq

/-- Concept: Every ContractPhase is a closed state representing a contract across its full lifecycle. -/
inductive ContractPhase where
  | proposed (p : ContractProposal)
  | queuedForRatification (p : ContractProposal) (acceptedAt : Timestamp) (applyDay : ActionCount)
  | active (p : ContractProposal) (activatedDay : ActionCount) (expiresDay : ActionCount)
  | broken (p : ContractProposal) (brokenBy : PlayerId) (effectiveEndDay : ActionCount)
  | aborted (p : ContractProposal) (reason : NonEmptyText)
  | rejected (p : ContractProposal)
  deriving Repr, BEq, DecidableEq

/-- Concept: Every ContractError is a closed failure reason rejecting an invalid contract transition. -/
inductive ContractError where
  | worldCannotContract
  | selfContract
  | invalidDuration
  | squadsNotAdjacent
  | defendingUnitLocked
  | insufficientPostFeedingStones
  | notRecipient
  | notParticipant
  | cannotBreakBeforeOneDay
  | invalidPhase
  deriving Repr, BEq, DecidableEq

/-- Concept: Every ContractContext is a structure bundling adjacency, defending unit locks, and post-feeding stones. -/
structure ContractContext where
  adjacentStrongholds     : List (FieldId × FieldId)
  defendingUnitIds        : List UnitId
  availablePostFeedStones : List (PlayerId × Stone)
  deriving Repr, BEq, DecidableEq

/-- Concept: Every AdjacencyWitness is a closed value stating whether two strongholds are adjacent. -/
inductive AdjacencyWitness where
  | adjacent
  | notAdjacent
  deriving Repr, BEq, DecidableEq

/-- Concept: Every UnitLockStatus is a closed value stating whether a trade asset locks a defending unit. -/
inductive UnitLockStatus where
  | unlocked
  | locked
  deriving Repr, BEq, DecidableEq

private def unitInList (u : UnitId) : List UnitId → UnitLockStatus
  | [] => .unlocked
  | d :: ds => if u = d then .locked else unitInList u ds

private theorem unitInList_locked_of_mem {u : UnitId} {ds : List UnitId} (h : u ∈ ds) :
    unitInList u ds = .locked := by
  induction ds with
  | nil => cases h
  | cons d ds ih =>
    unfold unitInList
    rcases List.mem_cons.mp h with rfl | htail
    · simp
    · by_cases heq : u = d
      · simp [heq]
      · simp [heq, ih htail]

/-- Check whether a trade asset references a unit currently locked in defense. -/
def TradeAsset.lockStatus (asset : TradeAsset) (defendingUnits : List UnitId) : UnitLockStatus :=
  match asset with
  | .stones _ => .unlocked
  | .field _ => .unlocked
  | .reserveUnit u => unitInList u defendingUnits

/-- Check whether a contract clause references any unit currently locked in defense. -/
def ContractClause.lockStatus (clause : ContractClause) (defendingUnits : List UnitId) :
    UnitLockStatus :=
  match clause with
  | .trade offer request =>
    match offer.lockStatus defendingUnits, request.lockStatus defendingUnits with
    | .unlocked, .unlocked => .unlocked
    | .locked, .unlocked => .locked
    | .unlocked, .locked => .locked
    | .locked, .locked => .locked
  | .road _ => .unlocked
  | .peaceTreaty _ => .unlocked
  | .intelView _ _ => .unlocked

/-- Saturating addition of game days bounded by `maxEntityId`. -/
def addDaysCapped (base duration : ActionCount) : ActionCount :=
  if h : base.val + duration.val ≤ maxEntityId then
    ActionCount.ofProof (base.val + duration.val) h
  else
    ActionCount.ofProof maxEntityId (by decide)

private def checkParticipants (author recipient : PlayerId) : Except ContractError Unit :=
  if author = PlayerId.world ∨ recipient = PlayerId.world then
    .error .worldCannotContract
  else if author = recipient then
    .error .selfContract
  else
    .ok ()

private def checkDuration (durationDays : ActionCount) : Except ContractError Unit :=
  if durationDays.val = 0 ∨ durationDays.val > daysPerGeneration then
    .error .invalidDuration
  else
    .ok ()

private def checkAdjacency (adj : AdjacencyWitness) : Except ContractError Unit :=
  match adj with
  | .adjacent => .ok ()
  | .notAdjacent => .error .squadsNotAdjacent

private def checkNoDefendingUnits (clause : ContractClause) (defendingUnits : List UnitId) :
    Except ContractError Unit :=
  match clause.lockStatus defendingUnits with
  | .unlocked => .ok ()
  | .locked => .error .defendingUnitLocked

private def abortReasonOf : ContractError → NonEmptyText
  | .worldCannotContract => NonEmptyText.ofLiteral "world player cannot contract"
  | .selfContract => NonEmptyText.ofLiteral "cannot contract with self"
  | .invalidDuration => NonEmptyText.ofLiteral "contract duration out of range"
  | .squadsNotAdjacent => NonEmptyText.ofLiteral "strongholds are not adjacent"
  | .defendingUnitLocked => NonEmptyText.ofLiteral "defending unit locked at ratification"
  | .insufficientPostFeedingStones => NonEmptyText.ofLiteral "insufficient post-feeding stones"
  | .notRecipient => NonEmptyText.ofLiteral "actor is not contract recipient"
  | .notParticipant => NonEmptyText.ofLiteral "actor is not contract participant"
  | .cannotBreakBeforeOneDay => NonEmptyText.ofLiteral "cannot break contract before one game day"
  | .invalidPhase => NonEmptyText.ofLiteral "invalid contract phase"

/-- Validate a proposed contract against participant, duration, adjacency, and unit-lock rules. -/
def validateProposal (p : ContractProposal) (adj : AdjacencyWitness)
    (defendingUnits : List UnitId) : Except ContractError ContractPhase := do
  checkParticipants p.author p.recipient
  checkDuration p.durationDays
  checkAdjacency adj
  checkNoDefendingUnits p.clause defendingUnits
  .ok (.proposed p)

/-- Accept a proposed contract as its recipient, queueing ratification for the next game day. -/
def acceptProposal (st : ContractPhase) (actor : PlayerId) (now : Timestamp)
    (currentDay : ActionCount) : Except ContractError ContractPhase :=
  match st with
  | .proposed p =>
    if actor = p.recipient then
      .ok (.queuedForRatification p now currentDay.nextCapped)
    else
      .error .notRecipient
  | .queuedForRatification _ _ _ => .error .invalidPhase
  | .active _ _ _ => .error .invalidPhase
  | .broken _ _ _ => .error .invalidPhase
  | .aborted _ _ => .error .invalidPhase
  | .rejected _ => .error .invalidPhase

/-- Reject a proposed contract as its recipient. -/
def rejectProposal (st : ContractPhase) (actor : PlayerId) : Except ContractError ContractPhase :=
  match st with
  | .proposed p =>
    if actor = p.recipient then
      .ok (.rejected p)
    else
      .error .notRecipient
  | .queuedForRatification _ _ _ => .error .invalidPhase
  | .active _ _ _ => .error .invalidPhase
  | .broken _ _ _ => .error .invalidPhase
  | .aborted _ _ => .error .invalidPhase
  | .rejected _ => .error .invalidPhase

/-- Atomically ratify a queued contract on a game-day tick, or abort all-or-nothing if preconditions fail. -/
def ratifyOnDayTick (st : ContractPhase) (currentDay : ActionCount)
    (defendingUnits : List UnitId) : ContractPhase :=
  match st with
  | .queuedForRatification p acceptedAt applyDay =>
    if currentDay.val < applyDay.val then
      .queuedForRatification p acceptedAt applyDay
    else
      let check : Except ContractError Unit := do
        checkParticipants p.author p.recipient
        checkDuration p.durationDays
        checkNoDefendingUnits p.clause defendingUnits
      match check with
      | .ok () => .active p currentDay (addDaysCapped currentDay p.durationDays)
      | .error err => .aborted p (abortReasonOf err)
  | .proposed p => .proposed p
  | .active p actDay expDay => .active p actDay expDay
  | .broken p brokenBy endDay => .broken p brokenBy endDay
  | .aborted p reason => .aborted p reason
  | .rejected p => .rejected p

/-- Request breaking an active contract as either participant after at least one full game day in effect. -/
def requestBreak (st : ContractPhase) (actor : PlayerId)
    (currentDay : ActionCount) : Except ContractError ContractPhase :=
  match st with
  | .active p actDay _ =>
    if actor = p.author ∨ actor = p.recipient then
      if currentDay.val < actDay.val + 1 then
        .error .cannotBreakBeforeOneDay
      else
        .ok (.broken p actor currentDay.nextCapped)
    else
      .error .notParticipant
  | .proposed _ => .error .invalidPhase
  | .queuedForRatification _ _ _ => .error .invalidPhase
  | .broken _ _ _ => .error .invalidPhase
  | .aborted _ _ => .error .invalidPhase
  | .rejected _ => .error .invalidPhase

/-- Enforces: INV-CTR-01 -/
theorem validateProposal_rejects_world_and_defending
    (p : ContractProposal) (adj : AdjacencyWitness) (defendingUnits : List UnitId)
    (h : p.author = PlayerId.world ∨
         p.recipient = PlayerId.world ∨
         (∃ u req, u ∈ defendingUnits ∧ p.clause = .trade (.reserveUnit u) req) ∨
         (∃ u off, u ∈ defendingUnits ∧ p.clause = .trade off (.reserveUnit u))) :
    ∃ err : ContractError, validateProposal p adj defendingUnits = .error err := by
  unfold validateProposal
  rcases h with hAuth | hRec | ⟨u, req, hu, hClause⟩ | ⟨u, off, hu, hClause⟩
  · refine ⟨.worldCannotContract, ?_⟩
    simp [checkParticipants, hAuth, bind, Except.bind]
  · refine ⟨.worldCannotContract, ?_⟩
    simp [checkParticipants, hRec, bind, Except.bind]
  · cases hPart : checkParticipants p.author p.recipient with
    | error e =>
      exact ⟨e, by simp [bind, Except.bind]⟩
    | ok _ =>
      cases hDur : checkDuration p.durationDays with
      | error e =>
        exact ⟨e, by simp [bind, Except.bind]⟩
      | ok _ =>
        cases hAdj : checkAdjacency adj with
        | error e =>
          exact ⟨e, by simp [bind, Except.bind]⟩
        | ok _ =>
          refine ⟨.defendingUnitLocked, ?_⟩
          have hLock := unitInList_locked_of_mem hu
          simp only [checkNoDefendingUnits, hClause, ContractClause.lockStatus,
            bind, Except.bind]
          rw [TradeAsset.lockStatus, hLock]
          cases req.lockStatus defendingUnits <;> rfl
  · cases hPart : checkParticipants p.author p.recipient with
    | error e =>
      exact ⟨e, by simp [bind, Except.bind]⟩
    | ok _ =>
      cases hDur : checkDuration p.durationDays with
      | error e =>
        exact ⟨e, by simp [bind, Except.bind]⟩
      | ok _ =>
        cases hAdj : checkAdjacency adj with
        | error e =>
          exact ⟨e, by simp [bind, Except.bind]⟩
        | ok _ =>
          refine ⟨.defendingUnitLocked, ?_⟩
          have hLock := unitInList_locked_of_mem hu
          simp only [checkNoDefendingUnits, hClause, ContractClause.lockStatus,
            bind, Except.bind]
          rw [TradeAsset.lockStatus, hLock]
          cases off.lockStatus defendingUnits <;> rfl

/-- Enforces: INV-CTR-02 -/
theorem requestBreak_requires_one_day
    (st : ContractPhase) (p : ContractProposal)
    (actDay expDay currentDay : ActionCount) (actor : PlayerId)
    (hst : st = .active p actDay expDay)
    (h : currentDay.val < actDay.val + 1) :
    ∃ err : ContractError, requestBreak st actor currentDay = .error err := by
  subst hst
  unfold requestBreak
  by_cases hPart : actor = p.author ∨ actor = p.recipient
  · exact ⟨.cannotBreakBeforeOneDay, by simp [hPart, h]⟩
  · exact ⟨.notParticipant, by simp [hPart]⟩

end Equanimity.Contracts
