import Equanimity.Types.Values
import Equanimity.Algebra
import Equanimity.Hex

/-!
  Deterministic 4-quadrant world and tile-composition generator (`Equanimity.World.Gen`).
  Produces a balanced world map partitioned across the cyclic `EFWI` quadrants
  (`earth`, `fire`, `wind`, `ice`), scaling quadrant size monotonically with
  player count and populating every radius-8 field with 217 SplitMix64-seeded
  tiles whose primary element matches the field's quadrant.
-/

namespace Equanimity.World.Gen

open Equanimity.Types.Values
open Equanimity.Algebra
open Equanimity.Hex

/-- Concept: Every GeneratedTile is a radius-8 hex coordinate paired with its deterministic elemental stone composition. -/
structure GeneratedTile where
  pos  : HexCube
  comp : Stone
  deriving Repr, BEq, DecidableEq

/-- Concept: Every WorldFieldSpec is a generated world field carrying its 1-based FieldId, quadrant Element, and tile list. -/
structure WorldFieldSpec where
  id       : FieldId
  quadrant : Element
  tiles    : List GeneratedTile
  deriving Repr, BEq, DecidableEq

/-- Concept: Every WorldGenConfig is a deterministic world-generation configuration of seed Timestamp and player count. -/
structure WorldGenConfig where
  seed        : Timestamp
  playerCount : ActionCount
  deriving Repr, BEq, DecidableEq

/-- Concept: Every GeneratedWorld is the generated list of four-quadrant world field specifications. -/
structure GeneratedWorld where
  fields : List WorldFieldSpec
  deriving Repr, BEq, DecidableEq

/-- Minimum number of fields allocated per elemental quadrant. -/
private def minFieldsPerQuadrant : Nat := 4

/-- Maximum number of fields allocated per elemental quadrant (`maxFieldId / 4`). -/
private def maxFieldsPerQuadrant : Nat := maxFieldId / 4

/-- Quadrant size scaled monotonically with player count, clamped to `[4, maxFieldId / 4]`. -/
def fieldsPerQuadrant (playerCount : ActionCount) : ActionCount :=
  ActionCount.ofProof
    (min (max minFieldsPerQuadrant (playerCount.val * 2)) maxFieldsPerQuadrant)
    (by
      unfold minFieldsPerQuadrant maxFieldsPerQuadrant maxFieldId maxEntityId
      omega)

/-- `fieldsPerQuadrant` scales monotonically with player count. -/
theorem fieldsPerQuadrant_mono {a b : ActionCount} (h : a.val ≤ b.val) :
    (fieldsPerQuadrant a).val ≤ (fieldsPerQuadrant b).val := by
  unfold fieldsPerQuadrant
  simp only [ActionCount.ofProof, minFieldsPerQuadrant, maxFieldsPerQuadrant]
  omega

private theorem fieldsPerQuadrant_four_mul_le (playerCount : ActionCount) :
    4 * (fieldsPerQuadrant playerCount).val ≤ maxFieldId := by
  unfold fieldsPerQuadrant
  simp only [ActionCount.ofProof, minFieldsPerQuadrant, maxFieldsPerQuadrant, maxFieldId]
  omega

private def splitMix64 (x : UInt64) : UInt64 :=
  let z1 := (x ^^^ (x >>> 30)) * 0xbf58476d1ce4e5b9
  let z2 := (z1 ^^^ (z1 >>> 27)) * 0x94d049bb133111eb
  z2 ^^^ (z2 >>> 31)

private def elementIndex : Element → Nat
  | .earth => 0
  | .fire  => 1
  | .wind  => 2
  | .ice   => 3

private def elementTag : Element → UInt64
  | .earth => 0x1
  | .fire  => 0x2
  | .wind  => 0x3
  | .ice   => 0x4

private def coordBits (c : GridCoord) : UInt64 :=
  (c.val + fieldRadius).toNat.toUInt64

private def tileSeed (seed : Timestamp) (quadrant : Element) (pos : HexCube) : UInt64 :=
  let s0 := splitMix64 (seed.millis.toUInt64 + 0x9e3779b97f4a7c15)
  let s1 := splitMix64 (s0 ^^^ (elementTag quadrant * 0x517cc1b727220a95))
  let packed := (coordBits pos.x <<< 16) ||| (coordBits pos.y <<< 8) ||| coordBits pos.z
  splitMix64 (s1 ^^^ packed)

private def fieldSeed (worldSeed : Timestamp) (fid : FieldId) : Timestamp :=
  let mixed := splitMix64 (worldSeed.millis.toUInt64 ^^^ (fid.val.toUInt64 * 0x9e3779b97f4a7c15))
  Timestamp.ofProof (mixed.toNat % (maxTimestampMs + 1)) (by unfold maxTimestampMs; omega)

private def dominantVal (raw : UInt64) : ElemVal :=
  ElemVal.ofProof (128 + raw.toNat % 128) (by unfold maxElemVal; omega)

private def minorVal (raw : UInt64) : ElemVal :=
  ElemVal.ofProof (raw.toNat % 96) (by unfold maxElemVal; omega)

private def channelVal (base : UInt64) (quadrant channel : Element) : ElemVal :=
  let raw := splitMix64 (base + elementTag channel * 0x9e3779b97f4a7c15)
  if channel = quadrant then dominantVal raw else minorVal raw

/-- Deterministic SplitMix64-seeded stone composition biased so `quadrant` is strictly dominant
    (quadrant component in `128..255`, other components in `0..95`). -/
def generateTileComp (seed : Timestamp) (quadrant : Element) (pos : HexCube) : Stone :=
  let base := tileSeed seed quadrant pos
  { earth := channelVal base quadrant .earth
    fire  := channelVal base quadrant .fire
    wind  := channelVal base quadrant .wind
    ice   := channelVal base quadrant .ice }

/-- Deterministic 217-tile composition map covering every hex in `allFieldHexes`. -/
def generateFieldTiles (seed : Timestamp) (quadrant : Element) : List GeneratedTile :=
  allFieldHexes.map fun pos =>
    { pos := pos, comp := generateTileComp seed quadrant pos }

/-- Enforces: INV-GEN-01 -/
theorem generateFieldTiles_length (seed : Timestamp) (q : Element) :
    (generateFieldTiles seed q).length = 217 := by
  simpa [generateFieldTiles, maxFieldTiles] using allFieldHexes_length

/-- Enforces: INV-GEN-01 -/
theorem generateTileComp_primary_matches_quadrant
    (seed : Timestamp) (q : Element) (pos : HexCube) :
    (generateTileComp seed q pos).primaryElement = q := by
  unfold generateTileComp Stone.primaryElement channelVal
  cases q <;>
    simp only [↓reduceIte, reduceCtorEq, ge_iff_le, dominantVal, minorVal, ElemVal.ofProof_val]
  · rw [ite_eq_left (by omega)]
  · rw [ite_eq_right (by omega), ite_eq_left (by omega)]
  · rw [ite_eq_right (by omega), ite_eq_right (by omega), ite_eq_left (by omega)]
  · rw [ite_eq_right (by omega), ite_eq_right (by omega), ite_eq_right (by omega)]

private def generateQuadrantFields
    (seed : Timestamp) (perQ : ActionCount) (hBound : 4 * perQ.val ≤ maxFieldId)
    (q : Element) : List WorldFieldSpec :=
  (List.range perQ.val).attach.map fun ⟨i, hi⟩ =>
    let rawId := 1 + elementIndex q * perQ.val + i
    have hRange : 1 ≤ rawId ∧ rawId ≤ maxFieldId := by
      have hiLt : i < perQ.val := List.mem_range.mp hi
      have hqLe : elementIndex q ≤ 3 := by cases q <;> decide
      have hmul : elementIndex q * perQ.val ≤ 3 * perQ.val := Nat.mul_le_mul_right perQ.val hqLe
      omega
    let fid := FieldId.ofProof rawId hRange
    { id       := fid
      quadrant := q
      tiles    := generateFieldTiles (fieldSeed seed fid) q }

/-- Generate a deterministic 4-quadrant world in cyclic `EFWI` order with unique 1-based `FieldId`s
    and equal field count `fieldsPerQuadrant cfg.playerCount` per quadrant. -/
def generateWorld (cfg : WorldGenConfig) : GeneratedWorld :=
  let perQ := fieldsPerQuadrant cfg.playerCount
  let hBound := fieldsPerQuadrant_four_mul_le cfg.playerCount
  { fields := Element.all.flatMap (generateQuadrantFields cfg.seed perQ hBound) }

private theorem generateQuadrantFields_length
    (seed : Timestamp) (perQ : ActionCount) (hBound : 4 * perQ.val ≤ maxFieldId)
    (q : Element) :
    (generateQuadrantFields seed perQ hBound q).length = perQ.val := by
  simp [generateQuadrantFields]

private theorem filter_const_true {α : Type} : ∀ xs : List α, xs.filter (fun _ => true) = xs
  | [] => rfl
  | _ :: xs => by simp [filter_const_true xs]

private theorem generateQuadrantFields_filter_length
    (seed : Timestamp) (perQ : ActionCount) (hBound : 4 * perQ.val ≤ maxFieldId)
    (q target : Element) :
    ((generateQuadrantFields seed perQ hBound q).filter (fun f => f.quadrant == target)).length =
      if q = target then perQ.val else 0 := by
  unfold generateQuadrantFields
  rw [List.filter_map]
  by_cases h : q = target
  · subst h
    have hbeq : (q == q) = true := by cases q <;> decide
    simp only [Function.comp_def, hbeq, ↓reduceIte, filter_const_true,
      List.length_map, List.length_attach, List.length_range]
  · have hbeq : (q == target) = false := by cases q <;> cases target <;> first | contradiction | decide
    simp [Function.comp_def, h, hbeq]

/-- Total field count equals `4 * fieldsPerQuadrant cfg.playerCount`. -/
theorem generateWorld_length (cfg : WorldGenConfig) :
    (generateWorld cfg).fields.length = 4 * (fieldsPerQuadrant cfg.playerCount).val := by
  unfold generateWorld Element.all
  simp only [List.flatMap_cons, List.flatMap_nil, List.append_nil,
    List.length_append, generateQuadrantFields_length]
  omega

/-- Enforces: INV-GEN-02 -/
theorem generateWorld_quadrant_balanced (cfg : WorldGenConfig) (q : Element) :
    ((generateWorld cfg).fields.filter (fun f => f.quadrant == q)).length =
      (fieldsPerQuadrant cfg.playerCount).val := by
  unfold generateWorld Element.all
  simp only [List.flatMap_cons, List.flatMap_nil, List.append_nil,
    List.filter_append, List.length_append, generateQuadrantFields_filter_length]
  cases q <;> simp

private theorem mem_generateQuadrantFields_id
    (seed : Timestamp) (perQ : ActionCount) (hBound : 4 * perQ.val ≤ maxFieldId)
    (q : Element) (fid : FieldId)
    (hmem : fid ∈ (generateQuadrantFields seed perQ hBound q).map (·.id)) :
    1 + elementIndex q * perQ.val ≤ fid.val ∧ fid.val < 1 + (elementIndex q + 1) * perQ.val := by
  unfold generateQuadrantFields at hmem
  rw [List.map_map] at hmem
  rcases List.mem_map.mp hmem with ⟨⟨i, hi⟩, _, rfl⟩
  have hiLt : i < perQ.val := List.mem_range.mp hi
  change 1 + elementIndex q * perQ.val ≤ 1 + elementIndex q * perQ.val + i ∧
    1 + elementIndex q * perQ.val + i < 1 + (elementIndex q + 1) * perQ.val
  rw [Nat.add_mul, Nat.one_mul]
  omega

private theorem nodup_map_of_inj {α β : Type} {f : α → β} (hinj : ∀ a b, f a = f b → a = b) :
    ∀ {xs : List α}, xs.Nodup → (xs.map f).Nodup
  | [], _ => List.nodup_nil
  | x :: xs, hnd => by
    rw [List.nodup_cons] at hnd
    rw [List.map_cons, List.nodup_cons]
    refine ⟨?_, nodup_map_of_inj hinj hnd.2⟩
    intro hmem
    rcases List.mem_map.mp hmem with ⟨y, hy, heq⟩
    have : y = x := hinj y x heq
    subst this
    exact hnd.1 hy

private theorem nodup_of_map {α β : Type} (f : α → β) :
    ∀ {xs : List α}, (xs.map f).Nodup → xs.Nodup
  | [], _ => List.nodup_nil
  | x :: xs, hnd => by
    rw [List.map_cons, List.nodup_cons] at hnd
    rw [List.nodup_cons]
    refine ⟨?_, nodup_of_map f hnd.2⟩
    intro hmem
    exact hnd.1 (List.mem_map_of_mem hmem)

private theorem generateQuadrantFields_ids_nodup
    (seed : Timestamp) (perQ : ActionCount) (hBound : 4 * perQ.val ≤ maxFieldId)
    (q : Element) :
    ((generateQuadrantFields seed perQ hBound q).map (·.id)).Nodup := by
  unfold generateQuadrantFields
  rw [List.map_map]
  refine nodup_map_of_inj ?_ (nodup_of_map Subtype.val (by
    rw [List.attach_map_subtype_val]
    exact List.nodup_range))
  intro ⟨i, hi⟩ ⟨j, hj⟩ heq
  have hval := congrArg FieldId.val heq
  change 1 + elementIndex q * perQ.val + i = 1 + elementIndex q * perQ.val + j at hval
  apply Subtype.ext
  change i = j
  omega

private theorem quadrant_ids_disjoint
    (seed : Timestamp) (perQ : ActionCount) (hBound : 4 * perQ.val ≤ maxFieldId)
    (q1 q2 : Element) (hne : q1 ≠ q2) :
    ∀ fid1 ∈ (generateQuadrantFields seed perQ hBound q1).map (·.id),
      ∀ fid2 ∈ (generateQuadrantFields seed perQ hBound q2).map (·.id),
        fid1 ≠ fid2 := by
  intro fid1 h1 fid2 h2 heq
  subst heq
  have hb1 := mem_generateQuadrantFields_id seed perQ hBound q1 fid1 h1
  have hb2 := mem_generateQuadrantFields_id seed perQ hBound q2 fid1 h2
  cases q1 <;> cases q2 <;> simp_all [elementIndex] <;> omega

/-- Every field in a generated world carries a unique 1-based `FieldId`. -/
theorem generateWorld_fieldIds_nodup (cfg : WorldGenConfig) :
    ((generateWorld cfg).fields.map (·.id)).Nodup := by
  unfold generateWorld Element.all
  simp only [List.flatMap_cons, List.flatMap_nil, List.append_nil, List.map_append]
  rw [List.nodup_append]
  refine ⟨generateQuadrantFields_ids_nodup .., ?_, ?_⟩
  · rw [List.nodup_append]
    refine ⟨generateQuadrantFields_ids_nodup .., ?_, ?_⟩
    · rw [List.nodup_append]
      exact ⟨generateQuadrantFields_ids_nodup .., generateQuadrantFields_ids_nodup ..,
        quadrant_ids_disjoint _ _ _ .wind .ice (by decide)⟩
    · intro fid1 h1 fid2 h2
      simp only [List.mem_append] at h2
      rcases h2 with h2 | h2
      · exact quadrant_ids_disjoint _ _ _ .fire .wind (by decide) fid1 h1 fid2 h2
      · exact quadrant_ids_disjoint _ _ _ .fire .ice (by decide) fid1 h1 fid2 h2
  · intro fid1 h1 fid2 h2
    simp only [List.mem_append] at h2
    rcases h2 with h2 | h2 | h2
    · exact quadrant_ids_disjoint _ _ _ .earth .fire (by decide) fid1 h1 fid2 h2
    · exact quadrant_ids_disjoint _ _ _ .earth .wind (by decide) fid1 h1 fid2 h2
    · exact quadrant_ids_disjoint _ _ _ .earth .ice (by decide) fid1 h1 fid2 h2

end Equanimity.World.Gen
