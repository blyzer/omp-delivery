# Optional native providers

Build from a trusted Delivery checkout. The standard npm packages and entry points do not depend on Rust. This opt-in module uses Node-API, gix 0.90 and jj-lib 0.48. CI builds the native module on Linux, Windows and macOS with Rust 1.100.1. Each platform runs the Git and JJ fixtures under Node 24 and checks provider selection with Node and Bun 1.4.5. The OMP and Fabric host integration runs on Linux.

## Install a prebuild

Use a trusted checkout of the same commit as the artifact. In [Native prebuilds](https://github.com/blyzer/omp-delivery/actions/workflows/prebuild.yml), choose a successful main push or manual main run. Maintainers can run this workflow again when artifacts expire. PR runs test installation without uploading binaries.

1. Run `node -p "process.platform + '-' + process.arch"` using Node 24 with the same architecture as your OMP runtime. Targets are linux, darwin and win32 on x64 and arm64. Linux requires glibc. Use a local build for incompatible system libraries.
2. Download the matching `delivery-<target>-<commit>` artifact and extract it outside the checkout. Copy the raw module SHA-256 from that job's summary. The ZIP digest is different. Trust the workflow and commit before proceeding. A checksum detects changed bytes and cannot authenticate the publisher.
3. Stop processes using the old module. From the trusted checkout run the following with the extracted directory and the 64-character digest.

```sh
npm ci --offline --ignore-scripts
node native/prebuilt.mjs install /path/to/extracted-directory SHA256_FROM_SUMMARY
```

The installer selects the host filename, verifies the bytes and probes the Node-API exports in a child process before replacing `native/delivery.node`. The probe executes native code. The installer does not check the source commit, download files or change provider selection. Use the entry points below.

## Build locally

```sh
npm ci --offline --ignore-scripts
node native/build.mjs
node native/test.mjs
```

The first build needs access to the pinned Cargo dependencies. The tests require Git and JJ 0.48 for fixture setup and independent comparisons. They remove the executable search path for provider calls. To check the host integration with a clean Fabric checkout and its installed dependencies, run `bun scripts/host-test.js /absolute/path/to/fabric --native`.

## Use

Load either `native/omp.js` or `native/fabric.js` by absolute path in place of its standard extension. Keep the trusted config outside the target checkout. For example, set `OMP_DELIVERY_CONFIG` to a file containing

```json
{ "vcs": "git", "actions": ["snapshot", "origin"], "cliFallback": false }
```

The extension entry points use the workspace dependencies installed above. For a separate pipeline, `native/index.js` only needs its adjacent `delivery.node` binary. Pass its plain provider objects to the pipeline’s own Delivery core from this revision. Copying these objects does not trigger host discovery. Core resolves OMP lazily on the first relevant operation and caches the bindings. Set `OMP_DELIVERY_HOST_ROOT` before that operation if necessary.

The Bun entries keep OMP's existing Git root, HEAD, tree, status and diff reads. The native module adds strict status and origin checks. For Node pipelines use the same providers with core. On Node and on Bun without resolvable OMP bindings, the providers automatically use gix for root, HEAD and tree. A misconfigured explicit OMP installation or failed native operation still raises an error.

```js
import { delivery } from "omp-delivery-core";
import { workspace } from "omp-delivery-jj";
import { providers, jj } from "./native/index.js";

const app = delivery(
  { vcs: "jj", actions: ["snapshot"], cliFallback: false },
  { providers },
);
const ctx = { cwd: process.cwd() };
try {
  const identity = await app.invoke("snapshot", {}, ctx);
  console.log(identity.revision);
} finally {
  await app.close();
}
const lease = await workspace(ctx, "/absolute/external/parent", {
  sdk: jj,
  cliFallback: false,
});
try {
  console.log(lease.cwd);
} finally {
  await lease.release();
}
```

## JJ inspection

The optional native provider returns structured arrays for four existing actions. The CLI adapter continues to return display text. Rebuild the module after updating the source.

| Action       | Records                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `bookmarks`  | Local names, added and removed target commit IDs, and conflict flags                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `workspaces` | Workspace names, recorded revision IDs, and which workspace is current                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `operations` | Up to 15 recent operation IDs, parent IDs, descriptions, and snapshot flags                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `stack`      | The recorded working-copy commit and its ancestors across all parents, up to `depth` generations including the starting commit (default 20, at most 1000). Includes revision, change ID, parents, first description line, conflict flag, the local bookmarks on the commit, `remote`: whether a bookmark on a real remote (not the colocated `git` pseudo-remote) already reaches it, and `trunk`: whether `main`, `master` or `trunk` on the `origin` or `upstream` remote reaches it, as jj's default `trunk()` reads it (the root commit always counts). Rows with `trunk: false` are the stack, pushed or not (`stackPlan` also ends it at a row bookmarked with a configured trunk); match their bookmarks to each PR's `head` branch |

These actions read recorded state. If the current workspace’s recorded checkout commit differs from the repository view or its recorded operation has been garbage-collected, all four reject the read with `Stale JJ workspace`. Update that checkout before retrying. Unrelated operations that leave its commit unchanged are allowed. The workspace list describes the recorded revisions of other workspaces without inspecting their files. They do not snapshot pending edits or reconcile divergent operation heads. If multiple heads exist, resolve the divergence in JJ before inspecting again. Use `snapshot` for verification of the actual working tree.

## Boundaries

- The native provider checks both effective origin directions and rejects multiple URLs. Delivery still enforces the pinned repository. Git status includes untracked files and submodules. The checkout is inspected through gix with replacement objects disabled.
- JJ identity reads compare the working tree under a lock with the recorded commit. They reject stale or unsnapshotted edits, skipped paths and new files larger than 1 MiB. Record edits through your normal JJ workflow first. The compare may write blobs and trees into the store for observed files without committing a new working-copy identity. The provider uses jj-lib defaults with an empty base ignore stack; on-disk repository `.gitignore` files still apply while walking. It does not reproduce every user configuration, global ignore rule or colocated Git import.
- JJ workspace creation checks out a new child of @ outside the checkout. Release forgets the lease and retains files. Creation involves multiple transactions. A failure after initialization can leave a workspace for manual inspection. No automatic replay occurs.
- JJ status and diff, standalone Git display reads and verification commands still require OMP, another provider or enabled fallback. Native calls already underway cannot be interrupted. Only enable native code for trusted installations.
