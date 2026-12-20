# Glossary (`equanimity` v2 — BTEQ 2.5)

The single vocabulary authority of `equanimity` v2 (Stratum 0).
One word per concept, fixed before any invariant, type, or transition is authored.

## 1. Elemental Algebra & Geometry

Lineage: BTEQ Design Doc v2.5 (pp. 1–9); `TODO` (`EFWI` cycle, `Weight` rename).

| term | ace-owl | definition | source |
|---|---|---|---|
| **element** (n) | `Every element is a closed value.` | one of the four cyclic elements in `EFWI` order: `earth`, `fire`, `wind`, `ice`, where `earth` ↔ `wind` and `fire` ↔ `ice` are opposites and adjacent cyclic entries are left/right orthogonals. | BTEQ 2.5 pp. 2–3; `TODO` |
| **stone** (n) | `Every stone is a value that carries four element values.` | the single conserved 4-vector over `(earth, fire, wind, ice)` with each component in `0..255`, unifying currency, tiles, units, weapons, food, and battle awards. | BTEQ 2.5 p. 3 |
| **weight** (n) | `Every weight is a natural number that equals a stone sum.` | the sum of a stone's four elemental components (`0..1020`), governing action-queue priority (lighter acts first), HP scaling, and upkeep. | BTEQ 2.5 pp. 7, 12; `TODO` |
| **transmuter** (n) | `Every transmuter is a pure function that converts a silo stone.` | exact deterministic 4-element integer converter charging `1:1` same-element, `2:1` orthogonal, and `4:1` opposite ratios without creating mass. | BTEQ 2.5 pp. 3, 6 |
| **hex** (n) | `Every hex is a cube coordinate that satisfies zero sum.` | a hexagonal tile coordinate `(x, y, z)` with `x + y + z = 0` on a radius-8 field grid (`217` tiles). | BTEQ 2.5 pp. 1–2 |
| **direction** (n) | `Every direction is a closed value.` | one of the six hexagonal compass headings (`north`, `northeast`, `southeast`, `south`, `southwest`, `northwest`) partitioning the grid into six sextants. | BTEQ 2.5 p. 9 |

## 2. Units, Weapons & Binary Tactics

Lineage: BTEQ Design Doc v2.5 (pp. 6–12).

| term | ace-owl | definition | source |
|---|---|---|---|
| **scient** (n) | `Every scient is a unit that a player controls.` | a 1-hex player-controlled unit (`comp primary > 0`, `comp opp = 0`, `comp orth ≤ comp primary / 2`, lifespan `127` game-years) that equips weapons and can mount nescients in battle. | BTEQ 2.5 pp. 7–8 |
| **nescient** (n) | `Every nescient is a unit that occupies four hexes.` | a 4-hex animal unit (`comp primary > 0`, `comp opp = 0`, at most one orthogonal `≤ primary`, lifespan `63` game-years) classified into eight species (`avalanche`, `magma`, `firestorm`, `forestfire`, `icestorm`, `permafrost`, `blizzard`, `pyrocumulus`). | BTEQ 2.5 pp. 8, 11 |
| **weapon** (n) | `Every weapon is a stone that has a weapon kind.` | an imbuable elemental tool equipped by a scient: `sword` (adjacent physical), `bow` (sextant `5..8` donut physical, `1/4` dmg to 1–4 targets), `glove` (adjacent magic, `1/3` over 3 turns), or `wand` (sextant cross-line magic, `1/area` split). | BTEQ 2.5 p. 9 |
| **battle** (n) | `Every battle is a state machine that resolves field ownership.` | a deterministic two-player Binary Tactics match between an attacker squad and a defender squad (`1..8` units each) on a radius-8 hex grid. | BTEQ 2.5 pp. 1–2, 10 |
| **ply** (n) | `Every ply is a turn slice that grants two distinct actions.` | one player's 2-action combat turn for the active unit from the action queue (`move`, `target`, `pass`, `retreat`, `surrender`, `mount`), forbidding two moves or two targets in one ply. | BTEQ 2.5 pp. 4, 10 |
| **action queue** (n) | `Every action-queue is a deterministic ordering of living units.` | the living-unit turn order sorted ascending by `(weight, 255 - fieldPrimaryComp, squadSlot, isDefender)`. | BTEQ 2.5 p. 12 |

## 3. World, Economy, Contracts & Agents

Lineage: BTEQ Design Doc v2.5 (pp. 3–6, 12–15).

| term | ace-owl | definition | source |
|---|---|---|---|
| **field** (n) | `Every field is a territory that has a field state.` | a radius-8 hex territory with a stronghold, silo, attacker queue (cap `6`), and closed `FieldState` (`produce`, `yield`, `battle`, or `wildEcology`). | BTEQ 2.5 pp. 4–6; `TODO` |
| **stronghold** (n) | `Every stronghold is a structure that houses factories and a silo.` | the field's production and storage hub containing factories (`armory`, `farm`, `home`, `stable`), silo, and defending squad. | BTEQ 2.5 pp. 5–6 |
| **world clock** (n) | `Every world-clock is a pure function that derives game time.` | deterministic calendar mapping real time since world creation to game time (`4m = 1 day`, `24m = 1 week`, `2h = 1 month`, `8h = 1 season`, `1d = 1 year`, `14d = 1 generation`). | BTEQ 2.5 pp. 3–4 |
| **contract** (n) | `Every contract is a signed agreement that grants permissions.` | a server-archived capability agreement between two non-world players (`trade`, `road`, `peaceTreaty`, `intelView`) ratified atomically on the next game day. | BTEQ 2.5 pp. 12–14 |
| **agent** (n) | `Every agent is an automated actor that submits world commands.` | a customizable player-owned or stone-billed world-hosted automation sharing the exact same typed `WorldCommand` interface as human players. | BTEQ 2.5 pp. 4, 14 |

## 4. Architecture & Enforcement

| term | ace-owl | definition | source |
|---|---|---|---|
| **value wrapper** (n) | `Every value-wrapper is a structure that carries a proof and that restricts a constructor.` | a `private mk ::` single-constructor structure in `Equanimity.Types.Values` pairing a raw carrier with a non-trivial `Prop` invariant. | `aspergillus` v2 |
| **non-empty list** (n) | `Every non-empty-list is a structure that carries a head and a tail.` | a total non-empty sequence (`NonEmpty α`) eliminating partial `head!` indexing. | `aspergillus` v2 |
| **wire schema** (n) | `Every wire-schema is a closed IR that drives target emitters.` | the single authoritative Lean protocol description (`Equanimity.Wire.Schema`) hashed by `SCHEMA_HASH` and emitted into Rust and TypeScript. | `aspergillus` v2 Topology 3–4 |
