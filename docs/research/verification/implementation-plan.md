# Implementation plan and backlog

Status on 2026-12-27: WP1 to WP11 are implemented on `claude/nice-brown-7z4vfv`; WP12 waits for the owner. The text below is the plan as written. Where the work differed:

- **WP2** refuses a program built at run time when the words after it could open a request, so `$G pr create` is now refused too. The remaining limit is a command with the program and both subcommands built at run time.
- **WP2** also fixes a case the differential test found later: the `)` of a `case` pattern ended a `$( )` early.
- **WP3** was checked against the host's source (hooks receive the registered tool name), not with a loaded `gitlab` tool in `host-test.js`.
- **WP4 and WP5** are not confirmed against a real Forgejo or Azure DevOps.
- **WP6** changes to the workflows have not run on GitHub yet.
- **WP7** ends the workspace's freedom from external dependencies: `fast-check` is a development dependency, so CI runs `npm ci`, not `npm ci --offline`.

"Prod" changes shipped code; "Dev" changes tests or workflows only. Every fix starts with its failing test. Rollback for all is reverting the commit: no data format changes.

## Backlog

| Order | Package                                                       | Finding | Kind      | Days | ADR        | Depends on     |
| ----- | ------------------------------------------------------------- | ------- | --------- | ---- | ---------- | -------------- |
| 1     | WP1 Bitbucket full hash                                       | F1      | Prod      | 0.5  | 0002       | -              |
| 2     | WP2 Guard: redirections, braces, prototype keys               | F2, F7  | Prod      | 2    | 0002       | -              |
| 3     | WP3 Guard the `gitlab` tool; document `eval`                  | F3      | Prod      | 0.5  | 0002       | -              |
| 1     | WP4 Forgejo status paging (do first: it passes failing heads) | F4      | Prod      | 1    | 0002       | -              |
| 5     | WP5 Azure latest statuses                                     | F5      | Prod      | 0.25 | 0002       | live check     |
| 6     | WP6 Release gate and resumable publish                        | F6      | Dev       | 1    | 0004       | -              |
| 7     | WP7 Property, differential and model tests                    | -       | Dev       | 2    | 0001, 0002 | WP2            |
| 8     | WP8 Fault-injection tests; clearer lock and record errors     | I6, I7  | Dev, Prod | 1    | 0003       | -              |
| 9     | WP9 Residue and retry                                         | F8, F9  | Prod      | 0.5  | 0003       | -              |
| 10    | WP10 Audit and host matrix                                    | -       | Dev       | 0.5  | 0004       | -              |
| 11    | WP11 scp `:22`                                                | F10     | Prod      | 0.25 | 0002       | -              |
| 12    | WP12 Opt-in `eval: "block"`                                   | -       | Prod      | 0.5  | 0002       | owner approval |

Total about 10 days. The first release waits for work packages 1 to 6.

## Work packages

**WP1.** `packages/bitbucket/index.js` `pull()` (line 60): when `source.commit.hash` is shorter than 40, `GET /2.0/repositories/{ws}/{repo}/commit/{hash}`, require a 40-character hex result that starts with the short one, and use it for `revision` and the statuses call. A failed lookup throws, which readiness already reports as `ci-unavailable`. `pulls()` (line 105) returns short hashes too; leave unless a consumer compares them. Tests: `tests/forges.test.js`, `tests/review-reads.test.js` with 12-character fixtures. Docs: `docs/validation.md`. Security: never accept a prefix match as equality. Accept: the harness test passes.

**WP2.** Rule (owner): refuse any forge command the guard cannot fully read. In `packages/core/shell.js`, mark a command unread when it names a forge CLI and contains a construct the reader does not model: a `{name}` redirection, `>&-` or `<&-`, a substitution as redirection target (line 197), brace expansion, or a program or subcommand word built from a variable or substitution. `core/index.js` blocks unread commands. Line 656: use `Object.hasOwn(WRAPPERS, name)` and check other lookup tables the same way. A command in which no forge name appears literally (`$G pr create`) stays a documented limit. Tests: `tests/guard.test.js`. Accept: `fuzz.mjs` reports no family except the documented one; each new false block is listed in `docs/guard.md`.

**WP3.** `packages/core/index.js` `screen` (line 805): for `forge: "gitlab"`, handle `toolName === "gitlab"` with `op === "mr_create"`, applying the same target pinning to `input.repo` as the `github` branch at line 947 does; omitted `repo` means the current checkout. Also confirm in `host-test.js` that the host reports the tool under that name when it is loaded on demand. Docs: `docs/guard.md` Limits, naming `eval`. Accept: `guard-tools.mjs` blocks `gitlab`.

**WP4.** `packages/forgejo/index.js` (line 23): read `status?limit=50&page=N` until a page is empty; the head passes only if every page says `success`; a page cap or a repeated context gives `unknown`. Confirmed on Gitea 1.27.3: pages hold at most 50, `total_count` counts only the page, and the failure sat on page 2. Accept: `harness/forgejo-live.mjs` reports `ci-failed` for 31 and 60 statuses. Also run it against a real Forgejo. Tests: `tests/forges.test.js`.

**WP5.** `packages/azure/index.js` (line 44): add `latestOnly=true`. First confirm on a live project that a superseded failure is returned today. Tests: `tests/forges.test.js`.

**WP6.** `.github/workflows/publish.yml`: install `jj` as `test.yml` does and set `DELIVERY_REQUIRE_JJ=1`; require successful checks on the commit. `scripts/publish.js` (line 100): before each package, skip it if the registry already has that version with the same integrity, and fail if it differs. Tests: `tests/release-check.test.js`. Security: no new token scope beyond reading checks.

**WP7.** New: `tests/guard-differential.test.js`, `tests/evidence-model.test.js`, `tests/properties.test.js`, `tests/helpers/bash-oracle.js`, from the harnesses. Root `package.json`: fast-check in `devDependencies`; `package-lock.json` updated (`npm ci --offline` needs it in the cache, so CI's install step must allow the fetch). Keep run counts small in PRs (the 400-run model test took 83 s; 60 runs is about 12 s).

**WP8.** New `tests/faults.test.js` and `tests/helpers/fault-fs.js`. In `evidence.js`, rethrow `EEXIST` and JSON errors with the path and the recovery step from the README. Do not take over stale locks. Add the tests mutation testing showed missing: a record whose author equals its verifier, a record dated in the future (`evidence.js` lines 34 to 47), and the `stackDepth` and repository path bounds.

**WP9.** `packages/jj/index.js` (line 171): remove the new directory when `add` fails, only if empty. `packages/core/runtime.js` (line 23): clear `slot.loading` when it rejects, so the next call retries.

**WP10.** `test.yml` host matrix: add the newest 19.x. New scheduled workflow running `cargo audit` and the random-seed differential. `dependabot.yml`: add `cargo` for `/native`.

**WP12.** `packages/core/index.js`: with `protectPR` and `eval: "block"`, block `toolName === "eval"` for the guarded project. Default off. Docs: `docs/guard.md`. See [eval-capture.md](eval-capture.md).

**WP11.** `packages/contracts/index.js` (line 46): allow `:22` only after `https://` or `ssh://` hosts, not in scp form. Test: `tests/delivery.test.js`.
