# History

Timeline of **Binary Tactics** (the turn-based hex squad-combat game) and **Equanimity** (the world-building strategy game built around Binary Tactics), anchored to public repository commit history.

## 2009 — Initial Python Prototype (`btpy`)

- **2009:** Original copyright for Binary Tactics / Equanimity (`Copyright (c) 2009 Arthur Frederick Dudley`, see [`LICENSE`](LICENSE)).
- **2009-10-01:** Initial import of [`AFDudley/btpy`](https://github.com/AFDudley/btpy) (`5c01a67`), a Python and `pygame` implementation of Binary Tactics with a hex grid, battlefield views, scients, squads, and action/ply/move tracking (35 commits in 2009).

## 2010 — Core Tactical Engine (`btpy`)

- **2010-01 – 2010-12:** Continued development of the Binary Tactics combat engine and `pygame` client in `btpy` (76 commits), adding battlefield state machines, elemental tile composition, fields, and player objects.

## 2011 — Splitting Out Equanimity & Server Persistence (`btpy`)

- **2011-10-02:** `btpy` (`64dfd3f`, *"Preparation for Equanimity fork"*) begins separating the strategic world-building layer (**Equanimity**) from the single-field tactical combat engine (**Binary Tactics**).
- **2011-10-31 – 2011-12-08:** Added ZEO/ZODB persistence (`d266e92`), Equanimity server documentation (`49b16dd`), and early browser JSON-RPC prototypes (`42f76f0`).

## 2012 — First JavaScript Frontend & GitHub Publication (`btjs`, `btpy`)

- **2012-01-16:** Initial import of [`AFDudley/btjs`](https://github.com/AFDudley/btjs) (`3bfd1b0`), the first JavaScript browser client for Binary Tactics / Equanimity (102 commits through **2013-02-09**).
- **2012-06-28:** Reorganized Equanimity service modules inside `btpy` (`63ebccb`), followed by battle-server and reverse-proxy tooling (`dfaea4c`, `7ba0194`).
- **2012-11-19 & 2012-11-21:** Published `btpy` and `btjs` as public repositories on GitHub with their prior commit histories preserved.

## 2013 — Standalone `equanimity` Repository & Client Iterations (`btjs2`, `equanimity`, `equanimity_app`)

- **2013-06-05:** Created [`AFDudley/btjs2`](https://github.com/AFDudley/btjs2) (*"Binary Tactics javascript implementation #2"*, 22 commits through **2013-06-29**).
- **2013-07-07:** Final Python 2 commit on `btpy` (`3287a82`).
- **2013-08-05:** Created [`AFDudley/equanimity`](https://github.com/AFDudley/equanimity) (`50adc4a`, *"Initial Commit."*), consolidating the Python/Flask + ZODB/ZEO server and game engine (211 commits on `master` through **2014-04-23**).
- **2013-08-22:** Created [`AFDudley/equanimity_app`](https://github.com/AFDudley/equanimity_app) (`5026092`), a CoffeeScript web client prototype for Binary Tactics (14 commits through **2013-09-03**).

## 2014 — Third JS Client, Nescient AI & Streaming (`btjs3`, `equanimity`)

- **2014-02 – 2014-03:** Worked on Nescient AI (`nescient` branch, latest `ed837d6` on **2014-03-03**) and browser client integration (`js-client` branch, latest `bf7adb9` on **2014-03-04**) in `equanimity`.
- **2014-03-10:** Created [`AFDudley/btjs3`](https://github.com/AFDudley/btjs3) (*"Third time's a charm"*, 13 commits from **2014-03-13** through **2014-05-17**, adding Server-Sent Events support).
- **2014-04-23 – 2014-05-18:** Final original-era commits on `equanimity` `master` (`16862ab`, **2014-04-23**) and `dev` (`69aaf26`, **2014-05-18**).

## 2016 — Docker Packaging (`docker`, `dev-docker`)

- **2016-01-17 – 2016-01-24:** Containerized the legacy Python/ZEO server and demo workflow on the `docker` (`2ab4f55`) and `dev-docker` (`ba26ef9`) branches.

## 2026 — Python 3 Restoration & `v2` Rewrite (`py3`, `v2`)

- **2026-09-06 – 2026-09-12:** Ported the legacy Python 2 codebase and test suite to Python 3 and vendored `btjs3` on the `py3` branch (`5105083`–`5f1bdbf`).
- **2026-12-20 onward:** Started the `v2` rewrite (`61233a9` onward) implementing the BTEQ 2.5 ruleset on a pure Lean 4 authoritative core, a Rust server shell, and a browser/PWA client.

## Public Repositories

| Repository | Earliest Commit | GitHub Repo Created | Scope |
| --- | --- | --- | --- |
| [`AFDudley/btpy`](https://github.com/AFDudley/btpy) | `2009-10-01` (`5c01a67`) | `2012-11-19` | Original Python / `pygame` Binary Tactics & early Equanimity server |
| [`AFDudley/btjs`](https://github.com/AFDudley/btjs) | `2012-01-16` (`3bfd1b0`) | `2012-11-21` | JavaScript frontend #1 |
| [`AFDudley/btjs2`](https://github.com/AFDudley/btjs2) | `2013-06-05` (`c6a39df`) | `2013-06-05` | JavaScript frontend #2 |
| [`AFDudley/equanimity`](https://github.com/AFDudley/equanimity) | `2013-08-05` (`50adc4a`) | `2013-08-05` | Main Equanimity & Binary Tactics repository (`master`, `dev`, `docker`, `py3`, `v2`) |
| [`AFDudley/equanimity_app`](https://github.com/AFDudley/equanimity_app) | `2013-08-22` (`5026092`) | `2013-08-22` | CoffeeScript Binary Tactics web app prototype |
| [`AFDudley/btjs3`](https://github.com/AFDudley/btjs3) | `2014-03-13` (`5dec8f3`) | `2014-03-10` | JavaScript frontend #3 |
