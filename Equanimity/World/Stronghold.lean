import Equanimity.Types.Values
import Equanimity.Algebra
import Equanimity.Transmuter
import Equanimity.Units
import Equanimity.Clock

/-!
  Pure stronghold, factory, silo, feeding, weapon-forging, and unit-aging
  algebra (`Equanimity.World.Stronghold`, BTEQ 2.5 pp. 5–8).

  Reuses `Element`, `Stone`, `Transmuter.transmute`, `Scient`, `Nescient`,
  `Weapon`, `WeaponKind`, and `WorldClock` with kernel-checked mass
  conservation and no-fabrication proofs (`INV-STR-01`, `INV-STR-02`).
-/

namespace Equanimity.World.Stronghold

open Equanimity.Types.Values
open Equanimity.Algebra
open Equanimity.Transmuter
open Equanimity.Units
open Equanimity.Wire
open Equanimity.Clock

/-- Concept: Every FactoryKind is a closed stronghold building type supporting forging, farming, housing, or stabling. -/
inductive FactoryKind where
  | armory
  | farm
  | home
  | stable
  deriving Repr, BEq, DecidableEq

/-- Concept: Every Silo is a value wrapping a stronghold's stored elemental stone reserve. -/
structure Silo where
  stock : Stone
  deriving Repr, BEq, DecidableEq

/-- Concept: Every StrongholdError is a closed failure reason for stronghold economy and crafting operations. -/
inductive StrongholdError where
  | transmuteFailed (err : TransmuteError)
  | capacityExceeded
  | weaponImbueOverflow
  | factoryNotPresent (kind : FactoryKind)
  | insufficientFood
  deriving Repr, BEq, DecidableEq

/-- Concept: Every StrongholdState is a record of a player's stronghold capacity, factories, silo, garrison, and armory inventory. -/
structure StrongholdState where
  owner             : PlayerId
  capacity          : TileCount
  factories         : List FactoryKind
  silo              : Silo
  garrisonScients   : List Scient
  garrisonNescients : List Nescient
  armoryWeapons     : List Weapon
  deriving Repr, BEq, DecidableEq

/-- Concept: Every FeedingOutcome is a closed result of feeding a garrison from a stronghold silo. -/
inductive FeedingOutcome where
  | allFed (remainingSilo : Silo)
  | starved (remainingSilo : Silo) (survivors : List Scient) (deadIds : List UnitId)
  deriving Repr, BEq, DecidableEq

/-- Concept: Every AgingStatus is a closed unit lifespan classification reporting elapsed game years. -/
inductive AgingStatus where
  | alive (ageYears : ActionCount)
  | expired (ageYears : ActionCount)
  deriving Repr, BEq, DecidableEq

namespace Silo

/-- Deposit `gain` into a stronghold silo via capped `Stone.imbue`, returning `(updatedSilo, overflow)`. -/
def deposit (s : Silo) (gain : Stone) : Silo × Stone :=
  let (updated, overflow) := Stone.imbue s.stock gain
  (⟨updated⟩, overflow)

/-- Withdraw `need` from a stronghold silo using the exact integer transmuter, returning `(updatedSilo, produced)`. -/
def withdrawWithTransmute (s : Silo) (need : Stone) : Except StrongholdError (Silo × Stone) :=
  match Transmuter.transmute s.stock need with
  | .ok res    => .ok (⟨res.remaining⟩, res.produced)
  | .error err => .error (.transmuteFailed err)

end Silo

/-- Forge a weapon in the stronghold armory by withdrawing `need` from the silo via transmutation. -/
def forgeWeapon
    (sh : StrongholdState) (kind : WeaponKind) (primary : Element) (need : Stone) :
    Except StrongholdError StrongholdState :=
  if sh.factories.contains .armory then
    match Silo.withdrawWithTransmute sh.silo need with
    | .ok (newSilo, forged) =>
      let weapon : Weapon := ⟨kind, primary, forged⟩
      .ok { sh with silo := newSilo, armoryWeapons := weapon :: sh.armoryWeapons }
    | .error err => .error err
  else
    .error (.factoryNotPresent .armory)

private def feedScientsAux (silo : Silo) : List Scient → Silo × List Scient × List UnitId
  | [] => (silo, [], [])
  | u :: rest =>
    match Transmuter.transmute silo.stock u.comp with
    | .ok res =>
      let (remSilo, survivors, deadIds) := feedScientsAux ⟨res.remaining⟩ rest
      (remSilo, u :: survivors, deadIds)
    | .error .insufficientSilo =>
      let (remSilo, survivors, deadIds) := feedScientsAux silo rest
      (remSilo, survivors, u.id :: deadIds)

/-- Feed each garrison Scient in order by transmuting its upkeep stone from the silo.
    Units that cannot be fed starve and are recorded in `deadIds`. -/
def feedScients (silo : Silo) (scients : List Scient) : FeedingOutcome :=
  let (remSilo, survivors, deadIds) := feedScientsAux silo scients
  match deadIds with
  | []      => .allFed remSilo
  | d :: ds => .starved remSilo survivors (d :: ds)

/-- Classify a Scient's lifespan status against `maxScientYears` (`127`). -/
def checkScientAge (dob now : Timestamp) : AgingStatus :=
  let age := WorldClock.elapsedGameYears dob now
  if age.val ≥ maxScientYears then .expired age else .alive age

/-- Classify a Nescient's lifespan status against `maxNescientYears` (`63`). -/
def checkNescientAge (dob now : Timestamp) : AgingStatus :=
  let age := WorldClock.elapsedGameYears dob now
  if age.val ≥ maxNescientYears then .expired age else .alive age

/-- Enforces: INV-STR-01 -/
theorem withdrawWithTransmute_conserves_weight
    (s s' : Silo) (need prod : Stone)
    (h : Silo.withdrawWithTransmute s need = .ok (s', prod)) :
    prod.weight.val + s'.stock.weight.val ≤ s.stock.weight.val := by
  unfold Silo.withdrawWithTransmute at h
  cases hTx : Transmuter.transmute s.stock need with
  | ok res =>
    simp only [hTx] at h
    cases h
    have ⟨hProdLe, hPart⟩ := Transmuter.transmute_never_creates_mass s.stock need res hTx
    dsimp only
    omega
  | error err =>
    simp only [hTx] at h
    cases h

private theorem feedScientsAux_conserves (silo : Silo) (scients : List Scient) :
    let res := feedScientsAux silo scients
    res.1.stock.weight.val ≤ silo.stock.weight.val ∧
    ∀ u ∈ res.2.1, u ∈ scients := by
  induction scients generalizing silo with
  | nil =>
    simp [feedScientsAux]
  | cons head tail ih =>
    simp only [feedScientsAux]
    cases hTx : Transmuter.transmute silo.stock head.comp with
    | ok tx =>
      have ⟨_hProdLe, hPart⟩ := Transmuter.transmute_never_creates_mass silo.stock head.comp tx hTx
      have hTail := ih ⟨tx.remaining⟩
      refine ⟨?_, ?_⟩
      · dsimp only at hTail ⊢
        omega
      · intro u hu
        dsimp only at hu hTail
        cases hu with
        | head => exact List.Mem.head tail
        | tail _ hmem => exact List.Mem.tail head (hTail.2 u hmem)
    | error err =>
      cases err
      have hTail := ih silo
      refine ⟨hTail.1, ?_⟩
      intro u hu
      exact List.Mem.tail head (hTail.2 u hu)

/-- Enforces: INV-STR-02 -/
theorem feedScients_never_increases_silo (silo : Silo) (scients : List Scient) :
    match feedScients silo scients with
    | .allFed rem =>
      rem.stock.weight.val ≤ silo.stock.weight.val
    | .starved rem survivors _deadIds =>
      rem.stock.weight.val ≤ silo.stock.weight.val ∧
      ∀ u ∈ survivors, u ∈ scients := by
  have hAux := feedScientsAux_conserves silo scients
  unfold feedScients
  rcases hRes : feedScientsAux silo scients with ⟨remSilo, survivors, deadIds⟩
  simp only [hRes] at hAux
  cases deadIds with
  | nil =>
    exact hAux.1
  | cons d ds =>
    exact hAux

end Equanimity.World.Stronghold
