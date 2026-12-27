# OMP Delivery

An opt-in set of delivery checks for Oh My Pi. Run with standalone OMP, through Fabric's v1 provider protocol, or from a JavaScript pipeline. The package defaults to no actions and no guard. No Workit install or Fabric patches are required.

## Quick start

Supported OMP releases are 19.2.1 through the latest 19.x (CI tests 19.2.1, 19.6.1 and 19.8.14); the `omp` and `fabric` packages declare this as an optional peer dependency. Use a recent Bun for OMP and Node 22+ for the portable npm workspace. From the extracted repository run

```sh
npm ci --ignore-scripts
npm run check
```

The packages target the public npm registry (`registry.npmjs.org`). [omppackages.com](https://omppackages.com) is a catalog over that registry; installable entries `omp-delivery-omp` and `omp-delivery-fabric` carry omp keywords so they can appear there after sync. Supporting packages publish without catalog keywords.

```sh
omp plugin install omp-delivery-omp
# or: omp plugin install omp-delivery-fabric
```

`npm run check` includes property tests, a model of the evidence rules, and a comparison of the PR guard with real bash (skipped on Windows).

Run `npm run test:packages` to build and install local tarballs offline in a temporary directory. It checks both entry points with only core and contracts installed, then checks the full package set. The test does not publish anything.

Git works with the entry point alone. For JJ or a forge, install the corresponding adapter (for example, `omp-delivery-jj` or `omp-delivery-github`) in the same dependency tree as core. The workspace setup above links all adapters.

From this repo, `npm run publish:packages` dry-runs a publish; `npm run publish:packages:yes` publishes when `NODE_AUTH_TOKEN` or `NPM_TOKEN` is set. The Publish workflow mirrors that via the `NPM_TOKEN` GitHub Actions secret. Both refuse a real publish unless HEAD carries the tag `v<version>`, every package shares the root version and internal dependencies pin it exactly; the workflow also requires being run from that tag and a successful Delivery run for its commit, and adds npm provenance. A publish that stopped part way can be run again: versions already on the registry with the same content are skipped. The Git `version` action ([versioning](docs/versioning.md)) suggests the next version.

Keep the workspace and its linked packages together for local development. Select **one** entry point, either `packages/omp/index.js` for OMP tools or `packages/fabric/index.js` for a Fabric provider. Configure the absolute entry path in OMP's extensions list or start a session with the command below. Use a trusted private config outside the repository being analyzed. Edit the example's root and repository before enabling writes or verification.

```sh
export OMP_DELIVERY_CONFIG="$HOME/.omp/delivery.json"
# From the target checkout, substitute the actual absolute path
omp -e /absolute/path/to/omp-delivery/packages/omp/index.js
```

The default config path is `~/.omp/delivery.json`. Changes to tool schemas or hook registration require reloading the extension. [Examples](examples/) include a guard-only setup, JJ inspection and each hosting platform. Use the Fabric entry alongside the normal Fabric extension. In full code mode an external provider is callable through the tools registry.

```ts
const origin = await tools.call({ ref: "delivery.target", args: {} });
const pull = await tools.call({ ref: "delivery.pull", args: { pr: 16 } });
return { origin, pull };
```

With the standalone entry these tools are named `delivery_target` and `delivery_pull`. When Fabric captures standalone tools, discover their captured refs with `tools.search`. Do not load both bridges in the same session.

## Packages and actions

[Optional native Git and JJ providers](native/README.md) supply strict Git checks, JJ identity and workspace leases through a verified prebuild or a locally built Rust module. The standard installation remains unchanged.

Under Bun, Delivery looks for OMP’s native VCS bindings in the OMP installation and extension dependencies. For a separate installation, set `OMP_DELIVERY_HOST_ROOT` to a trusted absolute directory containing OMP’s node_modules. Never point it at an untrusted checkout. Node uses supplied providers and direct APIs. Set `cliFallback: false` to disable Delivery’s local command fallback across Git, JJ, GitHub and verification. The default permits fallback for missing capabilities. Provider failures propagate. See [provider setup](docs/providers.md).

Git loads on demand from core unless you supply an override. Existing `omp-delivery-git` imports still work through a compatibility export. No separate Git adapter install is required.

Enable only the desired names in `actions`. Providers load on demand. A disabled public action may still be used internally by an enabled action that requires it. For example readiness always checks the destination and reads CI.

| Package suffix | Actions or purpose                                                                | Implementation                                                                                                         |
| -------------- | --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| contracts      | Schemas, project names, remote normalization, CI                                  | No host dependency                                                                                                     |
| core           | target, claim, verify, freshness, readiness, stackPlan                            | Trusted policy and session checks                                                                                      |
| git            | snapshot, status, diff, origin, version                                           | OMP root, HEAD, tree, status and diff when available. SDK or MCP for strict cleanliness and origin before CLI fallback |
| jj             | snapshot, status, diff, origin, operations, bookmarks, workspaces, stack, version | OMP JJ root, status and diff when available, SDK or MCP for change IDs and workspace operations, optional CLI fallback |
| github         | pull, reviews, rules, releases                                                    | Direct GraphQL and REST, exact PR commit and status rollup                                                             |
| gitlab         | pull, discussions, pipelines, approvals                                           | GitLab REST v4, exact MR head pipeline                                                                                 |
| bitbucket      | pull, activity, pipelines, restrictions                                           | Bitbucket Cloud REST 2.0                                                                                               |
| forgejo        | pull, releases, reviews                                                           | Forgejo API v1, including Codeberg                                                                                     |
| azure          | pull, reviewers, threads                                                          | Azure DevOps Services, HTTPS origin with org/project/\_git/repo                                                        |
| omp            | Tool registration and optional PR guard                                           | OMP TypeBox tool schemas                                                                                               |
| fabric         | Versioned provider discovery and optional PR guard                                | Unmodified Fabric registry                                                                                             |

`version` plans the next release from the Git or JJ checkout; see [versioning](docs/versioning.md). `stackPlan` gives the merge order of a stack of pull requests on any forge; see [stacked pull requests](docs/stacks.md).

Vendor list actions default to the first page. See [forge review reads](docs/forge-reviews.md) for pagination and authentication. All PR/MR actions use a positive integer `pr`. Supply a token **environment variable name** via `tokenEnv` for REST adapters. GitHub.com also recognizes GH_TOKEN and GITHUB_TOKEN. Without a token or provider, GitHub reviews use anonymous REST and other GitHub reads use the signed-in gh session when fallback is enabled. Configure tokenEnv for authenticated Enterprise HTTPS or private REST reads with fallback disabled. Validate self-managed hostnames before granting credentials. Network requests reject redirects. Failed requests throw, or produce a blocked readiness result. This is a read-side integration. Existing OMP or external tools own publishing, PR creation and merge operations.

## Verification and readiness

1. Pin the exact checkout root, forge and repository. Select trusted executable argument arrays in `checks`. Every session participating in a check must use the same configuration and state directory.
2. Run `claim` from the session responsible for a clean revision. A second session cannot replace the claim for that revision while it is active.
3. Run `verify` from a different OMP session. The tool obtains the session identity from the host. It invalidates a previous pass before executing the commands. The checkout must still be clean and unchanged at the end. Commands run in the checkout with your permissions. Never accept check definitions from an untrusted project.
4. Use `freshness` locally or `readiness` with a PR number. Readiness requires matching origin, passing CI on the exact open PR revision, and independent evidence. Protected branch rules and mergeability are separate. This is advisory. Set `readinessChecks: ["draft", "approval"]` (either or both) to also block on a draft PR (`draft`) or a missing approval (`not-approved`). A forge that does not report the field blocks with `draft-unknown` or `approval-unknown` instead of passing: draft status comes from GitHub, GitLab and Azure, and from Bitbucket and Forgejo when their response includes it; approval comes from GitHub's review decision (unknown when branch rules require no review) and GitLab's approvals endpoint. Add `"stack"` to block a stacked PR, one whose base branch is not trunk, with `stacked` (or `stack-unknown` when the base or trunk can't be read). Trunk is the forge's default branch; set `trunk: "main"` to name it yourself, which also saves GitLab, Bitbucket and Azure one request. `readiness` reports the PR's `base`. Merge the stack from the bottom and retarget each PR to trunk before calling it ready; `stackPlan` says which PR is next and which to retarget.
5. Optional Git reuse requires `treeSafe: true` during verification and a positive `reuseMaxAgeMs` at assessment. Reuse requires matching trees and passing live CI. Keep it off for checks affected by history, ignored files, host state, or external inputs. JJ always uses the exact revision. A stable change ID cannot authorize reuse.

Evidence lives under `~/.omp/delivery-evidence` by default. The latest record per checkout, provider and check configuration contains host session IDs, commit binding and normalized stdout hashes. No command output is retained. A lock directory prevents concurrent writers. If a process dies, inspect the corresponding .lock directory and confirm no writer remains before recovery. Evidence is local and mutable by the account. A claim records a session declaration, not an exhaustive history of code authorship. One person may control both sessions. These checks do not turn a Fabric state certificate into delivery evidence automatically. Avoid running the same check through both systems.

## Target protection

`protectPR: true` installs a hook that checks pull and merge request creation for GitHub, GitLab, Forgejo and Azure DevOps. It requires an explicit pinned destination and agreement between origin fetch and push URLs. On GitHub, Bash calls that open a pull request are blocked and directed to the checked `github` tool. On GitLab, `glab mr create` is allowed only with `-R` set to the pinned project's full URL, and `glab api` calls that create a merge request are blocked. On Forgejo, tea cannot be pinned to a host from the command line, so `tea pr create` and `tea api` calls that create a pull request are blocked. On Azure DevOps, `az repos pr create` is allowed only with `--organization`, `--project` and `--repository` all set to the pinned values, and `az devops invoke` or `az rest` calls that create a pull request are blocked. Bitbucket has read-side target validation only, and enabling `protectPR` for it is an error. The hook does not see processes started by code in the `eval` tool; add `eval: "block"` to refuse that tool too. The hook applies to the host session and is not a general permission system. See [Pull request guard](docs/guard.md) for the exact rules, examples and limits.

## Pipelines and replacement

See [the executable example](examples/pipeline.js). `Runtime.install` accepts an action contract and an async loader. `installPipeline` installs one configured Delivery instance. A plan resolves all required actions before execution. A failed gate ends the plan. An error propagates without retries. Running consumers retain the old instance while a replacement activates. A failed loader keeps the prior binding. Lazy vendor clients and network access can still fail when invoked. Programmatic replacement applies to the runtime API, not arbitrary OMP hooks. Trust custom loaders as executable code.

Use the JJ package's programmatic `workspace(ctx, parent)` to create a named workspace from @ under an existing external directory. Its release closure forgets the workspace and retains files for inspection. JJ reads can snapshot working files. For operations missing from OMP, supply an SDK adapter or connected MCP client. Set `jjCli: false` to block Delivery’s JJ CLI fallback. See [JJ provider setup](docs/jj.md). In colocated repositories explicitly choose `vcs: "jj"` or `vcs: "git"`. A new empty JJ working copy may have a different revision from its published parent and will then block readiness. No implicit conversion or cross-backend fallback is attempted.

## Validation

- `npm run check` checks syntax and runs Node tests. JJ tests require jj on PATH and otherwise skip.
- `npm run format` formats the repository with Prettier 3.8.1, and `npm run format:check` verifies it, as CI does. Both fetch the pinned Prettier through npx, so it is not a dependency of the workspace. The published packages have no external dependencies; the tests use `fast-check`, a development dependency, so `npm ci` needs the registry or a filled cache.
- `bun scripts/host-test.js /path/to/omp-fabric` loads both entries through OMP's actual extension loader with fixture sessions and invokes a tool and a Fabric registry action. The checkout needs installed dependencies.
- `node scripts/live.js /checkout owner/repo 16` reads the local checkout and actual PR status.
- `node scripts/bench.js /checkout` measures warmed status and snapshot operations separately.
- [Implementation decisions](docs/decisions.md) and [validation record](docs/validation.md).
