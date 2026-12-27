# Layers, cost and recommendation

Scores are 0 to 5, benefit and cost independent. Days are engineering estimates, not measurements.

| Layer                            | Now                    | Candidate for this code                                        | Benefit | Cost | Days    | Decision                                                                         |
| -------------------------------- | ---------------------- | -------------------------------------------------------------- | ------- | ---- | ------- | -------------------------------------------------------------------------------- |
| L0 Static                        | syntax check, prettier | `tsc --checkJs` on contracts and adapters; clippy on `native/` | 2       | 2    | 1       | Optimize (clippy), Defer (tsc: needs JSDoc types)                                |
| L1 Unit and regression           | 110 tests, 97.9% lines | Keep `node:test`                                               | 4       | 1    | per fix | Retain                                                                           |
| L2 Property                      | none                   | fast-check                                                     | 4       | 2    | 1.5     | Adopt                                                                            |
| L3 Stateful                      | none                   | fast-check arrays against a model                              | 3       | 2    | 1       | Adopt for evidence only                                                          |
| L4 Fuzzing                       | none                   | fast-check strings (PR); Jazzer.js 2 (manual)                  | 2       | 3    | 0.5     | Partition: properties in PR, Jazzer by hand when `shell.js` changes              |
| L5 Concurrency                   | none                   | Process-level test of the lock; `fc.scheduler` for Runtime     | 2       | 1    | 0.5     | Adopt those; Reject Loom, Shuttle                                                |
| L6 Symbolic, model checking      | none                   | TLA+, Quint, Stateright, Kani, CrossHair                       | 1       | 4    | 5+      | Reject                                                                           |
| L7 Constraint solving            | none                   | Z3, cvc5, Varisat                                              | 0       | 4    | -       | Not applicable                                                                   |
| L8 Formal                        | none                   | gdp-wired, Verus, Creusot, Lean 4                              | 1       | 5    | 5+      | Reject                                                                           |
| L9 Mutation                      | none                   | StrykerJS                                                      | 2       | 3    | 0.5     | Defer in CI: 94 min for five files. Run by hand on `evidence.js` and `contracts` |
| L10 Differential and metamorphic | forge fixtures         | bash and git as references; Git against JJ                     | 5       | 2    | 1.5     | Adopt                                                                            |
| L11 Fault injection              | none                   | Kill and errno injection by wrapping `node:fs`; fake `fetch`   | 4       | 2    | 1       | Adopt; Reject Toxiproxy and failpoints                                           |

Cross-cutting: integrity and supply chain (see [supply-chain-and-skills.md](supply-chain-and-skills.md)); platform compatibility is already covered by the CI matrix; performance regression is Defer (no measured problem).

## Notes per choice

**Property testing.** fast-check against Hypothesis, proptest and QuickCheck: the logic is JavaScript, so only fast-check applies without a second toolchain. It shrinks, replays from a seed and path, and has no runtime dependency in the product (dev only, 0.5 MB unpacked). The experiments used 4.11.1; 5.0.1 is current and was not tried. Its value here is the generator tied to a real reference, not random input alone: `props.mjs` found nothing, `fuzz.mjs` found F2.

**Stateful testing.** The only lifecycle with state worth modelling is claim, verify, freshness and readiness. There is no install, update or rollback lifecycle. A 25-line model in the test is enough.

**Fuzzing.** Repository-owned parsers: `lex()`/`calls()`, `remote()`, `parseTag()`/`classify()`. Git, JSON and jj-lib parsing belong upstream. Jazzer.js found one crash that random strings missed, but it does not instrument ES modules, so it needs a bundled copy, and the crash-only oracle cannot see a bypass.

**Concurrency.** JavaScript here is single threaded; the shared state is the evidence directory, between processes. The native addon keeps no shared mutable state. Systematic schedulers have nothing to schedule.

**Formal methods.** Every defect found is at a boundary: what a forge returns, what bash does, which tools the host has. A proof over a model of the rules assumes those away. Kani would verify thin FFI over jj-lib and gix. `gdp-wired` (0.75.1, first published 2026-10-16, one maintainer, 19 MB) proves laws of rules rewritten in its own language; it was not tried here. Reconsider if delivery gains a multi-step mutating protocol.

**Solvers.** Nothing resolves version or dependency constraints. `version.js` picks a bump from commit types.

**Differential.** bash is the reference for the guard and git for `remote()`. Delivery intentionally refuses more than bash would open (documented false blocks, such as a commit message that quotes `gh pr create` with a space); that is not a defect. No independent reference exists for readiness, so it uses a model.

## Recommended stack

`node:test` and fast-check (dev), bash and git as references, a small `node:fs` fault helper, `cargo audit` on a schedule. StrykerJS and Jazzer.js by hand only.

## Rejected and deferred

| Candidate                               | Decision       | Reconsider when                                                                  |
| --------------------------------------- | -------------- | -------------------------------------------------------------------------------- |
| Kani, Verus, Creusot, Lean 4, gdp-wired | Reject         | Native code starts deciding readiness, or evidence gains a multi-writer protocol |
| TLA+, Quint, Stateright                 | Reject         | Same                                                                             |
| Loom, Shuttle                           | Reject         | `native/` gains threads or shared state of its own                               |
| Z3, cvc5, Varisat                       | Not applicable | Dependency or version-constraint resolution appears                              |
| Toxiproxy, application failpoints       | Reject         | Delivery owns a connection or a long mutating operation                          |
| proptest, Hypothesis                    | Not applicable | Logic moves to Rust or Python                                                    |
| cargo-fuzz, Bolero, cargo-mutants       | Defer          | `native/` gains parsing or decisions                                             |
| Jazzer.js in CI                         | Defer          | It instruments ES modules                                                        |
| Type checking all packages              | Defer          | A type-shaped defect appears                                                     |
| Performance regression gate             | Defer          | A latency budget is stated                                                       |
