import Equanimity.Types.Values
import Equanimity.Types.NonEmpty
import Equanimity.Hex
import Equanimity.Wire.Schema

/-!
  Weapon targeting geometry and damage scaling for Binary Tactics (`Equanimity.Battle.Targeting`).
  Implements the closed weapon targeting rules from BTEQ 2.5 p. 9:
  - `Sword`: adjacent single target (`distance = 1`), full damage (`1/1`), instant.
  - `Bow`: donut band `5 ≤ distance ≤ 8`, one sextant direction, `1..4` pairwise-distinct hexes, `1/4` damage, instant.
  - `Glove`: adjacent single target (`distance = 1`), `1/3` damage over `3` turns (`DotRemaining.full`).
  - `Wand`: target hex in `5 ≤ distance ≤ 8`, cross-sectional `origin.sextantLine target`, `1/area` damage, instant.
-/

namespace Equanimity.Battle.Targeting

open Equanimity.Types
open Equanimity.Types.Values
open Equanimity.Hex
open Equanimity.Wire

/-! ## 1. Closed Targeting Domain Types -/

/-- Concept: Every TargetRequest is a closed weapon targeting request payload for a single combat action. -/
inductive TargetRequest where
  | single (target : HexCube)
  | bowVolley (dir : Direction) (targets : NonEmpty HexCube)
  deriving Repr, BEq, DecidableEq

/-- Concept: Every TargetError is a closed failure reason when resolving a weapon targeting request. -/
inductive TargetError where
  | wrongRequestForWeapon
  | outOfRange
  | wrongSextant
  | tooManyBowTargets
  | duplicateBowTarget
  | sameHexAsOrigin
  deriving Repr, BEq, DecidableEq

/-- Concept: Every DeliveryKind is a closed damage application schedule for a resolved weapon hit. -/
inductive DeliveryKind where
  | instant
  | overTime (turns : DotRemaining)
  deriving Repr, BEq, DecidableEq

/-- Concept: Every TargetResolution is a validated weapon targeting resolution with non-empty affected hexes, positive damage divisor, and delivery schedule. -/
structure TargetResolution where
  affectedHexes : NonEmpty HexCube
  divisor       : TileCount
  delivery      : DeliveryKind
  divisorPos    : 1 ≤ divisor.val
  deriving Repr, DecidableEq

instance : BEq TargetResolution :=
  ⟨fun a b =>
    a.affectedHexes == b.affectedHexes &&
    a.divisor == b.divisor &&
    a.delivery == b.delivery⟩

/-! ## 2. Sextant Line Structural Lemmas -/

private theorem mkChecked_self (h : HexCube) :
    HexCube.mkChecked h.x.val h.z.val = .ok h := by
  have hx := h.x.valid
  have hz := h.z.valid
  have hyEq : -h.x.val - h.z.val = h.y.val := by
    have := h.sumZero
    omega
  have hy : -fieldRadius ≤ -h.x.val - h.z.val ∧ -h.x.val - h.z.val ≤ fieldRadius := by
    rw [hyEq]
    exact h.y.valid
  unfold HexCube.mkChecked
  dsimp only
  rw [dite_eq_left hx, dite_eq_left hy, dite_eq_left hz]
  congr 1
  apply HexCube.ext
  · simp [GridCoord.ofProof_val]
  · simp [GridCoord.ofProof_val, hyEq]
  · simp [GridCoord.ofProof_val]

private theorem directionTo_signs {src dst : HexCube} {dir : Direction}
    (h : src.directionTo dst = .ok dir) :
    let d := dst.sub src
    match dir with
    | .north     => d.dz.val < 0 ∧ d.dx.val ≥ 0 ∧ d.dy.val > 0
    | .northeast => d.dx.val > 0 ∧ d.dy.val ≤ 0 ∧ d.dz.val < 0
    | .southeast => d.dy.val < 0 ∧ d.dx.val > 0 ∧ d.dz.val ≥ 0
    | .south     => d.dz.val > 0 ∧ d.dx.val ≤ 0 ∧ d.dy.val < 0
    | .southwest => d.dx.val < 0 ∧ d.dy.val ≥ 0 ∧ d.dz.val > 0
    | .northwest => d.dy.val > 0 ∧ d.dx.val < 0 ∧ d.dz.val ≤ 0 := by
  unfold HexCube.directionTo at h
  dsimp only at h
  split at h
  · cases h; simp only [Bool.and_eq_true, decide_eq_true_eq] at *; omega
  · split at h
    · cases h; simp only [Bool.and_eq_true, decide_eq_true_eq] at *; omega
    · split at h
      · cases h; simp only [Bool.and_eq_true, decide_eq_true_eq] at *; omega
      · split at h
        · cases h; simp only [Bool.and_eq_true, decide_eq_true_eq] at *; omega
        · split at h
          · cases h; simp only [Bool.and_eq_true, decide_eq_true_eq] at *; omega
          · split at h
            · cases h; simp only [Bool.and_eq_true, decide_eq_true_eq] at *; omega
            · cases h

/-- Every destination distinct from `origin` belongs to its own cross-sectional `sextantLine`. -/
theorem target_mem_sextantLine (origin target : HexCube) (hne : origin ≠ target) :
    target ∈ origin.sextantLine target := by
  obtain ⟨dir, hdir⟩ := HexCube.directionTo_total_of_ne origin target hne
  have hsigns := directionTo_signs hdir
  have hsum : (target.sub origin).dx.val + (target.sub origin).dy.val +
      (target.sub origin).dz.val = 0 := (target.sub origin).sumZero
  have hdx : target.x.val - origin.x.val = (target.sub origin).dx.val := rfl
  have hdy : target.y.val - origin.y.val = (target.sub origin).dy.val := rfl
  have hdz : target.z.val - origin.z.val = (target.sub origin).dz.val := rfl
  unfold HexCube.sextantLine
  rw [hdir]
  dsimp only
  rw [List.mem_flatMap]
  cases dir with
  | north =>
    dsimp only at hsigns ⊢
    refine ⟨(target.sub origin).dx.val.natAbs, ?_, ?_⟩
    · rw [List.mem_range]; omega
    · rw [ite_eq_left hsigns.1]
      have hox : origin.x.val + (1 : Int) * ((target.sub origin).dx.val.natAbs : Int) =
          target.x.val := by omega
      have hoz : origin.z.val + (target.sub origin).dz.val = target.z.val := by omega
      rw [hox, hoz, mkChecked_self]
      simp
  | northeast =>
    dsimp only at hsigns ⊢
    refine ⟨(target.sub origin).dy.val.natAbs, ?_, ?_⟩
    · rw [List.mem_range]; omega
    · rw [ite_eq_right (by omega : ¬ (target.sub origin).dx.val < 0)]
      have hox : origin.x.val + (target.sub origin).dx.val = target.x.val := by omega
      have hoz : origin.z.val + (-(target.sub origin).dx.val -
          (-1 : Int) * ((target.sub origin).dy.val.natAbs : Int)) = target.z.val := by omega
      rw [hox, hoz, mkChecked_self]
      simp
  | southeast =>
    dsimp only at hsigns ⊢
    refine ⟨(target.sub origin).dz.val.natAbs, ?_, ?_⟩
    · rw [List.mem_range]; omega
    · rw [ite_eq_left hsigns.1]
      have hox : origin.x.val + (-(target.sub origin).dy.val -
          (1 : Int) * ((target.sub origin).dz.val.natAbs : Int)) = target.x.val := by omega
      have hoz : origin.z.val + (1 : Int) * ((target.sub origin).dz.val.natAbs : Int) =
          target.z.val := by omega
      rw [hox, hoz, mkChecked_self]
      simp
  | south =>
    dsimp only at hsigns ⊢
    refine ⟨(target.sub origin).dx.val.natAbs, ?_, ?_⟩
    · rw [List.mem_range]; omega
    · rw [ite_eq_right (by omega : ¬ (target.sub origin).dz.val < 0)]
      have hox : origin.x.val + (-1 : Int) * ((target.sub origin).dx.val.natAbs : Int) =
          target.x.val := by omega
      have hoz : origin.z.val + (target.sub origin).dz.val = target.z.val := by omega
      rw [hox, hoz, mkChecked_self]
      simp
  | southwest =>
    dsimp only at hsigns ⊢
    refine ⟨(target.sub origin).dy.val.natAbs, ?_, ?_⟩
    · rw [List.mem_range]; omega
    · rw [ite_eq_left hsigns.1]
      have hox : origin.x.val + (target.sub origin).dx.val = target.x.val := by omega
      have hoz : origin.z.val + (-(target.sub origin).dx.val -
          (1 : Int) * ((target.sub origin).dy.val.natAbs : Int)) = target.z.val := by omega
      rw [hox, hoz, mkChecked_self]
      simp
  | northwest =>
    dsimp only at hsigns ⊢
    refine ⟨(target.sub origin).dz.val.natAbs, ?_, ?_⟩
    · rw [List.mem_range]; omega
    · rw [ite_eq_right (by omega : ¬ (target.sub origin).dy.val < 0)]
      have hox : origin.x.val + (-(target.sub origin).dy.val -
          (-1 : Int) * ((target.sub origin).dz.val.natAbs : Int)) = target.x.val := by omega
      have hoz : origin.z.val + (-1 : Int) * ((target.sub origin).dz.val.natAbs : Int) =
          target.z.val := by omega
      rw [hox, hoz, mkChecked_self]
      simp

private theorem length_flatMap_le_length {α β : Type} (xs : List α) (f : α → List β)
    (hf : ∀ x ∈ xs, (f x).length ≤ 1) :
    (xs.flatMap f).length ≤ xs.length := by
  induction xs with
  | nil => simp
  | cons x xs ih =>
    simp only [List.flatMap_cons, List.length_append, List.length_cons]
    have hx := hf x (by simp)
    have hxs := ih (fun y hy => hf y (by simp [hy]))
    omega

/-- Every cross-sectional `sextantLine` fits within `maxFieldTiles` (`217`). -/
theorem sextantLine_length_le_maxFieldTiles (origin target : HexCube) :
    (origin.sextantLine target).length ≤ maxFieldTiles := by
  unfold HexCube.sextantLine
  cases origin.directionTo target with
  | error e =>
    cases e <;> simp
  | ok dir =>
    have hdx := (target.sub origin).dx.valid
    have hdy := (target.sub origin).dy.valid
    have hdz := (target.sub origin).dz.valid
    unfold maxHexDelta maxFieldTiles at *
    have hbound : ∀ (n : Nat) (f : Nat → List HexCube),
        (∀ i ∈ List.range n, (f i).length ≤ 1) →
        n ≤ 217 →
        ((List.range n).flatMap f).length ≤ 217 := by
      intro n f hf hn
      have hle := length_flatMap_le_length (List.range n) f hf
      rw [List.length_range] at hle
      omega
    refine hbound _ _ (fun i _hi => ?_) (by cases dir <;> dsimp only <;> omega)
    cases dir <;> dsimp only <;> split <;> simp

/-! ## 3. Pure Targeting Resolution and Damage Scaling -/

/-- Check whether `target` lies within the nominal engagement distance of `w` from `origin`. -/
def inWeaponRange (origin target : HexCube) : WeaponKind → Bool
  | .sword => (origin.distance target).val == 1
  | .glove => (origin.distance target).val == 1
  | .bow =>
    let d := (origin.distance target).val
    5 ≤ d && d ≤ 8
  | .wand =>
    let d := (origin.distance target).val
    5 ≤ d && d ≤ 8

private def validateBowTarget (origin : HexCube) (dir : Direction) (target : HexCube) :
    Except TargetError Unit :=
  if target = origin then
    .error .sameHexAsOrigin
  else
    let d := (origin.distance target).val
    if 5 ≤ d ∧ d ≤ 8 then
      match origin.directionTo target with
      | .ok found =>
        if found = dir then .ok ()
        else .error .wrongSextant
      | .error .sameHex => .error .sameHexAsOrigin
      | .error .outOfBounds => .error .outOfRange
    else
      .error .outOfRange

private def validateBowList (origin : HexCube) (dir : Direction) :
    List HexCube → Except TargetError Unit
  | [] => .ok ()
  | h :: hs =>
    match validateBowTarget origin dir h with
    | .error e => .error e
    | .ok () => validateBowList origin dir hs

private theorem validateBowTarget_ok {origin target : HexCube} {dir : Direction}
    (hok : validateBowTarget origin dir target = .ok ()) :
    5 ≤ (origin.distance target).val ∧
    (origin.distance target).val ≤ 8 ∧
    origin.directionTo target = .ok dir := by
  unfold validateBowTarget at hok
  split at hok
  · cases hok
  · dsimp only at hok
    split at hok
    · rename_i hrng
      split at hok
      · rename_i found hdir
        split at hok
        · rename_i heq
          subst heq
          exact ⟨hrng.1, hrng.2, hdir⟩
        · cases hok
      · cases hok
      · cases hok
    · cases hok

private theorem validateBowList_ok {origin : HexCube} {dir : Direction} {hs : List HexCube}
    (hok : validateBowList origin dir hs = .ok ()) :
    ∀ h ∈ hs,
      5 ≤ (origin.distance h).val ∧
      (origin.distance h).val ≤ 8 ∧
      origin.directionTo h = .ok dir := by
  induction hs with
  | nil =>
    intro h hmem
    cases hmem
  | cons x xs ih =>
    unfold validateBowList at hok
    split at hok
    · cases hok
    · rename_i hx
      intro h hmem
      rcases List.mem_cons.mp hmem with rfl | htail
      · exact validateBowTarget_ok hx
      · exact ih hok h htail

/-- Resolve a closed weapon targeting request from `origin` into affected hexes, damage divisor, and delivery kind. -/
def resolveTarget (origin : HexCube) (w : WeaponKind) (req : TargetRequest) :
    Except TargetError TargetResolution :=
  match w, req with
  | .sword, .single target =>
    if target = origin then
      .error .sameHexAsOrigin
    else if (origin.distance target).val = 1 then
      .ok { affectedHexes := NonEmpty.singleton target
            divisor := TileCount.ofProof 1 (by decide)
            delivery := .instant
            divisorPos := by decide }
    else
      .error .outOfRange
  | .sword, .bowVolley _ _ => .error .wrongRequestForWeapon
  | .glove, .single target =>
    if target = origin then
      .error .sameHexAsOrigin
    else if (origin.distance target).val = 1 then
      .ok { affectedHexes := NonEmpty.singleton target
            divisor := TileCount.ofProof 3 (by decide)
            delivery := .overTime DotRemaining.full
            divisorPos := by decide }
    else
      .error .outOfRange
  | .glove, .bowVolley _ _ => .error .wrongRequestForWeapon
  | .bow, .single _ => .error .wrongRequestForWeapon
  | .bow, .bowVolley dir targets =>
    if targets.length ≤ 4 then
      if targets.toList.Nodup then
        match validateBowList origin dir targets.toList with
        | .error e => .error e
        | .ok () =>
          .ok { affectedHexes := targets
                divisor := TileCount.ofProof 4 (by decide)
                delivery := .instant
                divisorPos := by decide }
      else
        .error .duplicateBowTarget
    else
      .error .tooManyBowTargets
  | .wand, .bowVolley _ _ => .error .wrongRequestForWeapon
  | .wand, .single target =>
    if hsame : target = origin then
      .error .sameHexAsOrigin
    else
      let d := (origin.distance target).val
      if 5 ≤ d ∧ d ≤ 8 then
        match hline : origin.sextantLine target with
        | [] =>
          False.elim (by
            have hmem : target ∈ origin.sextantLine target :=
              target_mem_sextantLine origin target (fun heq => hsame heq.symm)
            rw [hline] at hmem
            cases hmem)
        | h :: hs =>
          have hbound : (h :: hs).length ≤ maxFieldTiles := by
            rw [← hline]
            exact sextantLine_length_le_maxFieldTiles origin target
          .ok { affectedHexes := ⟨h, hs⟩
                divisor := TileCount.ofProof (h :: hs).length hbound
                delivery := .instant
                divisorPos := by change 1 ≤ hs.length + 1; omega }
      else
        .error .outOfRange

/-- Scale raw combat impact by a resolved weapon's positive damage divisor. -/
def scaleImpactAmount (raw : StatVal) (res : TargetResolution) : StatVal :=
  StatVal.ofProof
    (raw.val / res.divisor.val)
    (Nat.le_trans (Nat.div_le_self raw.val res.divisor.val) raw.valid)

/-! ## 4. Co-located Kernel Proofs (`INV-TGT-01`, `INV-TGT-02`) -/

/-- Enforces: INV-TGT-01 -/
theorem resolveTarget_affected_in_range
    (origin : HexCube) (w : WeaponKind) (req : TargetRequest) (res : TargetResolution)
    (hok : resolveTarget origin w req = .ok res) :
    match w, req with
    | .sword, .single _ =>
      ∀ h ∈ res.affectedHexes.toList, (origin.distance h).val = 1
    | .glove, .single _ =>
      ∀ h ∈ res.affectedHexes.toList, (origin.distance h).val = 1
    | .bow, .bowVolley dir _ =>
      res.affectedHexes.length ≤ 4 ∧
      res.affectedHexes.toList.Nodup ∧
      ∀ h ∈ res.affectedHexes.toList,
        5 ≤ (origin.distance h).val ∧
        (origin.distance h).val ≤ 8 ∧
        origin.directionTo h = .ok dir
    | .wand, .single _ =>
      res.divisor.val = res.affectedHexes.length ∧ 1 ≤ res.divisor.val
    | .sword, .bowVolley _ _ => False
    | .glove, .bowVolley _ _ => False
    | .bow, .single _ => False
    | .wand, .bowVolley _ _ => False := by
  cases w <;> cases req
  · rename_i target
    unfold resolveTarget at hok
    dsimp only at hok
    split at hok
    · cases hok
    · split at hok
      · rename_i hdist
        cases hok
        intro h hmem
        simp only [NonEmpty.toList_singleton, List.mem_singleton] at hmem
        subst hmem
        exact hdist
      · cases hok
  · cases hok
  · cases hok
  · rename_i dir targets
    unfold resolveTarget at hok
    dsimp only at hok
    split at hok
    · rename_i hlen
      split at hok
      · rename_i hnd
        split at hok
        · cases hok
        · rename_i hvalid
          cases hok
          exact ⟨hlen, hnd, validateBowList_ok hvalid⟩
      · cases hok
    · cases hok
  · rename_i target
    unfold resolveTarget at hok
    dsimp only at hok
    split at hok
    · cases hok
    · split at hok
      · rename_i hdist
        cases hok
        intro h hmem
        simp only [NonEmpty.toList_singleton, List.mem_singleton] at hmem
        subst hmem
        exact hdist
      · cases hok
  · cases hok
  · rename_i target
    simp only [resolveTarget] at hok
    split at hok
    · cases hok
    · rename_i hne
      split at hok
      · split at hok
        · rename_i hcontra
          have hmem := target_mem_sextantLine origin target (fun heq => hne heq.symm)
          rw [hcontra] at hmem
          cases hmem
        · cases hok
          constructor
          · simp only [TileCount.ofProof, NonEmpty.length, List.length_cons]
            omega
          · simp only [TileCount.ofProof, List.length_cons]
            omega
      · cases hok
  · cases hok

/-- Enforces: INV-TGT-02 -/
theorem scaleImpactAmount_le_raw (raw : StatVal) (res : TargetResolution) :
    (scaleImpactAmount raw res).val ≤ raw.val := by
  exact Nat.div_le_self raw.val res.divisor.val

end Equanimity.Battle.Targeting
