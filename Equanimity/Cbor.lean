import Equanimity.Types.Values

/-!
  Pure, canonical RFC 8949 deterministic CBOR codec (`Equanimity.Cbor`).

  All CBOR domain values are closed inductives carrying only proof-carrying
  leaf types from `Equanimity.Types.Values`. Decoding terminates strictly on
  the lexicographic measure `(bs.length, count)` with zero arbitrary fuel.
-/

namespace Equanimity.Cbor

open Equanimity.Types.Values

/-- Upper bound (exclusive) for RFC 8949 64-bit unsigned integer headers (`2^64`). -/
def maxCborUint64 : Nat := 18446744073709551616

/-- Concept: Every CborBool is a closed Boolean literal in canonical CBOR. -/
inductive CborBool where
  | cFalse
  | cTrue
  deriving Repr, BEq, DecidableEq

/-- Concept: Every CborText is a closed UTF-8 text scalar distinguishing empty from non-empty text. -/
inductive CborText where
  | empty
  | nonEmpty (text : NonEmptyText)
  deriving Repr, BEq, DecidableEq

namespace CborText

/-- Extract the underlying Lean `String`. -/
def toString : CborText → String
  | .empty => ""
  | .nonEmpty t => t.raw

/-- Encode a `CborText` as its UTF-8 byte sequence. -/
def toBytes (t : CborText) : List UInt8 :=
  t.toString.toUTF8.data.toList

/-- Convert a `String` into the canonical closed `CborText` representation. -/
def ofString (s : String) : CborText :=
  match NonEmptyText.parse s with
  | .ok ne => .nonEmpty ne
  | .error _ => .empty

instance : ToString CborText := ⟨CborText.toString⟩

end CborText

/-- Concept: Every CborVal is a closed deterministic CBOR value built strictly from bounded leaf types. -/
inductive CborVal where
  | uint (val : Timestamp)
  | neg (mag : Timestamp)
  | bytes (data : PayloadBytes)
  | text (str : CborText)
  | array (items : List CborVal)
  | map (entries : List (CborText × CborVal))
  | bool (b : CborBool)
  | null

/-- Concept: Every CborError is a closed fail-closed error returned by the CBOR codec. -/
inductive CborError where
  | unexpectedEof
  | unsupportedMajor
  | nonCanonicalLength
  | trailingBytes
  | valueOutOfRange
  | mapKeyNotText
  | duplicateOrUnsortedKey
  deriving Repr, BEq, DecidableEq

mutual
  private def reprVal (v : CborVal) (prec : Nat) : Std.Format :=
    match v with
    | .uint n => Repr.addAppParen ("CborVal.uint " ++ reprPrec n max_prec) prec
    | .neg m => Repr.addAppParen ("CborVal.neg " ++ reprPrec m max_prec) prec
    | .bytes pb => Repr.addAppParen ("CborVal.bytes <" ++ repr pb.size ++ " bytes>") prec
    | .text t => Repr.addAppParen ("CborVal.text " ++ reprPrec t max_prec) prec
    | .array items =>
      Repr.addAppParen ("CborVal.array [" ++ reprValList items ++ "]") prec
    | .map entries =>
      Repr.addAppParen ("CborVal.map [" ++ reprValMap entries ++ "]") prec
    | .bool b => Repr.addAppParen ("CborVal.bool " ++ reprPrec b max_prec) prec
    | .null => "CborVal.null"

  private def reprValList : List CborVal → Std.Format
    | [] => ""
    | [x] => reprVal x 0
    | x :: xs => reprVal x 0 ++ ", " ++ reprValList xs

  private def reprValMap : List (CborText × CborVal) → Std.Format
    | [] => ""
    | [(k, v)] => "(" ++ repr k ++ ", " ++ reprVal v 0 ++ ")"
    | (k, v) :: rest => "(" ++ repr k ++ ", " ++ reprVal v 0 ++ "), " ++ reprValMap rest
end

instance : Repr CborVal := ⟨reprVal⟩

mutual
  /-- Structural equality on `CborVal`. -/
  def CborVal.beq : CborVal → CborVal → Bool
    | .uint a, .uint b => a == b
    | .neg a, .neg b => a == b
    | .bytes a, .bytes b => a == b
    | .text a, .text b => a == b
    | .array a, .array b => beqList a b
    | .map a, .map b => beqMap a b
    | .bool a, .bool b => a == b
    | .null, .null => true
    | .uint _, .neg _ | .uint _, .bytes _ | .uint _, .text _ | .uint _, .array _
    | .uint _, .map _ | .uint _, .bool _ | .uint _, .null
    | .neg _, .uint _ | .neg _, .bytes _ | .neg _, .text _ | .neg _, .array _
    | .neg _, .map _ | .neg _, .bool _ | .neg _, .null
    | .bytes _, .uint _ | .bytes _, .neg _ | .bytes _, .text _ | .bytes _, .array _
    | .bytes _, .map _ | .bytes _, .bool _ | .bytes _, .null
    | .text _, .uint _ | .text _, .neg _ | .text _, .bytes _ | .text _, .array _
    | .text _, .map _ | .text _, .bool _ | .text _, .null
    | .array _, .uint _ | .array _, .neg _ | .array _, .bytes _ | .array _, .text _
    | .array _, .map _ | .array _, .bool _ | .array _, .null
    | .map _, .uint _ | .map _, .neg _ | .map _, .bytes _ | .map _, .text _
    | .map _, .array _ | .map _, .bool _ | .map _, .null
    | .bool _, .uint _ | .bool _, .neg _ | .bool _, .bytes _ | .bool _, .text _
    | .bool _, .array _ | .bool _, .map _ | .bool _, .null
    | .null, .uint _ | .null, .neg _ | .null, .bytes _ | .null, .text _
    | .null, .array _ | .null, .map _ | .null, .bool _ => false

  private def beqList : List CborVal → List CborVal → Bool
    | [], [] => true
    | x :: xs, y :: ys => CborVal.beq x y && beqList xs ys
    | [], _ :: _ | _ :: _, [] => false

  private def beqMap : List (CborText × CborVal) → List (CborText × CborVal) → Bool
    | [], [] => true
    | (k1, v1) :: xs, (k2, v2) :: ys => (k1 == k2) && CborVal.beq v1 v2 && beqMap xs ys
    | [], _ :: _ | _ :: _, [] => false
end

instance : BEq CborVal := ⟨CborVal.beq⟩

/-! ### Big-endian integer and RFC 8949 header encoding -/

/-- Encode a natural number into exactly `width` big-endian bytes. -/
def encodeBE : Nat → Nat → List UInt8
  | 0, _ => []
  | w + 1, n => encodeBE w (n / 256) ++ [UInt8.ofNat (n % 256)]

/-- Accumulator-based big-endian byte decoder. -/
def decodeBEAcc (acc : Nat) : List UInt8 → Nat
  | [] => acc
  | b :: bs => decodeBEAcc (acc * 256 + b.toNat) bs

/-- Decode a big-endian byte list into a natural number. -/
def decodeBE (bs : List UInt8) : Nat := decodeBEAcc 0 bs

private theorem decodeBEAcc_append_singleton (acc : Nat) (xs : List UInt8) (y : UInt8) :
    decodeBEAcc acc (xs ++ [y]) = decodeBEAcc acc xs * 256 + y.toNat := by
  induction xs generalizing acc with
  | nil => simp [decodeBEAcc]
  | cons x xs ih => simp [decodeBEAcc, ih]

private theorem encodeBE_length (w n : Nat) : (encodeBE w n).length = w := by
  induction w generalizing n with
  | zero => rfl
  | succ w ih => simp [encodeBE, ih]

private theorem decodeBE_encodeBE (w n : Nat) (h : n < 256 ^ w) :
    decodeBE (encodeBE w n) = n := by
  induction w generalizing n with
  | zero =>
    simp only [Nat.pow_zero] at h
    have hn : n = 0 := by omega
    subst hn
    rfl
  | succ w ih =>
    unfold decodeBE at ih ⊢
    rw [encodeBE, decodeBEAcc_append_singleton]
    have hdiv : n / 256 < 256 ^ w := by
      have hp : 256 ^ (w + 1) = 256 ^ w * 256 := Nat.pow_succ 256 w
      omega
    rw [ih (n / 256) hdiv]
    have hmod : (UInt8.ofNat (n % 256)).toNat = n % 256 := by
      simp [UInt8.toNat_ofNat', Nat.mod_eq_of_lt (show n % 256 < 256 by omega)]
    rw [hmod]
    omega

/-- Encode an RFC 8949 deterministic major-type head (`major * 32 + addInfo`) with minimal integer width. -/
def encodeHead (major n : Nat) : List UInt8 :=
  if n < 24 then
    [UInt8.ofNat (major * 32 + n)]
  else if n < 256 then
    [UInt8.ofNat (major * 32 + 24), UInt8.ofNat n]
  else if n < 65536 then
    UInt8.ofNat (major * 32 + 25) :: encodeBE 2 n
  else if n < 4294967296 then
    UInt8.ofNat (major * 32 + 26) :: encodeBE 4 n
  else
    UInt8.ofNat (major * 32 + 27) :: encodeBE 8 n

/-- Split off exactly `n` bytes from the front of `bs`, failing closed on EOF. -/
def splitExact (n : Nat) (bs : List UInt8) : Except CborError (List UInt8 × List UInt8) :=
  if n ≤ bs.length then
    .ok (bs.take n, bs.drop n)
  else
    .error .unexpectedEof

private theorem splitExact_append (xs ys : List UInt8) :
    splitExact xs.length (xs ++ ys) = .ok (xs, ys) := by
  unfold splitExact
  simp

private theorem splitExact_rest_le {n : Nat} {bs pfx rest : List UInt8}
    (h : splitExact n bs = .ok (pfx, rest)) : rest.length ≤ bs.length := by
  unfold splitExact at h
  split at h
  · simp at h
    rcases h with ⟨_, rfl⟩
    simp
  · contradiction

/-- Concept: Every HeadWidth is a closed classification of the 5-bit CBOR additional-info nibble. -/
inductive HeadWidth where
  | inline (val : ElemVal)
  | oneByte
  | twoBytes
  | fourBytes
  | eightBytes
  | reserved
  deriving Repr, BEq, DecidableEq

private def headWidthTable : Array HeadWidth :=
  #[ .inline (ElemVal.ofProof 0 (by decide)),  .inline (ElemVal.ofProof 1 (by decide))
   , .inline (ElemVal.ofProof 2 (by decide)),  .inline (ElemVal.ofProof 3 (by decide))
   , .inline (ElemVal.ofProof 4 (by decide)),  .inline (ElemVal.ofProof 5 (by decide))
   , .inline (ElemVal.ofProof 6 (by decide)),  .inline (ElemVal.ofProof 7 (by decide))
   , .inline (ElemVal.ofProof 8 (by decide)),  .inline (ElemVal.ofProof 9 (by decide))
   , .inline (ElemVal.ofProof 10 (by decide)), .inline (ElemVal.ofProof 11 (by decide))
   , .inline (ElemVal.ofProof 12 (by decide)), .inline (ElemVal.ofProof 13 (by decide))
   , .inline (ElemVal.ofProof 14 (by decide)), .inline (ElemVal.ofProof 15 (by decide))
   , .inline (ElemVal.ofProof 16 (by decide)), .inline (ElemVal.ofProof 17 (by decide))
   , .inline (ElemVal.ofProof 18 (by decide)), .inline (ElemVal.ofProof 19 (by decide))
   , .inline (ElemVal.ofProof 20 (by decide)), .inline (ElemVal.ofProof 21 (by decide))
   , .inline (ElemVal.ofProof 22 (by decide)), .inline (ElemVal.ofProof 23 (by decide))
   , .oneByte, .twoBytes, .fourBytes, .eightBytes
   , .reserved, .reserved, .reserved, .reserved ]

private def classifyAddInfo (n : Nat) (h : n < 32) : HeadWidth :=
  headWidthTable[n]'h

private theorem classifyAddInfo_lt24 (n : Nat) (h : n < 24) :
    classifyAddInfo n (by omega) = .inline (ElemVal.ofProof n (by unfold maxElemVal; omega)) := by
  have hcheck : ∀ k (hk : k < 24),
      classifyAddInfo k (by omega) = .inline (ElemVal.ofProof k (by unfold maxElemVal; omega)) := by
    intro k hk
    match k with
    | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11
    | 12 | 13 | 14 | 15 | 16 | 17 | 18 | 19 | 20 | 21 | 22 | 23 => rfl
    | k + 24 => omega
  exact hcheck n h

/-- Decode an RFC 8949 deterministic head returning `(major, arg, remainingBytes)`. -/
def decodeHead (bs : List UInt8) : Except CborError (Nat × Nat × List UInt8) :=
  match bs with
  | [] => .error .unexpectedEof
  | b :: rest =>
    let major := b.toNat / 32
    match classifyAddInfo (b.toNat % 32) (Nat.mod_lt _ (by decide)) with
    | .inline v => .ok (major, v.val, rest)
    | .oneByte =>
      match rest with
      | [] => .error .unexpectedEof
      | b1 :: rest' =>
        let n := b1.toNat
        if n < 24 then .error .nonCanonicalLength
        else .ok (major, n, rest')
    | .twoBytes =>
      match splitExact 2 rest with
      | .error e => .error e
      | .ok (bs2, rest') =>
        let n := decodeBE bs2
        if n < 256 then .error .nonCanonicalLength
        else .ok (major, n, rest')
    | .fourBytes =>
      match splitExact 4 rest with
      | .error e => .error e
      | .ok (bs4, rest') =>
        let n := decodeBE bs4
        if n < 65536 then .error .nonCanonicalLength
        else .ok (major, n, rest')
    | .eightBytes =>
      match splitExact 8 rest with
      | .error e => .error e
      | .ok (bs8, rest') =>
        let n := decodeBE bs8
        if n < 4294967296 then .error .nonCanonicalLength
        else .ok (major, n, rest')
    | .reserved => .error .unsupportedMajor

private theorem decodeHead_decreases {bs rest : List UInt8} {major n : Nat}
    (h : decodeHead bs = .ok (major, n, rest)) : rest.length < bs.length := by
  cases bs with
  | nil => simp [decodeHead] at h
  | cons b tail =>
    unfold decodeHead at h
    dsimp only at h
    split at h
    · simp at h
      rcases h with ⟨_, _, rfl⟩
      simp
    · cases tail with
      | nil => simp at h
      | cons b1 tail' =>
        dsimp only at h
        split at h
        · simp at h
        · simp at h
          rcases h with ⟨_, _, rfl⟩
          simp
          omega
    · cases hs : splitExact 2 tail with
      | error e => simp [hs] at h
      | ok p =>
        rcases p with ⟨bs2, tail'⟩
        have hle := splitExact_rest_le hs
        simp only [hs] at h
        split at h
        · simp at h
        · simp at h
          rcases h with ⟨_, _, rfl⟩
          simp
          omega
    · cases hs : splitExact 4 tail with
      | error e => simp [hs] at h
      | ok p =>
        rcases p with ⟨bs4, tail'⟩
        have hle := splitExact_rest_le hs
        simp only [hs] at h
        split at h
        · simp at h
        · simp at h
          rcases h with ⟨_, _, rfl⟩
          simp
          omega
    · cases hs : splitExact 8 tail with
      | error e => simp [hs] at h
      | ok p =>
        rcases p with ⟨bs8, tail'⟩
        have hle := splitExact_rest_le hs
        simp only [hs] at h
        split at h
        · simp at h
        · simp at h
          rcases h with ⟨_, _, rfl⟩
          simp
          omega
    · simp at h

private theorem headByte_toNat (major addInfo : Nat) (hm : major < 8) (ha : addInfo < 32) :
    (UInt8.ofNat (major * 32 + addInfo)).toNat = major * 32 + addInfo := by
  simp [UInt8.toNat_ofNat', Nat.mod_eq_of_lt (show major * 32 + addInfo < 256 by omega)]

private theorem decodeHead_encodeHead (major n : Nat) (extra : List UInt8)
    (hm : major < 8) (hn : n < maxCborUint64) :
    decodeHead (encodeHead major n ++ extra) = .ok (major, n, extra) := by
  unfold encodeHead
  split
  · rename_i h24
    have hb := headByte_toNat major n hm (by omega)
    simp only [List.cons_append, List.nil_append, decodeHead, hb]
    have hdiv : (major * 32 + n) / 32 = major := by omega
    have hmod : (major * 32 + n) % 32 = n := by omega
    simp only [hdiv, hmod, classifyAddInfo_lt24 n h24, ElemVal.ofProof_val]
  · split
    · rename_i hge24 h256
      have hb := headByte_toNat major 24 hm (by omega)
      have hn1 : (UInt8.ofNat n).toNat = n := by
        simp [UInt8.toNat_ofNat', Nat.mod_eq_of_lt (show n < 256 by omega)]
      simp only [List.cons_append, List.nil_append, decodeHead, hb]
      have hdiv : (major * 32 + 24) / 32 = major := by omega
      have hmod : (major * 32 + 24) % 32 = 24 := by omega
      have hcls : classifyAddInfo 24 (by decide) = .oneByte := rfl
      simp [hdiv, hmod, hcls, hn1, hge24]
    · split
      · rename_i hge24 hge256 h65536
        have hb := headByte_toNat major 25 hm (by omega)
        have hlen : (encodeBE 2 n).length = 2 := encodeBE_length 2 n
        have hsp : splitExact 2 (encodeBE 2 n ++ extra) = .ok (encodeBE 2 n, extra) := by
          simpa [hlen] using splitExact_append (encodeBE 2 n) extra
        have hdec : decodeBE (encodeBE 2 n) = n :=
          decodeBE_encodeBE 2 n (by change n < 65536; exact h65536)
        simp only [List.cons_append, decodeHead, hb]
        have hdiv : (major * 32 + 25) / 32 = major := by omega
        have hmod : (major * 32 + 25) % 32 = 25 := by omega
        have hcls : classifyAddInfo 25 (by decide) = .twoBytes := rfl
        simp [hdiv, hmod, hcls, hsp, hdec, hge256]
      · split
        · rename_i hge24 hge256 hge65536 h32
          have hb := headByte_toNat major 26 hm (by omega)
          have hlen : (encodeBE 4 n).length = 4 := encodeBE_length 4 n
          have hsp : splitExact 4 (encodeBE 4 n ++ extra) = .ok (encodeBE 4 n, extra) := by
            simpa [hlen] using splitExact_append (encodeBE 4 n) extra
          have hdec : decodeBE (encodeBE 4 n) = n :=
            decodeBE_encodeBE 4 n (by change n < 4294967296; exact h32)
          simp only [List.cons_append, decodeHead, hb]
          have hdiv : (major * 32 + 26) / 32 = major := by omega
          have hmod : (major * 32 + 26) % 32 = 26 := by omega
          have hcls : classifyAddInfo 26 (by decide) = .fourBytes := rfl
          simp [hdiv, hmod, hcls, hsp, hdec, hge65536]
        · rename_i hge24 hge256 hge65536 hge32
          have hb := headByte_toNat major 27 hm (by omega)
          have hlen : (encodeBE 8 n).length = 8 := encodeBE_length 8 n
          have hsp : splitExact 8 (encodeBE 8 n ++ extra) = .ok (encodeBE 8 n, extra) := by
            simpa [hlen] using splitExact_append (encodeBE 8 n) extra
          have hdec : decodeBE (encodeBE 8 n) = n :=
            decodeBE_encodeBE 8 n (by change n < maxCborUint64; exact hn)
          simp only [List.cons_append, decodeHead, hb]
          have hdiv : (major * 32 + 27) / 32 = major := by omega
          have hmod : (major * 32 + 27) % 32 = 27 := by omega
          have hcls : classifyAddInfo 27 (by decide) = .eightBytes := rfl
          simp [hdiv, hmod, hcls, hsp, hdec, hge32]

/-! ### RFC 8949 deterministic map key ordering -/

/-- Strict bytewise lexicographic comparison on raw byte lists. -/
def bytesLexLt : List UInt8 → List UInt8 → Bool
  | [], [] => false
  | [], _ :: _ => true
  | _ :: _, [] => false
  | a :: as, b :: bs =>
    if a.toNat < b.toNat then true
    else if b.toNat < a.toNat then false
    else bytesLexLt as bs

/-- RFC 8949 deterministic map-key ordering: UTF-8 byte length first, then bytewise lexicographic. -/
def keyLt (k1 k2 : CborText) : Bool :=
  let b1 := k1.toBytes
  let b2 := k2.toBytes
  if b1.length < b2.length then true
  else if b2.length < b1.length then false
  else bytesLexLt b1 b2

/-- Check that map entries are strictly ordered under `keyLt` (rejects duplicates and unsorted keys). -/
def checkMapOrder : List (CborText × CborVal) → Bool
  | [] => true
  | [_] => true
  | (k1, _) :: (k2, v2) :: rest => keyLt k1 k2 && checkMapOrder ((k2, v2) :: rest)

/-! ### Canonical predicate -/

mutual
  /-- Predicate asserting RFC 8949 deterministic encoding validity (sorted unique keys, representable lengths). -/
  def CborVal.isCanonical : CborVal → Bool
    | .uint _ => true
    | .neg _ => true
    | .bytes _ => true
    | .text s => decide (s.toBytes.length < maxCborUint64)
    | .array items => decide (items.length < maxCborUint64) && itemsCanonical items
    | .map entries =>
      decide (entries.length < maxCborUint64) && checkMapOrder entries && entriesCanonical entries
    | .bool _ => true
    | .null => true

  /-- Canonical predicate for array elements. -/
  def itemsCanonical : List CborVal → Bool
    | [] => true
    | x :: xs => x.isCanonical && itemsCanonical xs

  /-- Canonical predicate for map entries (including key byte-length bounds). -/
  def entriesCanonical : List (CborText × CborVal) → Bool
    | [] => true
    | (k, v) :: rest =>
      decide (k.toBytes.length < maxCborUint64) && v.isCanonical && entriesCanonical rest
end

/-! ### Encoding -/

mutual
  /-- Pure deterministic RFC 8949 CBOR encoder. -/
  def encode : CborVal → List UInt8
    | .uint v => encodeHead 0 v.millis
    | .neg m => encodeHead 1 m.millis
    | .bytes data =>
      let bs := data.raw.data.toList
      encodeHead 2 bs.length ++ bs
    | .text str =>
      let bs := str.toBytes
      encodeHead 3 bs.length ++ bs
    | .array items =>
      encodeHead 4 items.length ++ encodeArray items
    | .map entries =>
      encodeHead 5 entries.length ++ encodeMap entries
    | .bool .cFalse => [UInt8.ofNat 244]
    | .bool .cTrue => [UInt8.ofNat 245]
    | .null => [UInt8.ofNat 246]

  /-- Encode the concatenated elements of a CBOR array. -/
  def encodeArray : List CborVal → List UInt8
    | [] => []
    | x :: xs => encode x ++ encodeArray xs

  /-- Encode the concatenated key-value pairs of a CBOR text-keyed map. -/
  def encodeMap : List (CborText × CborVal) → List UInt8
    | [] => []
    | (k, v) :: rest =>
      let kb := k.toBytes
      encodeHead 3 kb.length ++ kb ++ encode v ++ encodeMap rest
end

/-- Encode a canonical `CborVal` into a bounded `PayloadBytes`, failing closed otherwise. -/
def encodeBytes (v : CborVal) : Except CborError PayloadBytes :=
  if !v.isCanonical then
    .error .duplicateOrUnsortedKey
  else
    let ba := ByteArray.mk (encode v).toArray
    match PayloadBytes.parse ba with
    | .ok pb => .ok pb
    | .error _ => .error .valueOutOfRange

/-! ### Decoding (well-founded on `(bs.length, count)`, zero arbitrary fuel) -/

/-- Decode a UTF-8 byte sequence into the closed `CborText` representation. -/
def decodeTextBytes (bs : List UInt8) : Except CborError CborText :=
  match String.fromUTF8? (ByteArray.mk bs.toArray) with
  | none => .error .mapKeyNotText
  | some s => .ok (CborText.ofString s)

private theorem fromUTF8?_toUTF8 (s : String) : String.fromUTF8? s.toUTF8 = some s := by
  unfold String.fromUTF8? String.toUTF8
  split
  · rfl
  · exact absurd s.isValidUTF8 (by assumption)

private theorem decodeTextBytes_toBytes (t : CborText) :
    decodeTextBytes t.toBytes = .ok t := by
  unfold decodeTextBytes CborText.toBytes
  have hba : ByteArray.mk t.toString.toUTF8.data.toList.toArray = t.toString.toUTF8 := by
    simp
  rw [hba, fromUTF8?_toUTF8]
  cases t with
  | empty =>
    simp [CborText.toString, CborText.ofString, NonEmptyText.parse]
  | nonEmpty ne =>
    simp [CborText.toString, CborText.ofString, NonEmptyText.parse, ne.valid]

private def mapKeyOfVal (v : CborVal) : Except CborError CborText :=
  match v with
  | .text k => .ok k
  | .uint _ | .neg _ | .bytes _ | .array _ | .map _ | .bool _ | .null => .error .mapKeyNotText

private def splitExactP (n : Nat) (bs : List UInt8) :
    Except CborError (List UInt8 × { rest : List UInt8 // rest.length ≤ bs.length }) :=
  match h : splitExact n bs with
  | .error e => .error e
  | .ok (pfx, rest) => .ok (pfx, ⟨rest, splitExact_rest_le h⟩)

private theorem splitExactP_append (xs ys : List UInt8) :
    ∃ h : ys.length ≤ (xs ++ ys).length,
      splitExactP xs.length (xs ++ ys) = .ok (xs, ⟨ys, h⟩) := by
  have hsp := splitExact_append xs ys
  refine ⟨splitExact_rest_le hsp, ?_⟩
  unfold splitExactP
  split
  · next e he => rw [hsp] at he; cases he
  · next pfx rest he => rw [hsp] at he; cases he; rfl

private def decodeHeadP (bs : List UInt8) :
    Except CborError (Nat × Nat × { rest : List UInt8 // rest.length < bs.length }) :=
  match h : decodeHead bs with
  | .error e => .error e
  | .ok (major, n, rest) => .ok (major, n, ⟨rest, decodeHead_decreases h⟩)

private theorem decodeHeadP_encodeHead (major n : Nat) (extra : List UInt8)
    (hm : major < 8) (hn : n < maxCborUint64) :
    ∃ h : extra.length < (encodeHead major n ++ extra).length,
      decodeHeadP (encodeHead major n ++ extra) = .ok (major, n, ⟨extra, h⟩) := by
  have hh := decodeHead_encodeHead major n extra hm hn
  refine ⟨decodeHead_decreases hh, ?_⟩
  unfold decodeHeadP
  split
  · next e he => rw [hh] at he; cases he
  · next m a r he => rw [hh] at he; cases he; rfl

mutual
  /-- Decode one canonical CBOR value, proving in its return type that remaining bytes strictly shrink. -/
  def decodeOneS (bs : List UInt8) :
      Except CborError (CborVal × { rest : List UInt8 // rest.length < bs.length }) :=
    match decodeHeadP bs with
    | .error e => .error e
    | .ok (major, n, rest) =>
      match major with
      | 0 =>
        if h : n ≤ maxTimestampMs then
          .ok (.uint (Timestamp.ofProof n h), rest)
        else
          .error .valueOutOfRange
      | 1 =>
        if h : n ≤ maxTimestampMs then
          .ok (.neg (Timestamp.ofProof n h), rest)
        else
          .error .valueOutOfRange
      | 2 =>
        match splitExactP n rest.val with
        | .error e => .error e
        | .ok (data, rest') =>
          let ba := ByteArray.mk data.toArray
          if hsz : ba.size ≤ maxPayloadBytes then
            .ok (.bytes (PayloadBytes.ofProof ba hsz),
              ⟨rest'.val, by have := rest.property; have := rest'.property; omega⟩)
          else
            .error .valueOutOfRange
      | 3 =>
        match splitExactP n rest.val with
        | .error e => .error e
        | .ok (utf8, rest') =>
          match decodeTextBytes utf8 with
          | .error e => .error e
          | .ok str =>
            .ok (.text str,
              ⟨rest'.val, by have := rest.property; have := rest'.property; omega⟩)
      | 4 =>
        match decodeArrayS n rest.val with
        | .error e => .error e
        | .ok (items, r) =>
          .ok (.array items, ⟨r.val, by have := rest.property; have := r.property; omega⟩)
      | 5 =>
        match decodeMapS n rest.val with
        | .error e => .error e
        | .ok (entries, r) =>
          if checkMapOrder entries then
            .ok (.map entries, ⟨r.val, by have := rest.property; have := r.property; omega⟩)
          else
            .error .duplicateOrUnsortedKey
      | 7 =>
        match n with
        | 20 => .ok (.bool .cFalse, rest)
        | 21 => .ok (.bool .cTrue, rest)
        | 22 => .ok (.null, rest)
        | _ => .error .unsupportedMajor
      | _ => .error .unsupportedMajor
  termination_by (bs.length, 0)

  /-- Decode exactly `count` CBOR array items. -/
  def decodeArrayS (count : Nat) (bs : List UInt8) :
      Except CborError (List CborVal × { rest : List UInt8 // rest.length ≤ bs.length }) :=
    match count with
    | 0 => .ok ([], ⟨bs, Nat.le_refl _⟩)
    | k + 1 =>
      match decodeOneS bs with
      | .error e => .error e
      | .ok (x, r1) =>
        match decodeArrayS k r1.val with
        | .error e => .error e
        | .ok (xs, r2) =>
          .ok (x :: xs, ⟨r2.val, by have h1 := r1.property; have h2 := r2.property; omega⟩)
  termination_by (bs.length, count + 1)

  /-- Decode exactly `count` CBOR text-keyed map entries. -/
  def decodeMapS (count : Nat) (bs : List UInt8) :
      Except CborError (List (CborText × CborVal) × { rest : List UInt8 // rest.length ≤ bs.length }) :=
    match count with
    | 0 => .ok ([], ⟨bs, Nat.le_refl _⟩)
    | k + 1 =>
      match decodeOneS bs with
      | .error e => .error e
      | .ok (keyVal, r1) =>
        match mapKeyOfVal keyVal with
        | .error e => .error e
        | .ok key =>
          match decodeOneS r1.val with
          | .error e => .error e
          | .ok (val, r2) =>
            match decodeMapS k r2.val with
            | .error e => .error e
            | .ok (restEntries, r3) =>
              .ok ((key, val) :: restEntries,
                ⟨r3.val, by have h1 := r1.property; have h2 := r2.property; have h3 := r3.property; omega⟩)
  termination_by (bs.length, count + 1)
end

/-- Total canonical CBOR decoder rejecting non-canonical encodings, invalid map order, and trailing bytes. -/
def decode (bs : List UInt8) : Except CborError CborVal :=
  match decodeOneS bs with
  | .error e => .error e
  | .ok (v, rest) =>
    match rest.val with
    | [] => .ok v
    | _ :: _ => .error .trailingBytes

/-- Decode a bounded `PayloadBytes` wire buffer into a canonical `CborVal`. -/
def decodeBytes (pb : PayloadBytes) : Except CborError CborVal :=
  decode pb.raw.data.toList

/-! ### Co-located Kernel Proofs -/

private theorem cast_decodeHeadP {a b : List UInt8} (h : a = b)
    {m n : Nat} {r : List UInt8} {hr : r.length < b.length}
    (hdec : decodeHeadP b = .ok (m, n, ⟨r, hr⟩)) :
    decodeHeadP a = .ok (m, n, ⟨r, h ▸ hr⟩) := by
  subst h; exact hdec

private theorem cast_decodeOneS {a b : List UInt8} (h : a = b)
    {v : CborVal} {r : List UInt8} {hr : r.length < b.length}
    (hdec : decodeOneS b = .ok (v, ⟨r, hr⟩)) :
    decodeOneS a = .ok (v, ⟨r, h ▸ hr⟩) := by
  subst h; exact hdec

private theorem decodeOneS_encode_append :
    ∀ (v : CborVal) (extra : List UInt8),
      v.isCanonical = true →
      ∃ h : extra.length < (encode v ++ extra).length,
        decodeOneS (encode v ++ extra) = .ok (v, ⟨extra, h⟩) := by
  refine CborVal.rec (motive_1 := fun v => ∀ extra, v.isCanonical = true →
      ∃ h, decodeOneS (encode v ++ extra) = .ok (v, ⟨extra, h⟩))
    (motive_2 := fun items => ∀ extra, itemsCanonical items = true →
      ∃ h, decodeArrayS items.length (encodeArray items ++ extra) = .ok (items, ⟨extra, h⟩))
    (motive_3 := fun entries => ∀ extra, entriesCanonical entries = true →
      ∃ h, decodeMapS entries.length (encodeMap entries ++ extra) = .ok (entries, ⟨extra, h⟩))
    (motive_4 := fun kv => ∀ extra, kv.2.isCanonical = true →
      ∃ h : extra.length < (encode kv.2 ++ extra).length,
        decodeOneS (encode kv.2 ++ extra) = .ok (kv.2, ⟨extra, h⟩))
    ?_ ?_ ?_ ?_ ?_ ?_ ?_ ?_ ?_ ?_ ?_ ?_ ?_
  · intro val extra _
    have hlt : val.millis < maxCborUint64 := by
      have := val.valid
      unfold maxTimestampMs maxCborUint64 at *
      omega
    rcases decodeHeadP_encodeHead 0 val.millis extra (by omega) hlt with ⟨hex, hhead⟩
    refine ⟨hex, ?_⟩
    rw [decodeOneS]
    simp only [encode, hhead, val.valid, dite_true]
    rfl
  · intro mag extra _
    have hlt : mag.millis < maxCborUint64 := by
      have := mag.valid
      unfold maxTimestampMs maxCborUint64 at *
      omega
    rcases decodeHeadP_encodeHead 1 mag.millis extra (by omega) hlt with ⟨hex, hhead⟩
    refine ⟨hex, ?_⟩
    rw [decodeOneS]
    simp only [encode, hhead, mag.valid, dite_true]
    rfl
  · intro data extra _
    have hlen_eq : data.raw.data.toList.length = data.raw.size := Array.length_toList
    have hlt : data.raw.data.toList.length < maxCborUint64 := by
      have := data.valid
      rw [← hlen_eq] at this
      unfold maxPayloadBytes maxCborUint64 at *
      omega
    rcases decodeHeadP_encodeHead 2 data.raw.data.toList.length (data.raw.data.toList ++ extra) (by omega) hlt with
      ⟨h1, hhead⟩
    rcases splitExactP_append data.raw.data.toList extra with ⟨h2, hsp⟩
    have heq : encode (.bytes data) ++ extra =
        encodeHead 2 data.raw.data.toList.length ++ (data.raw.data.toList ++ extra) := by
      simp [encode, List.append_assoc]
    have hlt' : extra.length < (encode (.bytes data) ++ extra).length := by
      rw [heq]; simp at h1 ⊢; omega
    refine ⟨hlt', ?_⟩
    rw [decodeOneS]
    have hhead' := cast_decodeHeadP heq hhead
    simp only [hhead', hsp, Array.toArray_toList, data.valid, dite_true]
    have hpb : PayloadBytes.ofProof data.raw data.valid = data := PayloadBytes.ext rfl
    rw [hpb]
  · intro str extra hcan
    have hlt : str.toBytes.length < maxCborUint64 := by
      simpa [CborVal.isCanonical] using hcan
    rcases decodeHeadP_encodeHead 3 str.toBytes.length (str.toBytes ++ extra) (by omega) hlt with
      ⟨h1, hhead⟩
    rcases splitExactP_append str.toBytes extra with ⟨h2, hsp⟩
    have heq : encode (.text str) ++ extra =
        encodeHead 3 str.toBytes.length ++ (str.toBytes ++ extra) := by
      simp [encode, List.append_assoc]
    have hlt' : extra.length < (encode (.text str) ++ extra).length := by
      rw [heq]; simp at h1 ⊢; omega
    refine ⟨hlt', ?_⟩
    rw [decodeOneS]
    have hhead' := cast_decodeHeadP heq hhead
    simp only [hhead', hsp, decodeTextBytes_toBytes]
  · intro items ih extra hcan
    simp only [CborVal.isCanonical, Bool.and_eq_true, decide_eq_true_eq] at hcan
    rcases hcan with ⟨hlen, hitems⟩
    rcases ih extra hitems with ⟨hle, hdec⟩
    rcases decodeHeadP_encodeHead 4 items.length (encodeArray items ++ extra) (by omega) hlen with
      ⟨h1, hhead⟩
    have heq : encode (.array items) ++ extra =
        encodeHead 4 items.length ++ (encodeArray items ++ extra) := by
      simp [encode, List.append_assoc]
    have hlt' : extra.length < (encode (.array items) ++ extra).length := by
      rw [heq]; simp at h1 ⊢; omega
    refine ⟨hlt', ?_⟩
    rw [decodeOneS]
    have hhead' := cast_decodeHeadP heq hhead
    simp only [hhead', hdec]
  · intro entries ih extra hcan
    simp only [CborVal.isCanonical, Bool.and_eq_true, decide_eq_true_eq] at hcan
    rcases hcan with ⟨⟨hlen, hord⟩, hentries⟩
    rcases ih extra hentries with ⟨hle, hdec⟩
    rcases decodeHeadP_encodeHead 5 entries.length (encodeMap entries ++ extra) (by omega) hlen with
      ⟨h1, hhead⟩
    have heq : encode (.map entries) ++ extra =
        encodeHead 5 entries.length ++ (encodeMap entries ++ extra) := by
      simp [encode, List.append_assoc]
    have hlt' : extra.length < (encode (.map entries) ++ extra).length := by
      rw [heq]; simp at h1 ⊢; omega
    refine ⟨hlt', ?_⟩
    rw [decodeOneS]
    have hhead' := cast_decodeHeadP heq hhead
    simp only [hhead', hdec, hord, ite_true]
  · intro b extra _
    cases b with
    | cFalse =>
      rcases decodeHeadP_encodeHead 7 20 extra (by omega) (by decide) with ⟨h1, hhead⟩
      have heq : encode (.bool .cFalse) ++ extra = encodeHead 7 20 ++ extra := by
        simp [encode, encodeHead]
      refine ⟨by rw [heq]; exact h1, ?_⟩
      rw [decodeOneS]
      have hhead' := cast_decodeHeadP heq hhead
      simp only [hhead']
    | cTrue =>
      rcases decodeHeadP_encodeHead 7 21 extra (by omega) (by decide) with ⟨h1, hhead⟩
      have heq : encode (.bool .cTrue) ++ extra = encodeHead 7 21 ++ extra := by
        simp [encode, encodeHead]
      refine ⟨by rw [heq]; exact h1, ?_⟩
      rw [decodeOneS]
      have hhead' := cast_decodeHeadP heq hhead
      simp only [hhead']
  · intro extra _
    rcases decodeHeadP_encodeHead 7 22 extra (by omega) (by decide) with ⟨h1, hhead⟩
    have heq : encode .null ++ extra = encodeHead 7 22 ++ extra := by
      simp [encode, encodeHead]
    refine ⟨by rw [heq]; exact h1, ?_⟩
    rw [decodeOneS]
    have hhead' := cast_decodeHeadP heq hhead
    simp only [hhead']
  · intro extra _
    refine ⟨by simp [encodeArray], ?_⟩
    simp [decodeArrayS, encodeArray]
  · intro x xs ihx ihxs extra hcan
    simp only [itemsCanonical, Bool.and_eq_true] at hcan
    rcases hcan with ⟨hx, hxs⟩
    rcases ihx (encodeArray xs ++ extra) hx with ⟨hle1, hdec1⟩
    rcases ihxs extra hxs with ⟨hle2, hdec2⟩
    have heq : encodeArray (x :: xs) ++ extra = encode x ++ (encodeArray xs ++ extra) := by
      simp [encodeArray, List.append_assoc]
    have hle : extra.length ≤ (encodeArray (x :: xs) ++ extra).length := by
      rw [heq]; omega
    refine ⟨hle, ?_⟩
    rw [List.length_cons, decodeArrayS]
    have hdec1' := cast_decodeOneS heq hdec1
    simp only [hdec1', hdec2]
  · intro extra _
    refine ⟨by simp [encodeMap], ?_⟩
    simp [decodeMapS, encodeMap]
  · intro kv rest ihkv ihrest extra hcan
    simp only [entriesCanonical, Bool.and_eq_true, decide_eq_true_eq] at hcan
    rcases kv with ⟨k, v⟩
    rcases hcan with ⟨⟨hk, hv⟩, hrest⟩
    rcases decodeHeadP_encodeHead 3 k.toBytes.length (k.toBytes ++ (encode v ++ (encodeMap rest ++ extra))) (by omega) hk with
      ⟨h1, hhead⟩
    rcases splitExactP_append k.toBytes (encode v ++ (encodeMap rest ++ extra)) with ⟨h2, hsp⟩
    have heq : encodeMap ((k, v) :: rest) ++ extra =
        encodeHead 3 k.toBytes.length ++ (k.toBytes ++ (encode v ++ (encodeMap rest ++ extra))) := by
      simp [encodeMap, List.append_assoc]
    have hlt1 : (encode v ++ (encodeMap rest ++ extra)).length <
        (encodeMap ((k, v) :: rest) ++ extra).length := by
      rw [heq]; simp at h1 ⊢; omega
    have hdk : decodeOneS (encodeMap ((k, v) :: rest) ++ extra) =
        .ok (.text k, ⟨encode v ++ (encodeMap rest ++ extra), hlt1⟩) := by
      rw [decodeOneS]
      have hhead' := cast_decodeHeadP heq hhead
      simp only [hhead', hsp, decodeTextBytes_toBytes]
    rcases ihkv (encodeMap rest ++ extra) hv with ⟨hlt2, hdv⟩
    rcases ihrest extra hrest with ⟨hle3, hdm⟩
    have hle : extra.length ≤ (encodeMap ((k, v) :: rest) ++ extra).length := by
      dsimp only at hlt2
      omega
    refine ⟨hle, ?_⟩
    rw [List.length_cons, decodeMapS]
    simp only [hdk, mapKeyOfVal, hdv, hdm]
  · intro k v ihv extra hv
    exact ihv extra hv

/-- Enforces: INV-CBOR-01 -/
theorem decode_encode (v : CborVal) (hv : v.isCanonical = true) :
    decode (encode v) = .ok v := by
  rcases decodeOneS_encode_append v [] hv with ⟨_, hdec⟩
  have hdec' := cast_decodeOneS (List.append_nil (encode v)).symm hdec
  unfold decode
  rw [hdec']

/-- Enforces: INV-CBOR-02 -/
theorem decode_rejects_empty : decode [] = .error .unexpectedEof := by
  rw [decode, decodeOneS]
  simp [decodeHeadP, decodeHead]

/-- Enforces: INV-CBOR-02 -/
theorem decode_rejects_trailing (v : CborVal) (extra : List UInt8)
    (hv : v.isCanonical = true) (he : extra ≠ []) :
    decode (encode v ++ extra) = .error .trailingBytes := by
  rcases decodeOneS_encode_append v extra hv with ⟨_, hdec⟩
  cases extra with
  | nil => exact absurd rfl he
  | cons b bs => simp [decode, hdec]

end Equanimity.Cbor
