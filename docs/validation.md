# Validation record

## Initial build

The initial build was exercised on Linux with Node 24.22.3, Bun 1.4.5, Git and JJ 0.48.0. The portable test suite ran 21 cases, including real temporary Git repositories and pure JJ workspaces. GitHub's live API reported four passing workflow jobs for blyzer/omp-fabric#16 at 04ff3b2, and the local SHA and repository matched. GitLab, Bitbucket Cloud, Azure DevOps and Forgejo were exercised using response fixtures. No hosted project was modified by the adapters.

OMP 19.2.1 loaded the standalone tool and the Fabric bridge in a harness using fixture session managers. The unmodified Fabric 712ed99 ActionRegistry returned the same revision as the standalone tool. Host integration has not been tested with a model or a real pair of independent users. Native Git and JJ discovery were checked with optional pi-natives 19.2.1 available. Standard workspace installation has no external dependencies and uses CLI fallback when the native package cannot be resolved.

The optional Fabric Bash routing change is separate in blyzer/omp-fabric#16. No verification patches from #14 or #15 are needed. Leave those branches separate during evaluation. The shared architecture guide describes future extension review requirements. The current implementation does not claim exhaustive vendor feature parity, remote authentication testing for every provider, automatic authorship tracking or trusted server-side merge enforcement.

## CI coverage

The matrix, format and host jobs pin Node 24. Linux, Windows and macOS select the JJ 0.48.0 archive by OS and architecture (x64 or ARM64) and verify SHA-256 before extraction. All six pinned checksums were compared with the official v0.48.0 release archives. Downloads allow three attempts within a ten-minute install step. A checksum mismatch fails immediately. Set `DELIVERY_REQUIRE_JJ=1` locally to reproduce the mandatory JJ checks. The Linux host job pins the unmodified Fabric commit and installs its locked OMP dependency. It compares the entire snapshot returned by the standalone tool with the registry action. This tests the two bridges with fixture sessions, without model calls or credentials.

The format job runs `npm run format:check` (Prettier 3.8.1, fetched through npx) over the whole repository. The prebuild workflow builds and verifies the native module for six targets: Linux, macOS and Windows on x64 and ARM64. It runs when native code, the build action or the installer changes. When a run of either workflow fails only because a hosted runner never started a job (cancelled with no steps run, most often on macOS), the "Re-run stalled jobs" workflow re-runs its failed jobs once. A run with a real failure, a run cancelled by a newer push, a PR run that is no longer for the PR's current head, and a second attempt are left alone.

## Current test suite

At 31e0901, `npm test` runs 63 cases. Without jj on PATH, 3 JJ cases skip; CI sets `DELIVERY_REQUIRE_JJ=1` so they must run there. Since the initial build the suite added coverage for:

- Per-operation route pins and disabled operations, and the capability report that names the route each operation would take.
- Paginated review reads for GitHub, GitLab and Bitbucket, including the pinned-fork check before every page and the anonymous-read error hints for GitHub.
- Bitbucket activity cursors, which stay inside the single `ctx` value and never cause Delivery to request the server's `next` link.
- Bitbucket commit status paging: up to ten pages read by number, with a total mismatch, a repeated status key or too many pages reported as `unknown`. Bitbucket's OpenAPI specification (`api.bitbucket.org/swagger.json`) documents `key` as fixed for a status on its commit, which the repeated-key check relies on. It doesn't list `page` for this endpoint, and it tells clients to follow `next` rather than build URLs. If Bitbucket ignored `page`, the second request would repeat the first page's keys and the result would be `unknown`, not wrong.
- Forgejo commit status paging: up to twenty pages of 50, read until one is empty, because Gitea and Forgejo compute the combined state from the returned page only. Checked against a local Gitea 1.27.3 with 31 and 60 statuses, one failing; Forgejo itself has not been run.
- Bitbucket head hashes: the live API abbreviates `source.commit.hash` to 12 characters, so `pull` reads the commit to get all 40 before comparing. The abbreviation was checked against the public API; the fixed adapter was run against fixtures only.
- The guard against real bash: a generator of 18,000 commands run with recording stand-ins for the CLIs (research harness, not part of `npm test`). It found redirection, brace and variable forms that opened a request unrefused; one deliberately obfuscated form remains, with the program and both subcommands built at run time.
- Azure DevOps `latestOnly` for commit statuses: added from the API reference, not confirmed against a live organization.
- The Azure DevOps `threads` action.
- The GitLab merge request guard, including clustered `-R` flags, continued lines, wrapped calls and host-prefixed paths that it must refuse.
- The shell reader behind every guard (`tests/guard.test.js`): quotes, `$'...'`, words the shell rewrites, substitutions, `bash -c` strings, wrappers and redirections, here-documents, scripts behind options and wrappers, placeholders added at run time, long input, and per forge the bypasses and false blocks found in two reviews.
- The Forgejo and Azure DevOps pull request guards: every `tea` creation and `tea api` write to pulls is refused, and `az repos pr create` is allowed only with the pinned organization, project and repository, refusing repeated or prefixed flags, expansions, `@file` values, the `git pr` aliases and `az devops invoke` or `az rest` writes.
- Native Git and JJ inspection and the prebuilt installer.

Remote providers are still exercised with response fixtures, not live accounts. In particular, the Bitbucket `ctx` cursor (which the specification doesn't document) and status paging, Azure threads and the guards' handling of real `glab`, `tea` and `az` invocations have not been tried against live accounts. The `tea` and `az` rules follow their sources (gitea.com/gitea/tea at 397e630 and Azure/azure-devops-cli-extension at 1c71d5a), not observed runs.

## OMP 19.6.1

The host test was run against Fabric 712ed99 with OMP and pi-natives upgraded to 19.6.1. Its native Git tree lookup (`resolveRef`) follows `refs/replace`, unlike 19.2.1 and the CLI's `--no-replace-objects`, so the snapshot of a commit with a replacement reported the replacement's tree. Delivery now checks `refs/replace/<commit>` through the binding and uses the CLI in that case; the host test fails without that check on 19.6.1 and passes with it, and still passes on 19.2.1. CI runs the host test on both releases, and on 19.8.14.
