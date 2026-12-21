# Equanimity v2 — UE 5.9 Graphics Integration & Browser Playability Plan

**Status:** Proposed execution plan (`v2` branch)  
**Primary Target:** Unreal Engine 5.9 (C++ project, Mobile Renderer + native **WebAssembly / WebGPU** browser target, desktop-compatible)  
**Authoritative Backend:** Existing pure **Lean 4.35.0** core (`libequanimity.so`) + **Rust `axum`** server (`server/`)  
**Protocol Baseline:** `PROTOCOL_VERSION = "1.0.0"`, `SCHEMA_HASH = "64fb4661a8835ce22568e8d255fcba60ae515991a1711c440970fae9dd83d599"`

---

## 1. Goal & Architecture Summary

Make the Lean 4 `equanimity` v2 game immediately runnable and playable in a modern desktop web browser (Chrome / Edge) while keeping **Unreal Engine 5** as the primary graphics and game-client target — without duplicating game rules outside the verified Lean kernel.

Unreal Engine 5.9 (released December 10, 2026) officially reintroduced native web targeting via **WebAssembly (Wasm) + WebGPU (Dawn)** (`Platforms > Wasm`), requiring a C++ UE5 project, a source build of UE 5.9, `emsdk 6.0.10`, and the Mobile Renderer. This allows a single UE 5.9 C++ client codebase to target both native desktop and browser playback directly against the existing Lean/Rust WebSocket backend:

```text
+-------------------------------------------------------------------+
| Browser (Chrome / Edge · WebGPU + WebAssembly · COOP/COEP)        |
|   UE 5.9 Packaged C++ Client (EquanimityUE5 · Mobile Renderer)    |
|   - 217 Pointy-Top Hex Board (InstancedStaticMesh)                |
|   - 12 Canonical Rigged Units + 3 Sculpted Weapons + VFX          |
|   - 60/40 Signal CRT Material Instances (4 Elements)              |
|   - UEquanimityNetSubsystem (UE WebSockets + Json)                |
+---------------------------------+---------------------------------+
                                  |  JSON Text Frames (WS / HTTPS)
                                  |  Handshake { schemaHash }
                                  |  SubmitAction <-> SnapshotView
                                  v
+-------------------------------------------------------------------+
| Authoritative Server (kelce · Ubuntu Linux)                       |
|   server/ (Rust axum + tokio + rusqlite WAL + EQUANIMITY_DEV_BOT) |
|     -> c_shim/equanimity_ffi.c -> libequanimity.so (Lean 4.35.0)  |
+-------------------------------------------------------------------+
```

### Non-Negotiable Architecture Rules
1. **Lean stays 100% authoritative:** UE5 never computes combat math, turn order, targeting validity, or win conditions. UE5 renders `BattleSnapshotView` directly, highlights only Lean-provided `legalMoves` and `legalTargets`, and sends typed `BattleCommand` payloads (`submitAction`, `syncSince`, `tickTimeout`).
2. **Zero wire drift:** Every client connects with fail-closed `BattleCommand::Handshake { schemaHash }`. Existing `client/` (Vite + PixiJS v8) continues working untouched against the same server.
3. **One neutral 3D model per archetype, tinted per element in UE5:** All 32 Scient variants (4 elements × 4 weapons × 2 sexes) and 8 Nescient species (4 base animals × 2 orthogonal blends) are driven by parameterized Material Instances rather than per-element meshes.

---

## 2. Locked Art & Asset Specification

All visual decisions below are locked and staged on `kelce:/home/rix/equanimity-3d-canonical/`.

### 2.1 Color System (`PERMITTED // RIXIM` × `01 · SIGNAL CRT`)
Every unit uses a **60/40 split** (60% matte obsidian/slate armor core + 35% dyeable cloth/stone plates + 5% full-bright emissive face aperture, helmet icon rim, and weapon energy core). Hex tiles use the exact design-guide `mineral` stone base + `signal` focal accents over obsidian cutaway strata (sRGB tokens converted to linear RGB in UE5 materials):

| Element (`EFWI`) | Tile / Stone Base (`mineral`) | Unit Matte Cloth / Glaze | Emissive Signal (`hex`) | Cutaway / Neutral Architecture |
|---|---|---|---|---|
| **Earth** *(Solar Ochre)* | `#7A5218` | `#C87414` | `#FF9E1B` | Void `#050507` |
| **Fire** *(Akira Vermilion)* | `#7A1216` / `#14161B` | `#B81D1D` | `#FF2A2A` | Obsidian `#0C0D10` |
| **Wind** *(Phosphor Mint)* | `#126639` (+ Chalk `#EAE8E1`) | `#18A858` | `#39FF88` | Carbon `#14161B` |
| **Ice** *(CRT Cyan)* | `#0A5E73` | `#0E8FB8` | `#00E5FF` | Slate `#1E2128` |
| **Void** *(Unrendered / Low Weight)* | `#14161B` / `#1E2128` | — | `#474B52` *(bevels only)* | Concrete `#474B52` |

### 2.2 Canonical 3D Asset Roster (12 Rigged Models + 3 Static Weapons)
- **8 Scients (`1-hex`, compact ~4-head Set B proportions, Hunyuan3D + UniRig FBX):**
  - **Physical (Unhooded Armor + 60/40 Cloak/Open Coat):**
    - `01_sword_female`, `02_sword_male` — Vertical Diamond (`◆`) helmet
    - `03_bow_female`, `04_bow_male` — Swept Twin-Fin Chevron (`⌃`) helmet
  - **Magic (Hooded + 60/40 White Hood/Opposite-Buttoned Coat):**
    - `05_glove_female`, `06_glove_male` — Two Clean Concentric Circles + Lit Core (`◎`) mask; **both gauntlets glow** (no held stick)
    - `07_wand_female`, `08_wand_male` — Faceplate Halo + Lit Cross-Slot (`⦵`) mask (no external floating halo)
- **4 Nescients (`4-hex`, plinth-free, digit-accurate, recessed dorsal saddle pad for Phase 2 mounting, Hunyuan3D + UniRig FBX):**
  - `09_earth_bear` (`Avalanche` / `Magma`, quadruped, 5/5 claws)
  - `10_fire_panther` (`Firestorm` / `Forestfire`, quadruped + tail, 4/4 claws)
  - `11_wind_emu` (`Blizzard` / `Pyrocumulus`, flightless 2-legged bird, 3 forward toes, no wings)
  - `12_ice_stag` (`Icestorm` / `Permafrost`, quadruped + antlers, 2-part cloven hooves)
- **3 Static Weapon Props (Hunyuan3D `.glb`, socketed to hand bones, scaled to Scient height `H`):**
  - `weapon_01_sword` (`~0.60 * H`, right hand) — diagonal overhead cleave + Akira crescent slash arc
  - `weapon_02_bow` (`~0.68 * H`, left hand) — draw-to-cheek + energy arrow volley
  - `weapon_03_wand` (`~0.42 * H`, right hand, raised upright at chest/shoulder height) — high charge + horizontal `sextantLine` wave sweep
  - `glove` — raised open-palm stance + forward double-palm thrust + triple expanding concentric `◎` pulse rings

### 2.3 Pre-Import Rig & Mesh Hygiene
Before importing FBXs into UE5 (automated via headless Blender script on `kelce`):
1. Strip the thin residual boot-shadow floor plane on `05_glove_female` through `08_wand_male` (already validated in `lookdev/cleaned/`).
2. Clamp lower cape/cloak vertex weights on `01_sword_female` and `03_bow_female` cleanly to spine/pelvis bones so cloaks never stretch during arm draws or swings.
3. Verify normalized foot leaf bones (`Z >= 0`) and apply standard humanoid/quadruped bone renaming so UE5 IK Retargeting shares animation sets cleanly.
4. Decimate raw Hunyuan3D meshes to clean WebGPU/Mobile budgets (`~6k–10k` tris per Scient, `~10k–15k` tris per Nescient, `~1.5k–3k` tris per weapon, `512px–1024px` packed textures) to keep Wasm download size lean.

---

## 3. Execution Phases

### Phase 0 — Boot & Verify the Authoritative Lean 4 + Rust Server (`kelce`)
**Objective:** Confirm the existing Lean + Rust stack builds and serves live playable matches on `kelce` before touching UE5.

1. Clone/sync `github.com/afdudley/equanimity` (`v2`) onto `kelce` (e.g., `/home/rix/code/equanimity`).
2. Build the Lean FFI shared library using `~/.elan/bin/lake`:
   ```sh
   export PATH="$HOME/.elan/bin:$HOME/.cargo/bin:$PATH"
   ./scripts/build_ffi.sh
   ```
3. Build and launch `equanimity-server` with dev tokens and the hosted Player 2 bot:
   ```sh
   EQUANIMITY_BIND=0.0.0.0:8080 \
   EQUANIMITY_DB_PATH=/home/rix/code/equanimity/equanimity-dev.db \
   EQUANIMITY_DEV_TOKEN=dev-p1 \
   EQUANIMITY_DEV_P2_TOKEN=dev-p2 \
   EQUANIMITY_DEV_BOT=1 \
   cargo run --manifest-path server/Cargo.toml --release
   ```
4. **Exit Gate:**
   - `GET /health` returns `{ ok: true, protocolVersion: "1.0.0", schemaHash: "64fb4661..." }`.
   - WebSocket smoke test on `WS /ws/matches/1?token=dev-p1` completes `Handshake`, receives initial 217-tile `BattleSnapshotView` with `legalMoves` / `legalTargets`, submits a `move`, and sees Player 2's hosted defender bot respond automatically.
   - *(Optional CORS/origin check)* Verify `server/src/http.rs` allows browser WebSocket/HTTP connections from the static Wasm host origin.

---

### Phase 1 — UE 5.9 Source Build & WebAssembly/WebGPU Toolchain (`kelce`)
**Objective:** Stand up a reproducible UE 5.9 Linux Editor + `Platforms > Wasm` build environment on `kelce` (17 TB free).

1. Verify GitHub SSH/PAT access to `EpicGames/UnrealEngine` on `kelce` and clone branch `5.9` to `/home/rix/UE59` (replace/separate from the empty `/home/rix/UnrealEngine/UnrealTrace` stub).
2. Install the exact Emscripten SDK version enforced by UE 5.9:
   ```sh
   git clone https://github.com/emscripten-core/emsdk.git /home/rix/emsdk
   cd /home/rix/emsdk && ./emsdk install 6.0.10 && ./emsdk activate 6.0.10
   ```
3. Run UE 5.9 setup and compile the Linux editor + Wasm platform support (`./Setup.sh`, `./GenerateProjectFiles.sh`, `make UnrealEditor` + Wasm target verification via Turnkey).
4. **Exit Gate:** Package a minimal blank C++ UE 5.9 test scene via `Platforms > Wasm`, serve it with required Cross-Origin Isolation headers:
   ```http
   Cross-Origin-Opener-Policy: same-origin
   Cross-Origin-Embedder-Policy: require-corp
   ```
   and confirm it boots and renders at 60fps in Chrome/Edge via WebGPU.

---

### Phase 2 — UE5 Project Scaffold & Theorem-Anchored Wire Bridge
**Objective:** Connect a C++ UE 5.9 project directly to `equanimity-server` with zero duplicated rules.

1. Create `ue5/EquanimityUE5/` (C++ project configured for **Mobile Renderer / WebGPU**, Forward Shading, minimal plugin set: `WebSockets`, `HTTP`, `Json`, `JsonUtilities`, `Niagara`, `EnhancedInput`).
2. **Optional Wire Emitter (`EquanimityEmitter/Cpp.lean`):**
   - Mirror `EquanimityEmitter/TypeScript.lean` to emit `ue5/EquanimityUE5/Source/EquanimityUE5/Generated/EquanimityWire.h` containing `SCHEMA_HASH`, `PROTOCOL_VERSION`, `EElement`, `EDirection`, `EWeaponKind`, `FHexDto`, `FStoneDto`, `FBattleUnitView`, `FBattleSnapshotView`, `FBattleCommand`, and `FServerEnvelope` JSON serializers/deserializers.
   - *(If deferring the Lean emitter to keep `Equanimity/` untouched in Milestone 1, hand-mirror `client/src/generated/equanimity_wire.ts` with a compile-time `SCHEMA_HASH` constant assertion.)*
3. Implement `UEquanimityNetSubsystem` (`UGameInstanceSubsystem`):
   - Connects to `ws(s)://<server>/ws/matches/{matchId}?token={token}` (configurable via URL query string when running in Wasm!).
   - Immediately sends `{ "tag": "handshake", "schemaHash": "<SCHEMA_HASH>" }`.
   - Emits `OnSnapshotReceived(FBattleSnapshotView)` and `OnRefusal(FString)` delegates to the battlefield controller.
   - Exposes `SubmitMove`, `SubmitTargetSingle`, `SubmitTargetBow`, `SubmitMount`, `SubmitPass`, `SubmitRetreat`, `SubmitSurrender`, and `SyncSince`.
4. **Minor Wire Projection Note (Sex & Mounted Rider):**
   - `BattleUnitView` currently exposes `weapon`, `primary`, `comp`, `kind`, `pos`, `facing`, `squadSlot`, `hp`, `maxHp`, `weight`, but not `sex` (`female | male`) or `riderWeapon` when `kind == mounted`.
   - **Milestone 1 (zero Lean schema change):** Deterministically pick Female/Male mesh from `id % 2` (or `squadSlot % 2`) and derive Nescient species client-side via the exact `NescientSpecies.classify(primary, comp)` rule from `Equanimity/Units.lean`.
   - **Milestone 2 (clean schema extension):** Project `sex` (and optional `rider` summary) into `Equanimity.Wire.Schema`, re-run `equanimity emit`, and bump `SCHEMA_HASH` across Lean, Rust, TS, and UE5 C++.
5. **Exit Gate:** UE5 C++ client connects in-editor and in Chrome (Wasm) to `kelce:8080`, passes `SCHEMA_HASH` handshake, logs live 217-tile `BattleSnapshotView` updates, and executes a round-trip `move` command against the defender bot.

---

### Phase 3 — Asset Import, Materials, Distinct Weapon Animations & VFX
**Objective:** Bring our validated canonical 3D look into UE 5.9 Mobile/WebGPU cleanly.

1. **Master Material & 60/40 Elemental Instances (Mobile/WebGPU-safe):**
   - `M_Equanimity_Unit`: Single shader using a clean albedo/mask split (60% obsidian/slate armor core + 35% `ElementClothTint` parameter + 5% `ElementEmissiveColor * EmissiveStrength` for face aperture, helmet icon rim, and glowing `glove` gauntlets).
   - 4 Material Instances (`MI_Unit_Earth`, `MI_Unit_Fire`, `MI_Unit_Wind`, `MI_Unit_Ice`) using the exact `01 · SIGNAL CRT` tokens from §2.1.
   - `M_Equanimity_HexTile` + 5 biome Material Instances (`MI_Hex_Earth`, `MI_Hex_Fire`, `MI_Hex_Wind`, `MI_Hex_Ice`, `MI_Hex_Void`) matching the calibrated Signal CRT mineral swatches + obsidian cutaway cliff strata.
2. **Skeletal Meshes, Sockets & Animations:**
   - Import the 12 cleaned, decimated FBXs (`01_sword_female`..`12_ice_stag`) and 3 sculpted weapon static meshes (`SM_Weapon_Sword`, `SM_Weapon_Bow`, `SM_Weapon_Wand`).
   - Add hand sockets (`socket_weapon_r` for Sword/Wand, `socket_weapon_l` for Bow) and dorsal `socket_mount` on each Nescient's recessed saddle pad (for `kind == mounted`).
   - Import/author distinct animations per weapon & species:
     - **Scients:** Weapon-specific `Idle` + `Walk` + `Attack` (`sword` diagonal cleave, `bow` draw & volley release, `glove` double-palm touch thrust, `wand` raised upright scepter hold + horizontal `sextantLine` sweep) + `Hit`, `Death`, `Mount_Idle`.
     - **Nescients:** `Idle`, `Walk`, `Attack` (Bear paw slam, Panther pounce, Emu kick/peck lunge, Stag antler charge), `Hit`, `Death`.
   - Apply the validated `+14°` head-bone lift / clean `~27°` orthographic-or-narrow-FOV isometric camera framing so `◆`, `⌃`, `◎`, and `⦵` faceplates stay crisp at tactical zoom.
3. **Combat VFX (Lightweight Mobile/WebGPU Niagara / Mesh Ribbons):**
   - `sword`: Signal-colored crescent slash ribbon + hit sparks.
   - `bow`: Charging arrow + 1–4 arcing volley projectile trails across the selected sextant hexes.
   - `glove`: Gauntlet glow flare + triple expanding concentric `◎` pulse rings (telegraphing 3-turn DoT/HoT; green/same-element heal tint when `atkr.primary == defdr.primary`).
   - `wand`: Wand `⦵` ring flare + wide horizontal energy wave ribbon sweeping along the `sextantLine` hexes.
4. **Exit Gate:** All 12 units, 3 weapons, 5 tile biomes, and 4 weapon attack VFX render cleanly at 60fps in UE 5.9 Mobile Preview and packaged Wasm/WebGPU.

---

### Phase 4 — Playable Hex Battlefield, Camera, Input & HUD
**Objective:** Full end-to-end playable Binary Tactics match inside UE 5.9.

1. **Exact Pointy-Top Hex Projection (1:1 with `Equanimity.Hex` and `client/src/hex/geometry.ts`):**
   - Pointy-top cube coordinates `(x, y, z)` with `x + y + z = 0`, radius `8` (`217` tiles):
     - `WorldX = HexSize * (sqrt(3) * x + (sqrt(3) / 2) * z)`
     - `WorldY = HexSize * (1.5 * z)`
     - `WorldZ` (tile elevation) scales deterministically with `stoneWeight(tile.comp) / 1020.0` (mapped cleanly to stepped strata heights).
   - 6 compass facings (`north`, `northeast`, `southeast`, `south`, `southwest`, `northwest`) aligned 1:1 with `DIRECTION_STEPS`.
2. **Board & Unit Reconciliation (`ABattlefieldActor`):**
   - Spawns/updates all `217` hexes via 5 `UInstancedStaticMeshComponent`s (one per biome: Earth/Fire/Wind/Ice/Void based on dominant `StoneDto` component & weight) — minimal draw calls for WebGPU.
   - Spawns/reconciles unit actors by `BattleUnitView.id`, smoothly interpolating hex-to-hex movement (`Walk`), turning to `facing`, triggering `Attack` + VFX on HP/action deltas, and attaching rider to `socket_mount` when `kind == mounted`.
   - Positions `4-hex` Nescients cleanly centered across their `(head, left, right, tail)` footprint.
3. **Tactical Input & Highlights:**
   - Isometric tactical camera (`~27°–32°` pitch, pan/orbit/zoom clamped cleanly to the radius-8 island).
   - Mouse hover/click raycasts onto the hex plane, inverse-rounds `(WorldX, WorldY)` to exact `HexDto`, and previews:
     - **Active unit hex:** Crisp glowing highlight ring.
     - **`legalMoves`:** Clean Signal Cyan/Teal hex overlays (click to send `move`).
     - **`legalTargets`:** Signal Red/Amber overlays; for **`bow`**, supports selecting `1..4` distinct hexes within one sextant before confirming `targetBow`; for **`wand`**, previews the full cross-sectional `sextantLine`.
     - **Mount / Pass / Retreat / Surrender:** Clean action bar buttons wired directly to `PlyAction`.
4. **PERMITTED // RIXIM Minimal HUD (UMG / Slate):**
   - 95% achromatic Obsidian (`#0C0D10`) / Chalk (`#EAE8E1`) / `1px` hairlines / `0px` corners.
   - Displays: **Action Queue strip**, **Active Unit Inspector** (HP, weapon icon `◆ ⌃ ◎ ⦵`, primary element, Stone `(E,F,W,I)`, weight, ply phase `firstAction / secondAction`), **Ply Action Bar**, and **Match Outcome Banner**.
5. **Exit Gate:** Play a full Binary Tactics match start-to-finish (move, sword/bow/glove/wand attacks, same-element magic healing, mounting a Nescient, turn progression, victory/defeat) in UE 5.9 against `EQUANIMITY_DEV_BOT=1`.

---

### Phase 5 — Browser Deployment (UE 5.9 Wasm/WebGPU) & Verification
**Objective:** Serve the packaged UE 5.9 Wasm/WebGPU client alongside `equanimity-server` so anyone can play in a browser URL.

1. Configure `DefaultEngine.ini` for `Wasm` packaging (brotli/gzip compressed `.wasm` + `.pak`, asset budget target `< 60–100 MB` compressed for fast browser load, WebGPU enabled).
2. Package via `BuildCookRun -platform=Wasm` on `kelce`.
3. Put a lightweight reverse proxy (Caddy or nginx on `kelce`) in front of:
   - `/` → static UE 5.9 Wasm/WebGPU build with `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Embedder-Policy: require-corp`, and `.wasm` / `.br` content-type headers.
   - `/api/*`, `/ws/*`, `/health` → proxied to `127.0.0.1:8080` (`equanimity-server`), eliminating CORS/mixed-content issues (same origin `https://` + `wss://`).
4. **Verification Checklist:**
   - Cold load in Chrome & Edge completes cleanly with zero WebGPU validation errors.
   - `SCHEMA_HASH` handshake succeeds over `/ws/matches/1`.
   - Playable 60fps match against `EQUANIMITY_DEV_BOT=1` with all 4 weapons, distinct attack VFX, and 4-hex Nescients verified visually.

---

## 4. Risks & Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| **UE 5.9 Wasm/WebGPU is experimental (Dec 2026)** | Specific Niagara features, WebSocket edge cases, or shader permutations may fail under Dawn/WebGPU | Stick strictly to Mobile Renderer materials (unlit/default-lit, simple mesh ribbons for VFX if Niagara hits WebGPU bugs). Keep **UE5 Pixel Streaming 2 on `kelce`'s RTX 5090** as a zero-code-change browser fallback if a 5.9 Wasm bug blocks packaging. |
| **Wasm + `.pak` bundle size** | Raw Hunyuan3D FBXs (~5–6 MB each) would bloat initial browser download | Decimate meshes (`6k–15k` tris), share 1 master material + tiny `512px` textures, and serve Brotli-compressed `.wasm`/`.data` chunks. |
| **WebSocket API inside Emscripten/Wasm** | UE's native `libwebsockets` path may differ on `Wasm` target | Validate `FWebSocketsModule` on `Platforms > Wasm` during Phase 1 hello-world; if needed, bridge cleanly to browser `WebSocket` via a 30-line `EM_JS` wrapper behind `UEquanimityNetSubsystem`. |
| **Browser support (Safari / mobile WebGPU)** | UE 5.9 Wasm currently targets Chrome/Edge WebGPU first | Existing `client/` (PixiJS v8 + Capacitor) remains intact against the exact same Lean/Rust server for mobile/non-WebGPU fallback. |

---

## 5. Immediate Next Actions

1. **Boot `equanimity-server` on `kelce` (Phase 0)** and confirm `/health` + live bot match works.
2. **Verify `EpicGames/UnrealEngine` (`5.9`) GitHub access on `kelce` (Phase 1)** and kick off the UE 5.9 source + `emsdk 6.0.10` build.
3. **Export cleaned, decimated FBXs + animations** (once the 4-weapon distinct choreography pass finishes on `kelce`) into a tidy `assets/ue5-ready/` drop for Phase 3 import.
