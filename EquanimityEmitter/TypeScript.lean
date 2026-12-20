import Equanimity.Types.Values
import Equanimity.Types.NonEmpty
import Equanimity.Wire.Schema

/-!
  Pure, deterministic, theorem-anchored TypeScript wire binding emitter
  (`EquanimityEmitter.TypeScript`). Consumes `Equanimity.Wire.WireProtocol`
  (`btProtocol`) and emits strict, zero-`any` TypeScript source code with
  schema-hash verification and runtime ingress decoders over `unknown`.
-/

namespace EquanimityEmitter.TypeScript

open Equanimity.Types
open Equanimity.Types.Values
open Equanimity.Wire

/-! ## 1. String Escaping & Identifier Helpers -/

private def tsCharEscapes : List (Char × String) :=
  [('"', "\\\""), ('\\', "\\\\"), ('\n', "\\n"), ('\r', "\\r"), ('\t', "\\t")]

private def escapeTsChar (c : Char) : String :=
  match tsCharEscapes.find? (fun p => p.1 == c) with
  | some (_, esc) => esc
  | none          => String.singleton c

private def escapeTsString (s : String) : String :=
  String.join (s.toList.map escapeTsChar)

private def tsStringLit (s : String) : String :=
  "\"" ++ escapeTsString s ++ "\""

private def toUpperSnakeChars : List Char → Bool → List Char
  | [], _prev => []
  | c :: cs, prevLowerOrDigit =>
      let currUpper := c.isUpper
      let currLowerOrDigit := c.isLower || c.isDigit
      if currUpper && prevLowerOrDigit then
        '_' :: c.toUpper :: toUpperSnakeChars cs false
      else
        c.toUpper :: toUpperSnakeChars cs currLowerOrDigit

private def toUpperSnake (s : String) : String :=
  String.ofList (toUpperSnakeChars s.toList false)

private def isUnitSum (variants : NonEmpty WireVariant) : Bool :=
  variants.toList.all (fun v => v.fields.isEmpty)

/-! ## 2. Type Emission -/

/-- Emit the TypeScript primitive type name for a closed `WirePrim`. -/
def emitPrim : WirePrim → String
  | .u8         => "number"
  | .u16        => "number"
  | .u32        => "number"
  | .u64        => "number"
  | .i16        => "number"
  | .text       => "string"
  | .bytes      => "Uint8Array"
  | .schemaHash => "string"

/-- Emit the TypeScript type expression for a closed `WireTypeRef`. -/
def emitTypeRef : WireTypeRef → String
  | .prim p     => emitPrim p
  | .named name => name.raw
  | .list elem  => "readonly (" ++ emitTypeRef elem ++ ")[]"

private def emitRecordField (f : WireField) : String :=
  "  readonly " ++ f.name.raw ++ ": " ++ emitTypeRef f.ty ++ ";"

private def emitVariantField (f : WireField) : String :=
  "readonly " ++ f.name.raw ++ ": " ++ emitTypeRef f.ty

private def emitTaggedVariant (v : WireVariant) : String :=
  let tagPart := "readonly tag: " ++ tsStringLit v.tag.raw
  match v.fields with
  | [] => "  | { " ++ tagPart ++ " }"
  | fs => "  | { " ++ tagPart ++ "; " ++ String.intercalate "; " (fs.map emitVariantField) ++ " }"

/-- Emit the TypeScript declaration(s) for a closed `WireTypeDef`. -/
def emitTypeDef (d : WireTypeDef) : String :=
  match d.body with
  | .record [] =>
      "export interface " ++ d.name.raw ++ " {}"
  | .record fs =>
      "export interface " ++ d.name.raw ++ " {\n"
        ++ String.intercalate "\n" (fs.map emitRecordField)
        ++ "\n}"
  | .sum variants =>
      if isUnitSum variants then
        let lits := variants.toList.map (fun v => tsStringLit v.tag.raw)
        "export type " ++ d.name.raw ++ " = " ++ String.intercalate " | " lits ++ ";\n\n"
          ++ "export const ALL_" ++ toUpperSnake d.name.raw ++ " = ["
          ++ String.intercalate ", " lits ++ "] as const;"
      else
        "export type " ++ d.name.raw ++ " =\n"
          ++ String.intercalate "\n" (variants.toList.map emitTaggedVariant)
          ++ ";"

/-! ## 3. Strict Runtime Ingress Decoders -/

/-- Shared zero-`any` runtime ingress decoder helpers over `unknown`. -/
def decoderRuntime : String :=
  String.intercalate "\n"
    [ "export type DecodeResult<T> ="
    , "  | { readonly ok: true; readonly value: T }"
    , "  | { readonly ok: false; readonly error: string };"
    , ""
    , "function decodeOk<T>(value: T): DecodeResult<T> {"
    , "  return { ok: true, value };"
    , "}"
    , ""
    , "function decodeErr<T>(error: string): DecodeResult<T> {"
    , "  return { ok: false, error };"
    , "}"
    , ""
    , "export function asRecord(raw: unknown, label: string): DecodeResult<Record<string, unknown>> {"
    , "  if (typeof raw !== \"object\" || raw === null || Array.isArray(raw)) {"
    , "    return decodeErr(`${label}: expected object`);"
    , "  }"
    , "  return decodeOk(raw as Record<string, unknown>);"
    , "}"
    , ""
    , "export function decodeNumber(raw: unknown, label: string): DecodeResult<number> {"
    , "  if (typeof raw !== \"number\" || !Number.isFinite(raw)) {"
    , "    return decodeErr(`${label}: expected finite number`);"
    , "  }"
    , "  return decodeOk(raw);"
    , "}"
    , ""
    , "export function decodeIntRange("
    , "  raw: unknown,"
    , "  min: number,"
    , "  max: number,"
    , "  label: string,"
    , "): DecodeResult<number> {"
    , "  const n = decodeNumber(raw, label);"
    , "  if (!n.ok) {"
    , "    return n;"
    , "  }"
    , "  if (!Number.isInteger(n.value) || n.value < min || n.value > max) {"
    , "    return decodeErr(`${label}: expected integer in [${min}, ${max}]`);"
    , "  }"
    , "  return n;"
    , "}"
    , ""
    , "export function decodeString(raw: unknown, label: string): DecodeResult<string> {"
    , "  if (typeof raw !== \"string\") {"
    , "    return decodeErr(`${label}: expected string`);"
    , "  }"
    , "  return decodeOk(raw);"
    , "}"
    , ""
    , "const SCHEMA_HASH_PATTERN = /^[0-9a-f]{64}$/;"
    , ""
    , "export function decodeSchemaHash(raw: unknown, label: string): DecodeResult<string> {"
    , "  if (typeof raw !== \"string\" || !SCHEMA_HASH_PATTERN.test(raw)) {"
    , "    return decodeErr(`${label}: expected 64-character lowercase hex schema hash`);"
    , "  }"
    , "  return decodeOk(raw);"
    , "}"
    , ""
    , "export function decodeBytes(raw: unknown, label: string): DecodeResult<Uint8Array> {"
    , "  if (!(raw instanceof Uint8Array)) {"
    , "    return decodeErr(`${label}: expected Uint8Array`);"
    , "  }"
    , "  return decodeOk(raw);"
    , "}"
    , ""
    , "export function decodeArray<T>("
    , "  raw: unknown,"
    , "  decodeElem: (item: unknown, label: string) => DecodeResult<T>,"
    , "  label: string,"
    , "): DecodeResult<readonly T[]> {"
    , "  if (!Array.isArray(raw)) {"
    , "    return decodeErr(`${label}: expected array`);"
    , "  }"
    , "  const out: T[] = [];"
    , "  for (let i = 0; i < raw.length; i++) {"
    , "    const item = decodeElem(raw[i], `${label}[${i}]`);"
    , "    if (!item.ok) {"
    , "      return item;"
    , "    }"
    , "    out.push(item.value);"
    , "  }"
    , "  return decodeOk(out);"
    , "}" ]

private def emitDecodeExpr (ty : WireTypeRef) (rawExpr labelExpr : String) (depth : Nat) : String :=
  match ty with
  | .prim .u8         => "decodeIntRange(" ++ rawExpr ++ ", 0, 255, " ++ labelExpr ++ ")"
  | .prim .u16        => "decodeIntRange(" ++ rawExpr ++ ", 0, 65535, " ++ labelExpr ++ ")"
  | .prim .u32        => "decodeIntRange(" ++ rawExpr ++ ", 0, 4294967295, " ++ labelExpr ++ ")"
  | .prim .u64        => "decodeIntRange(" ++ rawExpr ++ ", 0, Number.MAX_SAFE_INTEGER, " ++ labelExpr ++ ")"
  | .prim .i16        => "decodeIntRange(" ++ rawExpr ++ ", -32768, 32767, " ++ labelExpr ++ ")"
  | .prim .text       => "decodeString(" ++ rawExpr ++ ", " ++ labelExpr ++ ")"
  | .prim .bytes      => "decodeBytes(" ++ rawExpr ++ ", " ++ labelExpr ++ ")"
  | .prim .schemaHash => "decodeSchemaHash(" ++ rawExpr ++ ", " ++ labelExpr ++ ")"
  | .named name       => "decode" ++ name.raw ++ "(" ++ rawExpr ++ ", " ++ labelExpr ++ ")"
  | .list elem        =>
      let itemVar := "item" ++ toString depth
      let labelVar := "itemLabel" ++ toString depth
      "decodeArray(" ++ rawExpr ++ ", (" ++ itemVar ++ ", " ++ labelVar ++ ") => "
        ++ emitDecodeExpr elem itemVar labelVar (depth + 1) ++ ", " ++ labelExpr ++ ")"

private def emitFieldDecodeLines (indent : String) (f : WireField) : List String :=
  let keyLit := tsStringLit f.name.raw
  let varName := "f_" ++ f.name.raw
  let labelExpr := "label + " ++ tsStringLit ("." ++ f.name.raw)
  let rawExpr := "rec.value[" ++ keyLit ++ "]"
  [ indent ++ "if (!Object.prototype.hasOwnProperty.call(rec.value, " ++ keyLit ++ ")) {"
  , indent ++ "  return decodeErr(" ++ labelExpr ++ " + \": missing field\");"
  , indent ++ "}"
  , indent ++ "const " ++ varName ++ " = " ++ emitDecodeExpr f.ty rawExpr labelExpr 0 ++ ";"
  , indent ++ "if (!" ++ varName ++ ".ok) {"
  , indent ++ "  return " ++ varName ++ ";"
  , indent ++ "}" ]

private def emitFieldAssign (f : WireField) : String :=
  f.name.raw ++ ": f_" ++ f.name.raw ++ ".value"

private def emitUnitCase (v : WireVariant) : String :=
  "    case " ++ tsStringLit v.tag.raw ++ ":\n"
    ++ "      return decodeOk(" ++ tsStringLit v.tag.raw ++ " as const);"

private def emitTaggedCase (v : WireVariant) : String :=
  let fieldLines := v.fields.flatMap (emitFieldDecodeLines "      ")
  let assigns := ("tag: " ++ tsStringLit v.tag.raw ++ " as const") :: v.fields.map emitFieldAssign
  let header := "    case " ++ tsStringLit v.tag.raw ++ ": {"
  let retLine := "      return decodeOk({ " ++ String.intercalate ", " assigns ++ " });"
  let footer := "    }"
  String.intercalate "\n" (header :: (fieldLines ++ [retLine, footer]))

/-- Emit the strict runtime decoder `decode<TypeName>` for a closed `WireTypeDef`. -/
def emitDecoder (d : WireTypeDef) : String :=
  let fnHeader :=
    "export function decode" ++ d.name.raw
      ++ "(raw: unknown, label: string = " ++ tsStringLit d.name.raw ++ "): DecodeResult<"
      ++ d.name.raw ++ "> {"
  match d.body with
  | .record [] =>
      String.intercalate "\n"
        [ fnHeader
        , "  const rec = asRecord(raw, label);"
        , "  if (!rec.ok) {"
        , "    return rec;"
        , "  }"
        , "  return decodeOk({});"
        , "}" ]
  | .record fs =>
      let fieldLines := fs.flatMap (emitFieldDecodeLines "  ")
      let assigns := fs.map (fun f => "    " ++ emitFieldAssign f ++ ",")
      String.intercalate "\n"
        ([ fnHeader
         , "  const rec = asRecord(raw, label);"
         , "  if (!rec.ok) {"
         , "    return rec;"
         , "  }" ]
        ++ fieldLines
        ++ ["  return decodeOk({"]
        ++ assigns
        ++ ["  });", "}"])
  | .sum variants =>
      if isUnitSum variants then
        String.intercalate "\n"
          ([ fnHeader
           , "  const s = decodeString(raw, label);"
           , "  if (!s.ok) {"
           , "    return s;"
           , "  }"
           , "  switch (s.value) {" ]
          ++ variants.toList.map emitUnitCase
          ++ [ "    default:"
             , "      return decodeErr(label + \": unexpected variant \" + s.value);"
             , "  }"
             , "}" ])
      else
        String.intercalate "\n"
          ([ fnHeader
           , "  const rec = asRecord(raw, label);"
           , "  if (!rec.ok) {"
           , "    return rec;"
           , "  }"
           , "  if (!Object.prototype.hasOwnProperty.call(rec.value, \"tag\")) {"
           , "    return decodeErr(label + \".tag: missing discriminant\");"
           , "  }"
           , "  const tag = decodeString(rec.value[\"tag\"], label + \".tag\");"
           , "  if (!tag.ok) {"
           , "    return tag;"
           , "  }"
           , "  switch (tag.value) {" ]
          ++ variants.toList.map emitTaggedCase
          ++ [ "    default:"
             , "      return decodeErr(label + \".tag: unexpected variant \" + tag.value);"
             , "  }"
             , "}" ])

/-! ## 4. Full Protocol Emission -/

private def emitConstants (p : WireProtocol) : String :=
  let hash := computeSchemaHash p
  String.intercalate "\n"
    [ "export const PROTOCOL_VERSION = " ++ tsStringLit p.version.raw ++ " as const;"
    , "export const SCHEMA_HASH = " ++ tsStringLit hash.raw ++ " as const;"
    , ""
    , "export function verifySchemaHash(actual: string): boolean {"
    , "  return actual === SCHEMA_HASH;"
    , "}" ]

/-- Emit the complete strict TypeScript wire module for a `WireProtocol`. -/
def emitProtocol (p : WireProtocol) : String :=
  "// AUTO-GENERATED BY equanimity emit — DO NOT EDIT\n\n"
    ++ emitConstants p
    ++ "\n\n"
    ++ String.intercalate "\n\n" (p.types.toList.map emitTypeDef)
    ++ "\n\n"
    ++ decoderRuntime
    ++ "\n\n"
    ++ String.intercalate "\n\n" (p.types.toList.map emitDecoder)
    ++ "\n"

/-- Emit the complete strict TypeScript wire module for `btProtocol`. -/
def emitBtTypeScript : String :=
  emitProtocol btProtocol

/-! ## 5. SurfaceDoctrine Kernel Anchor Theorem -/

/-- Enforces: INV-EMIT-TS-01 -/
theorem emitProtocol_ne_empty : ∀ p : WireProtocol, emitProtocol p ≠ "" := by
  intro p h
  unfold emitProtocol at h
  have hsz := congrArg String.utf8ByteSize h
  simp [String.utf8ByteSize_append] at hsz

end EquanimityEmitter.TypeScript
