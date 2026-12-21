# Equanimity (`v2`) — Graphics, Art Direction & Asset Pipeline Root Index

This document roots all completed visual design, 3D modeling/rigging, lookdev, and client graphics work for **Equanimity & Binary Tactics (`BTEQ v2.5`)** so any contributor or agent can pick up cleanly without digging through scratch folders or chat history.

For the full engine & browser implementation roadmap, see [`ue5-browser-graphics-plan.md`](./ue5-browser-graphics-plan.md). For game rules and wire contracts, see [`../glossary.md`](../glossary.md) and [`invariants.md`](./invariants.md).

---

## 1. Locked Art Direction & Visual Synthesis

Equanimity is built on the **PERMITTED // RIXIM Design System (`v1.0.0`)** (`/Users/rix/.gemini/antigravity/scratch/rixim-design-system/DESIGN_SYSTEM.md`), resolving the tension between stark architectural minimalism and living tactical-game richness via a three-layer split:

1. **Playable Foreground — Units & Tile Top Faces (`SUPERHOT` × `Rez` × `Final Fantasy Tactics` / `Ogre Battle` × `Into the Breach` × `SNKRX` / `hustle`):**
   - Strict *Yohji Yamamoto / Sol LeWitt / The Designers Republic* restraint.
   - **60/40 Neutral Mesh Split:** ~60% matte obsidian/slate armor core + ~35% gallery-chalk dyeable cloth/stone plates + ~5% full-bright Signal CRT emissive apertures, faceplate icon borders, and weapon cores.
   - One neutral rigged mesh per archetype dynamically tinted in-engine to all 4 elements via `MI_Unit_6040`.
2. **Magic & Ability VFX (`Andy Gilmore × Chris Bachalo × Rez × James Turrell × Jessica Eaton × Mr Div × dvdp × Tron`):**
   - **Andy Gilmore**, **Mr Div**, **dvdp**, **Jessica Eaton**, and **Rez** form the mathematical radial/hexagonal geometric sigil and optical wireframe chassis (anchored by the 5 exact 2013 `game_look.md` Tumblr posts: `#1154` hypocycloid rosette, `#1243` stepped 4-element ribbon, `#1276` 19-hex wireframe lattice, `#1308` hex-cube lattice, `#1502` monochrome triangle tessellation).
   - **James Turrell** informs volumetric light apertures and atmospheric field gradients.
   - **Chris Bachalo**'s dense kinetic micro-detail (crackling shard clusters, orbiting glyphs, stylized energy curls) swarms along the sigil edges and impact bursts.
3. **Biomes, Hex Cutaways & Backgrounds (`Mœbius × Geof Darrow`):**
   - **Mœbius** establishes serene alien-pastoral horizons, crystalline monoliths, and calm negative space.
   - **Geof Darrow**'s obsessive micro-worldbuilding (geological strata, conduits, overgrown mechanical relics, tiny architectural detail) lives inside hex side-walls, ruins, and background panoramas without polluting top-face unit legibility.

### Locked `01 · SIGNAL CRT` Elemental Palette

| Element | Hex Stone / Mineral | Emissive Signal | Unit Cloth / Matte |
|---|---|---|---|
| **Earth** *(Solar Ochre)* | `#7A5218` | `#FF9E1B` | `#C87414` |
| **Fire** *(Akira Vermilion)* | `#7A1216` / `#14161B` | `#FF2A2A` | `#B81D1D` |
| **Wind** *(Phosphor Mint)* | `#126639` (+ Chalk `#EAE8E1`) | `#39FF88` | `#18A858` |
| **Ice** *(CRT Cyan)* | `#0A5E73` | `#00E5FF` | `#0E8FB8` |
| **Void / Architecture** | `#050507`, `#0C0D10`, `#14161B`, `#1E2128`, `#474B52` | — | — |

---

## 2. Completed Canonical 3D Asset Roster

All **12 character/mount models**, **3 weapon props**, and **15 Signal CRT hex tiles** have been generated, reconstructed, rigged, and visually verified.

### 2.1 Scients (8 Rigged Archetypes — 4 Weapons × Female/Male)
Monumental weapon-icon faceplates with **zero external floating halos**, illuminated eye/face apertures, and lit icon borders:

| Weapon | Class | Hood | Faceplate Icon | Gender Read | Rig Status (`kelce`) |
|---|---|---|---|---|---|
| **`◆` Sword** | Physical · Melee | Unhooded | Giant Vertical Diamond | V-slot (F) / bar visor (M) | `01_sword_female`, `02_sword_male` — rigged (`29–47` bones), cleaned |
| **`⌃` Bow** | Physical · Ranged | Unhooded | Swept Twin-Fin Chevron | V-slot (F) / bar visor (M) | `03_bow_female`, `04_bow_male` — rigged, cape weight fix applied in animation pass |
| **`◎` Glove (Touch)** | Magic · Melee | Hooded | Two Clean Concentric Circles + Lit Round Core | Hooded silhouette + glowing gauntlets (**no prop**) | `05_glove_female`, `06_glove_male` — rigged, boot-floor plane cleaned |
| **`⦵` Wand** | Magic · Ranged | Hooded | Faceplate Halo Ring + Lit Horizontal Cross-Slot | Hooded silhouette, raised upright wand hold | `07_wand_female`, `08_wand_male` — rigged, boot-floor plane cleaned |

### 2.2 Nescients (4 Rigged Plinth-Free Elemental Mounts)
- **`09_earth_bear`** — Armored Stone Bear (5/5 claws, 31 bones)
- **`10_fire_panther`** — Armored Obsidian Panther (4/4 claws, 25 bones + tail)
- **`11_wind_emu`** — Flightless Armored Emu (3 toes, 2-legged, 27 bones)
- **`12_ice_stag`** — Armored Arctic Stag (2-part cloven hooves, 26 bones)

### 2.3 Sculpted Weapon Props (3 Static `.glb`s, Scaled to Scient Height `H`)
- **`weapon_01_sword`** (`~0.60H`, right hand)
- **`weapon_02_bow`** (`~0.68H`, left hand)
- **`weapon_03_wand`** (`~0.42H`, right hand raised upright at chest/shoulder height)
- *(Glove / Touch uses glowing gauntlets directly on the character mesh — no external prop.)*

### 2.4 Hex Tiles & Remaining `required_assets.md` Objects
- **15 Pointy-Top Hex Tiles (DONE):** 5 elements × 3 variants (Earth, Fire, Wind, Ice, Void) locked to exact `01 · SIGNAL CRT` mineral/emissive swatches (`08_hex_tiles_signal_crt_sheet.png` + 3D `.glb` meshes on `kelce`).
- **Nescients (`required_assets.md` rules):** 4-tile footprint, rideable by Scients, Female/Male + 8 primary/secondary attack archetypes (`Avalanche`, `Blizzard`, `Firestorm`, `Forestfire`, `Icestorm`, `Magma`, `Permafrost`, `Pyrocumulus`) mapped across `Ranged`, `DOT`, `AOE`, `Full`.
- **Remaining Base Objects (`TODO`):** **Stones** (elemental pickups on tiles), **Bags** (carried by Scients/Nescients), and **Stronghold + 5 Combined Structures** (`Stronghold`, `Home`, `Stable`, `Farm`, `Armory`, combined `Silo+Pump` — composition-invariant brutalist monoliths).

### 2.5 Legacy Drive Specs & 6-Screen Map (`equanimity-art/`)
All 2012–2015 Google Drive graphics specs and hand-drawn `aequalis_wireframes` (`p1`–`p6` + `screen_layout_2012.pdf`) plus the 2014 Docker 217-hex battlefield reference are consolidated in `/Users/rix/.gemini/antigravity/scratch/equanimity-art/` (live hub: `http://127.0.0.1:8767/equanimity-art/workbench.html`):
1. `01_splash_lobby` (`wireframe p1–p2`): Void splash, public-key Auth, Games in Progress sorted by shortest turn timer, Join/Create Game.
2. `02_world_view` (`wireframe p5 bot`, `client/src/views/world.ts`): Macro hex Worldfields with 3 visibility tiers, roads, embattled indicators.
3. `03_actions_fields` (`wireframe p3–p4`): Persistent top nav + urgency-sorted action queue (Vermilion embattled alerts vs. factory actions).
4. `04_stronghold_view` (`wireframe p4–p5`): Zoomed Stronghold (`House`, `Armory`, `Stable`, `Farm`, `Silo+Pump`) + 13-action rail.
5. `05_battle_view` (2014 Docker 217-hex Ice field + `screen_layout_2012.pdf` + `client/src/ui/hud.ts`): 217-hex radius-8 battlefield, white-ring Defenders vs. black-ring Attackers, Actor/Target `{E,F,I,W}` composition panels, Bow donut range & combat VFX, Combat Log.
6. `06_players_contracts` (`wireframe p6`): Fog-of-war player directory, contracts/treaties, post-battle reconciliation.

---

## 3. Lookdev Findings (Adopted vs. Rejected)

| Direction | Status | Notes |
|---|---|---|
| **Clean Full-Res 3D** (`clean-3d.html`) | **ADOPTED (UE 5.9 Primary)** | Crisp real-time PBR lighting, `+14°` head tilt, `27°` tactical camera angle, illuminated faceplate rims so weapon icons read cleanly from tactical distance. |
| **Hard-Edge Aliased 32-Bit RGB** (`aliased-32bit.html`, `unified-32bit.html`) | **VALIDATED 2D FALLBACK** | Smooth PBR rendered cleanly then downsampled with `BOX` RGB + binary alpha edge (`64px`/`80px`) — zero toon shader, zero outlines, zero Bayer dither. |
| **Blender Bayer/AgX Post-Process & Toon+Outline Filters** (`lookdev/`, `lookdev_v2/`, `itb.html`) | **REJECTED** | Looked like noisy post-processed 3D filters rather than authentic pixel art or clean 3D. Do not repeat. |
| **Gaussian Splats / Ink Studio** (`ink-studio.html`) | **REJECTED** | Blurry/soupy off the hero angle + slow CPU SDF baking — unsuitable for multi-angle tactical hex clarity. |

---

## 4. Infrastructure & Asset Locations

| Machine / Location | Role | Key Paths |
|---|---|---|
| **Equanimity Repo (`v2`)** | Authoritative Lean 4.35 core + Rust `axum` server + UE 5.9 plan | `/Users/rix/.gemini/antigravity/scratch/equanimity/` (`AFDudley/equanimity`, branch `v2`, `SCHEMA_HASH = 64fb4661…`) |
| **Design System & Visual Refs (`AFDudley/design-system`, private)** | Design tokens, specs, lookdev preview pages, CV-curated Tumblr archive (`3,222` thumbs + `Top 30` full-res + `12-NN` similarity graph) | `git@github.com:AFDudley/design-system.git` · local `/Users/rix/.gemini/antigravity/scratch/rixim-design-system/` (`http://127.0.0.1:8767/`) |
| **Art & Screen Iteration Hub (`AFDudley/equanimity_art`, private)** | Consolidated Google Drive wireframes & docs, 2014 Docker battlefield, canonical 3D inputs, CV Top 30 refs, versioned `03_screens/` comps, `workbench.html` | `git@github.com:AFDudley/equanimity_art.git` · local `/Users/rix/.gemini/antigravity/scratch/equanimity-art/` (`http://127.0.0.1:8767/equanimity-art/workbench.html`) |
| **Local 3D Render Overviews** | Pulled verification overviews of all 12 rigged models | `/Users/rix/code/claude_desktop_scratch/renders/` |
| **`kelce` (NVIDIA GPU Workstation)** | 3D reconstruction (Hunyuan3D `:8081`), rigging (UniRig), Blender animation/VFX renders, Lean 4 + Rust build host, `herdr` hub | `/home/rix/equanimity-3d-canonical/` (`cleaned/`, `clean_3d_weapons/renders/`, weapons, hex tiles); Lean/Rust ready in `~/.elan/bin` & `~/.cargo/bin` |
| **`marks` (`mtm@marks` / `10.5.5.1`, Apple M4 Pro 64 GB)** | Registered in `herdr` on `kelce` (`herdr --machine marks`); MPS GPU compute for CV embedding & dataset curation (`DINOv2` + `OpenCLIP` + `HDBSCAN` + `MMR`) | `/Users/mtm/rixim-curation/` |

---

## 5. Immediate Next Steps

1. **Review & Pull Distinct Weapon Animations + VFX:** Pull `/home/rix/equanimity-3d-canonical/clean_3d_weapons/renders/` from `kelce` (4 distinct weapon motions + Signal CRT VFX for Sword, Bow, Glove, Wand) onto a clean preview page.
2. **Phase 0 — Boot Authoritative Server (`kelce`):** Run `./scripts/build_ffi.sh` and launch `equanimity-server` with `EQUANIMITY_DEV_BOT=1` on `:8080`; verify `/health` and WebSocket `Handshake` against `SCHEMA_HASH`.
3. **Phase 1–5 — UE 5.9 Browser Client (WebAssembly + WebGPU):** Follow [`ue5-browser-graphics-plan.md`](./ue5-browser-graphics-plan.md) to build UE 5.9 (`5.9` source + `emsdk 6.0.10`), wire `UEquanimityNetSubsystem` to the Lean 4 wire protocol, import the 12 rigged units + 3 weapons + 15 hex tiles with `MI_Unit_6040`, and deploy behind COOP/COEP headers.
