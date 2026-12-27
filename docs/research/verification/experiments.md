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
| `jazzer.sh`                     | Coverage-guided fuzzing of `calls()`                                                                 | F7 after 89,116 runs (9 s); a further 506,747 runs on a patched scratch copy found nothing. 20,000 random strings had not found F7                |

Other checks:

- Host compatibility: `host-test.js` (with and without `--native`) and `test-selection.mjs` pass on OMP 19.2.1, 19.6.1 and 19.8.14 with Fabric `712ed99`.
- `cargo audit` on `native/Cargo.lock` (253 packages): no vulnerabilities, 9 "unsound" warnings, all `heapless` 0.8.0 through `gix-hash` and `faster-hex`. `npm audit --omit=dev`: none.
- `tsc --checkJs` without configuration: 9 errors, none shown to be a defect.

Limits of these results: forge behavior is faked except the Bitbucket API shape; the guard oracle covers bash, not other shells; everything ran on Linux x64.

## Costs measured

Pending.

## Mutation testing

Pending: the run is in progress.
