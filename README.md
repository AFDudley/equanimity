# Equanimity (v2 — BTEQ 2.5)

Deterministic world-building strategy and squad-based hex tactics (Binary Tactics), built on a single pure Lean 4.35.0 authoritative core, theorem-anchored Rust/TypeScript wire emitters, an `axum` + SQLite WAL server shell, and a WebGL/PixiJS + Capacitor client.

## Architecture

- **Pure core (`Equanimity`):** Zero `IO`, zero `Lean.Json`, zero raw primitives outside `Equanimity.Types.Values`, standard axioms only (`propext`, `Classical.choice`, `Quot.sound`).
- **Vocabulary & invariants:** [glossary.md](glossary.md) (Stratum 0) and [docs/invariants.md](docs/invariants.md) (Stratum 1), enforced continuously by `aspergillus` v2.
- **Wire emitter (`EquanimityEmitter`):** Emits hash-verified `equanimity_wire.rs` and `equanimity_wire.ts` from `Equanimity.Wire.Schema`.
- **Server (`server/`):** Rust `axum` + `tokio` + `rusqlite` WAL actor calling compiled `libequanimity.so`.
- **Client (`client/`):** TypeScript WebGL/PixiJS client wrapped in Capacitor for Android and iOS.
- **Graphics, 3D Assets & UE 5.9 Browser Client:** [docs/graphics-and-art-direction.md](docs/graphics-and-art-direction.md) (locked art direction, canonical 12-unit + 3-weapon + 15-hex-tile roster, lookdev findings, machine inventory) and [docs/ue5-browser-graphics-plan.md](docs/ue5-browser-graphics-plan.md) (UE 5.9 WebAssembly/WebGPU build & integration plan).
