import Equanimity.Types.Values
import Equanimity.Algebra
import Equanimity.Hex
import Equanimity.Wire.Schema

/-!
  Proof-carrying unit models, deterministic combat stats, and raw impact
  calculations (`Equanimity.Units`).
  Reuses `Equanimity.Algebra.Element`, `Equanimity.Algebra.Stone`,
  `Equanimity.Hex.Direction`, `Equanimity.Hex.HexCube`,
  `Equanimity.Hex.NescientFootprint`, and `Equanimity.Wire.WeaponKind`.
-/

namespace Equanimity.Units

open Equanimity.Types.Values
open Equanimity.Algebra
open Equanimity.Hex
open Equanimity.Wire

/-! ## 1. Damage Mode, Weapons, Sex & Nescient Species -/

/-- Concept: Every DamageMode is a closed combat damage channel distinguishing physical from magic impacts. -/
inductive DamageMode where
  | physical
  | magic
  deriving Repr, BEq, DecidableEq

/-- Map each wire weapon kind to its combat damage mode (`sword`/`bow` physical, `glove`/`wand` magic). -/
def WeaponKind.damageMode : WeaponKind → DamageMode
  | .sword => .physical
  | .bow   => .physical
  | .glove => .magic
  | .wand  => .magic

/-- Concept: Every Weapon is an imbuable elemental tool paired with a weapon kind and primary element. -/
structure Weapon where
  kind    : WeaponKind
  primary : Element
  comp    : Stone
  deriving Repr, BEq, DecidableEq

/-- Concept: Every UnitSex is a closed biological sex classification for Scients and Nescients. -/
inductive UnitSex where
  | female
  | male
  deriving Repr, BEq, DecidableEq

/-- Concept: Every NescientSpecies is a closed classification of the eight Nescient species derived from primary element and orthogonal presence. -/
inductive NescientSpecies where
  | avalanche
  | magma
  | firestorm
  | forestfire
  | icestorm
  | permafrost
  | blizzard
  | pyrocumulus
  deriving Repr, BEq, DecidableEq

namespace NescientSpecies

/-- Deterministically classify a Nescient species from its primary element and stone composition (BTEQ 2.5). -/
def classify (primary : Element) (comp : Stone) : NescientSpecies :=
  match primary with
  | .earth => if comp.fire.val = 0 then .avalanche else .magma
  | .fire  => if comp.earth.val = 0 then .firestorm else .forestfire
  | .ice   => if comp.earth.val = 0 then .icestorm else .permafrost
  | .wind  => if comp.fire.val = 0 then .blizzard else .pyrocumulus

/-- Map each Nescient species to its combat damage mode. -/
def damageMode : NescientSpecies → DamageMode
  | .avalanche   => .physical
  | .magma       => .physical
  | .firestorm   => .physical
  | .forestfire  => .physical
  | .icestorm    => .magic
  | .permafrost  => .magic
  | .blizzard    => .magic
  | .pyrocumulus => .magic

end NescientSpecies

/-! ## 2. Proof-Carrying Unit Types & BattleUnit Sum -/

/-- Concept: Every UnitError is a closed failure reason when constructing a Scient or Nescient violates elemental composition rules. -/
inductive UnitError where
  | primaryZero
  | oppositeNonZero
  | scientOrthTooHigh
  | nescientBothOrthNonZero
  | nescientOrthExceedsPrimary
  deriving Repr, BEq, DecidableEq

/-- Concept: Every Scient is a proof-carrying 1-hex player-controlled unit satisfying elemental composition invariants. -/
structure Scient where
  id           : UnitId
  owner        : PlayerId
  primary      : Element
  comp         : Stone
  sex          : UnitSex
  weapon       : Weapon
  primaryPos   : 1 ≤ (comp.get primary).val
  oppZero      : (comp.get primary.opp).val = 0
  orthLeftCap  : 2 * (comp.get primary.orthLeft).val ≤ (comp.get primary).val
  orthRightCap : 2 * (comp.get primary.orthRight).val ≤ (comp.get primary).val
  deriving Repr, DecidableEq

namespace Scient

instance : BEq Scient :=
  ⟨fun a b =>
    a.id == b.id && a.owner == b.owner && a.primary == b.primary &&
    a.comp == b.comp && a.sex == b.sex && a.weapon == b.weapon⟩

/-- Smart constructor enforcing Scient elemental composition constraints fail-closed. -/
def create
    (id : UnitId) (owner : PlayerId) (primary : Element)
    (comp : Stone) (sex : UnitSex) (weapon : Weapon) : Except UnitError Scient := do
  let hPos : PLift (1 ≤ (comp.get primary).val) ←
    if h : 1 ≤ (comp.get primary).val then .ok ⟨h⟩ else .error .primaryZero
  let hOpp : PLift ((comp.get primary.opp).val = 0) ←
    if h : (comp.get primary.opp).val = 0 then .ok ⟨h⟩ else .error .oppositeNonZero
  let hLeft : PLift (2 * (comp.get primary.orthLeft).val ≤ (comp.get primary).val) ←
    if h : 2 * (comp.get primary.orthLeft).val ≤ (comp.get primary).val then .ok ⟨h⟩
    else .error .scientOrthTooHigh
  let hRight : PLift (2 * (comp.get primary.orthRight).val ≤ (comp.get primary).val) ←
    if h : 2 * (comp.get primary.orthRight).val ≤ (comp.get primary).val then .ok ⟨h⟩
    else .error .scientOrthTooHigh
  .ok {
    id           := id
    owner        := owner
    primary      := primary
    comp         := comp
    sex          := sex
    weapon       := weapon
    primaryPos   := hPos.down
    oppZero      := hOpp.down
    orthLeftCap  := hLeft.down
    orthRightCap := hRight.down
  }

end Scient

/-- Concept: Every Nescient is a proof-carrying 4-hex animal unit satisfying elemental composition invariants and species classification. -/
structure Nescient where
  id            : UnitId
  owner         : PlayerId
  primary       : Element
  comp          : Stone
  sex           : UnitSex
  species       : NescientSpecies
  primaryPos    : 1 ≤ (comp.get primary).val
  oppZero       : (comp.get primary.opp).val = 0
  atMostOneOrth : (comp.get primary.orthLeft).val = 0 ∨ (comp.get primary.orthRight).val = 0
  orthLeftCap   : (comp.get primary.orthLeft).val ≤ (comp.get primary).val
  orthRightCap  : (comp.get primary.orthRight).val ≤ (comp.get primary).val
  deriving Repr, DecidableEq

namespace Nescient

instance : BEq Nescient :=
  ⟨fun a b =>
    a.id == b.id && a.owner == b.owner && a.primary == b.primary &&
    a.comp == b.comp && a.sex == b.sex && a.species == b.species⟩

/-- Smart constructor enforcing Nescient elemental composition constraints and classifying its species deterministically. -/
def create
    (id : UnitId) (owner : PlayerId) (primary : Element)
    (comp : Stone) (sex : UnitSex) : Except UnitError Nescient := do
  let hPos : PLift (1 ≤ (comp.get primary).val) ←
    if h : 1 ≤ (comp.get primary).val then .ok ⟨h⟩ else .error .primaryZero
  let hOpp : PLift ((comp.get primary.opp).val = 0) ←
    if h : (comp.get primary.opp).val = 0 then .ok ⟨h⟩ else .error .oppositeNonZero
  let hOneOrth : PLift ((comp.get primary.orthLeft).val = 0 ∨ (comp.get primary.orthRight).val = 0) ←
    if h : (comp.get primary.orthLeft).val = 0 ∨ (comp.get primary.orthRight).val = 0 then .ok ⟨h⟩
    else .error .nescientBothOrthNonZero
  let hLeft : PLift ((comp.get primary.orthLeft).val ≤ (comp.get primary).val) ←
    if h : (comp.get primary.orthLeft).val ≤ (comp.get primary).val then .ok ⟨h⟩
    else .error .nescientOrthExceedsPrimary
  let hRight : PLift ((comp.get primary.orthRight).val ≤ (comp.get primary).val) ←
    if h : (comp.get primary.orthRight).val ≤ (comp.get primary).val then .ok ⟨h⟩
    else .error .nescientOrthExceedsPrimary
  .ok {
    id            := id
    owner         := owner
    primary       := primary
    comp          := comp
    sex           := sex
    species       := NescientSpecies.classify primary comp
    primaryPos    := hPos.down
    oppZero       := hOpp.down
    atMostOneOrth := hOneOrth.down
    orthLeftCap   := hLeft.down
    orthRightCap  := hRight.down
  }

end Nescient

/-- Concept: Every BattleUnit is a closed combatant entity that is a Scient, a wild Nescient, or a Scient mounted on a Nescient. -/
inductive BattleUnit where
  | scient (u : Scient)
  | wildNescient (n : Nescient)
  | mounted (rider : Scient) (mount : Nescient)
  deriving Repr, BEq, DecidableEq

namespace BattleUnit

/-- Combatant identifier: uses the mount's id when a Scient is mounted on a Nescient. -/
def id : BattleUnit → UnitId
  | .scient u       => u.id
  | .wildNescient n => n.id
  | .mounted _r m   => m.id

/-- Controlling player identifier: uses the rider's owner when mounted. -/
def owner : BattleUnit → PlayerId
  | .scient u       => u.owner
  | .wildNescient n => n.owner
  | .mounted r _m   => r.owner

/-- Active primary element used for stats and combat resolution. -/
def primary : BattleUnit → Element
  | .scient u       => u.primary
  | .wildNescient n => n.primary
  | .mounted _r m   => m.primary

/-- Active elemental composition stone used for stats and defense. -/
def comp : BattleUnit → Stone
  | .scient u       => u.comp
  | .wildNescient n => n.comp
  | .mounted _r m   => m.comp

/-- Total stone weight of the active unit body. -/
def weight (u : BattleUnit) : WeightVal :=
  u.comp.weight

/-- Damage mode of the unit's equipped weapon (for Scients) or species (for Nescients/mounted). -/
def damageMode : BattleUnit → DamageMode
  | .scient u       => WeaponKind.damageMode u.weapon.kind
  | .wildNescient n => n.species.damageMode
  | .mounted _r m   => m.species.damageMode

/-- Elemental stone contributing as the weapon: the equipped weapon for Scients, or the Nescient's own body otherwise. -/
def weaponComp : BattleUnit → Stone
  | .scient u       => u.weapon.comp
  | .wildNescient n => n.comp
  | .mounted _r m   => m.comp

/-- Every `BattleUnit` has a strictly positive active primary element component. -/
theorem primaryPos (u : BattleUnit) : 1 ≤ (u.comp.get u.primary).val := by
  cases u with
  | scient s       => exact s.primaryPos
  | wildNescient n => exact n.primaryPos
  | mounted _r m   => exact m.primaryPos

end BattleUnit

/-! ## 3. Deterministic Combat Stats (`UnitStats`) -/

/-- Concept: Every UnitStats is a record of bounded derived combat stats and maximum HP for a unit. -/
structure UnitStats where
  p     : StatVal
  m     : StatVal
  atk   : StatVal
  defe  : StatVal
  pdef  : StatVal
  patk  : StatVal
  matk  : StatVal
  mdef  : StatVal
  maxHp : StatVal
  deriving Repr, BEq, DecidableEq

private theorem stone_get_le_weight (s : Stone) (e : Element) :
    (s.get e).val ≤ s.weight.val := by
  cases e <;> simp only [Stone.get, Stone.weight_val] <;> omega

private def computeUnitStats
    (comp : Stone) (atkWeightMult hpMult : Nat)
    (hAtkMult : atkWeightMult ≤ 4) (hHpMult : hpMult ≤ 16) : UnitStats :=
  let e := comp.earth.val
  let f := comp.fire.val
  let w := comp.wind.val
  let i := comp.ice.val
  let wt := comp.weight.val
  have he : e ≤ maxElemVal := comp.earth.valid
  have hf : f ≤ maxElemVal := comp.fire.valid
  have hw : w ≤ maxElemVal := comp.wind.valid
  have hi : i ≤ maxElemVal := comp.ice.valid
  have hwt : wt ≤ maxWeightVal := comp.weight.valid
  let pVal := 2 * (f + e) + i + w
  let mVal := 2 * (i + w) + f + e
  let atkVal := 2 * (f + i) + e + w + atkWeightMult * wt
  let defeVal := 2 * (e + w) + f + i
  let pdefVal := pVal + defeVal + 2 * e
  let patkVal := pVal + atkVal + 2 * f
  let matkVal := mVal + atkVal + 2 * i
  let mdefVal := mVal + defeVal + 2 * w
  let hpBase := pdefVal + mdefVal + wt
  let maxHpVal := hpMult * hpBase
  have hpLe : pVal ≤ 1530 := by
    unfold maxElemVal at *; omega
  have hmLe : mVal ≤ 1530 := by
    unfold maxElemVal at *; omega
  have hdefeLe : defeVal ≤ 1530 := by
    unfold maxElemVal at *; omega
  have hatkMul : atkWeightMult * wt ≤ 4 * wt :=
    Nat.mul_le_mul_right wt hAtkMult
  have hatkLe : atkVal ≤ 5610 := by
    unfold maxElemVal maxWeightVal at *; omega
  have hpdefLe : pdefVal ≤ 3570 := by
    unfold maxElemVal at *; omega
  have hpatkLe : patkVal ≤ 7650 := by
    unfold maxElemVal at *; omega
  have hmatkLe : matkVal ≤ 7650 := by
    unfold maxElemVal at *; omega
  have hmdefLe : mdefVal ≤ 3570 := by
    unfold maxElemVal at *; omega
  have hhpBaseLe : hpBase ≤ 8160 := by
    unfold maxWeightVal at *; omega
  have hmaxHpLe : maxHpVal ≤ maxStatVal := by
    have hmul : hpMult * hpBase ≤ 16 * 8160 :=
      Nat.mul_le_mul hHpMult hhpBaseLe
    unfold maxStatVal
    omega
  { p     := StatVal.ofProof pVal     (by unfold maxStatVal; omega)
    m     := StatVal.ofProof mVal     (by unfold maxStatVal; omega)
    atk   := StatVal.ofProof atkVal   (by unfold maxStatVal; omega)
    defe  := StatVal.ofProof defeVal  (by unfold maxStatVal; omega)
    pdef  := StatVal.ofProof pdefVal  (by unfold maxStatVal; omega)
    patk  := StatVal.ofProof patkVal  (by unfold maxStatVal; omega)
    matk  := StatVal.ofProof matkVal  (by unfold maxStatVal; omega)
    mdef  := StatVal.ofProof mdefVal  (by unfold maxStatVal; omega)
    maxHp := StatVal.ofProof maxHpVal hmaxHpLe }

/-- Exact BTEQ 2.5 combat stats for a Scient stone composition. -/
def scientStats (comp : Stone) : UnitStats :=
  computeUnitStats comp 2 4 (by decide) (by decide)

/-- Exact BTEQ 2.5 combat stats for a Nescient (or mounted) stone composition (4× Scient maxHp). -/
def nescientStats (comp : Stone) : UnitStats :=
  computeUnitStats comp 4 16 (by decide) (by decide)

/-- Derive the deterministic `UnitStats` for any `BattleUnit`. -/
def BattleUnit.stats : BattleUnit → UnitStats
  | .scient u       => scientStats u.comp
  | .wildNescient n => nescientStats n.comp
  | .mounted _r m   => nescientStats m.comp

private theorem computeUnitStats_offense_bounds
    (comp : Stone) (atkWeightMult hpMult : Nat)
    (hAtkMult : atkWeightMult ≤ 4) (hHpMult : hpMult ≤ 16) :
    let st := computeUnitStats comp atkWeightMult hpMult hAtkMult hHpMult
    st.p.val ≤ 1530 ∧ st.patk.val ≤ 7650 ∧ st.m.val ≤ 1530 ∧ st.matk.val ≤ 7650 := by
  have he := comp.earth.valid
  have hf := comp.fire.valid
  have hw := comp.wind.valid
  have hi := comp.ice.valid
  have hwt := comp.weight.valid
  have hmul : atkWeightMult * comp.weight.val ≤ 4 * comp.weight.val :=
    Nat.mul_le_mul_right comp.weight.val hAtkMult
  simp only [computeUnitStats, StatVal.ofProof_val]
  unfold maxElemVal maxWeightVal at *
  omega

private theorem battleUnit_offense_bounds (u : BattleUnit) :
    u.stats.p.val ≤ 1530 ∧ u.stats.patk.val ≤ 7650 ∧
    u.stats.m.val ≤ 1530 ∧ u.stats.matk.val ≤ 7650 := by
  cases u with
  | scient s       => exact computeUnitStats_offense_bounds s.comp 2 4 (by decide) (by decide)
  | wildNescient n => exact computeUnitStats_offense_bounds n.comp 4 16 (by decide) (by decide)
  | mounted _r m   => exact computeUnitStats_offense_bounds m.comp 4 16 (by decide) (by decide)

private theorem computeUnitStats_maxHp_pos
    (comp : Stone) (atkWeightMult hpMult : Nat)
    (hAtkMult : atkWeightMult ≤ 4) (hHpMult : hpMult ≤ 16)
    (hHpPos : 1 ≤ hpMult) (hWtPos : 1 ≤ comp.weight.val) :
    1 ≤ (computeUnitStats comp atkWeightMult hpMult hAtkMult hHpMult).maxHp.val := by
  simp only [computeUnitStats, StatVal.ofProof_val]
  have hBasePos : 1 ≤
      (2 * (comp.fire.val + comp.earth.val) + comp.ice.val + comp.wind.val +
        (2 * (comp.earth.val + comp.wind.val) + comp.fire.val + comp.ice.val) + 2 * comp.earth.val) +
      (2 * (comp.ice.val + comp.wind.val) + comp.fire.val + comp.earth.val +
        (2 * (comp.earth.val + comp.wind.val) + comp.fire.val + comp.ice.val) + 2 * comp.wind.val) +
      comp.weight.val := by
    omega
  exact Nat.mul_le_mul hHpPos hBasePos

/-! ## 4. Deterministic Combat Damage & Healing (`CombatImpact`) -/

/-- Concept: Every CombatImpact is a closed combat outcome carrying either bounded damage or bounded healing. -/
inductive CombatImpact where
  | damage (amount : StatVal)
  | heal (amount : StatVal)
  deriving Repr, BEq, DecidableEq

/-- Per-element non-negative raw combat contribution before weapon/AoE scaling. -/
def elemImpact (atkr defdr : BattleUnit) (tileComp : Stone) (e : Element) : Nat :=
  let aStats := atkr.stats
  let dStats := defdr.stats
  let aOff :=
    match atkr.damageMode with
    | .physical => aStats.p.val + aStats.patk.val
    | .magic    => aStats.m.val + aStats.matk.val
  let dDef :=
    match atkr.damageMode with
    | .physical => dStats.p.val + dStats.pdef.val
    | .magic    => dStats.m.val + dStats.mdef.val
  let atkTerm := aOff + 2 * (atkr.comp.get e).val + (atkr.weaponComp.get e).val
  let defTerm := dDef + 2 * (defdr.comp.get e).val + (tileComp.get e).val
  atkTerm - defTerm

private theorem elemImpact_le_9945 (atkr defdr : BattleUnit) (tileComp : Stone) (e : Element) :
    elemImpact atkr defdr tileComp e ≤ 9945 := by
  have ⟨hp, hpatk, hm, hmatk⟩ := battleUnit_offense_bounds atkr
  have hcomp := (atkr.comp.get e).valid
  have hweap := (atkr.weaponComp.get e).valid
  unfold elemImpact
  cases atkr.damageMode <;> dsimp only <;> unfold maxElemVal at * <;> omega

/-- Compute exact raw damage or healing across all four elements (`EFWI`).
    Same-element magic heals; physical attacks and mismatched magic always deal damage. -/
def calcRawImpact (atkr defdr : BattleUnit) (tileComp : Stone) : CombatImpact :=
  let total : Nat :=
    elemImpact atkr defdr tileComp .earth +
    elemImpact atkr defdr tileComp .fire +
    elemImpact atkr defdr tileComp .wind +
    elemImpact atkr defdr tileComp .ice
  have hTotal : total ≤ maxStatVal := by
    have hE := elemImpact_le_9945 atkr defdr tileComp .earth
    have hF := elemImpact_le_9945 atkr defdr tileComp .fire
    have hW := elemImpact_le_9945 atkr defdr tileComp .wind
    have hI := elemImpact_le_9945 atkr defdr tileComp .ice
    unfold maxStatVal
    omega
  let amount := StatVal.ofProof total hTotal
  match atkr.damageMode with
  | .physical => .damage amount
  | .magic =>
    if atkr.primary = defdr.primary then .heal amount
    else .damage amount

/-! ## 5. Kernel Proofs (`INV-UNIT-01`, `INV-UNIT-02`) -/

/-- Enforces: INV-UNIT-01 -/
theorem calcRawImpact_magic_same_element_heals
    (atkr defdr : BattleUnit) (tileComp : Stone)
    (hMode : atkr.damageMode = .magic) (hElem : atkr.primary = defdr.primary) :
    ∃ amt, calcRawImpact atkr defdr tileComp = .heal amt := by
  unfold calcRawImpact
  simp [hMode, hElem]

/-- Enforces: INV-UNIT-01 -/
theorem calcRawImpact_physical_never_heals
    (atkr defdr : BattleUnit) (tileComp : Stone)
    (hMode : atkr.damageMode = .physical) :
    ∃ amt, calcRawImpact atkr defdr tileComp = .damage amt := by
  unfold calcRawImpact
  simp [hMode]

/-- Enforces: INV-UNIT-02 -/
theorem unit_maxHp_pos (u : BattleUnit) : 1 ≤ u.stats.maxHp.val := by
  have hWtPos : 1 ≤ u.comp.weight.val :=
    Nat.le_trans u.primaryPos (stone_get_le_weight u.comp u.primary)
  cases u with
  | scient s =>
    exact computeUnitStats_maxHp_pos s.comp 2 4 (by decide) (by decide) (by decide) hWtPos
  | wildNescient n =>
    exact computeUnitStats_maxHp_pos n.comp 4 16 (by decide) (by decide) (by decide) hWtPos
  | mounted _r m =>
    exact computeUnitStats_maxHp_pos m.comp 4 16 (by decide) (by decide) (by decide) hWtPos

end Equanimity.Units
