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

### 2.2 Canonical 3D Asset Roster (`monolith_v1` — 13 Procedural Architectural `.glb` Meshes, `~218 KB` Total)
Generated deterministically by `equanimity_art/tools/build_monolith_avatars.py` and `build_monolith_nescients.py` and staged in `kelce:/home/rix/equanimity-3d-canonical/lowpoly/monoliths_glb/`:
- **Closed 3-Zone Vertex Schema (`monolith_v1`):** `Zone 0` SolidShell obsidian/basalt, `Zone 1` EmissiveCore translucent Eaton crystal, `Zone 2` WeaponCrown emissive visor & glyph; `aCol.g` binary rigid-hover mask (`0` fixed pedestal, `1` rigid floating figure); exact `(0, 0)` XZ plinth pivot.
- **8 Scients (`1-hex`, `~200–450 tris` each):** `01_sword_female`..`08_wand_male` (Female `▲` flared hip-mantle vs. Male `▼` broad V-taper shoulders, rear split-mantle crystal spine, canted top-down weapon silhouettes, matching left focus crystal on Sword & Wand).
- **4 Large-Hexagon Colossus-Mount Nescients (`4-hex` diamond `Equanimity.Hex.nescientFootprint`, `560–876 tris` each + shared 60-tri `nescient_pad`):**
  - `09_earth_bear` (Stepped 6-Wedge Hex Ziggurat, `saddleY = 1.54`)
  - `10_fire_panther` (Split-Hex Stealth Blade-Prism, `saddleY = 1.26`)
  - `11_wind_hawk` (Concentric Hovering Hex Aero-Disc, `saddleY = 1.34`)
  - `12_ice_stag` (Open-Ribbed 6-Pillar Crystal Hex Reliquary, `saddleY = 1.52`)
- **Scene Environment & Post-Process:** Additive Eaton 217-hex terrain (`height = stoneWeight`, `E+F+W+I → White 1020`), unified world sun rig (`uSunDir` + directional shadows + real tile-to-unit upward bounce), ray-traced `R = 54` dark hex-tiled planetary globe horizon, 3-layer distance contrast separation, and optional `N64 240p` / `SNES BX3D` (`224p` & `288p` HiRes) resolve modes.

### 2.3 Pre-Import Rig & Mesh Hygiene
Because `monolith_v1` meshes are generated directly as clean low-poly watertight `.glb`s (`~218 KB` total for the entire roster), **zero Hunyuan3D decimation, boot-plane cleanup, or cape weight surgery is required** — Wasm `.pak` mesh payload stays under `0.5 MB` total.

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
| **UE 5.9 Wasm/WebGPU is experimental (Dec 2026)** | Specific Niagara features, WebSocket edge cases, or shader permutations may fail under Dawn/WebGPU | Stick strictly to Mobile Renderer materials (unlit/default-lit, simple mesh ribbons for VFX if Niagara hits WebGPU bugs). |
| **Wasm + `.pak` bundle size** | Raw Hunyuan3D FBXs (~5–6 MB each) would bloat initial browser download | Decimate meshes (`6k–15k` tris), share 1 master material + tiny `512px` textures, and serve Brotli-compressed `.wasm`/`.data` chunks. |
| **WebSocket API inside Emscripten/Wasm** | UE's native `libwebsockets` path may differ on `Wasm` target | Validate `FWebSocketsModule` on `Platforms > Wasm` during Phase 1 hello-world; if needed, bridge cleanly to browser `WebSocket` via a 30-line `EM_JS` wrapper behind `UEquanimityNetSubsystem`. |
| **Browser support (Safari / mobile WebGPU)** | UE 5.9 Wasm currently targets Chrome/Edge WebGPU first | Existing `client/` (PixiJS v8 + Capacitor) remains intact against the exact same Lean/Rust server for mobile/non-WebGPU fallback. |

---

## 5. Current Status & Immediate Next Actions

1. **Phase 0 (DONE):** `equanimity-server` (`libequanimity.so` + Rust `axum`, `EQUANIMITY_DEV_BOT=1`) is built and running on `kelce:8080`, verified against `SCHEMA_HASH`.
2. **Phase 1 (DONE):** UE 5.9 Linux Editor (`/home/rix/UE59/Engine/Binaries/Linux/UnrealEditor`) and `emsdk 6.0.10` (`/home/rix/emsdk`) are installed and built on `kelce`.
3. **Visual Core Lock (DONE):** `monolith_v1` (8 Scients + 4 Large-Hexagon Nescients + `nescient_pad`), additive Eaton 217-hex terrain, unified world sun + directional shadows, dark hex-tiled planetary globe horizon, and N64/SNES BX3D hardware resolve modes are verified in `AFDudley/equanimity_art`.
4. **Next:** Wire live `:8080` WebSocket match gameplay (either by replacing `client/`'s 2D PixiJS battlefield directly with our WebGL2 3D core for an instant playable browser match, or scaffolding `ue5/EquanimityUE5/` Phase 2–4 against the exact same `monolith_v1` `.glb` roster).
