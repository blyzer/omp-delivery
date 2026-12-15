# Provider selection

Set `cliFallback: false` to prevent Delivery from launching Git, JJ, gh or local verification commands. Missing capabilities then fail closed. The default permits fallback for compatibility. Failed calls never retry through another transport. This policy covers built-in adapters. Trusted code supplied by the host controls its own execution.

Pass live providers as the overrides argument to core delivery, OMP register or Fabric provider. JSON can set policy and token environment variable names. It cannot create connected clients.

```js
import { delivery } from "omp-delivery-core";
import { fromMcp } from "omp-delivery-core/git";

export function setup(client, gitSdk, checkRunner) {
  const mcp = fromMcp(client, {
    origin: "git_origin",
    strictStatus: "git_strict_status",
  });
  return delivery(
    {
      cliFallback: false,
      forge: "github",
      repo: "blyzer/omp-delivery",
      actions: ["snapshot", "target", "pull"],
    },
    { providers: { git: { sdk: gitSdk, mcp } }, checkRunner },
  );
}
```

Each provider can supply individual operations. Choose either a whole-adapter override or individual operations for each adapter. Combining both for the same adapter fails at registration. SDK methods receive an object with cwd and signal. Each package’s fromMcp helper maps operations to explicitly chosen tools on a connected client. It passes cancellation separately and expects structuredContent.value. Tool names above are examples. No server or Git SDK is bundled.

## Git and JJ

Explicit Git and JJ operations take precedence in SDK then MCP order. Unspecified operations use OMP bindings when available. Supply SDK methods or mapped MCP tools for missing operations. Under Node, root returns the absolute checkout path, head the full commit ID and tree the full tree ID for the supplied revision without replacement objects. Status and diff are display reads. OMP bindings follow `git replace` objects for them (status on 19.2.1 and later, diff from 19.6), so they can describe a replacement commit; the tree read and strictStatus never do.

- strictStatus must independently resolve HEAD, include untracked files and dirty submodules, and return { revision, clean } with a boolean clean flag. A changed revision blocks verification.
- origin must enumerate all effective fetch and push destinations, reject ambiguity and return { fetch, push } URL strings. Delivery validates agreement and compares the result with the pinned destination before contacting a forge.
- [JJ provider details](jj.md) cover snapshots and workspace leases. Either jjCli or cliFallback set to false disables JJ fallback.

## GitHub and other forges

GitHub uses an injected SDK operation first, then authenticated HTTPS, then mapped MCP. Without a token or provider, rules and releases use the signed-in gh session when fallback is enabled. With fallback disabled, or with an explicit `https` pin and no token, these two reads use anonymous REST and private resources need credentials. Pull requests always require a token for `https`. PR checks require GraphQL authentication and can fall back to gh when no provider or token is available. GitHub.com recognizes GH_TOKEN and GITHUB_TOKEN automatically. Enterprise hosts require an explicit tokenEnv for authenticated HTTPS. A configured but missing token fails closed.

GitHub pull, reviews, rules and releases providers receive host, repo, path and optional GraphQL payload. Return the raw GraphQL envelope or REST JSON. Delivery checks the repository and matching PR head before reporting CI. GitLab, Bitbucket, Azure and Forgejo declare HTTPS for their built-in actions. These four accept whole-adapter overrides only. Per-operation SDK and MCP configurations for them are rejected during registration.

## Verification

The optional trusted checkRunner(command, args, context) receives the pinned cwd, timeout and cancellation signal. Enforce these limits, reject failures and return normalized stdout as a string on success. With CLI fallback disabled, verification requires this runner. Delivery continues to bind evidence to the checkout and configured checks.

## Inspect configured operations

Call `capabilities({ cwd, signal })` on the object returned by core `delivery`, standalone OMP `register`, or Fabric `provider`. This host-side method adds no tool or protocol action. For example, a pipeline can check whether strict status needs an external provider before invoking a Git snapshot.

```js
const app = delivery({ actions: ["snapshot"], cliFallback: false }, overrides);
try {
  const routes = await app.capabilities({ cwd: process.cwd() });
  if (routes.git.strictStatus === "missing") {
    throw new Error("Supply a strict Git status provider");
  }
} finally {
  await app.close();
}
```

The report includes only configured operations and their dependencies, including guard and evidence requirements. Git snapshot expands into root, head, tree and strictStatus. JJ snapshot needs a separate root read only on its CLI path. Verification adds a top-level verify entry. Whole-adapter overrides are opaque and reported by action.

Routes are disabled, sdk, mcp, omp, standalone, override, https, runner, cli, missing, missing-token or unknown (older adapters without a route hook). Native Delivery methods appear under their injected slot (sdk or standalone). Fabric supplies the host bridge. Discovery does not scan unrelated extensions or connect to MCP servers. It imports required adapters and may open OMP repository handles under Bun. Missing packages and broken bindings propagate errors. It never runs provider operations, executes commands or requests remote data.

This is a point-in-time routing report. CLI availability, remote permissions, credential validity and checkout state are still checked at execution. A route does not grant permission or bypass the pinned checkout or origin checks.

## Select individual operations

Set `routes` in trusted Delivery configuration. Omitted operations keep automatic selection. A route selects one provider for an operation across all enabled actions that depend on it. It does not enable an action or create a client.

```json
{
  "actions": ["snapshot", "status", "diff"],
  "cliFallback": false,
  "routes": {
    "git": {
      "head": "omp",
      "strictStatus": "sdk",
      "diff": "mcp"
    }
  }
}
```

Here OMP must supply HEAD, the injected SDK must independently confirm the revision and cleanliness, and the mapped MCP client handles diff. Root, tree and status stay automatic. Use the native entry point or supply live providers in host code. Inspect `capabilities()` before running the pipeline.

| Group                             | Operations                                                                              | Choices                                                                                               |
| --------------------------------- | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| git                               | root, head, tree, strictStatus, origin, status, diff, version                           | sdk, mcp, cli. Also omp for root, head, tree, status and diff, and standalone for root, head and tree |
| jj                                | snapshot, root, status, diff, origin, bookmarks, workspaces, stack, operations, version | sdk, mcp, cli. Also omp for root, status and diff                                                     |
| github                            | pull, reviews, rules, releases                                                          | sdk, mcp, https, cli                                                                                  |
| gitlab, bitbucket, forgejo, azure | pull and the forge's existing reads                                                     | https                                                                                                 |
| verify                            | Set directly as `"verify": "runner"` inside routes                                      | runner, cli                                                                                           |

Every entry also accepts `disabled`. This blocks the operation for every caller, including implicit dependencies such as origin for PR checks. To remove a tool from registration, omit it from actions. Use a whole-adapter override or routing rules for an adapter, never both. JJ workspace creation and cleanup remain paired with their original provider.

An unavailable selection reports `missing` or `missing-token` and never retries elsewhere. A CLI selection still honors `cliFallback: false` and JJ honors `jjCli: false`. Explicit GitHub HTTPS requires authentication for pull requests. Explicit MCP or CLI uses that provider's credentials. Origin checks still enforce the pinned repository.

To change a running pipeline, call `installPipeline(runtime, id, nextConfig, nextOverrides)` with the same ID. Existing runs finish on the previous binding. Subsequent runs use the replacement. Pass a fresh provider map instead of mutating live clients.
