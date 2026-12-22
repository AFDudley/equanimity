import Equanimity.Types.Values
import Equanimity.Algebra
import Equanimity.Hex
import Equanimity.Units
import Equanimity.Battle.Targeting
import Equanimity.Battle.Queue
import Equanimity.Battle.Step
import Equanimity.Wire.Schema

/-!
  Deterministic zero-RNG Binary Tactics 2-step ply lookahead bot policy and
  headless symmetric balance evaluator (`Equanimity.Battle.Bot`).
  - `chooseBotAction`: single-kernel deterministic 2-step ply lookahead over
    `BattleState.step` (zero duplicated damage, targeting, or range formulas)
  - `runMatchSteps`: bounded match runner structurally recursive on `stepsLeft : Nat`
    directly stepping validated bot actions (zero silent pass fallback)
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

/-! ## 2. Pure Single-Kernel 2-Step Lookahead Bot Policy -/

private def hexToDto (h : HexCube) : HexDto :=
  { x := h.x, y := h.y, z := h.z }

private def botWeaponKind : BattleUnit → WeaponKind
  | .scient s       => s.weapon.kind
  | .wildNescient _ => .sword
  | .mounted _ _    => .sword

private def isWildUnit : BattleUnit → Bool
  | .scient _       => false
  | .wildNescient _ => true
  | .mounted _ _    => false

private def isScientUnit : BattleUnit → Bool
  | .scient _       => true
  | .wildNescient _ => false
  | .mounted _ _    => false

private def findBotUnit : List PlacedUnit → UnitId → Option PlacedUnit
  | [], _id => none
  | u :: us, id =>
    if u.unit.id = id then some u else findBotUnit us id

private def findTileComp : List BattleTile → HexCube → Stone
  | [], _pos => Stone.zero
  | t :: ts, pos =>
    if t.pos = pos then t.comp else findTileComp ts pos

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

private def isCombatEnemy (actorSide : BattleSide) (actorIsWild : Bool) (cand : PlacedUnit) : Bool :=
  isEnemyOf actorSide cand.side && (actorIsWild || !isWildUnit cand.unit)

private def lexOrdThen (first second : Ordering) : Ordering :=
  match first with
  | .lt => .lt
  | .gt => .gt
  | .eq => second

private def hexCmp (a b : HexCube) : Ordering :=
  lexOrdThen (compare a.x.val b.x.val)
    (lexOrdThen (compare a.y.val b.y.val)
      (compare a.z.val b.z.val))

private def betterEnemy (origin : HexCube) (best cand : PlacedUnit) : PlacedUnit :=
  let db := (origin.distance best.pos).val
  let dc := (origin.distance cand.pos).val
  if dc < db then cand
  else if dc = db then
    if cand.unit.id.val < best.unit.id.val then cand else best
  else best

private def findNearestEnemyFold (origin : HexCube) (actorSide : BattleSide) (actorIsWild : Bool) :
    Option PlacedUnit → List PlacedUnit → Option PlacedUnit
  | best, [] => best
  | best, cand :: rest =>
    let nextBest :=
      if isCombatEnemy actorSide actorIsWild cand then
        match best with
        | none => some cand
        | some b => some (betterEnemy origin b cand)
      else
        best
    findNearestEnemyFold origin actorSide actorIsWild nextBest rest

private def nearestEnemy (units : List PlacedUnit) (actorSide : BattleSide) (actorIsWild : Bool)
    (origin : HexCube) : Option PlacedUnit :=
  findNearestEnemyFold origin actorSide actorIsWild none units

private def nearestWildDistFold (origin : HexCube) : Option Nat → List PlacedUnit → Option Nat
  | best, [] => best
  | best, cand :: rest =>
    let nextBest :=
      if isWildUnit cand.unit then
        let d := (origin.distance cand.pos).val
        match best with
        | none => some d
        | some b => some (min b d)
      else
        best
    nearestWildDistFold origin nextBest rest

private def isInjuredSameElemAlly (actor cand : PlacedUnit) : Bool :=
  cand.unit.id != actor.unit.id
    && cand.side == actor.side
    && actor.unit.damageMode == .magic
    && actor.unit.primary == cand.unit.primary
    && cand.hp.val < cand.unit.stats.maxHp.val

private def insertByHpAsc (u : PlacedUnit) : List PlacedUnit → List PlacedUnit
  | [] => [u]
  | x :: xs =>
    if u.hp.val < x.hp.val || (u.hp.val == x.hp.val && u.unit.id.val < x.unit.id.val) then
      u :: x :: xs
    else
      x :: insertByHpAsc u xs

private def sortByHpAsc : List PlacedUnit → List PlacedUnit
  | [] => []
  | u :: us => insertByHpAsc u (sortByHpAsc us)

/-- Generate all non-empty subsets of a small list (up to 4 bow targets in one sextant). -/
private def nonEmptySubsets : List HexDto → List (List HexDto)
  | [] => []
  | h :: hs =>
    let tailSubs := nonEmptySubsets hs
    [h] :: (tailSubs.map (fun s => h :: s)) ++ tailSubs

private def bowAttackCandidates (st : BattleState) (actor : PlacedUnit) : List PlyAction :=
  let enemies := st.units.filter fun cand =>
    isEnemyOf actor.side cand.side && inWeaponRange actor.pos cand.pos .bow
  Direction.all.flatMap fun dir =>
    let inSextant := enemies.filter fun cand =>
      match actor.pos.directionTo cand.pos with
      | .ok d => d == dir
      | .error _ => false
    let top4 := (sortByHpAsc inSextant).take 4
    let hexes := top4.map fun cand => hexToDto cand.pos
    (nonEmptySubsets hexes).map fun sub => .targetBow dir sub

private def dedupWandKey (origin : HexCube) (target : HexCube) : Option (Direction × Nat) :=
  match origin.directionTo target with
  | .ok dir => some (dir, (origin.distance target).val)
  | .error _ => none

private def wandCandidatesFold (origin : HexCube) :
    List (Direction × Nat) → List PlacedUnit → List PlyAction
  | _seen, [] => []
  | seen, cand :: rest =>
    match dedupWandKey origin cand.pos with
    | none => wandCandidatesFold origin seen rest
    | some k =>
      if seen.any (fun s => s == k) then
        wandCandidatesFold origin seen rest
      else
        .targetSingle (hexToDto cand.pos) :: wandCandidatesFold origin (k :: seen) rest

private def wandAttackCandidates (st : BattleState) (actor : PlacedUnit) : List PlyAction :=
  let targets := st.units.filter fun cand =>
    inWeaponRange actor.pos cand.pos .wand
      && (isEnemyOf actor.side cand.side || isInjuredSameElemAlly actor cand)
  wandCandidatesFold actor.pos [] targets

private def meleeAttackCandidates (st : BattleState) (actor : PlacedUnit) : List PlyAction :=
  let targets := st.units.filter fun cand =>
    (actor.pos.distance cand.pos).val == 1
      && (isEnemyOf actor.side cand.side || isInjuredSameElemAlly actor cand)
  targets.map fun cand => .targetSingle (hexToDto cand.pos)

private def attackCandidates (st : BattleState) (actor : PlacedUnit) : List PlyAction :=
  match botWeaponKind actor.unit with
  | .sword => meleeAttackCandidates st actor
  | .glove => meleeAttackCandidates st actor
  | .bow   => bowAttackCandidates st actor
  | .wand  => wandAttackCandidates st actor

private def mountCandidates (st : BattleState) (actor : PlacedUnit) : List PlyAction :=
  if isScientUnit actor.unit then
    let wilds := st.units.filter fun cand =>
      isWildUnit cand.unit && (actor.pos.distance cand.pos).val ≤ 4
    wilds.map fun cand => .mount (hexToDto cand.pos)
  else
    []

private def weaponBandScore (w : WeaponKind) (d : Nat) : Int :=
  match w with
  | .sword | .glove =>
    if d == 1 then 60
    else if d == 0 then 0
    else -Int.ofNat ((d - 1) * 40)
  | .bow | .wand =>
    if 5 ≤ d && d ≤ 8 then
      let delta := if d ≥ 6 then d - 6 else 6 - d
      120 - Int.ofNat (delta * 15)
    else if d < 5 then
      -Int.ofNat ((5 - d) * 90)
    else
      -Int.ofNat ((d - 8) * 60)

private def preScoreMoveDest (st : BattleState) (actor : PlacedUnit) (dest : HexCube) : Int :=
  let actorIsWild := isWildUnit actor.unit
  let w := botWeaponKind actor.unit
  let bandTerm : Int :=
    match nearestEnemy st.units actor.side actorIsWild dest with
    | none => 0
    | some enemy => weaponBandScore w (dest.distance enemy.pos).val
  let inRangeBonus : Int :=
    if st.units.any (fun cand => isCombatEnemy actor.side actorIsWild cand && inWeaponRange dest cand.pos w) then
      250
    else
      0
  let mountBonus : Int :=
    if isScientUnit actor.unit then
      match nearestWildDistFold dest none st.units with
      | none => 0
      | some dw => if dw ≤ 4 then 120 else -Int.ofNat (dw * 8)
    else
      0
  let tileDef : Int := Int.ofNat ((findTileComp st.tiles dest).weight.val / 8)
  bandTerm + inRangeBonus + mountBonus + tileDef

private def insertTopMove (item : HexCube × Int) : List (HexCube × Int) → List (HexCube × Int)
  | [] => [item]
  | x :: xs =>
    if item.2 > x.2 || (item.2 == x.2 && hexCmp item.1 x.1 == .lt) then
      item :: x :: xs
    else
      x :: insertTopMove item xs

private def topMoveDests (maxCount : Nat) (scored : List (HexCube × Int)) : List HexCube :=
  let sorted := scored.foldl (fun acc it => (insertTopMove it acc).take maxCount) []
  sorted.map Prod.fst

private def moveCandidates (st : BattleState) (actor : PlacedUnit) (maxCount : Nat) :
    List PlyAction :=
  let minD := HexDist.ofProof 1 (by decide)
  let maxD := HexDist.ofProof 4 (by decide)
  let legalDests := (actor.pos.donutBand minD maxD).filter fun h => !isHexOccupied st.units h
  let scored := legalDests.map fun h => (h, preScoreMoveDest st actor h)
  (topMoveDests maxCount scored).map fun h => .move (hexToDto h)

private def evalUnitTerm (st : BattleState) (actorSide : BattleSide) (actorIsWild : Bool)
    (u : PlacedUnit) : Int :=
  if !actorIsWild && isWildUnit u.unit then
    0
  else if u.side == actorSide then
    let hpTerm : Int := Int.ofNat u.hp.val
    let survivalBonus : Int := 1800
    let tileDef : Int := Int.ofNat ((findTileComp st.tiles u.pos).weight.val / 8)
    let bandTerm : Int :=
      match nearestEnemy st.units actorSide actorIsWild u.pos with
      | none => 0
      | some enemy => weaponBandScore (botWeaponKind u.unit) (u.pos.distance enemy.pos).val
    let wildTerm : Int :=
      if isScientUnit u.unit then
        match nearestWildDistFold u.pos none st.units with
        | none => 0
        | some dw => -Int.ofNat (dw * 8)
      else
        0
    hpTerm + survivalBonus + tileDef + bandTerm + wildTerm
  else
    -(Int.ofNat u.hp.val) - 1500

private def evalDotTerm (units : List PlacedUnit) (actorSide : BattleSide) (actorIsWild : Bool)
    (d : DotTicket) : Int :=
  match findBotUnit units d.targetId with
  | none => 0
  | some t =>
    if !actorIsWild && isWildUnit t.unit then
      0
    else
      match d.impact with
      | .damage amt =>
        let rawTotal := d.remaining.val * amt.val
        let eff := min rawTotal t.hp.val
        let koBonus : Int := if rawTotal ≥ t.hp.val then 750 else 0
        let koRisk : Int := if rawTotal ≥ t.hp.val then 900 else 0
        if t.side == actorSide then -(Int.ofNat eff) - koRisk
        else Int.ofNat eff + koBonus
      | .heal amt =>
        let rawTotal := d.remaining.val * amt.val
        let missing := t.unit.stats.maxHp.val - t.hp.val
        let eff := min rawTotal missing
        if t.side == actorSide then Int.ofNat eff
        else -(Int.ofNat eff)

/-- Pure weapon-agnostic state utility over `BattleState`. -/
private def evalState (st : BattleState) (actorSide : BattleSide) (actorIsWild : Bool) : Int :=
  match st.outcome with
  | .attackerWins => if actorSide == .attacker then 1000000 else -1000000
  | .defenderWins => if actorSide == .defender then 1000000 else -1000000
  | .worldWins    => if actorIsWild then 1000000 else -1000000
  | .inProgress =>
    let unitScore := st.units.foldl (fun acc u => acc + evalUnitTerm st actorSide actorIsWild u) 0
    let dotScore := st.dots.foldl (fun acc d => acc + evalDotTerm st.units actorSide actorIsWild d) 0
    let stallPenalty : Int :=
      match actorSide with
      | .attacker => -(Int.ofNat (st.passStreak.val * 35)) - Int.ofNat (st.stallTurns.val * 120)
      | .defender => 0
    unitScore + dotScore + stallPenalty

private def pickBestStep (st : BattleState) (actor : UnitId) (scoreNext : BattleState → Int) :
    List PlyAction → Option (PlyAction × Int) → Option (PlyAction × Int)
  | [], best => best
  | act :: rest, best =>
    let nextBest :=
      match BattleState.step st actor act with
      | .error _ => best
      | .ok st1 =>
        let sc := scoreNext st1
        match best with
        | none => some (act, sc)
        | some (bAct, bSc) => if sc > bSc then some (act, sc) else some (bAct, bSc)
    pickBestStep st actor scoreNext rest nextBest

private def bestSecondActionScore (st1 : BattleState) (actorSide : BattleSide)
    (actorIsWild : Bool) : Int :=
  match st1.outcome with
  | .attackerWins | .defenderWins | .worldWins =>
    evalState st1 actorSide actorIsWild
  | .inProgress =>
    match st1.phase with
    | .firstAction => evalState st1 actorSide actorIsWild
    | .secondAction uid fk =>
      match findBotUnit st1.units uid with
      | none => evalState st1 actorSide actorIsWild
      | some u1 =>
        let cands2 : List PlyAction :=
          match fk with
          | .moved | .mounted =>
            attackCandidates st1 u1 ++ [.pass]
          | .targeted =>
            mountCandidates st1 u1 ++ moveCandidates st1 u1 8 ++ [.pass]
          | .passed =>
            attackCandidates st1 u1 ++ mountCandidates st1 u1 ++ moveCandidates st1 u1 8 ++ [.pass]
        match pickBestStep st1 uid (fun st2 => evalState st2 actorSide actorIsWild) cands2 none with
        | some (_, sc) => sc
        | none         => evalState st1 actorSide actorIsWild

/-- Choose the deterministic zero-RNG bot action for `actor` in `st` via 2-step ply lookahead
    evaluated directly through `BattleState.step`. -/
def chooseBotAction (st : BattleState) (actor : UnitId) : PlyAction :=
  match findBotUnit st.units actor with
  | none => .pass
  | some u =>
    let actorIsWild := isWildUnit u.unit
    let (cands, scoreFn) : List PlyAction × (BattleState → Int) :=
      match st.phase with
      | .firstAction =>
        ( attackCandidates st u ++ mountCandidates st u ++ moveCandidates st u 12 ++ [.pass]
        , fun st1 => bestSecondActionScore st1 u.side actorIsWild )
      | .secondAction _ .moved =>
        ( attackCandidates st u ++ [.pass]
        , fun st1 => evalState st1 u.side actorIsWild )
      | .secondAction _ .mounted =>
        ( attackCandidates st u ++ [.pass]
        , fun st1 => evalState st1 u.side actorIsWild )
      | .secondAction _ .targeted =>
        ( mountCandidates st u ++ moveCandidates st u 16 ++ [.pass]
        , fun st1 => evalState st1 u.side actorIsWild )
      | .secondAction _ .passed =>
        ( attackCandidates st u ++ mountCandidates st u ++ moveCandidates st u 12 ++ [.pass]
        , fun st1 => evalState st1 u.side actorIsWild )
    match pickBestStep st actor scoreFn cands none with
    | some (act, _) => act
    | none          => .pass

/-! ## 3. Pure Bounded Match Runner -/

/-- Pure bounded match runner structurally recursive on `stepsLeft`.
    Directly steps `chooseBotAction` through `BattleState.step` with zero silent pass fallback. -/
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
        match BattleState.step st entry.unitId act with
        | .ok st'   => runMatchSteps k st'
        | .error _  => st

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

private theorem pickBestStep_valid
    (st : BattleState) (actor : UnitId) (scoreNext : BattleState → Int)
    (cands : List PlyAction) (best : Option (PlyAction × Int))
    (hBest : ∀ a sc, best = some (a, sc) → ∃ st', BattleState.step st actor a = .ok st') :
    ∀ a sc, pickBestStep st actor scoreNext cands best = some (a, sc) →
      ∃ st', BattleState.step st actor a = .ok st' := by
  induction cands generalizing best with
  | nil =>
    intro a sc hEq
    exact hBest a sc hEq
  | cons act rest ih =>
    intro a sc hEq
    unfold pickBestStep at hEq
    apply ih _ _ a sc hEq
    intro a' sc' hNext
    cases hs : BattleState.step st actor act with
    | error _ =>
      simp only [hs] at hNext
      exact hBest a' sc' hNext
    | ok st1 =>
      simp only [hs] at hNext
      cases best with
      | none =>
        injection hNext with hPair
        injection hPair with hAct _
        subst hAct
        exact ⟨st1, hs⟩
      | some p =>
        rcases p with ⟨bAct, bSc⟩
        dsimp only at hNext
        split at hNext
        · injection hNext with hPair
          injection hPair with hAct _
          subst hAct
          exact ⟨st1, hs⟩
        · injection hNext with hPair
          injection hPair with hAct hSc
          subst hAct; subst hSc
          exact hBest bAct bSc rfl

/-- Enforces: INV-BOT-01 (Every action returned by `chooseBotAction` is guaranteed legal under `BattleState.step` whenever `.pass` is legal.) -/
theorem chooseBotAction_step_ok (st : BattleState) (actor : UnitId)
    (hPass : ∃ stP, BattleState.step st actor .pass = .ok stP) :
    ∃ st', BattleState.step st actor (chooseBotAction st actor) = .ok st' := by
  unfold chooseBotAction
  cases findBotUnit st.units actor with
  | none => exact hPass
  | some u =>
    dsimp only
    generalize hPick : pickBestStep st actor _ _ none = res
    cases res with
    | none => exact hPass
    | some p =>
      rcases p with ⟨act, sc⟩
      exact pickBestStep_valid st actor _ _ none (fun _ _ h => by cases h) act sc hPick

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
        cases hs : BattleState.step st entry.unitId (chooseBotAction st entry.unitId) with
        | error _ => rfl
        | ok st' =>
          rw [ih st']
          exact BattleState.step_preserves_matchId st st' entry.unitId _ hs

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
