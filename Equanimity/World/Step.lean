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
open Equanimity.Units
open Equanimity.World.Stronghold
open Equanimity.World.Ecology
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

/-- Concept: Every WorldState is the authoritative pure world state unifying clock, fields, battles, contracts, agents, chronicle log, and victory status. -/
structure WorldState where
  clock     : WorldClock
  seq       : ActionCount
  fields    : List FieldRecord
  battles   : List BattleState
  contracts : List ContractPhase
  agents    : List AgentRecord
  victory   : WorldVictory
  worldLog  : List NonEmptyText := []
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

/-- Maximum number of chronicle entries retained in `WorldState.worldLog`. -/
def maxWorldLogEntries : Nat := 12

/-- Prepend a non-empty chronicle entry to `log`, retaining the newest 12 entries. -/
def pushWorldLog (log : List NonEmptyText) (entry : NonEmptyText) : List NonEmptyText :=
  (entry :: log).take maxWorldLogEntries

private def seasonTagUpper : Season → String
  | .earth => "EARTH"
  | .fire  => "FIRE"
  | .wind  => "WIND"
  | .ice   => "ICE"

private def wildBaseStone : Element → Stone
  | .earth =>
    { earth := ElemVal.ofProof 80 (by decide)
      fire  := ElemVal.ofProof 20 (by decide)
      wind  := ElemVal.zero
      ice   := ElemVal.zero }
  | .fire  =>
    { earth := ElemVal.zero
      fire  := ElemVal.ofProof 80 (by decide)
      wind  := ElemVal.ofProof 20 (by decide)
      ice   := ElemVal.zero }
  | .wind  =>
    { earth := ElemVal.zero
      fire  := ElemVal.zero
      wind  := ElemVal.ofProof 80 (by decide)
      ice   := ElemVal.ofProof 20 (by decide) }
  | .ice   =>
    { earth := ElemVal.ofProof 20 (by decide)
      fire  := ElemVal.zero
      wind  := ElemVal.zero
      ice   := ElemVal.ofProof 80 (by decide) }

private def grazeFirstEdibleCrop (n : Nescient) : List YieldedTileCrop → List YieldedTileCrop
  | [] => []
  | c :: cs =>
    match grazeOne n c.yieldedStone with
    | .ate _consumed remaining => { c with yieldedStone := remaining } :: cs
    | .refusedOpposite _ | .nothingYielded => c :: grazeFirstEdibleCrop n cs

private def neighborFieldForEcology (fid : FieldId) (totalFields : Nat) : FieldId :=
  if totalFields == 0 then fid
  else
    match FieldId.parse ((fid.val % totalFields) + 1) with
    | .ok nf => nf
    | .error _ => fid

/-- Apply one game-day living-world pulse to a rolled-over field:
    1. On owned `.yield` fields, deposit a deterministic tile's `tileHarvestYield`
       into the stronghold silo via conserved `Silo.deposit`.
    2. On `.wildEcology` fields, step `Equanimity.World.Ecology.tickEcology`
       (grazing yielded crops and seasonal wild Nescient population growth up to cap 4). -/
private def pulseLivingField
    (season : Season) (currentDay : ActionCount) (totalFields : Nat) (f : FieldRecord) : FieldRecord :=
  match f.phase with
  | .yield =>
    if f.owner = PlayerId.world || f.crops.isEmpty then
      f
    else
      let idx := currentDay.val % f.crops.length
      match f.crops[idx]? with
      | none => f
      | some crop =>
        let yieldStone := tileHarvestYield crop.tileStone
        let (nextSilo, _overflow) := Silo.deposit f.stronghold.silo yieldStone
        { f with stronghold := { f.stronghold with silo := nextSilo } }
  | .wildEcology =>
    let eco : WildFieldEcology := {
      fieldId := f.id
      capacity := f.stronghold.capacity
      yieldedStones := (f.crops.take 4).map (·.yieldedStone)
      nescients := f.stronghold.garrisonNescients
    }
    let neighbor := neighborFieldForEcology f.id totalFields
    let ecoRes := tickEcology season eco neighbor
    let grazedCrops :=
      match ecoRes.updated.nescients.head? with
      | some firstWild =>
        if ecoRes.actions.any (fun a => match a with | .graze _ => true | _ => false) then
          grazeFirstEdibleCrop firstWild f.crops
        else
          f.crops
      | none => f.crops
    let hasMateAction :=
      ecoRes.actions.any (fun a => match a with | .mate _ _ => true | _ => false)
    let seasonalPulse :=
      seasonMatchesElement season f.primaryElement &&
      ((currentDay.val + f.id.val) % 3 == 0 || hasMateAction)
    let nextNescients :=
      if seasonalPulse && ecoRes.updated.nescients.length < 4 &&
         ecoRes.updated.nescients.length < f.stronghold.capacity.val then
        let nextSex : UnitSex :=
          if ecoRes.updated.nescients.length % 2 == 1 then .female else .male
        let rawUid := 4000 + f.id.val * 32 + currentDay.val % 16 + ecoRes.updated.nescients.length
        match UnitId.parse rawUid with
        | .ok uid =>
          match Nescient.create uid PlayerId.world f.primaryElement (wildBaseStone f.primaryElement) nextSex with
          | .ok offspring => ecoRes.updated.nescients ++ [offspring]
          | .error _ => ecoRes.updated.nescients
        | .error _ => ecoRes.updated.nescients
      else
        ecoRes.updated.nescients
    { f with
      stronghold := { f.stronghold with garrisonNescients := nextNescients }
      crops := grazedCrops }
  | .produce | .battle _ => f

private def summarizeDayRollover
    (cal : CalendarDate) (fields : List FieldRecord) : NonEmptyText :=
  let yieldCount :=
    (fields.filter (fun f => f.phase == .yield && f.owner != PlayerId.world)).length
  let battleIds :=
    (fields.filter (fun f => match f.phase with | .battle _ => true | _ => false)).map (fun f => s!"#{f.id.val}")
  let wildCount :=
    (fields.filter (fun f => f.phase == .wildEcology)).length
  let harvestPart :=
    if yieldCount > 0 then s!"Seasonal harvest +{yieldCount} yield silos"
    else "Seasonal cycle steady"
  let battlePart :=
    match battleIds with
    | [] => "No active battles"
    | ids => s!"Battles active on {String.intercalate ", " ids}"
  let wildPart :=
    if wildCount > 0 then s!"; {wildCount} wild ecologies pulsed" else ""
  NonEmptyText.prependLiteral "Day "
    s!"{cal.totalDays.val} [{seasonTagUpper cal.season}]: {harvestPart}; {battlePart}{wildPart}"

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
        let pulsedFields := rolledFields.map (pulseLivingField cal.season cal.totalDays rolledFields.length)
        let defendingIds := collectDefendingUnitIds pulsedFields
        let nextContracts := st.contracts.map (fun c => ratifyOnDayTick c cal.totalDays defendingIds)
        let (billedFields, nextAgents) := billAgentsStep pulsedFields st.agents
        let rolloverEffects := billedFields.map (fun f => WorldEffect.notifyFieldRollover f.id)
        let dayEntry := summarizeDayRollover cal billedFields
        let nextBase : WorldState :=
          { clock     := nextClock
            seq       := st.seq.nextCapped
            fields    := billedFields
            battles   := st.battles
            contracts := nextContracts
            agents    := nextAgents
            victory   := .ongoing
            worldLog  := pushWorldLog st.worldLog dayEntry }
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
        rw [billAgentsStep_fields_length, List.length_map, List.length_map]
      | elapsed =>
        rw [hgen] at hOk
        cases hOk
        dsimp only
        rw [billAgentsStep_fields_length, List.length_map, List.length_map]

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
