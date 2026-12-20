import Equanimity.Types.Values
import Equanimity.Algebra
import Equanimity.Hex
import Equanimity.Units
import Equanimity.Battle.Targeting
import Equanimity.Battle.Queue
import Equanimity.Battle.Step
import Equanimity.Wire.Schema

/-!
  Deterministic zero-RNG Binary Tactics bot policy and headless symmetric
  balance evaluator (`Equanimity.Battle.Bot`).
  - `chooseBotAction`: pure deterministic policy over `BattleState`
  - `runMatchSteps`: bounded match runner structurally recursive on `stepsLeft : Nat`
  - `runSymmetryBalanceCheck`: equal-weight 1v1 mirror suite across all
    4 EFWI elements (`earth`, `fire`, `wind`, `ice`) × 4 weapons (`sword`, `bow`, `glove`, `wand`)
  - Co-located kernel proofs for `INV-BOT-01` and `INV-BOT-02`
-/

namespace Equanimity.Battle.Bot

open Equanimity.Types.Values
open Equanimity.Algebra
open Equanimity.Hex
open Equanimity.Units
open Equanimity.Battle.Targeting
open Equanimity.Battle.Queue
open Equanimity.Battle.Step
open Equanimity.Wire

/-! ## 1. Closed Balance Report Types -/

/-- Concept: Every BalanceMatchupResult is a closed record summarizing one headless symmetric balance matchup. -/
structure BalanceMatchupResult where
  attackerElem : Element
  defenderElem : Element
  weapon       : WeaponKind
  outcome      : BattleOutcomeDto
  pliesElapsed : ActionCount
  deriving Repr, BEq, DecidableEq

/-- Concept: Every BalanceSummary is a closed aggregate report across a headless symmetric balance suite. -/
structure BalanceSummary where
  totalMatches : ActionCount
  attackerWins : ActionCount
  defenderWins : ActionCount
  worldWins    : ActionCount
  unresolved   : ActionCount
  matchups     : List BalanceMatchupResult
  deriving Repr, BEq, DecidableEq

/-! ## 2. Pure Deterministic Bot Policy -/

private def hexToDto (h : HexCube) : HexDto :=
  { x := h.x, y := h.y, z := h.z }

private def botWeaponKind : BattleUnit → WeaponKind
  | .scient s       => s.weapon.kind
  | .wildNescient _ => .sword
  | .mounted _ _    => .sword

private def findBotUnit : List PlacedUnit → UnitId → Option PlacedUnit
  | [], _id => none
  | u :: us, id =>
    if u.unit.id = id then some u else findBotUnit us id

private def isHexOccupied : List PlacedUnit → HexCube → Bool
  | [], _pos => false
  | u :: us, pos =>
    if u.pos = pos then true else isHexOccupied us pos

private def isEnemyOf (actorSide candidateSide : BattleSide) : Bool :=
  match actorSide, candidateSide with
  | .attacker, .defender => true
  | .defender, .attacker => true
  | .attacker, .attacker => false
  | .defender, .defender => false

private def betterEnemy (origin : HexCube) (best cand : PlacedUnit) : PlacedUnit :=
  let db := (origin.distance best.pos).val
  let dc := (origin.distance cand.pos).val
  if dc < db then cand
  else if dc = db then
    if cand.unit.id.val < best.unit.id.val then cand else best
  else best

private def findNearestEnemyFold (origin : HexCube) (actorSide : BattleSide) :
    Option PlacedUnit → List PlacedUnit → Option PlacedUnit
  | best, [] => best
  | best, cand :: rest =>
    let nextBest :=
      if isEnemyOf actorSide cand.side then
        match best with
        | none => some cand
        | some b => some (betterEnemy origin b cand)
      else
        best
    findNearestEnemyFold origin actorSide nextBest rest

private def nearestEnemy (units : List PlacedUnit) (actor : PlacedUnit) : Option PlacedUnit :=
  findNearestEnemyFold actor.pos actor.side none units

private def lexOrdThen (first second : Ordering) : Ordering :=
  match first with
  | .lt => .lt
  | .gt => .gt
  | .eq => second

private def hexCmp (a b : HexCube) : Ordering :=
  lexOrdThen (compare a.x.val b.x.val)
    (lexOrdThen (compare a.y.val b.y.val)
      (compare a.z.val b.z.val))

private def betterMoveDest (enemyPos best cand : HexCube) : HexCube :=
  let db := (best.distance enemyPos).val
  let dc := (cand.distance enemyPos).val
  if dc < db then cand
  else if dc = db then
    match hexCmp cand best with
    | .lt => cand
    | .eq => best
    | .gt => best
  else best

private def bestMoveFold (enemyPos : HexCube) :
    Option HexCube → List HexCube → Option HexCube
  | best, [] => best
  | best, cand :: rest =>
    let nextBest :=
      match best with
      | none => some cand
      | some b => some (betterMoveDest enemyPos b cand)
    bestMoveFold enemyPos nextBest rest

private def chooseMoveAction (st : BattleState) (actor enemy : PlacedUnit) : PlyAction :=
  let curDist := (actor.pos.distance enemy.pos).val
  let minD := HexDist.ofProof 1 (by decide)
  let maxD := HexDist.ofProof 4 (by decide)
  let candidates :=
    (actor.pos.donutBand minD maxD).filter fun h =>
      !isHexOccupied st.units h && (h.distance enemy.pos).val < curDist
  match bestMoveFold enemy.pos none candidates with
  | none => .pass
  | some dest => .move (hexToDto dest)

private def canAttackNow (actor enemy : PlacedUnit) : Bool :=
  inWeaponRange actor.pos enemy.pos (botWeaponKind actor.unit)

private def chooseAttackAction (actor enemy : PlacedUnit) : PlyAction :=
  let w := botWeaponKind actor.unit
  if inWeaponRange actor.pos enemy.pos w then
    match w with
    | .sword => .targetSingle (hexToDto enemy.pos)
    | .glove => .targetSingle (hexToDto enemy.pos)
    | .wand  => .targetSingle (hexToDto enemy.pos)
    | .bow   =>
      match actor.pos.directionTo enemy.pos with
      | .ok dir => .targetBow dir [hexToDto enemy.pos]
      | .error .sameHex => .pass
      | .error .outOfBounds => .pass
  else
    .pass

/-- Choose the deterministic zero-RNG bot action for `actor` in `st`. -/
def chooseBotAction (st : BattleState) (actor : UnitId) : PlyAction :=
  match findBotUnit st.units actor with
  | none => .pass
  | some u =>
    match nearestEnemy st.units u with
    | none => .pass
    | some enemy =>
      match st.phase with
      | .firstAction =>
        if canAttackNow u enemy then chooseAttackAction u enemy
        else chooseMoveAction st u enemy
      | .secondAction _ .moved =>
        if canAttackNow u enemy then chooseAttackAction u enemy
        else .pass
      | .secondAction _ .mounted =>
        if canAttackNow u enemy then chooseAttackAction u enemy
        else .pass
      | .secondAction _ .targeted =>
        if (u.pos.distance enemy.pos).val = 1 then .pass
        else chooseMoveAction st u enemy
      | .secondAction _ .passed =>
        if canAttackNow u enemy then chooseAttackAction u enemy
        else chooseMoveAction st u enemy

/-! ## 3. Pure Bounded Match Runner -/

private def stepOrKeep (st : BattleState) (actor : UnitId) (action : PlyAction) :
    BattleState :=
  match BattleState.step st actor action with
  | .ok st' => st'
  | .error err =>
    match err with
    | .battleAlreadyEnded         => st
    | .noActiveUnit               => st
    | .notActiveUnit _            => st
    | .duplicateActionInPly       => st
    | .destinationOutOfMoveRange  => st
    | .destinationOccupied        => st
    | .targetError _              => st
    | .noTargetAtHex              => st
    | .mountTargetNotWildNescient => st
    | .mountRequiresScient        => st

private def stepWithPassFallback (st : BattleState) (actor : UnitId) (action : PlyAction) :
    BattleState :=
  match BattleState.step st actor action with
  | .ok st' => st'
  | .error err =>
    match err with
    | .battleAlreadyEnded         => st
    | .noActiveUnit               => st
    | .notActiveUnit _            => st
    | .duplicateActionInPly       => stepOrKeep st actor .pass
    | .destinationOutOfMoveRange  => stepOrKeep st actor .pass
    | .destinationOccupied        => stepOrKeep st actor .pass
    | .targetError _              => stepOrKeep st actor .pass
    | .noTargetAtHex              => stepOrKeep st actor .pass
    | .mountTargetNotWildNescient => stepOrKeep st actor .pass
    | .mountRequiresScient        => stepOrKeep st actor .pass

/-- Pure bounded match runner structurally recursive on `stepsLeft`. -/
def runMatchSteps : Nat → BattleState → BattleState
  | 0, st => st
  | k + 1, st =>
    match st.outcome with
    | .attackerWins => st
    | .defenderWins => st
    | .worldWins    => st
    | .inProgress   =>
      match st.activeUnit with
      | .empty => st
      | .active entry =>
        let act := chooseBotAction st entry.unitId
        runMatchSteps k (stepWithPassFallback st entry.unitId act)

/-! ## 4. Headless Symmetric Balance Suite -/

private def allWeaponKinds : List WeaponKind :=
  [.sword, .bow, .glove, .wand]

private def pureElemStone (elem : Element) (amount : ElemVal) : Stone :=
  Stone.zero.set elem amount

private theorem pureElemStone_get_ne (elem other : Element) (amount : ElemVal)
    (hne : other ≠ elem) :
    ((pureElemStone elem amount).get other).val = 0 := by
  cases elem <;> cases other <;> simp_all [pureElemStone, Stone.set, Stone.get, Stone.zero]

private def mkSymmetricScient
    (id : UnitId) (owner : PlayerId) (elem : Element) (weapon : WeaponKind) : Scient :=
  let bodyVal := ElemVal.ofProof 120 (by decide)
  let weaponVal := ElemVal.ofProof 200 (by decide)
  let comp := pureElemStone elem bodyVal
  let wComp := pureElemStone elem weaponVal
  { id           := id
    owner        := owner
    primary      := elem
    comp         := comp
    sex          := .female
    weapon       := { kind := weapon, primary := elem, comp := wComp }
    primaryPos   := by
      have h : ((pureElemStone elem bodyVal).get elem).val = bodyVal.val := by cases elem <;> rfl
      rw [h]
      decide
    oppZero      := pureElemStone_get_ne elem elem.opp bodyVal (Element.opp_ne_self elem)
    orthLeftCap  := by
      rw [pureElemStone_get_ne elem elem.orthLeft bodyVal (Element.orthLeft_ne_self elem)]
      exact Nat.zero_le _
    orthRightCap := by
      rw [pureElemStone_get_ne elem elem.orthRight bodyVal (Element.orthRight_ne_self elem)]
      exact Nat.zero_le _ }

private def attackerStartHex : HexCube :=
  { x := GridCoord.ofProof (-3) (by decide)
    y := GridCoord.ofProof 3 (by decide)
    z := GridCoord.zero
    sumZero := by decide }

private def defenderStartHex : HexCube :=
  { x := GridCoord.ofProof 3 (by decide)
    y := GridCoord.ofProof (-3) (by decide)
    z := GridCoord.zero
    sumZero := by decide }

private def initSymmetricMatch
    (matchId : FieldId) (atkElem defElem : Element) (weapon : WeaponKind) : BattleState :=
  let atkId := UnitId.ofProof 1 (by decide)
  let defId := UnitId.ofProof 2 (by decide)
  let atkOwner := PlayerId.ofProof 1 (by decide)
  let defOwner := PlayerId.ofProof 2 (by decide)
  let atkUnit : BattleUnit := .scient (mkSymmetricScient atkId atkOwner atkElem weapon)
  let defUnit : BattleUnit := .scient (mkSymmetricScient defId defOwner defElem weapon)
  let atkPlaced : PlacedUnit :=
    { unit      := atkUnit
      side      := .attacker
      pos       := attackerStartHex
      facing    := .southeast
      hp        := atkUnit.stats.maxHp
      squadSlot := SquadSlot.zero }
  let defPlaced : PlacedUnit :=
    { unit      := defUnit
      side      := .defender
      pos       := defenderStartHex
      facing    := .northwest
      hp        := defUnit.stats.maxHp
      squadSlot := SquadSlot.zero }
  let neutralTiles : List BattleTile :=
    [ { pos := attackerStartHex, comp := Stone.zero }
    , { pos := defenderStartHex, comp := Stone.zero } ]
  BattleState.init matchId .earth neutralTiles [atkPlaced, defPlaced]

private def elemIndex : Element → Nat
  | .earth => 0
  | .fire  => 1
  | .wind  => 2
  | .ice   => 3

private def weaponIndex : WeaponKind → Nat
  | .sword => 0
  | .bow   => 1
  | .glove => 2
  | .wand  => 3

private def matchupFieldId (atkElem defElem : Element) (weapon : WeaponKind) : FieldId :=
  let n := 1 + 16 * elemIndex atkElem + 4 * elemIndex defElem + weaponIndex weapon
  FieldId.ofProof n (by
    cases atkElem <;> cases defElem <;> cases weapon <;>
      dsimp only [n, elemIndex, weaponIndex, maxFieldId] <;> omega)

private def runOneMatchup
    (maxSteps : ActionCount) (matchId : FieldId)
    (atkElem defElem : Element) (weapon : WeaponKind) : BalanceMatchupResult :=
  let initial := initSymmetricMatch matchId atkElem defElem weapon
  let final := runMatchSteps maxSteps.val initial
  { attackerElem := atkElem
    defenderElem := defElem
    weapon       := weapon
    outcome      := final.outcome
    pliesElapsed := final.seq }

private def symmetricMatchups (maxSteps : ActionCount) : List BalanceMatchupResult :=
  Element.all.flatMap fun atkElem =>
    Element.all.flatMap fun defElem =>
      allWeaponKinds.map fun weapon =>
        runOneMatchup maxSteps (matchupFieldId atkElem defElem weapon) atkElem defElem weapon

private def aggregateMatchups : List BalanceMatchupResult → BalanceSummary
  | [] =>
    { totalMatches := ActionCount.zero
      attackerWins := ActionCount.zero
      defenderWins := ActionCount.zero
      worldWins    := ActionCount.zero
      unresolved   := ActionCount.zero
      matchups     := [] }
  | r :: rs =>
    let rest := aggregateMatchups rs
    let total' := rest.totalMatches.nextCapped
    let (atk', def', world', unres') :=
      match r.outcome with
      | .attackerWins => (rest.attackerWins.nextCapped, rest.defenderWins, rest.worldWins, rest.unresolved)
      | .defenderWins => (rest.attackerWins, rest.defenderWins.nextCapped, rest.worldWins, rest.unresolved)
      | .worldWins    => (rest.attackerWins, rest.defenderWins, rest.worldWins.nextCapped, rest.unresolved)
      | .inProgress   => (rest.attackerWins, rest.defenderWins, rest.worldWins, rest.unresolved.nextCapped)
    { totalMatches := total'
      attackerWins := atk'
      defenderWins := def'
      worldWins    := world'
      unresolved   := unres'
      matchups     := r :: rest.matchups }

/-- Run the canonical equal-weight 1v1 symmetry balance suite across all EFWI elements × weapons. -/
def runSymmetryBalanceCheck (maxSteps : ActionCount) : BalanceSummary :=
  aggregateMatchups (symmetricMatchups maxSteps)

/-! ## 5. Co-located Kernel Proofs (`INV-BOT-01`, `INV-BOT-02`) -/

private theorem stepOrKeep_preserves_matchId
    (st : BattleState) (actor : UnitId) (action : PlyAction) :
    (stepOrKeep st actor action).matchId = st.matchId := by
  unfold stepOrKeep
  cases hs : BattleState.step st actor action with
  | ok st' => exact BattleState.step_preserves_matchId st st' actor action hs
  | error err => cases err <;> rfl

private theorem stepWithPassFallback_preserves_matchId
    (st : BattleState) (actor : UnitId) (action : PlyAction) :
    (stepWithPassFallback st actor action).matchId = st.matchId := by
  unfold stepWithPassFallback
  cases hs : BattleState.step st actor action with
  | ok st' => exact BattleState.step_preserves_matchId st st' actor action hs
  | error err =>
    cases err with
    | battleAlreadyEnded => rfl
    | noActiveUnit => rfl
    | notActiveUnit _ => rfl
    | duplicateActionInPly => exact stepOrKeep_preserves_matchId st actor .pass
    | destinationOutOfMoveRange => exact stepOrKeep_preserves_matchId st actor .pass
    | destinationOccupied => exact stepOrKeep_preserves_matchId st actor .pass
    | targetError _ => exact stepOrKeep_preserves_matchId st actor .pass
    | noTargetAtHex => exact stepOrKeep_preserves_matchId st actor .pass
    | mountTargetNotWildNescient => exact stepOrKeep_preserves_matchId st actor .pass
    | mountRequiresScient => exact stepOrKeep_preserves_matchId st actor .pass

/-- Enforces: INV-BOT-01 -/
theorem runMatchSteps_preserves_matchId (n : Nat) (st : BattleState) :
    (runMatchSteps n st).matchId = st.matchId := by
  induction n generalizing st with
  | zero => rfl
  | succ k ih =>
    unfold runMatchSteps
    cases st.outcome with
    | attackerWins => rfl
    | defenderWins => rfl
    | worldWins => rfl
    | inProgress =>
      cases st.activeUnit with
      | empty => rfl
      | active entry =>
        dsimp only
        rw [ih]
        exact stepWithPassFallback_preserves_matchId st entry.unitId (chooseBotAction st entry.unitId)

/-- Enforces: INV-BOT-01 -/
theorem runMatchSteps_ended_noop (n : Nat) (st : BattleState)
    (hEnded : st.outcome ≠ .inProgress) :
    runMatchSteps n st = st := by
  cases n with
  | zero => rfl
  | succ k =>
    unfold runMatchSteps
    cases ho : st.outcome with
    | inProgress   => exact absurd ho hEnded
    | attackerWins => rfl
    | defenderWins => rfl
    | worldWins    => rfl

private theorem nextCapped_val_of_lt (c : ActionCount) (h : c.val < maxEntityId) :
    c.nextCapped.val = c.val + 1 := by
  unfold ActionCount.nextCapped
  have hle : c.val + 1 ≤ maxEntityId := by omega
  rw [dite_eq_left hle]

private theorem aggregateMatchups_matchups_eq (rs : List BalanceMatchupResult) :
    (aggregateMatchups rs).matchups = rs := by
  induction rs with
  | nil => rfl
  | cons r rs ih =>
    unfold aggregateMatchups
    dsimp only
    rw [ih]

private theorem aggregateMatchups_counts (rs : List BalanceMatchupResult)
    (hlen : rs.length ≤ maxEntityId) :
    let s := aggregateMatchups rs
    s.attackerWins.val + s.defenderWins.val + s.worldWins.val + s.unresolved.val = s.totalMatches.val ∧
    s.totalMatches.val = rs.length := by
  induction rs with
  | nil =>
    exact ⟨rfl, rfl⟩
  | cons r rs ih =>
    simp only [List.length_cons] at hlen
    have hrest : rs.length ≤ maxEntityId := by omega
    obtain ⟨hsum, htot⟩ := ih hrest
    have htotLt : (aggregateMatchups rs).totalMatches.val < maxEntityId := by omega
    have hatkLt : (aggregateMatchups rs).attackerWins.val < maxEntityId := by omega
    have hdefLt : (aggregateMatchups rs).defenderWins.val < maxEntityId := by omega
    have hworldLt : (aggregateMatchups rs).worldWins.val < maxEntityId := by omega
    have hunresLt : (aggregateMatchups rs).unresolved.val < maxEntityId := by omega
    unfold aggregateMatchups
    cases r.outcome <;>
      dsimp only <;>
      simp only [nextCapped_val_of_lt _ htotLt, nextCapped_val_of_lt _ hatkLt,
        nextCapped_val_of_lt _ hdefLt, nextCapped_val_of_lt _ hworldLt,
        nextCapped_val_of_lt _ hunresLt, List.length_cons] <;>
      omega

private theorem symmetricMatchups_length (maxSteps : ActionCount) :
    (symmetricMatchups maxSteps).length = 64 := by
  simp only [symmetricMatchups, Element.all, allWeaponKinds,
    List.flatMap_cons, List.flatMap_nil, List.map_cons, List.map_nil,
    List.nil_append, List.append_nil, List.cons_append, List.length_cons, List.length_nil]

/-- Enforces: INV-BOT-02 -/
theorem runSymmetryBalanceCheck_total_eq (maxSteps : ActionCount) :
    let s := runSymmetryBalanceCheck maxSteps
    s.attackerWins.val + s.defenderWins.val + s.worldWins.val + s.unresolved.val = s.totalMatches.val ∧
    s.totalMatches.val = s.matchups.length := by
  unfold runSymmetryBalanceCheck
  have hlen : (symmetricMatchups maxSteps).length ≤ maxEntityId := by
    rw [symmetricMatchups_length]
    decide
  obtain ⟨hsum, htot⟩ := aggregateMatchups_counts (symmetricMatchups maxSteps) hlen
  refine ⟨hsum, ?_⟩
  rw [aggregateMatchups_matchups_eq]
  exact htot

end Equanimity.Battle.Bot
