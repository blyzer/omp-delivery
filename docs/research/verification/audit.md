# Audit, baseline and invariants

## Responsibilities

Plain Node ESM workspace of 11 packages, plus an optional Rust napi addon.

| Part             | Path                                               | Does                                                                                                  |
| ---------------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Core             | `packages/core/index.js`                           | Config (`settings()`, never read from the target repo), target and origin checks, readiness, PR guard |
| Shell reader     | `packages/core/shell.js` `lex()`, `calls()`        | Turns a Bash string into commands. The main boundary for model-written input                          |
| Evidence         | `packages/core/evidence.js`                        | Claim, verify, freshness; lock directory and rename                                                   |
| Runtime          | `packages/core/runtime.js`                         | Lazy provider install, disable, close                                                                 |
| Versions, stacks | `core/version.js`, `core/stack.js`                 | Next-version plan, stack plan                                                                         |
| Forge adapters   | `packages/{github,gitlab,bitbucket,forgejo,azure}` | Read-only pull request and CI state                                                                   |
| VCS              | `packages/{git,jj}`, `native/src` (576 lines)      | HEAD, tree, status; JJ workspaces                                                                     |
| Hosts            | `packages/{omp,fabric}/index.js`                   | OMP extension and Fabric provider                                                                     |
| Contracts        | `packages/contracts/index.js`                      | Validation, `remote()`, `ci()`                                                                        |

Relationships: peer of `@oh-my-pi/pi-coding-agent >=19.2.1 <20`; CI checks out `blyzer/omp-fabric` at `712ed99` as a host fixture. A search for `omp-delivery` in `omp-fabric`, `oh-my-pi` (`omp2` branch), `omp-provider-capabilities` and `omp-bridge` found no dependency on it.

Candidate areas from the brief that apply: platform selection and artifact integrity (only `native/prebuilt.mjs`), atomic installation (same), release metadata (`scripts/release-check.js`, `publish.js`). Not present: downloads, updates, rollback, cache, dependency resolution, signature verification, skill distribution.

Trust boundaries: the Bash string from the model; forge JSON; `origin` URLs; the delivery config (trusted); evidence files (writable by the same account, so not a security boundary).

History: 140 commits, 37 merged pull requests, no open issues. Many commits tighten the guard or JJ handling after review (`d5a617e`, `49fa26d`, `2db0174`, `62d7eb7`, `141b683`, `402c81a`), which is the pattern a generator-based test should replace.

## Baseline

| Mechanism           | State at `093b330`                                                                                                                         |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Static analysis     | `scripts/check.js`, prettier 3.8.1. No type check, no linter, no clippy gate                                                               |
| Tests               | 110 `node:test` cases, all pass with `jj` 0.48.0 (8 skip without it), about 4 s; Node 22.24.0 here, 24 in CI                               |
| Coverage            | 97.9% lines, 93.8% branches. Low: `core/vcs.js` 49% lines, `omp/index.js` 36% branches (Bun and host paths run only in `host-test.js`)     |
| Packaging           | `npm run test:packages`: minimal and full tarball sets install and load                                                                    |
| Native              | `native/test.mjs`, `test-selection.mjs`; build 112 s cold, 20.7 MB                                                                         |
| CI                  | Linux, macOS, Windows tests; host tests on OMP 19.2.1 and 19.6.1; six prebuild targets; actions pinned by SHA; Dependabot for actions only |
| Recent CI time      | tests 53 to 138 s; host 35 to 37 s; prebuild up to 880 s (darwin-x64)                                                                      |
| Not present         | property, stateful, fuzz, differential, mutation or fault-injection tests; dependency audit; ADRs; benchmarks in CI                        |
| Repository settings | `main` reports unprotected                                                                                                                 |

## Invariant catalog

Only properties the code or its docs promise.

| ID  | Invariant                                                                                      | Where                                | Status                                                                       |
| --- | ---------------------------------------------------------------------------------------------- | ------------------------------------ | ---------------------------------------------------------------------------- |
| I1  | With `protectPR`, a command within the documented scope that opens a request is blocked        | `core/index.js` `screen`, `shell.js` | **Violated** (F2, F3)                                                        |
| I2  | A guard error blocks                                                                           | `core/index.js` guard wrapper        | Holds (F7 exercised it)                                                      |
| I3  | `ready` only for the claimed revision, verified by another session                             | `evidence.js`                        | Holds (model test)                                                           |
| I4  | An interrupted write never yields `ready`                                                      | `evidence.js`                        | Holds (36 fault points)                                                      |
| I5  | Concurrent writers cannot both succeed                                                         | `evidence.js` lock directory         | Holds (10 rounds of 12)                                                      |
| I6  | A dead writer's lock is not taken over                                                         | `evidence.js`, README                | Holds by design; the error is a bare `EEXIST`                                |
| I7  | A corrupt record is not read as evidence                                                       | `evidence.js:23`                     | Holds (throws; message is a bare JSON error)                                 |
| I8  | `ready` only if every CI status on the head passed                                             | adapters, `ci()`                     | **At risk** on Forgejo (F4)                                                  |
| I9  | A passing head can become `ready` on every supported forge                                     | adapters                             | **Violated** on Bitbucket (F1), at risk on Azure (F5)                        |
| I10 | Origin must equal the configured repository                                                    | `target()`, `remote()`               | Holds except scp `:22` (F10)                                                 |
| I11 | A failed or interrupted prebuild install keeps the previous addon; a wrong SHA-256 is rejected | `native/prebuilt.mjs`                | Holds; kills can leave `.install-*`                                          |
| I12 | A provider is closed at most once and never while in use                                       | `runtime.js`                         | Holds (5000 schedules)                                                       |
| I13 | A release is complete or can be resumed                                                        | `scripts/publish.js`                 | **Violated** (F6)                                                            |
| I14 | Packing twice gives identical tarballs                                                         | npm packaging                        | Holds on one machine (11 of 11). Cross-machine and native builds not checked |
