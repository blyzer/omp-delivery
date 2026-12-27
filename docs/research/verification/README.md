# Verification, delivery integrity and resilience

Research on which verification `omp-delivery` needs beyond what it has. Audited at `093b330` (`main`, 2026-12-15); experiments run on 2026-12-27. No production code changed. The ADRs under [`docs/adr/`](../../adr/) are **Proposed** and nothing here is approved.

| Deliverable                                                                   | File                                                                                                                                                                                                                                                                |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 Architecture audit, 2 verification baseline, 4 invariants                   | [audit.md](audit.md)                                                                                                                                                                                                                                                |
| 6 Experimental results                                                        | [experiments.md](experiments.md)                                                                                                                                                                                                                                    |
| 3 Layer matrix, 7 cost-benefit, 8 recommended stack, 14 rejected and deferred | [layers.md](layers.md)                                                                                                                                                                                                                                              |
| 5 Supply chain, 9 verification-skill delivery                                 | [supply-chain-and-skills.md](supply-chain-and-skills.md)                                                                                                                                                                                                            |
| 10 CI and release strategy                                                    | [ci-and-release.md](ci-and-release.md)                                                                                                                                                                                                                              |
| 11 Proposed ADRs                                                              | [0001](../../adr/0001-verification-tiers.md), [0002](../../adr/0002-differential-and-property-testing.md), [0003](../../adr/0003-recovery-and-fault-injection.md), [0004](../../adr/0004-release-gates.md), [0005](../../adr/0005-no-verification-tool-delivery.md) |
| 12 File-level plan, 13 backlog                                                | [implementation-plan.md](implementation-plan.md)                                                                                                                                                                                                                    |

## What the package is

`omp-delivery` decides whether a pull request is ready and, optionally, stops an agent from opening one. It is not an installer, updater or package manager. Most candidate areas in the brief (downloads, cache, updates, rollback, dependency resolution, signatures) do not exist in it, so the verification that pays off is about **inputs it reads** (shell commands, forge responses, origin URLs) and **the few files it writes** (evidence records).

## Findings

The example suite passes (110/110) with 97.9% line coverage, and these still got through it. All were reproduced here unless marked.

| #   | Finding                                                                                                           | Effect                                                                                                         | Found by                       |
| --- | ----------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| F1  | Bitbucket returns a 12-character head hash; readiness compares it with the 40-character one.                      | Bitbucket readiness can never pass.                                                                            | Live API, then reproduction    |
| F2  | The guard misses `gh pr {f}>o create`, `>&-`, `<&-`, `> $(echo o)` as a redirection target, and `{gh,pr,create}`. | A request opens although `protectPR` is on.                                                                    | Differential test against bash |
| F3  | The guard does not inspect OMP's `gitlab` tool (`op: mr_create`).                                                 | With `forge: "gitlab"`, the native tool opens a merge request unchecked.                                       | Audit of the host's tools      |
| F4  | Gitea computes the combined commit status from one page (default 30). Delivery reads one page.                    | A failing status off that page reads as passed. **Source reading only (Gitea 1.27.3); Forgejo not checked.**   | Upstream source                |
| F5  | Azure statuses are requested without `latestOnly`, so superseded ones come back.                                  | An old failure should keep readiness blocked after a passing re-run. **From the API reference; not run live.** | API reference                  |
| F6  | The release workflow has no `jj`, so 8 tests skip silently; a partial publish cannot be resumed.                  | A release can ship untested JJ code, or stop half-published.                                                   | Workflow and script audit      |
| F7  | A command named `constructor` crashes the shell reader.                                                           | Fails closed: a harmless command is blocked.                                                                   | Coverage-guided fuzzing        |
| F8  | A failed lazy adapter load is cached for good.                                                                    | One transient error disables the adapter for the session.                                                      | Targeted script                |
| F9  | A failed JJ workspace creation leaves its temp directory behind.                                                  | Residue.                                                                                                       | Fault injection                |
| F10 | `git@host:22/g/r` is read as `g/r`; git reads the path as `22/g/r`.                                               | Origin check can compare the wrong path. Unlikely in practice.                                                 | Differential test against git  |

OMP's `eval` tool can also run `gh pr create` unchecked. That follows from the guard's scope (`bash` and forge tools only); [guard.md](../../guard.md) should say so.

What held up: 36 injected faults around evidence writes never produced a false "ready"; 12-way concurrent claims always had one winner; 400 random lifecycle sequences matched a reference model; transport failures from all five forges never read as ready; the installer never left a corrupt addon.

## Decision

**Worth implementing**

1. Fix F1 to F6 first, each with a regression test. About 5 engineering days.
2. Differential testing of the guard against real bash (L10, with fast-check as the generator). It found F2 and nothing else here would have.
3. Property and model tests for evidence, runtime and stack planning (L2, L3), and process-kill fault injection (L11), written with `node:test` and a small helper. No new framework beyond fast-check as a root dev dependency.
4. Release gates: `jj` in the publish workflow, resumable publish, `cargo audit` on a schedule, current OMP in the host matrix.

**Not worth it now:** Kani, Verus, Creusot, Lean, Stateright, TLA+, Quint, gdp-wired, Loom, Shuttle, any SAT or SMT solver, Toxiproxy, application failpoints, coverage-guided fuzzing in pull requests.

**Verification-skill delivery:** option A, no change. See [supply-chain-and-skills.md](supply-chain-and-skills.md). No production dependency is added by anything proposed.

## Open questions

1. F2: should the guard parse these forms, or refuse any command it cannot fully read near a forge CLI? Refusing is simpler and blocks more harmless commands.
2. `eval`: document the gap, or also block `eval` code that names a forge CLI? The recommendation is to document it.
3. F8: is caching a failed load intended?
4. Are `jj`, Bitbucket, Forgejo and Azure supported targets, or experimental? This sets the priority of F1, F4, F5 and F6.
5. Can someone provide throwaway Forgejo and Azure DevOps projects to confirm F4 and F5 live?
6. Publishing: nothing is on npm yet. Should the first release wait for work packages 1 to 6?
