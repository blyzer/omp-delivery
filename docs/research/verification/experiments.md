# Experimental results

Harnesses are in [`harness/`](harness/). They import the real packages, use temporary directories and recording shims, and change no production file. Install their one dependency with `npm i --no-package-lock` inside `harness/`, then run from that directory. Scripts that use JJ need `jj` 0.48.0 on `PATH`.

`oracle.mjs` executes generated commands in real bash with `PATH` limited to the shims. The grammar produces no destructive commands; keep it that way.

| Harness                         | What it does                                                                                         | Result                                                                                                                                            |
| ------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `corpus.mjs`                    | 76 hand-written commands against bash and the guard                                                  | Forms in F2 missed for `gh`, `glab`, `tea`, `az`; also words split by `IFS`, `printf … \| bash` and `\| xargs gh`, which depend on runtime values |
| `fuzz.mjs` (`SEEDS=1..12`)      | 18,000 generated commands; bash opened a request in 17,361                                           | 758 misses through a variable or substitution as the program (documented limit); 543 through redirections (F2)                                    |
| `min.mjs`                       | Smallest form of each miss                                                                           | `{f}>`, `>&-`, `<&-`, `> $(echo o)` missed; `> o` and `> "$(echo o)"` blocked                                                                     |
| `bitbucket-short-hash.test.mjs` | Real repo, claim, verify, readiness with fake responses                                              | 40-character hash: ready. 12-character: `head-mismatch` (F1). This test fails until F1 is fixed                                                   |
| `guard-tools.mjs`               | Same request through `bash`, `gitlab`, `eval` tool events                                            | Only `bash` blocked (F3)                                                                                                                          |
| `remote.mjs`                    | 3,000 URLs; `remote()` against what git sends to a fake SSH                                          | 309 comparable. Two classes: scp `:22` (F10), and malformed `ssh://host:path` URLs that `remote()` accepts and git cannot resolve (harmless)      |
| `vers.mjs`                      | 120 random histories, `version` through Git and through JJ                                           | Agree                                                                                                                                             |
| `props.mjs`                     | Stack plan, version plan, parser totality, Runtime schedules                                         | All pass. Largest timed input (64,000 repetitions) read in under 100 ms                                                                           |
| `model.mjs`                     | 400 random claim, verify, commit, dirty, readiness sequences (3,530 steps) against a reference model | Agrees                                                                                                                                            |
| `faults.mjs`                    | Kill or `ENOSPC` at each filesystem call of claim and verify                                         | 36 points; no false ready, no torn record; stale lock needs manual removal (I6). Empty record throws                                              |
| `forge.mjs`                     | 575 corrupted forge responses                                                                        | No ready from transport failures. Still ready with bad cosmetic fields (URL, draft) and some wrongly typed counts no forge is known to send       |
| `installer.mjs`                 | Kill the prebuild installer at each step                                                             | Destination always old or new, never corrupt                                                                                                      |
| `residue.mjs`                   | JJ workspace `add` fails                                                                             | Temp directory left (F9)                                                                                                                          |
| `runtime-retry.mjs`             | Loader fails once                                                                                    | Never retried (F8)                                                                                                                                |
| `forgejo-live.mjs`              | Real Gitea 1.27.3, one failing status among N passing                                                | 5 and 30: `ci-failed`. 31 and 60: server says `success`, Delivery says ready (F4)                                                                 |
| `eval-capture.mjs`              | Lexical screen of `eval` code against cells that really open a request                               | 5 of 11 caught; 3 of 5 harmless cells blocked                                                                                                     |
| `jazzer.sh`                     | Coverage-guided fuzzing of `calls()`                                                                 | F7 after 89,116 runs (9 s); a further 506,747 runs on a patched scratch copy found nothing. 20,000 random strings had not found F7                |

Other checks:

- Host compatibility: `host-test.js` (with and without `--native`) and `test-selection.mjs` pass on OMP 19.2.1, 19.6.1 and 19.8.14 with Fabric `712ed99`.
- `cargo audit` on `native/Cargo.lock` (253 packages): no vulnerabilities, 9 "unsound" warnings, all `heapless` 0.8.0 through `gix-hash` and `faster-hex`. `npm audit --omit=dev`: none.
- `tsc --checkJs` without configuration: 9 errors, none shown to be a defect.

Limits of these results: forge behavior is faked except the Bitbucket API shape and the Gitea status run; the guard oracle covers bash, not other shells; everything ran on Linux x64.

## Costs measured

Measured on an idle 4-CPU Linux x64 container, Node 22.24.0. CPU is user plus system time across child processes; memory is the largest single child, not the total. All exited 0.

| Command                          | Wall s | CPU s | Peak MB |
| -------------------------------- | ------ | ----- | ------- |
| `npm run check`                  | 4.9    | 6.8   | 113     |
| `npm run test:packages`          | 2.0    | 1.4   | 124     |
| `node corpus.mjs`                | 0.5    | 0.5   | 49      |
| `node fuzz.mjs` (6,000 commands) | 22.6   | 22.9  | 67      |
| `node remote.mjs`                | 1.1    | 0.7   | 55      |
| `node model.mjs`                 | 82.1   | 60.1  | 99      |
| `node faults.mjs`                | 12.2   | 16.3  | 50      |
| `node props.mjs`                 | 0.8    | 1.3   | 213     |
| `node forge.mjs`                 | 6.6    | 7.4   | 89      |
| `node installer.mjs`             | 0.8    | 0.5   | 102     |
| `node vers.mjs`                  | 35.9   | 23.4  | 95      |

Dependencies added to the repository: none. The harnesses use fast-check (dev, in `harness/` only).

## Mutation testing

StrykerJS 9, command runner over the whole suite, concurrency 4, coverage analysis off, `jj` required: 2,125 mutants in 94 minutes. Score 62.3% (1,272 killed, 52 timed out, 801 survived), against 97.9% line coverage.

| File                 | Score | Survived |
| -------------------- | ----- | -------- |
| `core/stack.js`      | 91.4  | 15       |
| `core/evidence.js`   | 70.3  | 85       |
| `contracts/index.js` | 67.2  | 62       |
| `core/runtime.js`    | 66.7  | 30       |
| `core/shell.js`      | 56.0  | 609      |

Survivors were sampled, not all triaged; some are error-message strings or may be equivalent. Ones that point at real test gaps:

- `evidence.js` lines 34 to 36: removing the read-time `record.author === record.verifier` check fails no test. `verify` rejects the same session when writing, so this is the untested second line of I3.
- `evidence.js` line 47: the `age >= 0` guard against a record from the future is untested.
- `contracts/index.js` lines 12 and 30 to 32: the `stackDepth` bounds and parts of repository path validation are untested.
