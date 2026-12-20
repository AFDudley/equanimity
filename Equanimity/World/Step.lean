import Equanimity.Types.Values
import Equanimity.Algebra
import Equanimity.Clock
import Equanimity.World.Gen
import Equanimity.World.Stronghold
import Equanimity.World.Ecology
import Equanimity.World.Visibility
import Equanimity.World.Field
import Equanimity.Battle.Step
import Equanimity.Contracts.Model
import Equanimity.Agents.Market

/-!
  Top-level pure world state machine and `stepWorld` reducer
  (`Equanimity.World.Step`, BTEQ 2.5).

  Unifies the deterministic game clock, field rollover & attacker queues,
  Binary Tactics battle stepping, signed capability contracts, and
  stone-billed agent hosting under one closed `WorldState` with zero `IO`
  and kernel-checked victory/rollover invariants (`INV-WLD-01`, `INV-WLD-02`).
-/

namespace Equanimity.World.Step

open Equanimity.Types.Values
open Equanimity.Algebra
open Equanimity.Clock
open Equanimity.World.Stronghold
open Equanimity.World.Field
open Equanimity.Battle.Step
open Equanimity.Contracts
open Equanimity.Agents
open Equanimity.Wire

/-! ## 1. Closed World Reducer Types -/

/-- Concept: Every WorldVictory is a closed ongoing or terminal victory status for the world simulation. -/
inductive WorldVictory where
  | ongoing
  | generationElapsed (winner : PlayerId)
  | majorityClaimed (winner : PlayerId)
  | lastPlayerStanding (winner : PlayerId)
  deriving Repr, BEq, DecidableEq

/-- Concept: Every WorldState is the authoritative pure world state unifying clock, fields, battles, contracts, agents, and victory status. -/
structure WorldState where
  clock     : WorldClock
  seq       : ActionCount
  fields    : List FieldRecord
  battles   : List BattleState
  contracts : List ContractPhase
  agents    : List AgentRecord
  victory   : WorldVictory
  deriving Repr, DecidableEq

/-- Concept: Every WorldEvent is a closed external command submitted to the authoritative world reducer. -/
inductive WorldEvent where
  | advanceDay (now : Timestamp)
  | submitBattleAction (matchId : FieldId) (actor : UnitId) (action : PlyAction)
  | enqueueAttack (fieldId : FieldId) (squad : QueuedSquad) (peace : PeaceBlock)
  | proposeContract (proposal : ContractProposal) (adj : AdjacencyWitness)
  | acceptContract (contractId : ActionCount) (actor : PlayerId) (now : Timestamp)
  | breakContract (contractId : ActionCount) (actor : PlayerId)
  | claimMajorityVictory (claimant : PlayerId)
  deriving Repr, DecidableEq

/-- Concept: Every WorldEffect is a closed outbound notification emitted by a successful world transition. -/
inductive WorldEffect where
  | notifyBattleUpdated (matchId : FieldId)
  | notifyFieldRollover (fieldId : FieldId)
  | notifyContractChanged (contractId : ActionCount)
  | notifyWorldEnded (winner : PlayerId)
  deriving Repr, BEq, DecidableEq

/-- Concept: Every WorldRefusal is a closed rejection reason returned when a world event fails closed. -/
inductive WorldRefusal where
  | worldAlreadyEnded
  | clockError (err : ClockError)
  | fieldNotFound (fieldId : FieldId)
  | battleNotFound (matchId : FieldId)
  | battleError (err : BattleError)
  | queueError (err : QueueError)
  | contractError (err : ContractError)
  | contractNotFound (contractId : ActionCount)
  | majorityNotHeld (claimant : PlayerId)
  deriving Repr, BEq, DecidableEq

/-! ## 2. Ownership Queries & Subsystem Helpers -/

/-- Count the fields in `st.fields` currently owned by `player`. -/
def WorldState.ownedFieldCount (st : WorldState) (player : PlayerId) : Nat :=
  (st.fields.filter (fun f => decide (f.owner = player))).length

/-- Return `true` when `player` is non-world and strictly owns more than half of all fields. -/
def WorldState.hasUndisputedMajority (st : WorldState) (player : PlayerId) : Bool :=
  decide (player ≠ PlayerId.world ∧ 2 * st.ownedFieldCount player > st.fields.length)

private def betterLeader (st : WorldState) (best candidate : PlayerId) : PlayerId :=
  if candidate = PlayerId.world then
    best
  else if best = PlayerId.world then
    candidate
  else
    let bestCount := st.ownedFieldCount best
    let candCount := st.ownedFieldCount candidate
    if candCount > bestCount ∨ (candCount = bestCount ∧ candidate.val < best.val) then
      candidate
    else
      best

/-- Determine the non-world player holding the most fields, breaking ties by lowest `PlayerId`,
    falling back to `PlayerId.world` when no non-world owner holds any field. -/
def WorldState.leadingNonWorldPlayer (st : WorldState) : PlayerId :=
  st.fields.foldl (fun best f => betterLeader st best f.owner) PlayerId.world

private def fieldDefendingUnitIds (f : FieldRecord) : List UnitId :=
  f.stronghold.garrisonScients.map (·.id) ++ f.stronghold.garrisonNescients.map (·.id)

private def collectDefendingUnitIds (fields : List FieldRecord) : List UnitId :=
  fields.flatMap fieldDefendingUnitIds

private def contractIdOf : ContractPhase → ActionCount
  | .proposed p                    => p.id
  | .queuedForRatification p _ _   => p.id
  | .active p _ _                  => p.id
  | .broken p _ _                  => p.id
  | .aborted p _                   => p.id
  | .rejected p                    => p.id

private def rolloverOneField
    (season : Season) (currentDay : ActionCount) (f : FieldRecord) : FieldRecord :=
  match rolloverFieldDay f season currentDay with
  | .staysIdle f'                  => f'
  | .conqueredUnopposed f' _owner  => f'
  | .battleStarted f' _attacker    => f'

private def findOwnerSilo (owner : PlayerId) : List FieldRecord → Stone
  | [] => Stone.zero
  | f :: fs =>
    if f.owner = owner then f.stronghold.silo.stock else findOwnerSilo owner fs

private def setFirstOwnerSilo
    (owner : PlayerId) (stock : Stone) : List FieldRecord → List FieldRecord
  | [] => []
  | f :: fs =>
    if f.owner = owner then
      { f with stronghold := { f.stronghold with silo := { stock := stock } } } :: fs
    else
      f :: setFirstOwnerSilo owner stock fs

private theorem setFirstOwnerSilo_length
    (owner : PlayerId) (stock : Stone) (fields : List FieldRecord) :
    (setFirstOwnerSilo owner stock fields).length = fields.length := by
  induction fields with
  | nil => rfl
  | cons f fs ih =>
    unfold setFirstOwnerSilo
    split
    · rfl
    · simp only [List.length_cons, ih]

private def billAgentsStep
    (fields : List FieldRecord) : List AgentRecord → List FieldRecord × List AgentRecord
  | [] => (fields, [])
  | a :: rest =>
    let silo := findOwnerSilo a.owner fields
    let (nextFields, nextAgent) :=
      match billHostedAgentDay a silo with
      | .noFeeRequired ag _s             => (fields, ag)
      | .billed ag rem _paid             => (setFirstOwnerSilo ag.owner rem fields, ag)
      | .stoppedInsufficientFunds ag _s  => (fields, ag)
    let (finalFields, finalRest) := billAgentsStep nextFields rest
    (finalFields, nextAgent :: finalRest)

private theorem billAgentsStep_fields_length
    (fields : List FieldRecord) (agents : List AgentRecord) :
    (billAgentsStep fields agents).1.length = fields.length := by
  induction agents generalizing fields with
  | nil => rfl
  | cons a rest ih =>
    unfold billAgentsStep
    dsimp only
    cases hbill : billHostedAgentDay a (findOwnerSilo a.owner fields) with
    | noFeeRequired ag s =>
      exact ih fields
    | billed ag rem paid =>
      have h := ih (setFirstOwnerSilo ag.owner rem fields)
      rw [setFirstOwnerSilo_length] at h
      exact h
    | stoppedInsufficientFunds ag s =>
      exact ih fields

private def updateBattleInList
    (matchId : FieldId) (actor : UnitId) (action : PlyAction) :
    List BattleState → Except WorldRefusal (List BattleState)
  | [] => .error (.battleNotFound matchId)
  | b :: bs =>
    if b.matchId = matchId then
      match b.step actor action with
      | .ok b'     => .ok (b' :: bs)
      | .error err => .error (.battleError err)
    else
      match updateBattleInList matchId actor action bs with
      | .ok bs'    => .ok (b :: bs')
      | .error err => .error err

private def enqueueAttackInList
    (fieldId : FieldId) (squad : QueuedSquad) (peace : PeaceBlock) :
    List FieldRecord → Except WorldRefusal (List FieldRecord)
  | [] => .error (.fieldNotFound fieldId)
  | f :: fs =>
    if f.id = fieldId then
      match f.attackerQueue.enqueue f.owner squad peace with
      | .ok q'     => .ok ({ f with attackerQueue := q' } :: fs)
      | .error err => .error (.queueError err)
    else
      match enqueueAttackInList fieldId squad peace fs with
      | .ok fs'    => .ok (f :: fs')
      | .error err => .error err

private def acceptContractInList
    (contractId : ActionCount) (actor : PlayerId) (now : Timestamp) (currentDay : ActionCount) :
    List ContractPhase → Except WorldRefusal (List ContractPhase)
  | [] => .error (.contractNotFound contractId)
  | c :: cs =>
    if contractIdOf c = contractId then
      match acceptProposal c actor now currentDay with
      | .ok c'     => .ok (c' :: cs)
      | .error err => .error (.contractError err)
    else
      match acceptContractInList contractId actor now currentDay cs with
      | .ok cs'    => .ok (c :: cs')
      | .error err => .error err

private def breakContractInList
    (contractId : ActionCount) (actor : PlayerId) (currentDay : ActionCount) :
    List ContractPhase → Except WorldRefusal (List ContractPhase)
  | [] => .error (.contractNotFound contractId)
  | c :: cs =>
    if contractIdOf c = contractId then
      match requestBreak c actor currentDay with
      | .ok c'     => .ok (c' :: cs)
      | .error err => .error (.contractError err)
    else
      match breakContractInList contractId actor currentDay cs with
      | .ok cs'    => .ok (c :: cs')
      | .error err => .error err

/-! ## 3. Authoritative `stepWorld` Reducer -/

/-- Advance the authoritative world state by one validated `WorldEvent`, emitting outbound effects. -/
def stepWorld (st : WorldState) (ev : WorldEvent) :
    Except WorldRefusal (WorldState × List WorldEffect) :=
  match st.victory with
  | .generationElapsed _ | .majorityClaimed _ | .lastPlayerStanding _ =>
    .error .worldAlreadyEnded
  | .ongoing =>
    match ev with
    | .advanceDay now =>
      match st.clock.advance now with
      | .error err => .error (.clockError err)
      | .ok nextClock =>
        let cal := nextClock.calendar
        let rolledFields := st.fields.map (rolloverOneField cal.season cal.totalDays)
        let defendingIds := collectDefendingUnitIds rolledFields
        let nextContracts := st.contracts.map (fun c => ratifyOnDayTick c cal.totalDays defendingIds)
        let (billedFields, nextAgents) := billAgentsStep rolledFields st.agents
        let rolloverEffects := billedFields.map (fun f => WorldEffect.notifyFieldRollover f.id)
        let nextBase : WorldState :=
          { clock     := nextClock
            seq       := st.seq.nextCapped
            fields    := billedFields
            battles   := st.battles
            contracts := nextContracts
            agents    := nextAgents
            victory   := .ongoing }
        match nextClock.generationStatus with
        | .active _remainingMs =>
          .ok (nextBase, rolloverEffects)
        | .elapsed =>
          let winner := nextBase.leadingNonWorldPlayer
          .ok ({ nextBase with victory := .generationElapsed winner },
               rolloverEffects ++ [.notifyWorldEnded winner])
    | .submitBattleAction matchId actor action =>
      match updateBattleInList matchId actor action st.battles with
      | .error err => .error err
      | .ok nextBattles =>
        .ok ({ st with seq := st.seq.nextCapped, battles := nextBattles },
             [.notifyBattleUpdated matchId])
    | .enqueueAttack fieldId squad peace =>
      match enqueueAttackInList fieldId squad peace st.fields with
      | .error err => .error err
      | .ok nextFields =>
        .ok ({ st with seq := st.seq.nextCapped, fields := nextFields },
             [.notifyFieldRollover fieldId])
    | .proposeContract proposal adj =>
      let defendingIds := collectDefendingUnitIds st.fields
      match validateProposal proposal adj defendingIds with
      | .error err => .error (.contractError err)
      | .ok phase =>
        .ok ({ st with seq := st.seq.nextCapped, contracts := phase :: st.contracts },
             [.notifyContractChanged proposal.id])
    | .acceptContract contractId actor now =>
      match acceptContractInList contractId actor now st.clock.calendar.totalDays st.contracts with
      | .error err => .error err
      | .ok nextContracts =>
        .ok ({ st with seq := st.seq.nextCapped, contracts := nextContracts },
             [.notifyContractChanged contractId])
    | .breakContract contractId actor =>
      match breakContractInList contractId actor st.clock.calendar.totalDays st.contracts with
      | .error err => .error err
      | .ok nextContracts =>
        .ok ({ st with seq := st.seq.nextCapped, contracts := nextContracts },
             [.notifyContractChanged contractId])
    | .claimMajorityVictory claimant =>
      if _ : claimant ≠ PlayerId.world ∧ 2 * st.ownedFieldCount claimant > st.fields.length then
        .ok ({ st with seq := st.seq.nextCapped, victory := .majorityClaimed claimant },
             [.notifyWorldEnded claimant])
      else
        .error (.majorityNotHeld claimant)

/-! ## 4. Co-located Kernel Proofs (`INV-WLD-01`, `INV-WLD-02`) -/

/-- Enforces: INV-WLD-01 -/
theorem stepWorld_rejects_ended_world
    (st : WorldState) (ev : WorldEvent)
    (hEnded : st.victory ≠ .ongoing) :
    stepWorld st ev = .error .worldAlreadyEnded := by
  unfold stepWorld
  cases h : st.victory with
  | ongoing => exact absurd h hEnded
  | generationElapsed _ => rfl
  | majorityClaimed _ => rfl
  | lastPlayerStanding _ => rfl

/-- Enforces: INV-WLD-01 -/
theorem stepWorld_advanceDay_preserves_field_count
    (st st' : WorldState) (now : Timestamp) (effects : List WorldEffect)
    (hOk : stepWorld st (.advanceDay now) = .ok (st', effects)) :
    st'.fields.length = st.fields.length := by
  unfold stepWorld at hOk
  cases hvic : st.victory with
  | generationElapsed _ | majorityClaimed _ | lastPlayerStanding _ =>
    rw [hvic] at hOk
    cases hOk
  | ongoing =>
    rw [hvic] at hOk
    dsimp only at hOk
    cases hclk : st.clock.advance now with
    | error err =>
      rw [hclk] at hOk
      cases hOk
    | ok nextClock =>
      rw [hclk] at hOk
      dsimp only at hOk
      cases hgen : nextClock.generationStatus with
      | active rem =>
        rw [hgen] at hOk
        cases hOk
        dsimp only
        rw [billAgentsStep_fields_length, List.length_map]
      | elapsed =>
        rw [hgen] at hOk
        cases hOk
        dsimp only
        rw [billAgentsStep_fields_length, List.length_map]

/-- Enforces: INV-WLD-02 -/
theorem claimMajorityVictory_requires_strict_majority
    (st st' : WorldState) (p : PlayerId) (effects : List WorldEffect)
    (hOk : stepWorld st (.claimMajorityVictory p) = .ok (st', effects)) :
    p ≠ PlayerId.world ∧
    2 * st.ownedFieldCount p > st.fields.length ∧
    st'.victory = .majorityClaimed p := by
  unfold stepWorld at hOk
  cases hvic : st.victory with
  | generationElapsed _ | majorityClaimed _ | lastPlayerStanding _ =>
    rw [hvic] at hOk
    cases hOk
  | ongoing =>
    rw [hvic] at hOk
    dsimp only at hOk
    by_cases hMaj : p ≠ PlayerId.world ∧ 2 * st.ownedFieldCount p > st.fields.length
    · rw [dite_eq_left hMaj] at hOk
      cases hOk
      exact ⟨hMaj.1, hMaj.2, rfl⟩
    · rw [dite_eq_right hMaj] at hOk
      cases hOk

end Equanimity.World.Step
