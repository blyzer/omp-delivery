# Provider selection

Set `cliFallback: false` to prevent Delivery from launching Git, JJ, gh or local verification commands. Missing capabilities then fail closed. The default permits fallback for compatibility. Failed calls never retry through another transport. This policy covers built-in adapters. Trusted code supplied by the host controls its own execution.

Pass live providers as the overrides argument to core delivery, OMP register or Fabric provider. JSON can set policy and token environment variable names. It cannot create connected clients.

```js
import { delivery } from "omp-delivery-core";
import { fromMcp } from "omp-delivery-core/git";

export function setup(client, gitSdk, checkRunner) {
  const mcp = fromMcp(client, { origin: "git_origin", strictStatus: "git_strict_status" });
  return delivery({
    cliFallback: false,
    forge: "github",
    repo: "blyzer/omp-delivery",
    actions: ["snapshot", "target", "pull"]
  }, { providers: { git: { sdk: gitSdk, mcp } }, checkRunner });
}
```

Each provider can supply individual operations. Choose either a whole-adapter override or individual operations for each adapter. Combining both for the same adapter fails at registration. SDK methods receive an object with cwd and signal. Each package’s fromMcp helper maps operations to explicitly chosen tools on a connected client. It passes cancellation separately and expects structuredContent.value. Tool names above are examples. No server or Git SDK is bundled.

## Git and JJ

Explicit Git and JJ operations take precedence in SDK then MCP order. Unspecified operations use OMP bindings when available. Supply SDK methods or mapped MCP tools for missing operations. Under Node, root returns the absolute checkout path, head the full commit ID and tree the full tree ID for the supplied revision without replacement objects. Status and diff are display reads.

- strictStatus must independently resolve HEAD, include untracked files and dirty submodules, and return { revision, clean } with a boolean clean flag. A changed revision blocks verification.
- origin must enumerate all effective fetch and push destinations, reject ambiguity and return { fetch, push } URL strings. Delivery validates agreement and compares the result with the pinned destination before contacting a forge.
- [JJ provider details](jj.md) cover snapshots and workspace leases. Either jjCli or cliFallback set to false disables JJ fallback.

## GitHub and other forges

GitHub uses an injected SDK operation first, then authenticated HTTPS, then mapped MCP. Without a token or provider, rules and releases use the signed-in gh session when fallback is enabled. With fallback disabled, these two reads use anonymous REST and private resources need credentials. PR checks require GraphQL authentication and can fall back to gh when no provider or token is available. GitHub.com recognizes GH_TOKEN and GITHUB_TOKEN automatically. Enterprise hosts require an explicit tokenEnv for authenticated HTTPS. A configured but missing token fails closed.

GitHub pull, rules and releases providers receive host, repo, path and optional GraphQL payload. Return the raw GraphQL envelope or REST JSON. Delivery checks the repository and matching PR head before reporting CI. GitLab, Bitbucket, Azure and Forgejo already use HTTPS.

## Verification

The optional trusted checkRunner(command, args, context) receives the pinned cwd, timeout and cancellation signal. Enforce these limits, reject failures and return normalized stdout as a string on success. With CLI fallback disabled, verification requires this runner. Delivery continues to bind evidence to the checkout and configured checks.
