import Equanimity.Types.Values
import Equanimity.Types.NonEmpty
import Equanimity.Algebra
import Equanimity.Hex
import Equanimity.Units
import Equanimity.Battle.Targeting
import Equanimity.Battle.Queue
import Equanimity.Wire.Schema

/-!
  Authoritative, deterministic Binary Tactics combat state machine
  (`Equanimity.Battle.Step`).
  Implements BTEQ 2.5 pp. 2, 9–12:
  - Two distinct actions per ply (`move`/`mount`, `target`, `pass` with `pass/pass` allowed)
  - Closed weapon targeting via `Equanimity.Battle.Targeting`
  - Conserved stone loot extraction on defeat via `Equanimity.Algebra.Stone.extractAward`
  - DoT ticket ticking at the end of every ply
  - Deterministic action-queue updates via `Equanimity.Battle.Queue`
  - Exact victory conditions, fixing the 2013 `old_defsquad_hp >= defsquad_hp` stall inversion bug
    so `defenderTotalHp ≥ prevDefenderHp` increments `stallTurns`
  - Total snapshot projection to `Equanimity.Wire.BattleSnapshotView` pinned to `btSchemaHash`
-/

namespace Equanimity.Battle.Step

open Equanimity.Types
open Equanimity.Types.Values
open Equanimity.Algebra
open Equanimity.Hex
open Equanimity.Units
open Equanimity.Battle.Targeting
open Equanimity.Battle.Queue
open Equanimity.Wire

/-! ## 1. Closed Combat State Types -/

/-- Concept: Every FirstActionKind is a closed tag recording which action category occupied the first slot of a ply. -/
inductive FirstActionKind where
  | moved
  | targeted
  | passed
  | mounted
  deriving Repr, BEq, DecidableEq

/-- Concept: Every PlyPhase is a closed within-ply turn phase distinguishing the first action from the second action of a specific unit. -/
inductive PlyPhase where
  | firstAction
  | secondAction (unitId : UnitId) (firstKind : FirstActionKind)
  deriving Repr, BEq, DecidableEq

/-- Concept: Every DotTicket is a closed pending damage-over-time or heal-over-time effect targeting a specific unit. -/
structure DotTicket where
  targetId  : UnitId
  impact    : CombatImpact
  remaining : DotRemaining
  deriving Repr, BEq, DecidableEq

/-- Concept: Every PlacedUnit is a live combatant occupying a bounded field hex with side, facing, current HP, and squad slot. -/
structure PlacedUnit where
  unit      : BattleUnit
  side      : BattleSide
  pos       : HexCube
  facing    : Direction
  hp        : StatVal
  squadSlot : SquadSlot
  deriving Repr, BEq, DecidableEq

/-- Concept: Every BattleTile is a field hex paired with its elemental stone composition. -/
structure BattleTile where
  pos  : HexCube
  comp : Stone
  deriving Repr, BEq, DecidableEq

/-- Concept: Every BattleState is the complete deterministic state of a single Binary Tactics match. -/
structure BattleState where
  matchId        : FieldId
  seq            : ActionCount
  fieldPrimary   : Element
  tiles          : List BattleTile
  units          : List PlacedUnit
  queue          : List QueueEntry
  plyIndex       : ActionCount
  phase          : PlyPhase
  passStreak     : PassStreak
  stallTurns     : StallTurns
  prevDefenderHp : StatVal
  dots           : List DotTicket
  outcome        : BattleOutcomeDto
  lootStones     : Stone
  deriving Repr, BEq, DecidableEq

/-- Concept: Every BattleError is a closed refusal reason returned when a battle step violates combat rules. -/
inductive BattleError where
  | battleAlreadyEnded
  | noActiveUnit
  | notActiveUnit (expected : UnitId)
  | duplicateActionInPly
  | destinationOutOfMoveRange
  | destinationOccupied
  | targetError (err : TargetError)
  | noTargetAtHex
  | mountTargetNotWildNescient
  | mountRequiresScient
  deriving Repr, BEq, DecidableEq

/-! ## 2. Closed Helpers and Wire Conversions -/

private def FirstActionKind.label : FirstActionKind → NonEmptyText
  | .moved    => NonEmptyText.ofLiteral "moved"
  | .targeted => NonEmptyText.ofLiteral "targeted"
  | .passed   => NonEmptyText.ofLiteral "passed"
  | .mounted  => NonEmptyText.ofLiteral "mounted"

private def PlyPhase.toDto : PlyPhase → PlyPhaseDto
  | .firstAction => .firstAction
  | .secondAction uid fk => .secondAction uid fk.label

private def stoneToDto (s : Stone) : StoneDto :=
  { earth := s.earth, fire := s.fire, wind := s.wind, ice := s.ice }

private def hexToDto (h : HexCube) : HexDto :=
  { x := h.x, y := h.y, z := h.z }

private def hexDtoToCube (h : HexDto) : Except BattleError HexCube :=
  if hz : h.x.val + h.y.val + h.z.val = 0 then
    .ok { x := h.x, y := h.y, z := h.z, sumZero := hz }
  else
    .error (.targetError .outOfRange)

private def hexDtosToCubes : List HexDto → Except BattleError (List HexCube)
  | [] => .ok []
  | d :: ds =>
    match hexDtoToCube d, hexDtosToCubes ds with
    | .ok c, .ok cs => .ok (c :: cs)
    | .error e, .ok _ => .error e
    | .error e, .error _ => .error e
    | .ok _, .error e => .error e

private def battleUnitKind : BattleUnit → BattleUnitKind
  | .scient _       => .scient
  | .wildNescient _ => .wildNescient
  | .mounted _ _    => .mounted

private def isWildNescient : BattleUnit → Bool
  | .scient _       => false
  | .wildNescient _ => true
  | .mounted _ _    => false

private def unitWeaponKind : BattleUnit → WeaponKind
  | .scient s       => s.weapon.kind
  | .wildNescient _ => .sword
  | .mounted _ _    => .sword

private def PlacedUnit.toView (pu : PlacedUnit) : BattleUnitView :=
  { id        := pu.unit.id
    owner     := pu.unit.owner
    side      := pu.side
    kind      := battleUnitKind pu.unit
    weapon    := unitWeaponKind pu.unit
    primary   := pu.unit.primary
    comp      := stoneToDto pu.unit.comp
    hp        := pu.hp
    maxHp     := pu.unit.stats.maxHp
    weight    := pu.unit.weight
    pos       := hexToDto pu.pos
    facing    := pu.facing
    squadSlot := pu.squadSlot }

private def BattleTile.toView (t : BattleTile) : TileView :=
  { pos  := hexToDto t.pos
    comp := stoneToDto t.comp }

private def DotTicket.toView (d : DotTicket) : DotTicketView :=
  let (kind, amt) :=
    match d.impact with
    | .damage a => (ImpactKind.damage, a)
    | .heal a   => (ImpactKind.heal, a)
  { targetId  := d.targetId
    kind      := kind
    amount    := amt
    remaining := d.remaining }

private def findUnitById : List PlacedUnit → UnitId → Option PlacedUnit
  | [], _id => none
  | u :: us, id =>
    if u.unit.id = id then some u else findUnitById us id

private def findUnitAtHex : List PlacedUnit → HexCube → Option PlacedUnit
  | [], _pos => none
  | u :: us, pos =>
    if u.pos = pos then some u else findUnitAtHex us pos

private def findTileComp : List BattleTile → HexCube → Stone
  | [], _pos => Stone.zero
  | t :: ts, pos =>
    if t.pos = pos then t.comp else findTileComp ts pos

private def findQueueEntry : List QueueEntry → UnitId → ActiveLookup
  | [], _id => .empty
  | e :: es, id =>
    if e.unitId = id then .active e else findQueueEntry es id

private def sumSideHp (units : List PlacedUnit) (side : BattleSide) : StatVal :=
  units.foldl
    (fun acc u => if u.side = side then StatVal.addClamped acc u.hp else acc)
    StatVal.zero

private def replaceUnitById (units : List PlacedUnit) (id : UnitId) (next : PlacedUnit) :
    List PlacedUnit :=
  units.map fun u => if u.unit.id = id then next else u

private def removePlacedUnit (units : List PlacedUnit) (id : UnitId) : List PlacedUnit :=
  units.filter fun u => decide (u.unit.id ≠ id)

private def removeDotsForUnit (dots : List DotTicket) (id : UnitId) : List DotTicket :=
  dots.filter fun d => decide (d.targetId ≠ id)

private def facingToward (src dst : HexCube) (fallback : Direction) : Direction :=
  match src.directionTo dst with
  | .ok dir => dir
  | .error .sameHex => fallback
  | .error .outOfBounds => fallback

private def scaleImpact (raw : CombatImpact) (res : TargetResolution) : CombatImpact :=
  match raw with
  | .damage amt => .damage (scaleImpactAmount amt res)
  | .heal amt   => .heal (scaleImpactAmount amt res)

private def isDuplicateAction (fk : FirstActionKind) (action : PlyAction) : Bool :=
  match fk, action with
  | .moved, .move _            => true
  | .moved, .mount _           => true
  | .mounted, .move _          => true
  | .mounted, .mount _         => true
  | .targeted, .targetSingle _ => true
  | .targeted, .targetBow _ _  => true
  | .moved, .targetSingle _    => false
  | .moved, .targetBow _ _     => false
  | .moved, .pass              => false
  | .moved, .retreat           => false
  | .moved, .surrender         => false
  | .mounted, .targetSingle _  => false
  | .mounted, .targetBow _ _   => false
  | .mounted, .pass            => false
  | .mounted, .retreat         => false
  | .mounted, .surrender       => false
  | .targeted, .move _         => false
  | .targeted, .mount _        => false
  | .targeted, .pass           => false
  | .targeted, .retreat        => false
  | .targeted, .surrender      => false
  | .passed, .move _           => false
  | .passed, .targetSingle _   => false
  | .passed, .targetBow _ _    => false
  | .passed, .mount _          => false
  | .passed, .pass             => false
  | .passed, .retreat          => false
  | .passed, .surrender        => false

/-! ## 3. Core Battle Initialization and Queries -/

/-- Initialize a Binary Tactics battle with sorted action queue and initial defender HP baseline. -/
def BattleState.init
    (matchId : FieldId) (fieldPrimary : Element)
    (tiles : List BattleTile) (units : List PlacedUnit) : BattleState :=
  let entries := units.map fun pu =>
    QueueEntry.ofUnit pu.unit pu.side fieldPrimary pu.squadSlot
  { matchId        := matchId
    seq            := ActionCount.zero
    fieldPrimary   := fieldPrimary
    tiles          := tiles
    units          := units
    queue          := sortQueue entries
    plyIndex       := ActionCount.zero
    phase          := .firstAction
    passStreak     := PassStreak.zero
    stallTurns     := StallTurns.zero
    prevDefenderHp := sumSideHp units .defender
    dots           := []
    outcome        := .inProgress
    lootStones     := Stone.zero }

/-- Sum current HP of all surviving defender units, clamped to `maxStatVal`. -/
def BattleState.defenderTotalHp (st : BattleState) : StatVal :=
  sumSideHp st.units .defender

/-- Sum current HP of all surviving attacker units, clamped to `maxStatVal`. -/
def BattleState.attackerTotalHp (st : BattleState) : StatVal :=
  sumSideHp st.units .attacker

/-- Look up the unit currently authorized to act (pinned to `unitId` during `.secondAction`). -/
def BattleState.activeUnit (st : BattleState) : ActiveLookup :=
  match st.phase with
  | .firstAction => activeUnitAtPly st.queue st.plyIndex
  | .secondAction uid _fk => findQueueEntry st.queue uid

/-! ## 4. Impact Application, DoT Ticking, and Victory Evaluation -/

/-- Concept: Every ImpactResult is a record carrying updated units, action queue, loot stones, and pending DoT tickets. -/
private structure ImpactResult where
  units : List PlacedUnit
  queue : List QueueEntry
  loot  : Stone
  dots  : List DotTicket

private def applyImpact
    (st : ImpactResult) (targetId : UnitId) (impact : CombatImpact) : ImpactResult :=
  match findUnitById st.units targetId with
  | none => st
  | some target =>
    match impact with
    | .damage amt =>
      let newHp := target.hp.subClamp amt
      if newHp.val = 0 then
        let award := (Stone.extractAward target.unit.comp).2
        let updatedLoot := (Stone.imbue st.loot award).1
        { units := removePlacedUnit st.units targetId
          queue := removeUnit st.queue targetId
          loot  := updatedLoot
          dots  := removeDotsForUnit st.dots targetId }
      else
        { st with units := replaceUnitById st.units targetId { target with hp := newHp } }
    | .heal amt =>
      let healed := StatVal.minVal (StatVal.addClamped target.hp amt) target.unit.stats.maxHp
      { st with units := replaceUnitById st.units targetId { target with hp := healed } }

/-- Concept: Every ComputedTargetImpact pairs one affected unit with its authoritative scaled combat impact, delivery schedule, and tile weight. -/
private structure ComputedTargetImpact where
  target     : PlacedUnit
  scaled     : CombatImpact
  delivery   : DeliveryKind
  tileWeight : WeightVal

private def computeTargetImpacts
    (attacker : PlacedUnit) (units : List PlacedUnit) (tiles : List BattleTile)
    (res : TargetResolution) : List HexCube → List ComputedTargetImpact
  | [] => []
  | h :: hs =>
    match findUnitAtHex units h with
    | none => computeTargetImpacts attacker units tiles res hs
    | some target =>
      let tileComp := findTileComp tiles h
      let scaled := scaleImpact (calcRawImpact attacker.unit target.unit tileComp) res
      { target := target, scaled := scaled, delivery := res.delivery, tileWeight := tileComp.weight }
        :: computeTargetImpacts attacker units tiles res hs

private def applyComputedImpact (acc : ImpactResult) (ci : ComputedTargetImpact) : ImpactResult :=
  match ci.delivery with
  | .instant => applyImpact acc ci.target.unit.id ci.scaled
  | .overTime turns =>
    { acc with dots := { targetId := ci.target.unit.id, impact := ci.scaled, remaining := turns } :: acc.dots }

private def applyTargetHexes
    (attacker : PlacedUnit) (tiles : List BattleTile)
    (res : TargetResolution) (acc : ImpactResult) (hexes : List HexCube) : ImpactResult :=
  (computeTargetImpacts attacker acc.units tiles res hexes).foldl applyComputedImpact acc

private def applyImpactRepeated (hp maxHp : StatVal) (impact : CombatImpact) : Nat → StatVal
  | 0 => hp
  | n + 1 =>
    let stepHp :=
      match impact with
      | .damage amt => hp.subClamp amt
      | .heal amt   => StatVal.minVal (StatVal.addClamped hp amt) maxHp
    applyImpactRepeated stepHp maxHp impact n

private def computedImpactToPreview (ci : ComputedTargetImpact) : UnitImpactPreview :=
  let turns : DotRemaining :=
    match ci.delivery with
    | .instant => DotRemaining.ofProof 1 (by decide)
    | .overTime t => t
  let (kind, amt) :=
    match ci.scaled with
    | .damage a => (ImpactKind.damage, a)
    | .heal a   => (ImpactKind.heal, a)
  let nextHp := applyImpactRepeated ci.target.hp ci.target.unit.stats.maxHp ci.scaled turns.val
  { unitId     := ci.target.unit.id
    pos        := hexToDto ci.target.pos
    kind       := kind
    amount     := amt
    turns      := turns
    prevHp     := ci.target.hp
    nextHp     := nextHp
    tileWeight := ci.tileWeight }

private def hasAnyOccupiedHex (units : List PlacedUnit) : List HexCube → Bool
  | [] => false
  | h :: hs =>
    match findUnitAtHex units h with
    | some _ => true
    | none   => hasAnyOccupiedHex units hs

private def tickDotsList : List DotTicket → ImpactResult → ImpactResult
  | [], acc => acc
  | d :: ds, acc =>
    let after := applyImpact acc d.targetId d.impact
    let tailRes := tickDotsList ds after
    match d.remaining.dec? with
    | none => tailRes
    | some nextRem =>
      match findUnitById tailRes.units d.targetId with
      | none => tailRes
      | some _ => { tailRes with dots := { d with remaining := nextRem } :: tailRes.dots }

private def tickDots (res : ImpactResult) : ImpactResult :=
  let initial : ImpactResult := { res with dots := [] }
  tickDotsList res.dots initial

private def attackerHasOnlyWild (units : List PlacedUnit) : Bool :=
  let attackers := units.filter fun u => decide (u.side = .attacker)
  !attackers.isEmpty && attackers.all fun u => isWildNescient u.unit

private def checkPassOrStall (passStreak : PassStreak) (stallTurns : StallTurns) :
    BattleOutcomeDto :=
  if passStreak.val = maxPassStreak then
    .defenderWins
  else if stallTurns.val = maxStallTurns then
    .defenderWins
  else
    .inProgress

private def evaluateOutcome
    (units : List PlacedUnit) (passStreak : PassStreak) (stallTurns : StallTurns) :
    BattleOutcomeDto :=
  let defHp := sumSideHp units .defender
  let atkHp := sumSideHp units .attacker
  if defHp.val = 0 then
    if attackerHasOnlyWild units then .worldWins else .attackerWins
  else if atkHp.val = 0 then
    .defenderWins
  else
    checkPassOrStall passStreak stallTurns

private def opponentVictory : BattleSide → BattleOutcomeDto
  | .attacker => .defenderWins
  | .defender => .attackerWins

private def finalizeStep
    (st : BattleState) (postAction : ImpactResult)
    (nextActorId : UnitId) (actionKind : FirstActionKind)
    (forceEndPly : Bool) (isPass : Bool) : BattleState :=
  let seq' := st.seq.nextCapped
  let passStreak' := if isPass then st.passStreak.incCapped else PassStreak.zero
  let endsPly :=
    forceEndPly ||
      match st.phase with
      | .firstAction => false
      | .secondAction _ _ => true
  let afterDots := if endsPly then tickDots postAction else postAction
  let phase' := if endsPly then PlyPhase.firstAction else .secondAction nextActorId actionKind
  let plyIndex' := if endsPly then st.plyIndex.nextCapped else st.plyIndex
  let defHp := sumSideHp afterDots.units .defender
  let isFullTurn := seq'.val % 4 = 0
  let (stallTurns', prevDefHp') :=
    if isFullTurn then
      -- Fix 2013 inversion bug: stall increments when defender HP did NOT decrease.
      if defHp.val ≥ st.prevDefenderHp.val then
        (st.stallTurns.incCapped, st.prevDefenderHp)
      else
        (StallTurns.zero, defHp)
    else
      (st.stallTurns, st.prevDefenderHp)
  let outcome' := evaluateOutcome afterDots.units passStreak' stallTurns'
  { matchId        := st.matchId
    seq            := seq'
    fieldPrimary   := st.fieldPrimary
    tiles          := st.tiles
    units          := afterDots.units
    queue          := afterDots.queue
    plyIndex       := plyIndex'
    phase          := phase'
    passStreak     := passStreak'
    stallTurns     := stallTurns'
    prevDefenderHp := prevDefHp'
    dots           := afterDots.dots
    outcome        := outcome'
    lootStones     := afterDots.loot }

private def executeTargetRequest
    (st : BattleState) (actorUnit : PlacedUnit) (req : TargetRequest) :
    Except BattleError BattleState :=
  match resolveTarget actorUnit.pos (unitWeaponKind actorUnit.unit) req with
  | .error te => .error (.targetError te)
  | .ok res =>
    if hasAnyOccupiedHex st.units res.affectedHexes.toList then
      let initial : ImpactResult :=
        { units := st.units, queue := st.queue, loot := st.lootStones, dots := st.dots }
      let postAction := applyTargetHexes actorUnit st.tiles res initial res.affectedHexes.toList
      .ok (finalizeStep st postAction actorUnit.unit.id .targeted false false)
    else
      .error .noTargetAtHex

private def stepAuthorized
    (st : BattleState) (actor : UnitId) (action : PlyAction) :
    Except BattleError BattleState :=
  match st.activeUnit with
  | .empty => .error .noActiveUnit
  | .active entry =>
    if actor ≠ entry.unitId then
      .error (.notActiveUnit entry.unitId)
    else
      match findUnitById st.units actor with
      | none => .error .noActiveUnit
      | some u =>
        let unchanged : ImpactResult :=
          { units := st.units, queue := st.queue, loot := st.lootStones, dots := st.dots }
        match action with
        | .move destDto =>
          match hexDtoToCube destDto with
          | .error e => .error e
          | .ok dest =>
            let dist := (u.pos.distance dest).val
            if 1 ≤ dist ∧ dist ≤ 4 then
              match findUnitAtHex st.units dest with
              | some _ => .error .destinationOccupied
              | none =>
                let moved : PlacedUnit :=
                  { u with pos := dest, facing := facingToward u.pos dest u.facing }
                let postAction : ImpactResult :=
                  { unchanged with units := replaceUnitById st.units u.unit.id moved }
                .ok (finalizeStep st postAction u.unit.id .moved false false)
            else
              .error .destinationOutOfMoveRange
        | .mount nescientHexDto =>
          match u.unit with
          | .wildNescient _ => .error .mountRequiresScient
          | .mounted _ _ => .error .mountRequiresScient
          | .scient rider =>
            match hexDtoToCube nescientHexDto with
            | .error e => .error e
            | .ok dest =>
              if (u.pos.distance dest).val ≤ 4 then
                match findUnitAtHex st.units dest with
                | none => .error .noTargetAtHex
                | some target =>
                  match target.unit with
                  | .scient _ => .error .mountTargetNotWildNescient
                  | .mounted _ _ => .error .mountTargetNotWildNescient
                  | .wildNescient m =>
                    let mountedUnit : BattleUnit := .mounted rider m
                    let mountedHp := StatVal.minVal target.hp mountedUnit.stats.maxHp
                    let mountedPlaced : PlacedUnit :=
                      { unit      := mountedUnit
                        side      := u.side
                        pos       := dest
                        facing    := facingToward u.pos dest target.facing
                        hp        := mountedHp
                        squadSlot := u.squadSlot }
                    let mountEntry := QueueEntry.ofUnit mountedUnit u.side st.fieldPrimary u.squadSlot
                    let remainingUnits :=
                      removePlacedUnit (removePlacedUnit st.units rider.id) m.id
                    let postAction : ImpactResult :=
                      { units := mountedPlaced :: remainingUnits
                        queue := replaceWithMount st.queue rider.id mountEntry
                        loot  := st.lootStones
                        dots  := removeDotsForUnit st.dots rider.id }
                    .ok (finalizeStep st postAction mountedUnit.id .mounted false false)
              else
                .error .destinationOutOfMoveRange
        | .targetSingle targetDto =>
          match hexDtoToCube targetDto with
          | .error e => .error e
          | .ok target => executeTargetRequest st u (.single target)
        | .targetBow dir targetDtos =>
          match hexDtosToCubes targetDtos with
          | .error e => .error e
          | .ok cubes =>
            match NonEmpty.ofList? cubes with
            | none => .error (.targetError .wrongRequestForWeapon)
            | some ne => executeTargetRequest st u (.bowVolley dir ne)
        | .pass =>
          .ok (finalizeStep st unchanged u.unit.id .passed false true)
        | .retreat =>
          let postAction : ImpactResult :=
            { units := removePlacedUnit st.units u.unit.id
              queue := removeUnit st.queue u.unit.id
              loot  := st.lootStones
              dots  := removeDotsForUnit st.dots u.unit.id }
          .ok (finalizeStep st postAction u.unit.id .passed true false)
        | .surrender =>
          .ok { st with
                  seq     := st.seq.nextCapped
                  outcome := opponentVictory u.side }

/-! ## 5. Public Step, Timeout, and Snapshot Projection -/

/-- Execute one validated combat action by `actor` on `st`, failing closed on any rule violation. -/
def BattleState.step (st : BattleState) (actor : UnitId) (action : PlyAction) :
    Except BattleError BattleState :=
  match st.outcome with
  | .attackerWins | .defenderWins | .worldWins =>
    .error .battleAlreadyEnded
  | .inProgress =>
    match st.phase with
    | .secondAction uid fk =>
      if actor = uid then
        if isDuplicateAction fk action then
          .error .duplicateActionInPly
        else
          stepAuthorized st actor action
      else
        .error (.notActiveUnit uid)
    | .firstAction =>
      stepAuthorized st actor action

private def previewTargetRequest
    (st : BattleState) (actorUnit : PlacedUnit) (action : PlyAction) (req : TargetRequest) :
    Except BattleError ActionPreviewView :=
  match resolveTarget actorUnit.pos (unitWeaponKind actorUnit.unit) req with
  | .error te => .error (.targetError te)
  | .ok res =>
    let hexes := res.affectedHexes.toList
    let impacts := (computeTargetImpacts actorUnit st.units st.tiles res hexes).map computedImpactToPreview
    .ok
      { matchId       := st.matchId
        seq           := st.seq
        actor         := actorUnit.unit.id
        action        := action
        affectedHexes := hexes.map hexToDto
        impacts       := impacts }

/-- Read-only authoritative preview of affected hexes and per-unit impacts for an action.
    Uses the exact same `resolveTarget` and `computeTargetImpacts` core as `BattleState.step`. -/
def BattleState.previewAction (st : BattleState) (actor : UnitId) (action : PlyAction) :
    Except BattleError ActionPreviewView :=
  match st.outcome with
  | .attackerWins | .defenderWins | .worldWins =>
    .error .battleAlreadyEnded
  | .inProgress =>
    match findUnitById st.units actor with
    | none => .error .noActiveUnit
    | some u =>
      match action with
      | .targetSingle targetDto =>
        match hexDtoToCube targetDto with
        | .error e => .error e
        | .ok target => previewTargetRequest st u action (.single target)
      | .targetBow dir targetDtos =>
        match hexDtosToCubes targetDtos with
        | .error e => .error e
        | .ok cubes =>
          match NonEmpty.ofList? cubes with
          | none => .error (.targetError .wrongRequestForWeapon)
          | some ne => previewTargetRequest st u action (.bowVolley dir ne)
      | .move _ | .mount _ | .pass | .retreat | .surrender =>
        .ok
          { matchId       := st.matchId
            seq           := st.seq
            actor         := u.unit.id
            action        := action
            affectedHexes := []
            impacts       := [] }

/-- Materialize a forced `.pass` for the active unit when the ply timer expires. -/
def BattleState.applyTimeout (st : BattleState) : BattleState :=
  match st.activeUnit with
  | .empty => st
  | .active entry =>
    match BattleState.step st entry.unitId .pass with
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

private def rotateQueueForActive (st : BattleState) : List UnitId :=
  match st.activeUnit with
  | .empty => st.queue.map (fun e => e.unitId)
  | .active entry =>
    let ids := st.queue.map (fun e => e.unitId)
    entry.unitId :: ids.filter (fun id => id != entry.unitId)

private def activePlacedUnit (st : BattleState) : Option PlacedUnit :=
  match st.outcome with
  | .inProgress =>
    match st.activeUnit with
    | .empty => none
    | .active entry => findUnitById st.units entry.unitId
  | .attackerWins | .defenderWins | .worldWins => none

private def canTargetUnit (u t : PlacedUnit) : Bool :=
  if u.unit.id == t.unit.id then false
  else
    let allowedBySide :=
      if u.side != t.side then true
      else u.unit.damageMode == .magic && u.unit.primary == t.unit.primary
    if !allowedBySide then false
    else
      match unitWeaponKind u.unit with
      | .bow =>
        match u.pos.directionTo t.pos with
        | .ok dir =>
          match resolveTarget u.pos .bow (.bowVolley dir { head := t.pos, tail := [] }) with
          | .ok _ => true
          | .error _ => false
        | .error _ => false
      | wk =>
        match resolveTarget u.pos wk (.single t.pos) with
        | .ok _ => true
        | .error _ => false

private def alreadyMovedOrMountedInPly (st : BattleState) (uid : UnitId) : Bool :=
  match st.phase with
  | .secondAction pUid .moved   => pUid == uid
  | .secondAction pUid .mounted => pUid == uid
  | _ => false

private def computeLegalMoves (st : BattleState) : List HexDto :=
  match activePlacedUnit st with
  | none => []
  | some u =>
    if alreadyMovedOrMountedInPly st u.unit.id then []
    else
      (allFieldHexes.filter (fun h =>
        let d := (u.pos.distance h).val
        1 ≤ d && d ≤ 4 && (findUnitAtHex st.units h).isNone)).map hexToDto

private def computeLegalTargets (st : BattleState) : List HexDto :=
  match activePlacedUnit st with
  | none => []
  | some u =>
    let alreadyTargeted :=
      match st.phase with
      | .secondAction uid .targeted => uid == u.unit.id
      | _ => false
    if alreadyTargeted then []
    else
      (st.units.filter (canTargetUnit u)).map (fun e => hexToDto e.pos)

private def computeLegalMounts (st : BattleState) : List HexDto :=
  match activePlacedUnit st with
  | none => []
  | some u =>
    if alreadyMovedOrMountedInPly st u.unit.id then []
    else
      match u.unit with
      | .scient _ =>
        (st.units.filter (fun t =>
          isWildNescient t.unit && (u.pos.distance t.pos).val ≤ 4)).map (fun t => hexToDto t.pos)
      | .wildNescient _ | .mounted _ _ => []

/-- Project the battle state onto the canonical wire snapshot view pinned to `btSchemaHash`. -/
def BattleState.toSnapshotView (st : BattleState) : BattleSnapshotView :=
  { matchId      := st.matchId
    seq          := st.seq
    schemaHash   := btSchemaHash
    fieldPrimary := st.fieldPrimary
    phase        := st.phase.toDto
    outcome      := st.outcome
    passStreak   := st.passStreak
    stallTurns   := st.stallTurns
    actionQueue  := rotateQueueForActive st
    units        := st.units.map PlacedUnit.toView
    tiles        := st.tiles.map BattleTile.toView
    dots         := st.dots.map DotTicket.toView
    legalMoves   := computeLegalMoves st
    legalTargets := computeLegalTargets st
    legalMounts  := computeLegalMounts st }

/-! ## 6. Co-located Kernel Proofs (`INV-BT-01`, `INV-BT-02`, `INV-BT-03`) -/

/-- Enforces: INV-BT-01 -/
theorem step_rejects_ended_battle
    (st : BattleState) (actor : UnitId) (action : PlyAction)
    (hEnded : st.outcome ≠ .inProgress) :
    BattleState.step st actor action = .error .battleAlreadyEnded := by
  unfold BattleState.step
  cases h : st.outcome with
  | inProgress   => exact absurd h hEnded
  | attackerWins => rfl
  | defenderWins => rfl
  | worldWins    => rfl

/-- Enforces: INV-BT-01 -/
theorem step_rejects_duplicate_move_in_ply
    (st : BattleState) (uid : UnitId) (dest : HexDto)
    (hOpen : st.outcome = .inProgress)
    (hPhase : st.phase = .secondAction uid .moved) :
    BattleState.step st uid (.move dest) = .error .duplicateActionInPly := by
  unfold BattleState.step
  rw [hOpen, hPhase]
  simp [isDuplicateAction]

private theorem incCapped_passStreak_of_seven (p : PassStreak) (h : p.val = 7) :
    p.incCapped.val = maxPassStreak := by
  unfold PassStreak.incCapped maxPassStreak
  have hle : p.val + 1 ≤ 8 := by omega
  rw [dite_eq_left hle]
  dsimp only
  omega

private theorem evaluateOutcome_ne_inProgress_of_passMax
    (units : List PlacedUnit) (passStreak : PassStreak) (stallTurns : StallTurns)
    (hMax : passStreak.val = maxPassStreak) :
    evaluateOutcome units passStreak stallTurns ≠ .inProgress := by
  unfold evaluateOutcome checkPassOrStall
  dsimp only
  split
  · split <;> decide
  · split
    · decide
    · decide

private theorem stepAuthorized_pass_ok
    (st st' : BattleState) (actor : UnitId)
    (hOk : stepAuthorized st actor .pass = .ok st') :
    ∃ u : PlacedUnit, st' = finalizeStep st
      { units := st.units, queue := st.queue, loot := st.lootStones, dots := st.dots }
      u.unit.id .passed false true := by
  unfold stepAuthorized at hOk
  cases hact : st.activeUnit with
  | empty =>
    rw [hact] at hOk
    cases hOk
  | active entry =>
    rw [hact] at hOk
    dsimp only at hOk
    split at hOk
    · cases hOk
    · cases hfind : findUnitById st.units actor with
      | none =>
        rw [hfind] at hOk
        cases hOk
      | some u =>
        rw [hfind] at hOk
        dsimp only at hOk
        cases hOk
        exact ⟨u, rfl⟩

/-- Enforces: INV-BT-02 -/
theorem step_pass_eight_terminates_defender_wins
    (st st' : BattleState) (actor : UnitId)
    (hOpen : st.outcome = .inProgress)
    (hPass : st.passStreak.val = 7)
    (hStep : BattleState.step st actor .pass = .ok st') :
    st'.outcome ≠ .inProgress := by
  have hAuth : stepAuthorized st actor .pass = .ok st' := by
    unfold BattleState.step at hStep
    rw [hOpen] at hStep
    cases hphase : st.phase with
    | firstAction =>
      rw [hphase] at hStep
      exact hStep
    | secondAction uid fk =>
      rw [hphase] at hStep
      dsimp only at hStep
      split at hStep
      · split at hStep
        · cases hStep
        · exact hStep
      · cases hStep
  obtain ⟨u, rfl⟩ := stepAuthorized_pass_ok st st' actor hAuth
  unfold finalizeStep
  dsimp only
  exact evaluateOutcome_ne_inProgress_of_passMax _ _ _ (incCapped_passStreak_of_seven st.passStreak hPass)

private theorem finalizeStep_matchId
    (st : BattleState) (post : ImpactResult) (uid : UnitId) (fk : FirstActionKind)
    (retreated passed : Bool) :
    (finalizeStep st post uid fk retreated passed).matchId = st.matchId := rfl

private theorem executeTargetRequest_preserves_matchId
    (st st' : BattleState) (u : PlacedUnit) (req : TargetRequest)
    (h : executeTargetRequest st u req = .ok st') : st'.matchId = st.matchId := by
  unfold executeTargetRequest at h
  cases hres : resolveTarget u.pos (unitWeaponKind u.unit) req with
  | error te => simp [hres] at h
  | ok res =>
    simp only [hres] at h
    split at h
    · cases h; exact finalizeStep_matchId _ _ _ _ _ _
    · cases h

private theorem stepAuthorized_preserves_matchId
    (st st' : BattleState) (actor : UnitId) (action : PlyAction)
    (h : stepAuthorized st actor action = .ok st') : st'.matchId = st.matchId := by
  unfold stepAuthorized at h
  cases hact : st.activeUnit with
  | empty => simp [hact] at h
  | active entry =>
    simp only [hact] at h
    split at h
    · cases h
    · cases hfind : findUnitById st.units actor with
      | none => simp [hfind] at h
      | some u =>
        simp only [hfind] at h
        cases action with
        | move destDto =>
          dsimp only at h
          cases hc : hexDtoToCube destDto with
          | error e => simp [hc] at h
          | ok dest =>
            simp only [hc] at h
            split at h
            · cases hf : findUnitAtHex st.units dest with
              | some _ => simp [hf] at h
              | none => simp only [hf] at h; cases h; rfl
            · cases h
        | mount hexDto =>
          dsimp only at h
          cases hu : u.unit with
          | wildNescient _ => simp [hu] at h
          | mounted _ _ => simp [hu] at h
          | scient rider =>
            simp only [hu] at h
            cases hc : hexDtoToCube hexDto with
            | error e => simp [hc] at h
            | ok dest =>
              simp only [hc] at h
              split at h
              · cases hf : findUnitAtHex st.units dest with
                | none => simp [hf] at h
                | some target =>
                  simp only [hf] at h
                  cases ht : target.unit with
                  | scient _ => simp [ht] at h
                  | mounted _ _ => simp [ht] at h
                  | wildNescient m => simp only [ht] at h; cases h; rfl
              · cases h
        | targetSingle targetDto =>
          dsimp only at h
          cases hc : hexDtoToCube targetDto with
          | error e => simp [hc] at h
          | ok target =>
            simp only [hc] at h
            exact executeTargetRequest_preserves_matchId st st' u (.single target) h
        | targetBow dir targetDtos =>
          dsimp only at h
          cases hc : hexDtosToCubes targetDtos with
          | error e => simp [hc] at h
          | ok cubes =>
            simp only [hc] at h
            cases hne : NonEmpty.ofList? cubes with
            | none => simp [hne] at h
            | some ne =>
              simp only [hne] at h
              exact executeTargetRequest_preserves_matchId st st' u (.bowVolley dir ne) h
        | pass =>
          dsimp only at h; cases h; rfl
        | retreat =>
          dsimp only at h; cases h; rfl
        | surrender =>
          dsimp only at h; cases h; rfl

theorem BattleState.step_preserves_matchId
    (st st' : BattleState) (actor : UnitId) (action : PlyAction)
    (h : BattleState.step st actor action = .ok st') : st'.matchId = st.matchId := by
  unfold BattleState.step at h
  cases ho : st.outcome with
  | attackerWins => simp [ho] at h
  | defenderWins => simp [ho] at h
  | worldWins => simp [ho] at h
  | inProgress =>
    simp only [ho] at h
    cases hp : st.phase with
    | firstAction =>
      simp only [hp] at h
      exact stepAuthorized_preserves_matchId st st' actor action h
    | secondAction uid fk =>
      simp only [hp] at h
      split at h
      · split at h
        · cases h
        · exact stepAuthorized_preserves_matchId st st' actor action h
      · cases h

/-- Enforces: INV-BT-03 -/
theorem toSnapshotView_preserves_schema_hash (st : BattleState) :
    (st.toSnapshotView).schemaHash = btSchemaHash ∧
    (st.toSnapshotView).matchId = st.matchId := by
  unfold BattleState.toSnapshotView
  exact ⟨rfl, rfl⟩

end Equanimity.Battle.Step
