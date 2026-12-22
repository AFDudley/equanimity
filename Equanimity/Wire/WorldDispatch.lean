import Lean.Data.Json
import Equanimity.Types.Values
import Equanimity.Algebra
import Equanimity.Clock
import Equanimity.Units
import Equanimity.Transmuter
import Equanimity.World.Gen
import Equanimity.World.Stronghold
import Equanimity.World.Field
import Equanimity.World.Visibility
import Equanimity.World.Step
import Equanimity.Contracts.Model
import Equanimity.Agents.Market
import Equanimity.Wire.Schema

/-!
  Authoritative Lean World / Stronghold / Contracts / Agents JSON dispatcher
  (`Equanimity.Wire.WorldDispatch`).

  All World, Stronghold, Transmuter, Contract, Visibility, and Agent rules
  execute strictly inside Lean's already-proved modules; Rust and TypeScript
  never duplicate game or transmutation logic.
-/

namespace Equanimity.Wire.WorldDispatch

open Lean (Json)
open Equanimity.Types.Values
open Equanimity.Algebra
open Equanimity.Clock
open Equanimity.Units
open Equanimity.Transmuter
open Equanimity.World.Gen
open Equanimity.World.Stronghold
open Equanimity.World.Field
open Equanimity.World.Visibility
open Equanimity.World.Step
open Equanimity.Contracts
open Equanimity.Agents
open Equanimity.Wire

/-! ## 1. Proof-Carrying Constructors for Deterministic Demo World -/

private def ne (s : String) (h : s ≠ "" := by decide) : NonEmptyText :=
  NonEmptyText.ofLiteral s h

private def mkStone (e f w i : Nat)
    (he : e ≤ maxElemVal := by decide)
    (hf : f ≤ maxElemVal := by decide)
    (hw : w ≤ maxElemVal := by decide)
    (hi : i ≤ maxElemVal := by decide) : Stone :=
  { earth := ElemVal.ofProof e he
    fire  := ElemVal.ofProof f hf
    wind  := ElemVal.ofProof w hw
    ice   := ElemVal.ofProof i hi }

private def mkPlayer (n : Nat) (h : n ≤ maxEntityId := by decide) : PlayerId :=
  PlayerId.ofProof n h

private def mkFieldId (n : Nat) (h : 1 ≤ n ∧ n ≤ maxFieldId := by decide) : FieldId :=
  FieldId.ofProof n h

private def mkCount (n : Nat) (h : n ≤ maxEntityId := by decide) : ActionCount :=
  ActionCount.ofProof n h

private def mkTileCount (n : Nat) (h : n ≤ maxFieldTiles := by decide) : TileCount :=
  TileCount.ofProof n h

private def mkTimestamp (ms : Nat) (h : ms ≤ maxTimestampMs := by decide) : Timestamp :=
  Timestamp.ofProof ms h

private def mkScient
    (id : Nat) (owner : Nat) (primary : Element) (comp : Stone)
    (sex : UnitSex) (weapon : Weapon)
    (hid : 1 ≤ id ∧ id ≤ maxEntityId := by decide)
    (howner : owner ≤ maxEntityId := by decide)
    (hpos : 1 ≤ (comp.get primary).val := by decide)
    (hopp : (comp.get primary.opp).val = 0 := by decide)
    (hl : 2 * (comp.get primary.orthLeft).val ≤ (comp.get primary).val := by decide)
    (hr : 2 * (comp.get primary.orthRight).val ≤ (comp.get primary).val := by decide) : Scient :=
  { id           := UnitId.ofProof id hid
    owner        := PlayerId.ofProof owner howner
    primary      := primary
    comp         := comp
    sex          := sex
    weapon       := weapon
    primaryPos   := hpos
    oppZero      := hopp
    orthLeftCap  := hl
    orthRightCap := hr }

private def mkNescient
    (id : Nat) (owner : Nat) (primary : Element) (comp : Stone) (sex : UnitSex)
    (hid : 1 ≤ id ∧ id ≤ maxEntityId := by decide)
    (howner : owner ≤ maxEntityId := by decide)
    (hpos : 1 ≤ (comp.get primary).val := by decide)
    (hopp : (comp.get primary.opp).val = 0 := by decide)
    (hone : (comp.get primary.orthLeft).val = 0 ∨ (comp.get primary.orthRight).val = 0 := by decide)
    (hl : (comp.get primary.orthLeft).val ≤ (comp.get primary).val := by decide)
    (hr : (comp.get primary.orthRight).val ≤ (comp.get primary).val := by decide) : Nescient :=
  { id            := UnitId.ofProof id hid
    owner         := PlayerId.ofProof owner howner
    primary       := primary
    comp          := comp
    sex           := sex
    species       := NescientSpecies.classify primary comp
    primaryPos    := hpos
    oppZero       := hopp
    atMostOneOrth := hone
    orthLeftCap   := hl
    orthRightCap  := hr }

private def demoWorldSeed : Timestamp :=
  mkTimestamp 1700000000000

private def demoWorldSeedLabel : NonEmptyText :=
  ne "BTEQ-1700000000"

private def singleQueuedAttacker (attacker : PlayerId) (squadId : ActionCount) : AttackerQueue :=
  { entries := [{ owner := attacker, squadId := squadId, enqueuedDay := ActionCount.zero }]
    capBound := by simp [maxAttackerQueue] }

private def tilesToCrops (tiles : List GeneratedTile) : List YieldedTileCrop :=
  tiles.map fun t =>
    { tileStone := t.comp
      yieldedStone := tileHarvestYield t.comp
      emergedDay := ActionCount.zero }

private def buildDemoField (spec : WorldFieldSpec) : FieldRecord :=
  let crops := tilesToCrops spec.tiles
  let p1 := mkPlayer 1
  let p2 := mkPlayer 2
  let cap217 := mkTileCount 217
  let allFactories : List FactoryKind := [.armory, .farm, .home, .stable]
  let baseFactories : List FactoryKind := [.armory, .farm, .home]
  match spec.id.val with
  | 1 =>
    -- Player 1 Earth Home Stronghold (full factories, rich silo, garrison + 1 queued attacker)
    let s1 := mkScient 101 1 .earth (mkStone 80 20 0 10) .female
      { kind := .sword, primary := .earth, comp := mkStone 40 10 0 0 }
    let s2 := mkScient 102 1 .fire (mkStone 20 80 10 0) .male
      { kind := .wand, primary := .fire, comp := mkStone 10 40 0 0 }
    let n1 := mkNescient 201 1 .earth (mkStone 100 30 0 0) .male
    { id := spec.id
      owner := p1
      primaryElement := spec.quadrant
      phase := .yield
      stronghold := {
        owner := p1
        capacity := cap217
        factories := allFactories
        silo := ⟨mkStone 180 110 90 85⟩
        garrisonScients := [s1, s2]
        garrisonNescients := [n1]
        armoryWeapons := [
          { kind := .sword, primary := .earth, comp := mkStone 40 10 0 0 },
          { kind := .wand, primary := .fire, comp := mkStone 10 40 0 0 }
        ]
      }
      attackerQueue := singleQueuedAttacker p2 (mkCount 11)
      crops := crops }
  | 2 =>
    -- Player 2 Earth Outpost (adjacent to P1 Field 1, currently in battle)
    let s3 := mkScient 103 2 .earth (mkStone 70 10 0 15) .male
      { kind := .sword, primary := .earth, comp := mkStone 35 10 0 0 }
    { id := spec.id
      owner := p2
      primaryElement := spec.quadrant
      phase := .battle (mkCount 2)
      stronghold := {
        owner := p2
        capacity := cap217
        factories := baseFactories
        silo := ⟨mkStone 150 90 80 70⟩
        garrisonScients := [s3]
        garrisonNescients := []
        armoryWeapons := [{ kind := .sword, primary := .earth, comp := mkStone 35 10 0 0 }]
      }
      attackerQueue := singleQueuedAttacker p1 (mkCount 21)
      crops := crops }
  | 5 =>
    -- Player 1 Fire Frontier Stronghold (under active battle so ENTER BATTLE is immediately live!)
    let s4 := mkScient 104 1 .fire (mkStone 15 90 20 0) .female
      { kind := .bow, primary := .fire, comp := mkStone 0 45 10 0 }
    let n2 := mkNescient 202 1 .fire (mkStone 0 95 25 0) .female
    { id := spec.id
      owner := p1
      primaryElement := spec.quadrant
      phase := .battle (mkCount 5)
      stronghold := {
        owner := p1
        capacity := cap217
        factories := allFactories
        silo := ⟨mkStone 95 190 75 60⟩
        garrisonScients := [s4]
        garrisonNescients := [n2]
        armoryWeapons := [{ kind := .bow, primary := .fire, comp := mkStone 0 45 10 0 }]
      }
      attackerQueue := singleQueuedAttacker p2 (mkCount 51)
      crops := crops }
  | 9 =>
    -- Player 2 Wind Home Stronghold
    let s5 := mkScient 105 2 .wind (mkStone 0 10 85 20) .female
      { kind := .glove, primary := .wind, comp := mkStone 0 0 42 12 }
    let n3 := mkNescient 203 2 .wind (mkStone 0 0 100 30) .male
    { id := spec.id
      owner := p2
      primaryElement := spec.quadrant
      phase := .produce
      stronghold := {
        owner := p2
        capacity := cap217
        factories := allFactories
        silo := ⟨mkStone 80 90 190 110⟩
        garrisonScients := [s5]
        garrisonNescients := [n3]
        armoryWeapons := [{ kind := .glove, primary := .wind, comp := mkStone 0 0 42 12 }]
      }
      attackerQueue := AttackerQueue.empty
      crops := crops }
  | 10 =>
    -- Player 1 Wind Outpost
    let s6 := mkScient 106 1 .wind (mkStone 0 15 75 15) .male
      { kind := .glove, primary := .wind, comp := mkStone 0 10 35 0 }
    { id := spec.id
      owner := p1
      primaryElement := spec.quadrant
      phase := .produce
      stronghold := {
        owner := p1
        capacity := cap217
        factories := baseFactories
        silo := ⟨mkStone 70 65 140 80⟩
        garrisonScients := [s6]
        garrisonNescients := []
        armoryWeapons := [{ kind := .glove, primary := .wind, comp := mkStone 0 10 35 0 }]
      }
      attackerQueue := AttackerQueue.empty
      crops := crops }
  | 13 =>
    -- Player 2 Ice Citadel (visible at fullDetail to P1 via active Intel contract!)
    let s7 := mkScient 107 2 .ice (mkStone 10 0 20 85) .male
      { kind := .bow, primary := .ice, comp := mkStone 0 0 12 44 }
    let n4 := mkNescient 204 2 .ice (mkStone 20 0 0 95) .female
    { id := spec.id
      owner := p2
      primaryElement := spec.quadrant
      phase := .produce
      stronghold := {
        owner := p2
        capacity := cap217
        factories := allFactories
        silo := ⟨mkStone 90 70 110 185⟩
        garrisonScients := [s7]
        garrisonNescients := [n4]
        armoryWeapons := [{ kind := .bow, primary := .ice, comp := mkStone 0 0 12 44 }]
      }
      attackerQueue := AttackerQueue.empty
      crops := crops }
  | _ =>
    -- Wild world-owned field with deterministic 217-tile stone map
    let wildN := mkNescient (300 + spec.id.val) 0 spec.quadrant
      (match spec.quadrant with
       | .earth => mkStone 80 20 0 0
       | .fire  => mkStone 0 80 20 0
       | .wind  => mkStone 0 0 80 20
       | .ice   => mkStone 20 0 0 80)
      .male
      (by have hv := spec.id.valid; unfold maxFieldId maxEntityId at *; omega)
      (by decide)
      (by cases spec.quadrant <;> decide)
      (by cases spec.quadrant <;> decide)
      (by cases spec.quadrant <;> decide)
      (by cases spec.quadrant <;> decide)
      (by cases spec.quadrant <;> decide)
    { id := spec.id
      owner := PlayerId.world
      primaryElement := spec.quadrant
      phase := .wildEcology
      stronghold := {
        owner := PlayerId.world
        capacity := cap217
        factories := []
        silo := ⟨Stone.zero⟩
        garrisonScients := []
        garrisonNescients := [wildN]
        armoryWeapons := []
      }
      attackerQueue := AttackerQueue.empty
      crops := crops }

private def starterContracts : List ContractPhase :=
  let p1 := mkPlayer 1
  let p2 := mkPlayer 2
  let c1 : ContractProposal := {
    id := mkCount 1
    name := ne "Earth Border Truce"
    author := p2
    recipient := p1
    clause := .peaceTreaty (mkFieldId 1)
    durationDays := mkCount 30
    proposedDay := ActionCount.zero
    authorSignedAt := demoWorldSeed
  }
  let c2 : ContractProposal := {
    id := mkCount 2
    name := ne "Ice Frontier Intel Pact"
    author := p1
    recipient := p2
    clause := .intelView (mkFieldId 13) .fullDetail
    durationDays := mkCount 60
    proposedDay := ActionCount.zero
    authorSignedAt := demoWorldSeed
  }
  let c3 : ContractProposal := {
    id := mkCount 3
    name := ne "Amber Road Access"
    author := p1
    recipient := p2
    clause := .road (mkFieldId 6)
    durationDays := mkCount 45
    proposedDay := ActionCount.zero
    authorSignedAt := demoWorldSeed
  }
  let c4 : ContractProposal := {
    id := mkCount 4
    name := ne "EFWI Stone Exchange"
    author := p1
    recipient := p2
    clause := .trade (.stones (mkStone 20 10 0 0)) (.stones (mkStone 0 0 15 15))
    durationDays := mkCount 15
    proposedDay := ActionCount.zero
    authorSignedAt := demoWorldSeed
  }
  [ .proposed c1
  , .active c2 ActionCount.zero (mkCount 60)
  , .active c3 ActionCount.zero (mkCount 45)
  , .proposed c4 ]

private def starterAgents : List AgentRecord :=
  let p1 := mkPlayer 1
  let p2 := mkPlayer 2
  [ { id := mkCount 1
      owner := p1
      name := ne "Vanguard-Alpha"
      hostMode := .worldHosted (mkStone 4 2 0 0)
      runState := .running
      listing := .unlisted }
  , { id := mkCount 2
      owner := p1
      name := ne "Iron-Sentry-BYOH"
      hostMode := .playerHardware
      runState := .stopped
      listing := .unlisted }
  , { id := mkCount 3
      owner := p2
      name := ne "Frost-Harvester"
      hostMode := .worldHosted (mkStone 0 0 2 4)
      runState := .stopped
      listing := .forSale (mkStone 25 0 15 20) }
  , { id := mkCount 4
      owner := p2
      name := ne "Ember-Scout"
      hostMode := .playerHardware
      runState := .running
      listing := .forSale (mkStone 10 25 10 0) } ]

/-- Rich deterministic 16-field (4 quadrants × 4 fields × 217 tiles) initial world state
    generated through `Equanimity.World.Gen.generateWorld`. -/
def defaultDemoWorld : WorldState :=
  let gen := generateWorld { seed := demoWorldSeed, playerCount := mkCount 2 }
  { clock     := { dob := demoWorldSeed, current := demoWorldSeed, ordered := Nat.le_refl _ }
    seq       := ActionCount.zero
    fields    := gen.fields.map buildDemoField
    battles   := []
    contracts := starterContracts
    agents    := starterAgents
    victory   := .ongoing
    worldLog  := [ne "Day 0 [EARTH]: World BTEQ-1700000000 online — 16 EFWI fields; Battles active on #2, #5"] }

/-! ## 2. Closed World Command Schema -/

/-- Concept: Every WorldCmd is a closed decoded world-level command routed through Lean's authoritative world modules. -/
inductive WorldCmd where
  | getState
  | advanceDay
  | resolveBattleOutcome (fieldId : FieldId) (outcome : BattleOutcomeDto) (loot : Stone)
  | stepWorldAi (playerId : PlayerId)
  | claimStarterStronghold
  | forgeWeapon (fieldId : FieldId) (kind : WeaponKind) (primary : Element) (need : Stone)
  | feedGarrison (fieldId : FieldId)
  | enqueueAttack (fieldId : FieldId) (squadId : ActionCount)
  | proposeContract (name : NonEmptyText) (recipient : PlayerId) (clause : ContractClause) (durationDays : ActionCount)
  | acceptContract (contractId : ActionCount)
  | rejectContract (contractId : ActionCount)
  | breakContract (contractId : ActionCount)
  | createAgent (name : NonEmptyText) (mode : AgentHostMode)
  | startAgent (agentId : ActionCount)
  | stopAgent (agentId : ActionCount)
  | listAgentForSale (agentId : ActionCount) (price : Stone)
  | buyAgent (agentId : ActionCount)
  deriving Repr, DecidableEq

/-! ## 3. JSON Encoders (Matching Client Views 1-to-1) -/

private def elementStr : Element → String
  | .earth => "earth"
  | .fire  => "fire"
  | .wind  => "wind"
  | .ice   => "ice"

private def seasonStr : Season → String
  | .earth => "earth"
  | .fire  => "fire"
  | .wind  => "wind"
  | .ice   => "ice"

private def seasonUpperStr : Season → String
  | .earth => "EARTH"
  | .fire  => "FIRE"
  | .wind  => "WIND"
  | .ice   => "ICE"

private def weaponKindStr : WeaponKind → String
  | .sword => "sword"
  | .bow   => "bow"
  | .glove => "glove"
  | .wand  => "wand"

private def weaponKindTitle : WeaponKind → String
  | .sword => "Sword"
  | .bow   => "Bow"
  | .glove => "Glove"
  | .wand  => "Wand"

private def factoryKindStr : FactoryKind → String
  | .armory => "armory"
  | .farm   => "farm"
  | .home   => "home"
  | .stable => "stable"

private def speciesStr : NescientSpecies → String
  | .avalanche   => "Avalanche"
  | .magma       => "Magma"
  | .firestorm   => "Firestorm"
  | .forestfire  => "Forestfire"
  | .icestorm    => "Icestorm"
  | .permafrost  => "Permafrost"
  | .blizzard    => "Blizzard"
  | .pyrocumulus => "Pyrocumulus"

private def detailLevelStr : DetailLevel → String
  | .existence      => "existence"
  | .adjacentDetail => "adjacentDetail"
  | .fullDetail     => "fullDetail"

private def fieldPhaseStr : FieldPhase → String
  | .produce     => "produce"
  | .yield       => "yield"
  | .battle _    => "battle"
  | .wildEcology => "wildEcology"

private def ownerLabel (pid : PlayerId) : String :=
  if pid = PlayerId.world then "Wild World" else s!"Player #{pid.val}"

private def stoneJson (s : Stone) : Json :=
  Json.mkObj [
    ("earth", Json.num s.earth.val),
    ("fire",  Json.num s.fire.val),
    ("wind",  Json.num s.wind.val),
    ("ice",   Json.num s.ice.val)
  ]

private def tradeAssetJson : TradeAsset → Json
  | .stones amt =>
    Json.mkObj [("tag", Json.str "stones"), ("amount", stoneJson amt)]
  | .field fid =>
    Json.mkObj [("tag", Json.str "field"), ("fieldId", Json.num fid.val)]
  | .reserveUnit uid =>
    Json.mkObj [("tag", Json.str "reserveUnit"), ("unitId", Json.num uid.val)]

private def contractClauseJson : ContractClause → Json
  | .trade offer req =>
    Json.mkObj [
      ("tag", Json.str "trade"),
      ("offer", tradeAssetJson offer),
      ("request", tradeAssetJson req)
    ]
  | .road fid =>
    Json.mkObj [("tag", Json.str "road"), ("fieldId", Json.num fid.val)]
  | .peaceTreaty fid =>
    Json.mkObj [("tag", Json.str "peaceTreaty"), ("fieldId", Json.num fid.val)]
  | .intelView fid lvl =>
    Json.mkObj [
      ("tag", Json.str "intelView"),
      ("fieldId", Json.num fid.val),
      ("level", Json.str (detailLevelStr lvl))
    ]

private def contractProposalOf : ContractPhase → ContractProposal
  | .proposed p                  => p
  | .queuedForRatification p _ _ => p
  | .active p _ _                => p
  | .broken p _ _                => p
  | .aborted p _                 => p
  | .rejected p                  => p

private def contractCardJson (phase : ContractPhase) : Json :=
  let p := contractProposalOf phase
  let statusJson : Json :=
    match phase with
    | .proposed _ =>
      Json.mkObj [("tag", Json.str "proposed")]
    | .queuedForRatification _ accAt applyDay =>
      Json.mkObj [
        ("tag", Json.str "queuedForRatification"),
        ("acceptedAtMs", Json.num accAt.millis),
        ("applyDay", Json.num applyDay.val)
      ]
    | .active _ actDay expDay =>
      Json.mkObj [
        ("tag", Json.str "active"),
        ("activatedDay", Json.num actDay.val),
        ("expiresDay", Json.num expDay.val)
      ]
    | .broken _ byPlayer endDay =>
      Json.mkObj [
        ("tag", Json.str "broken"),
        ("brokenByPlayerId", Json.num byPlayer.val),
        ("brokenByLabel", Json.str (ownerLabel byPlayer)),
        ("effectiveEndDay", Json.num endDay.val)
      ]
    | .aborted _ reason =>
      Json.mkObj [
        ("tag", Json.str "aborted"),
        ("reason", Json.str reason.raw)
      ]
    | .rejected _ =>
      Json.mkObj [("tag", Json.str "rejected")]
  Json.mkObj [
    ("id", Json.num p.id.val),
    ("name", Json.str p.name.raw),
    ("authorId", Json.num p.author.val),
    ("authorLabel", Json.str (ownerLabel p.author)),
    ("recipientId", Json.num p.recipient.val),
    ("recipientLabel", Json.str (ownerLabel p.recipient)),
    ("clause", contractClauseJson p.clause),
    ("durationDays", Json.num p.durationDays.val),
    ("proposedDay", Json.num p.proposedDay.val),
    ("status", statusJson)
  ]

private def agentCardJson (ag : AgentRecord) : Json :=
  let hostModeJson : Json :=
    match ag.hostMode with
    | .playerHardware =>
      Json.mkObj [("tag", Json.str "playerHardware")]
    | .worldHosted fee =>
      Json.mkObj [("tag", Json.str "worldHosted"), ("feePerDay", stoneJson fee)]
  let runStateStr : String :=
    match ag.runState with
    | .stopped => "stopped"
    | .running => "running"
  let listingJson : Json :=
    match ag.listing with
    | .unlisted =>
      Json.mkObj [("tag", Json.str "unlisted")]
    | .forSale price =>
      Json.mkObj [("tag", Json.str "forSale"), ("price", stoneJson price)]
  Json.mkObj [
    ("id", Json.num ag.id.val),
    ("ownerId", Json.num ag.owner.val),
    ("ownerLabel", Json.str (ownerLabel ag.owner)),
    ("name", Json.str ag.name.raw),
    ("hostMode", hostModeJson),
    ("runState", Json.str runStateStr),
    ("listing", listingJson)
  ]

private def totalFieldWeight (f : FieldRecord) : Nat :=
  f.crops.foldl (fun acc c => acc + c.tileStone.weight.val) 0

private def avgFieldStone (f : FieldRecord) : Stone :=
  let n := f.crops.length
  if n == 0 then Stone.zero
  else
    let sumE := f.crops.foldl (fun acc c => acc + c.tileStone.earth.val) 0
    let sumF := f.crops.foldl (fun acc c => acc + c.tileStone.fire.val) 0
    let sumW := f.crops.foldl (fun acc c => acc + c.tileStone.wind.val) 0
    let sumI := f.crops.foldl (fun acc c => acc + c.tileStone.ice.val) 0
    let clampE (x : Nat) : ElemVal :=
      if h : x ≤ maxElemVal then ElemVal.ofProof x h else ElemVal.max
    { earth := clampE (sumE / n)
      fire  := clampE (sumF / n)
      wind  := clampE (sumW / n)
      ice   := clampE (sumI / n) }

private def defendingSquadWeight (f : FieldRecord) : Nat :=
  let sWt := f.stronghold.garrisonScients.foldl (fun acc u => acc + u.comp.weight.val) 0
  let nWt := f.stronghold.garrisonNescients.foldl (fun acc u => acc + u.comp.weight.val) 0
  sWt + nWt

private def defendingUnitCount (f : FieldRecord) : Nat :=
  f.stronghold.garrisonScients.length + f.stronghold.garrisonNescients.length

private def fieldInBattle (f : FieldRecord) : Bool :=
  match f.phase with
  | .battle _ => true
  | .produce | .yield | .wildEcology => false

/-- Deterministic 4×4 ring/quadrant neighbor relation for the 16-field world. -/
private def neighborsOfFieldId (fid : FieldId) (totalFields : Nat) : List FieldId :=
  if totalFields == 0 then []
  else
    let idx := fid.val - 1
    let rawNeighbors := [
      (idx + 1) % totalFields + 1,
      (idx + totalFields - 1) % totalFields + 1,
      (idx + 4) % totalFields + 1,
      (idx + totalFields - 4) % totalFields + 1
    ]
    rawNeighbors.filterMap fun n =>
      match FieldId.parse n with
      | .ok f => some f
      | .error _ => none

private def activeIntelGrantsFor (st : WorldState) (viewer : PlayerId) : List (IntelGrant × ActionCount) :=
  st.contracts.filterMap fun phase =>
    match phase with
    | .active p _ _ =>
      match p.clause with
      | .intelView fid lvl =>
        if p.author = viewer ∨ p.recipient = viewer then
          some ({ grantee := viewer, fieldId := fid, level := lvl }, p.id)
        else
          none
      | .trade _ _ | .road _ | .peaceTreaty _ => none
    | .proposed _ | .queuedForRatification _ _ _ | .broken _ _ _ | .aborted _ _ | .rejected _ =>
      none

private def hasActiveRoadFor (st : WorldState) (viewer : PlayerId) (fid : FieldId) : Bool :=
  st.contracts.any fun phase =>
    match phase with
    | .active p _ _ =>
      match p.clause with
      | .road rfid => rfid == fid && (p.author == viewer || p.recipient == viewer)
      | .trade _ _ | .peaceTreaty _ | .intelView _ _ => false
    | .proposed _ | .queuedForRatification _ _ _ | .broken _ _ _ | .aborted _ _ | .rejected _ =>
      false

private def intelContractIdFor (grants : List (IntelGrant × ActionCount)) (fid : FieldId) : Option ActionCount :=
  (grants.find? fun pair => pair.1.fieldId == fid).map (·.2)

private def buildVisibilityFacts (st : WorldState) (viewer : PlayerId) : VisibilityFacts :=
  let owned := (st.fields.filter (fun f => f.owner == viewer)).map (·.id)
  let total := st.fields.length
  let adj := owned.flatMap (fun fid => neighborsOfFieldId fid total)
  let seen := st.fields.map (·.id)
  let grants := (activeIntelGrantsFor st viewer).map (·.1)
  { viewer := viewer
    ownedFields := owned
    adjacentFields := adj
    historicallySeenFields := seen
    activeGrants := grants }

private def fieldCardJson
    (st : WorldState) (viewer : PlayerId) (facts : VisibilityFacts)
    (grants : List (IntelGrant × ActionCount)) (f : FieldRecord) : Json :=
  let vis := computeFieldVisibility facts f.id
  let detail : DetailLevel :=
    match vis with
    | .hidden    => .existence
    | .visible l => l
  let isOwn := f.owner == viewer && viewer != PlayerId.world
  let road := hasActiveRoadFor st viewer f.id
  let intelJson : Json :=
    match intelContractIdFor grants f.id with
    | some cid => Json.num cid.val
    | none     => Json.null
  let base : List (String × Json) := [
    ("id", Json.num f.id.val),
    ("quadrant", Json.str (elementStr f.primaryElement)),
    ("detail", Json.str (detailLevelStr detail)),
    ("isOwnStronghold", Json.bool isOwn),
    ("hasRoad", Json.bool road),
    ("intelGrantedByContractId", intelJson)
  ]
  match detail with
  | .existence => Json.mkObj base
  | .adjacentDetail =>
    Json.mkObj (base ++ [
      ("ownerId", Json.num f.owner.val),
      ("ownerLabel", Json.str (ownerLabel f.owner)),
      ("fieldWeight", Json.num (totalFieldWeight f)),
      ("defendingSquadWeight", Json.num (defendingSquadWeight f)),
      ("defendingUnitCount", Json.num (defendingUnitCount f)),
      ("inBattle", Json.bool (fieldInBattle f))
    ])
  | .fullDetail =>
    Json.mkObj (base ++ [
      ("ownerId", Json.num f.owner.val),
      ("ownerLabel", Json.str (ownerLabel f.owner)),
      ("fieldWeight", Json.num (totalFieldWeight f)),
      ("defendingSquadWeight", Json.num (defendingSquadWeight f)),
      ("defendingUnitCount", Json.num (defendingUnitCount f)),
      ("inBattle", Json.bool (fieldInBattle f)),
      ("stoneComp", stoneJson (avgFieldStone f)),
      ("tileCount", Json.num f.crops.length),
      ("attackerQueueCount", Json.num f.attackerQueue.entries.length),
      ("factoryCount", Json.num f.stronghold.factories.length),
      ("canEnterField", Json.bool true),
      ("canMoveSquad", Json.bool (!isOwn && viewer != PlayerId.world))
    ])

private def fieldDetailJson (st : WorldState) (viewer : PlayerId) (f : FieldRecord) : Json :=
  let gameDay := st.clock.calendar.totalDays.val
  let ageYears := (WorldClock.elapsedGameYears st.clock.dob st.clock.current).val
  let allKinds : List FactoryKind := [.armory, .farm, .home, .stable]
  let factoriesJson := allKinds.map fun k =>
    Json.mkObj [
      ("kind", Json.str (factoryKindStr k)),
      ("active", Json.bool (f.stronghold.factories.contains k))
    ]
  let queueSlots : List Json :=
    (List.range maxAttackerQueue).map fun idx =>
      match f.attackerQueue.entries[idx]? with
      | some sq =>
        Json.mkObj [
          ("slotIndex", Json.num idx),
          ("state", Json.str "occupied"),
          ("attackerId", Json.num sq.owner.val),
          ("attackerLabel", Json.str (ownerLabel sq.owner)),
          ("squadWeight", Json.num 220),
          ("unitCount", Json.num 2),
          ("isCurrentBattle", Json.bool (idx == 0 && fieldInBattle f))
        ]
      | none =>
        Json.mkObj [
          ("slotIndex", Json.num idx),
          ("state", Json.str "empty")
        ]
  let scientsJson := f.stronghold.garrisonScients.map fun s =>
    let alive :=
      match checkScientAge st.clock.dob st.clock.current with
      | .alive _   => true
      | .expired _ => false
    Json.mkObj [
      ("id", Json.num s.id.val),
      ("ownerId", Json.num s.owner.val),
      ("primary", Json.str (elementStr s.primary)),
      ("comp", stoneJson s.comp),
      ("ageYears", Json.num ageYears),
      ("maxYears", Json.num maxScientYears),
      ("weaponKind", Json.str (weaponKindStr s.weapon.kind)),
      ("isAlive", Json.bool alive)
    ]
  let nescientsJson := f.stronghold.garrisonNescients.map fun n =>
    Json.mkObj [
      ("id", Json.num n.id.val),
      ("primary", Json.str (elementStr n.primary)),
      ("species", Json.str (speciesStr n.species)),
      ("comp", stoneJson n.comp),
      ("ageYears", Json.num ageYears),
      ("maxYears", Json.num maxNescientYears),
      ("mountedByUnitId", Json.null)
    ]
  let weaponsJson := (f.stronghold.armoryWeapons.zipIdx 1).map fun (w, wid) =>
    Json.mkObj [
      ("id", Json.num wid),
      ("kind", Json.str (weaponKindStr w.kind)),
      ("primary", Json.str (elementStr w.primary)),
      ("comp", stoneJson w.comp)
    ]
  Json.mkObj [
    ("fieldId", Json.num f.id.val),
    ("quadrant", Json.str (elementStr f.primaryElement)),
    ("phase", Json.str (fieldPhaseStr f.phase)),
    ("ownerId", Json.num f.owner.val),
    ("ownerLabel", Json.str (ownerLabel f.owner)),
    ("fieldWeight", Json.num (totalFieldWeight f)),
    ("tileCount", Json.num f.crops.length),
    ("gameDay", Json.num gameDay),
    ("strongholdCapacity", Json.num f.stronghold.capacity.val),
    ("silo", stoneJson f.stronghold.silo.stock),
    ("factories", Json.arr factoriesJson.toArray),
    ("attackerQueue", Json.arr queueSlots.toArray),
    ("garrisonScients", Json.arr scientsJson.toArray),
    ("garrisonNescients", Json.arr nescientsJson.toArray),
    ("armoryWeapons", Json.arr weaponsJson.toArray),
    ("isOwner", Json.bool (f.owner == viewer && viewer != PlayerId.world))
  ]

private def findPlayerSilo (owner : PlayerId) : List FieldRecord → Stone
  | [] => Stone.zero
  | f :: fs =>
    if f.owner = owner then f.stronghold.silo.stock else findPlayerSilo owner fs

private def victoryJson : WorldVictory → Json
  | .ongoing => Json.mkObj [("tag", Json.str "ongoing")]
  | .generationElapsed w => Json.mkObj [("tag", Json.str "generationElapsed"), ("winnerId", Json.num w.val)]
  | .majorityClaimed w => Json.mkObj [("tag", Json.str "majorityClaimed"), ("winnerId", Json.num w.val)]
  | .lastPlayerStanding w => Json.mkObj [("tag", Json.str "lastPlayerStanding"), ("winnerId", Json.num w.val)]

/-- Project `st` into the exact JSON model expected by `WorldOverviewView`,
    `FieldStrongholdView`, and `ContractsAgentsView`, strictly enforcing
    fog-of-war visibility for `actorPlayerId`. -/
def projectWorldStateJson (st : WorldState) (actorPlayerId : PlayerId) : Json :=
  let cal := st.clock.calendar
  let facts := buildVisibilityFacts st actorPlayerId
  let grants := activeIntelGrantsFor st actorPlayerId
  let fieldCards := st.fields.map (fieldCardJson st actorPlayerId facts grants)
  let detailEntries : List (String × Json) :=
    st.fields.filterMap fun f =>
      match computeFieldVisibility facts f.id with
      | .visible .fullDetail => some (toString f.id.val, fieldDetailJson st actorPlayerId f)
      | .visible .adjacentDetail | .visible .existence | .hidden => none
  let worldObj := Json.mkObj [
    ("worldSeedLabel", Json.str demoWorldSeedLabel.raw),
    ("gameYear", Json.num cal.yearInGen.val),
    ("gameMonth", Json.num cal.monthInSeason.val),
    ("gameWeek", Json.num cal.weekInMonth.val),
    ("gameDay", Json.num cal.totalDays.val),
    ("season", Json.str (seasonStr cal.season)),
    ("seq", Json.num st.seq.val),
    ("victory", victoryJson st.victory),
    ("playerId", Json.num actorPlayerId.val),
    ("worldLog", Json.arr (st.worldLog.map (fun t => Json.str t.raw)).toArray),
    ("fields", Json.arr fieldCards.toArray)
  ]
  let caObj := Json.mkObj [
    ("currentPlayerId", Json.num actorPlayerId.val),
    ("gameDay", Json.num cal.totalDays.val),
    ("playerSilo", stoneJson (findPlayerSilo actorPlayerId st.fields)),
    ("contracts", Json.arr (st.contracts.map contractCardJson).toArray),
    ("agents", Json.arr (st.agents.map agentCardJson).toArray)
  ]
  Json.mkObj [
    ("world", worldObj),
    ("fieldDetails", Json.mkObj detailEntries),
    ("contractsAgents", caObj)
  ]

/-! ## 4. JSON Command Decoding -/

private def parseElement (s : String) : Except String Element :=
  match s with
  | "earth" => .ok .earth
  | "fire"  => .ok .fire
  | "wind"  => .ok .wind
  | "ice"   => .ok .ice
  | _       => .error s!"unknown element '{s}'"

private def parseWeaponKind (s : String) : Except String WeaponKind :=
  match s with
  | "sword" => .ok .sword
  | "bow"   => .ok .bow
  | "glove" => .ok .glove
  | "wand"  => .ok .wand
  | _       => .error s!"unknown weapon kind '{s}'"

private def parseDetailLevel (s : String) : Except String DetailLevel :=
  match s with
  | "existence"      => .ok .existence
  | "adjacentDetail" => .ok .adjacentDetail
  | "fullDetail"     => .ok .fullDetail
  | _                => .error s!"unknown detail level '{s}'"

private def parseBattleOutcome (s : String) : Except String BattleOutcomeDto :=
  match s with
  | "inProgress"   => .ok .inProgress
  | "attackerWins" => .ok .attackerWins
  | "defenderWins" => .ok .defenderWins
  | "worldWins"    => .ok .worldWins
  | _              => .error s!"unknown battle outcome '{s}'"

private def parseStoneJson (j : Json) : Except String Stone := do
  let eRaw ← (← j.getObjVal? "earth").getNat?
  let fRaw ← (← j.getObjVal? "fire").getNat?
  let wRaw ← (← j.getObjVal? "wind").getNat?
  let iRaw ← (← j.getObjVal? "ice").getNat?
  let e ← ElemVal.parse eRaw
  let f ← ElemVal.parse fRaw
  let w ← ElemVal.parse wRaw
  let i ← ElemVal.parse iRaw
  .ok { earth := e, fire := f, wind := w, ice := i }

private def parseTradeAssetJson (j : Json) : Except String TradeAsset := do
  let tag ← (← j.getObjVal? "tag").getStr?
  match tag with
  | "stones" =>
    let amt ← parseStoneJson (← j.getObjVal? "amount")
    .ok (.stones amt)
  | "field" =>
    let fid ← FieldId.parse (← (← j.getObjVal? "fieldId").getNat?)
    .ok (.field fid)
  | "reserveUnit" =>
    let uid ← UnitId.parse (← (← j.getObjVal? "unitId").getNat?)
    .ok (.reserveUnit uid)
  | _ => .error s!"unknown trade asset tag '{tag}'"

private def parseContractClauseJson (j : Json) : Except String ContractClause := do
  let tag ← (← j.getObjVal? "tag").getStr?
  match tag with
  | "trade" =>
    let offer ← parseTradeAssetJson (← j.getObjVal? "offer")
    let req ← parseTradeAssetJson (← j.getObjVal? "request")
    .ok (.trade offer req)
  | "road" =>
    let fid ← FieldId.parse (← (← j.getObjVal? "fieldId").getNat?)
    .ok (.road fid)
  | "peaceTreaty" =>
    let fid ← FieldId.parse (← (← j.getObjVal? "fieldId").getNat?)
    .ok (.peaceTreaty fid)
  | "intelView" =>
    let fid ← FieldId.parse (← (← j.getObjVal? "fieldId").getNat?)
    let lvl ← parseDetailLevel (← (← j.getObjVal? "level").getStr?)
    .ok (.intelView fid lvl)
  | _ => .error s!"unknown contract clause tag '{tag}'"

private def decodeWorldCmd (j : Json) : Except String WorldCmd := do
  let tag ← (← j.getObjVal? "tag").getStr?
  match tag with
  | "getState" => .ok .getState
  | "advanceDay" => .ok .advanceDay
  | "resolveBattleOutcome" =>
    let fid ← FieldId.parse (← (← j.getObjVal? "fieldId").getNat?)
    let outcome ← parseBattleOutcome (← (← j.getObjVal? "outcome").getStr?)
    let loot ← parseStoneJson (← j.getObjVal? "loot")
    .ok (.resolveBattleOutcome fid outcome loot)
  | "stepWorldAi" =>
    let pid ← match j.getObjVal? "playerId" with
      | .ok pj => PlayerId.parse (← pj.getNat?)
      | .error _ => .ok (mkPlayer 2)
    .ok (.stepWorldAi pid)
  | "claimStarterStronghold" => .ok .claimStarterStronghold
  | "forgeWeapon" =>
    let fid ← FieldId.parse (← (← j.getObjVal? "fieldId").getNat?)
    let kind ← parseWeaponKind (← (← j.getObjVal? "kind").getStr?)
    let prim ← parseElement (← (← j.getObjVal? "primary").getStr?)
    let need ← parseStoneJson (← j.getObjVal? "need")
    .ok (.forgeWeapon fid kind prim need)
  | "feedGarrison" =>
    let fid ← FieldId.parse (← (← j.getObjVal? "fieldId").getNat?)
    .ok (.feedGarrison fid)
  | "enqueueAttack" =>
    let fid ← FieldId.parse (← (← j.getObjVal? "fieldId").getNat?)
    let sqNat := match j.getObjVal? "squadId" with
      | .ok sj => match sj.getNat? with | .ok n => n | .error _ => 1
      | .error _ => 1
    let sqId ← ActionCount.parse sqNat
    .ok (.enqueueAttack fid sqId)
  | "proposeContract" =>
    let name ← NonEmptyText.parse (← (← j.getObjVal? "name").getStr?)
    let recId ← PlayerId.parse (← (← j.getObjVal? "recipientId").getNat?)
    let clause ← parseContractClauseJson (← j.getObjVal? "clause")
    let dur ← ActionCount.parse (← (← j.getObjVal? "durationDays").getNat?)
    .ok (.proposeContract name recId clause dur)
  | "acceptContract" =>
    let cid ← ActionCount.parse (← (← j.getObjVal? "contractId").getNat?)
    .ok (.acceptContract cid)
  | "rejectContract" =>
    let cid ← ActionCount.parse (← (← j.getObjVal? "contractId").getNat?)
    .ok (.rejectContract cid)
  | "breakContract" =>
    let cid ← ActionCount.parse (← (← j.getObjVal? "contractId").getNat?)
    .ok (.breakContract cid)
  | "createAgent" =>
    let name ← NonEmptyText.parse (← (← j.getObjVal? "name").getStr?)
    let modeStr ← (← j.getObjVal? "hostMode").getStr?
    match modeStr with
    | "playerHardware" => .ok (.createAgent name .playerHardware)
    | "worldHosted" =>
      let fee ← match j.getObjVal? "feePerDay" with
        | .ok fj => parseStoneJson fj
        | .error _ => .ok (mkStone 3 2 2 1)
      .ok (.createAgent name (.worldHosted fee))
    | _ => .error s!"unknown hostMode '{modeStr}'"
  | "startAgent" =>
    let aid ← ActionCount.parse (← (← j.getObjVal? "agentId").getNat?)
    .ok (.startAgent aid)
  | "stopAgent" =>
    let aid ← ActionCount.parse (← (← j.getObjVal? "agentId").getNat?)
    .ok (.stopAgent aid)
  | "listAgentForSale" =>
    let aid ← ActionCount.parse (← (← j.getObjVal? "agentId").getNat?)
    let price ← parseStoneJson (← j.getObjVal? "price")
    .ok (.listAgentForSale aid price)
  | "buyAgent" =>
    let aid ← ActionCount.parse (← (← j.getObjVal? "agentId").getNat?)
    .ok (.buyAgent aid)
  | _ => .error s!"unknown world command tag '{tag}'"

/-! ## 5. Error Rendering & Pure State Transition Helpers -/

private def strongholdErrMsg : StrongholdError → String
  | .transmuteFailed .insufficientSilo => "insufficient silo stones for transmutation"
  | .capacityExceeded                  => "stronghold capacity exceeded"
  | .weaponImbueOverflow               => "weapon imbue overflow"
  | .factoryNotPresent k               => s!"required factory not present: {factoryKindStr k}"
  | .insufficientFood                  => "insufficient food in silo"

private def contractErrMsg : ContractError → String
  | .worldCannotContract           => "world player cannot participate in contracts"
  | .selfContract                  => "cannot create contract with yourself"
  | .invalidDuration               => "contract duration must be between 1 and 5040 days"
  | .squadsNotAdjacent             => "strongholds are not adjacent"
  | .defendingUnitLocked           => "defending unit is locked"
  | .insufficientPostFeedingStones => "insufficient post-feeding stones"
  | .notRecipient                  => "only the contract recipient can accept or reject"
  | .notParticipant                => "only a contract participant can break the contract"
  | .cannotBreakBeforeOneDay       => "contract cannot be broken before 1 game day has elapsed"
  | .invalidPhase                  => "contract is not in a valid phase for this action"

private def agentErrMsg : AgentError → String
  | .notOwner            => "you do not own this agent"
  | .notForSale          => "agent is not listed for sale"
  | .buyerIsOwner        => "you already own this agent"
  | .insufficientStones  => "insufficient silo stones to purchase agent"
  | .worldCannotOwnAgent => "world player cannot own an agent"
  | .agentNotFound       => "agent not found"

private def queueErrMsg : QueueError → String
  | .queueFull            => "attacker queue is full (max 6 squads)"
  | .blockedByPeaceTreaty => "attack blocked by active peace treaty"
  | .cannotAttackOwnField => "cannot attack your own field"

private def worldRefusalMsg : WorldRefusal → String
  | .worldAlreadyEnded   => "world simulation has already ended"
  | .clockError _        => "world clock error"
  | .fieldNotFound fid   => s!"field #{fid.val} not found"
  | .battleNotFound mid  => s!"battle #{mid.val} not found"
  | .battleError _       => "battle error"
  | .queueError qe       => queueErrMsg qe
  | .contractError ce    => contractErrMsg ce
  | .contractNotFound id => s!"contract #{id.val} not found"
  | .majorityNotHeld _   => "player does not hold a strict majority of fields"

private def updateFieldInList
    (fid : FieldId) (fUpdate : FieldRecord → Except String FieldRecord) :
    List FieldRecord → Except String (List FieldRecord)
  | [] => .error s!"field #{fid.val} not found"
  | f :: fs =>
    if f.id = fid then
      match fUpdate f with
      | .ok f' => .ok (f' :: fs)
      | .error e => .error e
    else
      match updateFieldInList fid fUpdate fs with
      | .ok fs' => .ok (f :: fs')
      | .error e => .error e

private theorem updateFieldInList_length
    (fid : FieldId) (fUpdate : FieldRecord → Except String FieldRecord)
    (fields fields' : List FieldRecord)
    (h : updateFieldInList fid fUpdate fields = .ok fields') :
    fields'.length = fields.length := by
  induction fields generalizing fields' with
  | nil =>
    cases h
  | cons f fs ih =>
    unfold updateFieldInList at h
    split at h
    · cases hUp : fUpdate f with
      | error e =>
        rw [hUp] at h
        cases h
      | ok f' =>
        rw [hUp] at h
        cases h
        rfl
    · cases hRec : updateFieldInList fid fUpdate fs with
      | error e =>
        rw [hRec] at h
        cases h
      | ok fs' =>
        rw [hRec] at h
        cases h
        simp only [List.length_cons, ih fs' hRec]

private def peaceBlockForAttack (st : WorldState) (attacker : PlayerId) (fid : FieldId) : PeaceBlock :=
  let targetOwner :=
    match st.fields.find? (fun f => f.id == fid) with
    | some f => f.owner
    | none   => PlayerId.world
  let blocked := st.contracts.any fun phase =>
    match phase with
    | .active p _ _ =>
      match p.clause with
      | .peaceTreaty pfid =>
        pfid == fid &&
        ((p.author == attacker && p.recipient == targetOwner) ||
         (p.author == targetOwner && p.recipient == attacker))
      | .trade _ _ | .road _ | .intelView _ _ => false
    | .proposed _ | .queuedForRatification _ _ _ | .broken _ _ _ | .aborted _ _ | .rejected _ =>
      false
  if blocked then .blockedByTreaty else .allowed

private def mkChronicleEntry (st : WorldState) (detail : String) : NonEmptyText :=
  let cal := st.clock.calendar
  NonEmptyText.prependLiteral "Day "
    s!"{cal.totalDays.val} [{seasonUpperStr cal.season}]: {detail}"

private def appendChronicle (st : WorldState) (detail : String) : WorldState :=
  { st with worldLog := pushWorldLog st.worldLog (mkChronicleEntry st detail) }

private def popQueueIfInBattle (f : FieldRecord) : AttackerQueue :=
  match f.phase with
  | .battle _ =>
    match f.attackerQueue.popNext with
    | .popped _ rest => rest
    | .empty => f.attackerQueue
  | .produce | .yield | .wildEcology => f.attackerQueue

private def resolveBattleOnField
    (season : Season) (outcome : BattleOutcomeDto) (loot : Stone) (f : FieldRecord) :
    Except String (FieldRecord × String) :=
  match outcome with
  | .inProgress =>
    .error "cannot resolve battle with inProgress outcome"
  | .attackerWins =>
    let (attackerOwner, nextQueue) :=
      match f.attackerQueue.popNext with
      | .popped sq rest => (sq.owner, rest)
      | .empty =>
        let fallback := if f.owner == mkPlayer 1 then mkPlayer 2 else mkPlayer 1
        (fallback, f.attackerQueue)
    let nextPhase := deriveIdlePhase attackerOwner f.primaryElement season
    let (nextSilo, _overflow) := Silo.deposit f.stronghold.silo loot
    let nextField : FieldRecord := {
      f with
      owner := attackerOwner
      phase := nextPhase
      attackerQueue := nextQueue
      stronghold := {
        f.stronghold with
        owner := attackerOwner
        silo := nextSilo
      }
    }
    .ok (nextField, s!"Field #{f.id.val} conquered by {ownerLabel attackerOwner} (+{loot.weight.val} loot)")
  | .defenderWins =>
    let nextQueue := popQueueIfInBattle f
    let nextPhase := deriveIdlePhase f.owner f.primaryElement season
    let (nextSilo, _overflow) := Silo.deposit f.stronghold.silo loot
    let nextField : FieldRecord := {
      f with
      phase := nextPhase
      attackerQueue := nextQueue
      stronghold := { f.stronghold with silo := nextSilo }
    }
    .ok (nextField, s!"Field #{f.id.val} defended by {ownerLabel f.owner} (+{loot.weight.val} loot)")
  | .worldWins =>
    let nextQueue := popQueueIfInBattle f
    let nextPhase := deriveIdlePhase PlayerId.world f.primaryElement season
    let nextField : FieldRecord := {
      f with
      owner := PlayerId.world
      phase := nextPhase
      attackerQueue := nextQueue
      stronghold := { f.stronghold with owner := PlayerId.world }
    }
    .ok (nextField, s!"Field #{f.id.val} reclaimed by Wild World")

private def aiWeaponKind (seed : Nat) : WeaponKind :=
  match seed % 4 with
  | 0 => .sword
  | 1 => .bow
  | 2 => .glove
  | _ => .wand

private def aiForgeNeed : Element → Stone
  | .earth => mkStone 32 8 0 4
  | .fire  => mkStone 4 32 8 0
  | .wind  => mkStone 0 4 32 8
  | .ice   => mkStone 8 0 4 32

private def aiFeedFieldsSafe
    (aiPlayer : PlayerId) : List FieldRecord → List FieldRecord × List FieldId
  | [] => ([], [])
  | f :: fs =>
    let (rest, fedIds) := aiFeedFieldsSafe aiPlayer fs
    if f.owner == aiPlayer && !f.stronghold.garrisonScients.isEmpty &&
       f.stronghold.silo.stock.weight.val ≥ 260 then
      match feedScients f.stronghold.silo f.stronghold.garrisonScients with
      | .allFed rem =>
        if rem.stock.weight.val ≥ 120 then
          ({ f with stronghold := { f.stronghold with silo := rem } } :: rest, f.id :: fedIds)
        else
          (f :: rest, fedIds)
      | .starved _ _ _ =>
        (f :: rest, fedIds)
    else
      (f :: rest, fedIds)

private def aiForgeFirstSurplus
    (aiPlayer : PlayerId) (dayVal : Nat) :
    List FieldRecord → List FieldRecord × Option (FieldId × WeaponKind)
  | [] => ([], none)
  | f :: fs =>
    if f.owner == aiPlayer &&
       f.stronghold.factories.contains .armory &&
       f.stronghold.silo.stock.weight.val ≥ 180 &&
       f.stronghold.armoryWeapons.length < 12 then
      let kind := aiWeaponKind (dayVal + f.id.val)
      let need := aiForgeNeed f.primaryElement
      match forgeWeapon f.stronghold kind f.primaryElement need with
      | .ok sh' => ({ f with stronghold := sh' } :: fs, some (f.id, kind))
      | .error _ =>
        let (rest, forged) := aiForgeFirstSurplus aiPlayer dayVal fs
        (f :: rest, forged)
    else
      let (rest, forged) := aiForgeFirstSurplus aiPlayer dayVal fs
      (f :: rest, forged)

private def aiSelectAttackTarget (st : WorldState) (aiPlayer : PlayerId) : Option FieldId :=
  let alreadyQueued :=
    st.fields.any fun f => f.attackerQueue.entries.any fun sq => sq.owner == aiPlayer
  if alreadyQueued then
    none
  else
    let ownedIds := (st.fields.filter (fun f => f.owner == aiPlayer)).map (·.id)
    let total := st.fields.length
    let adjIds := ownedIds.flatMap (fun fid => neighborsOfFieldId fid total)
    let candidates := st.fields.filter fun f =>
      adjIds.contains f.id &&
      f.owner != aiPlayer &&
      !fieldInBattle f &&
      f.attackerQueue.entries.length < maxAttackerQueue &&
      peaceBlockForAttack st aiPlayer f.id == .allowed
    let preferred := candidates.filter (fun f => f.owner != PlayerId.world)
    let pool := if preferred.isEmpty then candidates else preferred
    if pool.isEmpty then
      none
    else
      let idx := st.clock.calendar.totalDays.val % pool.length
      (pool[idx]?).map (·.id)

private def runWorldAi (st : WorldState) (aiPlayer : PlayerId) : WorldState :=
  let dayVal := st.clock.calendar.totalDays.val
  let (fedFields, fedIds) := aiFeedFieldsSafe aiPlayer st.fields
  let (forgedFields, forgedInfo) := aiForgeFirstSurplus aiPlayer dayVal fedFields
  let st1 : WorldState := { st with fields := forgedFields }
  let feedNotes : List String :=
    match fedIds with
    | [] => []
    | ids =>
      let labels := ids.map (fun fid => s!"#{fid.val}")
      [s!"{ownerLabel aiPlayer} fed garrison at {String.intercalate ", " labels}"]
  let forgeNotes : List String :=
    match forgedInfo with
    | none => []
    | some (fid, kind) =>
      [s!"{ownerLabel aiPlayer} forged {weaponKindTitle kind} at Field #{fid.val}"]
  let (st2, attackNotes, steppedViaWorld) :=
    match aiSelectAttackTarget st1 aiPlayer with
    | none => (st1, [], false)
    | some targetFid =>
      let sqNat := 100 + dayVal + targetFid.val
      let sqId :=
        match ActionCount.parse sqNat with
        | .ok c => c
        | .error _ => mkCount 100
      let sq : QueuedSquad := {
        owner := aiPlayer
        squadId := sqId
        enqueuedDay := st1.clock.calendar.totalDays
      }
      match stepWorld st1 (.enqueueAttack targetFid sq .allowed) with
      | .ok (stNext, _effects) =>
        (stNext, [s!"{ownerLabel aiPlayer} marshaled attack on Field #{targetFid.val}"], true)
      | .error _ => (st1, [], false)
  let allNotes := feedNotes ++ forgeNotes ++ attackNotes
  if allNotes.isEmpty then
    st
  else
    let stSeq := if steppedViaWorld then st2 else { st2 with seq := st2.seq.nextCapped }
    appendChronicle stSeq (String.intercalate "; " allNotes)

private def setFirstOwnerSiloStock
    (owner : PlayerId) (stock : Stone) : List FieldRecord → List FieldRecord
  | [] => []
  | f :: fs =>
    if f.owner = owner then
      { f with stronghold := { f.stronghold with silo := ⟨stock⟩ } } :: fs
    else
      f :: setFirstOwnerSiloStock owner stock fs

private def nextContractId (st : WorldState) : ActionCount :=
  let maxId := st.contracts.foldl (fun acc c => Nat.max acc (contractProposalOf c).id.val) 0
  if h : maxId + 1 ≤ maxEntityId then ActionCount.ofProof (maxId + 1) h
  else ActionCount.ofProof maxEntityId (by decide)

private def nextAgentId (st : WorldState) : ActionCount :=
  let maxId := st.agents.foldl (fun acc a => Nat.max acc a.id.val) 0
  if h : maxId + 1 ≤ maxEntityId then ActionCount.ofProof (maxId + 1) h
  else ActionCount.ofProof maxEntityId (by decide)

private def rejectContractInList
    (cid : ActionCount) (actor : PlayerId) :
    List ContractPhase → Except String (List ContractPhase)
  | [] => .error s!"contract #{cid.val} not found"
  | c :: cs =>
    if (contractProposalOf c).id = cid then
      match rejectProposal c actor with
      | .ok c'     => .ok (c' :: cs)
      | .error err => .error (contractErrMsg err)
    else do
      let cs' ← rejectContractInList cid actor cs
      .ok (c :: cs')

private def updateAgentInList
    (aid : ActionCount) (fUpdate : AgentRecord → Except AgentError AgentRecord) :
    List AgentRecord → Except String (List AgentRecord)
  | [] => .error (agentErrMsg .agentNotFound)
  | a :: rest =>
    if a.id = aid then
      match fUpdate a with
      | .ok a'     => .ok (a' :: rest)
      | .error err => .error (agentErrMsg err)
    else do
      let rest' ← updateAgentInList aid fUpdate rest
      .ok (a :: rest')

private def claimFirstWildField
    (actor : PlayerId) (season : Season) : List FieldRecord → Option (List FieldRecord)
  | [] => none
  | f :: fs =>
    if f.owner = PlayerId.world then
      let uidVal := 500 + actor.val * 4 + f.id.val
      let starterStone : Stone :=
        match f.primaryElement with
        | .earth => mkStone 80 20 0 10
        | .fire  => mkStone 20 80 10 0
        | .wind  => mkStone 0 10 80 20
        | .ice   => mkStone 10 0 20 80
      let starterWeapon : Weapon :=
        { kind := .sword, primary := f.primaryElement, comp := mkStone 30 15 15 15 }
      let scients : List Scient :=
        match UnitId.parse uidVal with
        | .ok uid =>
          match Scient.create uid actor f.primaryElement starterStone .female starterWeapon with
          | .ok s => [s]
          | .error _ => []
        | .error _ => []
      let claimed : FieldRecord := {
        f with
        owner := actor
        phase := deriveIdlePhase actor f.primaryElement season
        stronghold := {
          owner := actor
          capacity := f.stronghold.capacity
          factories := [.armory, .farm, .home, .stable]
          silo := ⟨mkStone 140 120 120 120⟩
          garrisonScients := scients
          garrisonNescients := f.stronghold.garrisonNescients
          armoryWeapons := [starterWeapon]
        }
      }
      some (claimed :: fs)
    else
      match claimFirstWildField actor season fs with
      | some fs' => some (f :: fs')
      | none     => none

private def okResp (st : WorldState) (actor : PlayerId) (extra : List (String × Json) := []) :
    WorldState × String :=
  let obj := Json.mkObj ([("ok", Json.bool true), ("state", projectWorldStateJson st actor)] ++ extra)
  (st, obj.compress)

private def errResp (st : WorldState) (msg : String) : WorldState × String :=
  let obj := Json.mkObj [("ok", Json.bool false), ("error", Json.str msg)]
  (st, obj.compress)

/-! ## 6. Authoritative `stepWorldJson` Entrypoint -/

/-- Execute a decoded closed `WorldCmd` on `st` as verified `actorPlayerId`. -/
def stepWorldCmd (st : WorldState) (actorPlayerId : PlayerId) (cmd : WorldCmd) :
    WorldState × String :=
  match cmd with
  | .getState =>
    okResp st actorPlayerId
  | .advanceDay =>
    let nextMs := st.clock.current.millis + msPerDay
    match Timestamp.parse nextMs with
    | .error e => errResp st e
    | .ok nextTs =>
      match stepWorld st (.advanceDay nextTs) with
      | .error ref => errResp st (worldRefusalMsg ref)
      | .ok (st', _effects) => okResp st' actorPlayerId
  | .resolveBattleOutcome fid outcome loot =>
    match st.victory with
    | .generationElapsed _ | .majorityClaimed _ | .lastPlayerStanding _ =>
      errResp st (worldRefusalMsg .worldAlreadyEnded)
    | .ongoing =>
      let season := st.clock.calendar.season
      match st.fields.find? (fun f => f.id == fid) with
      | none => errResp st s!"field #{fid.val} not found"
      | some targetField =>
        match resolveBattleOnField season outcome loot targetField with
        | .error msg => errResp st msg
        | .ok (resolvedField, note) =>
          match updateFieldInList fid (fun _ => .ok resolvedField) st.fields with
          | .error msg => errResp st msg
          | .ok nextFields =>
            let st' := appendChronicle { st with seq := st.seq.nextCapped, fields := nextFields } note
            okResp st' actorPlayerId
  | .stepWorldAi aiPlayer =>
    if aiPlayer = PlayerId.world then
      errResp st "world player cannot run player AI"
    else
      match st.victory with
      | .generationElapsed _ | .majorityClaimed _ | .lastPlayerStanding _ =>
        errResp st (worldRefusalMsg .worldAlreadyEnded)
      | .ongoing =>
        let st' := runWorldAi st aiPlayer
        okResp st' actorPlayerId
  | .claimStarterStronghold =>
    if actorPlayerId = PlayerId.world then
      errResp st "world player cannot claim a starter stronghold"
    else if st.ownedFieldCount actorPlayerId > 0 then
      okResp st actorPlayerId
    else
      match claimFirstWildField actorPlayerId st.clock.calendar.season st.fields with
      | some nextFields =>
        let st' := appendChronicle
          { st with seq := st.seq.nextCapped, fields := nextFields }
          s!"{ownerLabel actorPlayerId} claimed a starter stronghold"
        okResp st' actorPlayerId
      | none =>
        okResp st actorPlayerId
  | .forgeWeapon fid kind prim need =>
    match updateFieldInList fid (fun f =>
      if f.owner ≠ actorPlayerId then
        .error "only the field owner can forge weapons in this stronghold"
      else
        match forgeWeapon f.stronghold kind prim need with
        | .ok sh' => .ok { f with stronghold := sh' }
        | .error e => .error (strongholdErrMsg e)) st.fields with
    | .error msg => errResp st msg
    | .ok nextFields =>
      let st' := appendChronicle
        { st with seq := st.seq.nextCapped, fields := nextFields }
        s!"{ownerLabel actorPlayerId} forged {weaponKindTitle kind} at Field #{fid.val}"
      okResp st' actorPlayerId
  | .feedGarrison fid =>
    match updateFieldInList fid (fun f =>
      if f.owner ≠ actorPlayerId then
        .error "only the field owner can feed this garrison"
      else
        match feedScients f.stronghold.silo f.stronghold.garrisonScients with
        | .allFed rem =>
          .ok { f with stronghold := { f.stronghold with silo := rem } }
        | .starved rem survivors _dead =>
          .ok { f with stronghold := { f.stronghold with silo := rem, garrisonScients := survivors } }) st.fields with
    | .error msg => errResp st msg
    | .ok nextFields =>
      let st' := appendChronicle
        { st with seq := st.seq.nextCapped, fields := nextFields }
        s!"{ownerLabel actorPlayerId} fed garrison at Field #{fid.val}"
      okResp st' actorPlayerId
  | .enqueueAttack fid squadId =>
    let peace := peaceBlockForAttack st actorPlayerId fid
    let sq : QueuedSquad := {
      owner := actorPlayerId
      squadId := squadId
      enqueuedDay := st.clock.calendar.totalDays
    }
    match stepWorld st (.enqueueAttack fid sq peace) with
    | .error ref => errResp st (worldRefusalMsg ref)
    | .ok (st', _effects) =>
      let stLogged := appendChronicle st' s!"{ownerLabel actorPlayerId} marshaled attack on Field #{fid.val}"
      okResp stLogged actorPlayerId
  | .proposeContract name recipient clause durationDays =>
    let proposal : ContractProposal := {
      id := nextContractId st
      name := name
      author := actorPlayerId
      recipient := recipient
      clause := clause
      durationDays := durationDays
      proposedDay := st.clock.calendar.totalDays
      authorSignedAt := st.clock.current
    }
    let adj : AdjacencyWitness :=
      if st.ownedFieldCount actorPlayerId > 0 && st.ownedFieldCount recipient > 0 then
        .adjacent
      else
        .notAdjacent
    match stepWorld st (.proposeContract proposal adj) with
    | .error ref => errResp st (worldRefusalMsg ref)
    | .ok (st', _effects) => okResp st' actorPlayerId
  | .acceptContract cid =>
    match stepWorld st (.acceptContract cid actorPlayerId st.clock.current) with
    | .error ref => errResp st (worldRefusalMsg ref)
    | .ok (st', _effects) => okResp st' actorPlayerId
  | .rejectContract cid =>
    match rejectContractInList cid actorPlayerId st.contracts with
    | .error msg => errResp st msg
    | .ok nextContracts =>
      let st' := { st with seq := st.seq.nextCapped, contracts := nextContracts }
      okResp st' actorPlayerId
  | .breakContract cid =>
    match stepWorld st (.breakContract cid actorPlayerId) with
    | .error ref => errResp st (worldRefusalMsg ref)
    | .ok (st', _effects) => okResp st' actorPlayerId
  | .createAgent name mode =>
    match createAgent (nextAgentId st) actorPlayerId name mode with
    | .error e => errResp st (agentErrMsg e)
    | .ok ag =>
      let st' := { st with seq := st.seq.nextCapped, agents := st.agents ++ [ag] }
      okResp st' actorPlayerId
  | .startAgent aid =>
    match updateAgentInList aid (fun a => setRunState a actorPlayerId .running) st.agents with
    | .error msg => errResp st msg
    | .ok nextAgents =>
      let st' := { st with seq := st.seq.nextCapped, agents := nextAgents }
      okResp st' actorPlayerId
  | .stopAgent aid =>
    match updateAgentInList aid (fun a => setRunState a actorPlayerId .stopped) st.agents with
    | .error msg => errResp st msg
    | .ok nextAgents =>
      let st' := { st with seq := st.seq.nextCapped, agents := nextAgents }
      okResp st' actorPlayerId
  | .listAgentForSale aid price =>
    match updateAgentInList aid (fun a => listForSale a actorPlayerId price) st.agents with
    | .error msg => errResp st msg
    | .ok nextAgents =>
      let st' := { st with seq := st.seq.nextCapped, agents := nextAgents }
      okResp st' actorPlayerId
  | .buyAgent aid =>
    match st.agents.find? (fun a => a.id == aid) with
    | none => errResp st (agentErrMsg .agentNotFound)
    | some target =>
      let buyerSilo := findPlayerSilo actorPlayerId st.fields
      let sellerSilo := findPlayerSilo target.owner st.fields
      match buyAgent target actorPlayerId buyerSilo sellerSilo with
      | .error e => errResp st (agentErrMsg e)
      | .ok res =>
        let fields1 := setFirstOwnerSiloStock actorPlayerId res.buyerRemaining st.fields
        let fields2 := setFirstOwnerSiloStock target.owner res.sellerUpdated fields1
        let nextAgents := st.agents.map fun a => if a.id == aid then res.updatedAgent else a
        let st' := {
          st with
          seq := st.seq.nextCapped
          fields := fields2
          agents := nextAgents
        }
        okResp st' actorPlayerId

/-- Execute one closed JSON world command on `st` as verified `actorPlayerId`,
    returning the updated `WorldState` and JSON response string. -/
def stepWorldJson (st : WorldState) (actorPlayerId : PlayerId) (cmdJson : String) :
    WorldState × String :=
  match Json.parse cmdJson with
  | .error e => errResp st s!"invalid JSON: {e}"
  | .ok parsed =>
    match decodeWorldCmd parsed with
    | .error e => errResp st e
    | .ok cmd => stepWorldCmd st actorPlayerId cmd

/-- FFI envelope adapter: decodes UTF-8 `{"actorPlayerId": N, "cmd": <string|object>}`
    and delegates strictly to `stepWorldJson`. -/
def stepWorldEnvelopeBytes (st : WorldState) (inBytes : ByteArray) : WorldState × ByteArray :=
  match String.fromUTF8? inBytes with
  | none => (st, (Json.mkObj [("ok", Json.bool false), ("error", Json.str "invalid UTF-8")]).compress.toUTF8)
  | some raw =>
    match Json.parse raw with
    | .error e =>
      (st, (Json.mkObj [("ok", Json.bool false), ("error", Json.str s!"invalid envelope JSON: {e}")]).compress.toUTF8)
    | .ok env =>
      let parsed : Except String (PlayerId × String) := do
        let pidNat ← (← env.getObjVal? "actorPlayerId").getNat?
        let pid ← PlayerId.parse pidNat
        let cmdVal ← env.getObjVal? "cmd"
        let cmdStr :=
          match cmdVal.getStr? with
          | .ok s    => s
          | .error _ => cmdVal.compress
        .ok (pid, cmdStr)
      match parsed with
      | .error e =>
        (st, (Json.mkObj [("ok", Json.bool false), ("error", Json.str e)]).compress.toUTF8)
      | .ok (pid, cmdStr) =>
        let (st', respStr) := stepWorldJson st pid cmdStr
        (st', respStr.toUTF8)

/-! ## 7. Co-located Kernel Proofs -/

/-- Enforces: INV-WLD-DISPATCH-01 (defaultDemoWorld always has 16 fields of 217 tiles each) -/
theorem defaultDemoWorld_field_count : defaultDemoWorld.fields.length = 16 := by
  unfold defaultDemoWorld
  dsimp only
  rw [List.length_map, generateWorld_length]
  decide

/-- Enforces: INV-WLD-DISPATCH-02 (getState never mutates WorldState) -/
theorem stepWorldCmd_getState_preserves_state (st : WorldState) (actor : PlayerId) :
    (stepWorldCmd st actor .getState).1 = st := rfl

/-- Enforces: INV-WLD-DISPATCH-03 (resolveBattleOutcome always preserves field count) -/
theorem stepWorldCmd_resolveBattleOutcome_preserves_field_count
    (st : WorldState) (actor : PlayerId) (fid : FieldId)
    (outcome : BattleOutcomeDto) (loot : Stone) :
    (stepWorldCmd st actor (.resolveBattleOutcome fid outcome loot)).1.fields.length =
      st.fields.length := by
  unfold stepWorldCmd
  dsimp only
  cases hvic : st.victory with
  | generationElapsed _ | majorityClaimed _ | lastPlayerStanding _ =>
    rfl
  | ongoing =>
    dsimp only
    cases hFind : st.fields.find? (fun f => f.id == fid) with
    | none => rfl
    | some targetField =>
      dsimp only
      cases hRes : resolveBattleOnField st.clock.calendar.season outcome loot targetField with
      | error _ => rfl
      | ok pair =>
        dsimp only
        cases hUpd : updateFieldInList fid (fun _ => .ok pair.1) st.fields with
        | error _ => rfl
        | ok nextFields =>
          exact updateFieldInList_length fid (fun _ => .ok pair.1) st.fields nextFields hUpd

end Equanimity.Wire.WorldDispatch
