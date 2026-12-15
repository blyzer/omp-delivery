# Jujutsu providers

Explicit SDK operations take priority, followed by mapped MCP tools. For remaining operations Delivery uses OMP native status, diff and workspace root discovery when available, then the optional local CLI. A provider error stops execution. Set `jjCli: false` to disable Delivery’s CLI fallback for JJ actions including origin. This setting cannot control how a provider implements its tools.

Use a trusted host entry point to supply an already connected MCP SDK client. Tool names below are examples. Delivery does not start a server, choose a credential or bundle a JJ backend.

```js
import { fromMcp, workspace } from "omp-delivery-jj";
import { register } from "omp-delivery-omp";

export function setup(omp, client, sdk) {
  const mcp = fromMcp(client, {
    snapshot: "jj_snapshot",
    root: "jj_root",
    add: "jj_workspace_add",
    forget: "jj_workspace_forget",
  });
  const options = { sdk, mcp, jjCli: false };
  const overrides = { providers: { jj: { sdk, mcp } } };
  const app = register(
    omp,
    { vcs: "jj", jjCli: false, actions: ["snapshot"] },
    overrides,
  );
  return { app, acquire: (ctx, parent) => workspace(ctx, parent, options) };
}
```

The same overrides work with Fabric’s `provider(config, overrides)` and core’s `delivery(config, overrides)`. The standard JSON entry point accepts `jjCli` and the global `cliFallback` switch. It cannot instantiate a client. Without injected providers the default permits CLI fallback for compatibility.

SDK methods receive an object with cwd and optional signal. MCP receives the same arguments with cancellation passed separately and must return the result in `structuredContent.value`. Map only tools that implement this contract.

- `snapshot` returns one consistent working-copy snapshot with absolute root, full hexadecimal revision, full 32-character reverse-hex changeId, and boolean conflict and empty flags.
- `root` returns the absolute workspace root.
- `add` also receives name, path, revision (@) and colocate (false). Create the workspace at path. `forget` receives name and runs from the original root. Retain files. Both must return true on success and belong to one provider. Call the returned lease’s release method in a finally block.
- `origin` returns fetch and push URL strings after rejecting ambiguous destinations. Delivery checks that both identify the same repository.
- `status` and `diff` return provider-specific display data.
- `version` returns the same result as the CLI route; see [versioning](versioning.md).
- `stack` takes an optional `depth`, the number of generations to read counting the working copy (default 20, 1 to 1000), with both the native provider and the CLI. A merge counts as one generation, so a read can return more rows than `depth`.
- `bookmarks`, `workspaces`, `operations` and `stack` return [structured arrays with the native provider](../native/README.md#jj-inspection) and display text with the CLI adapter. Callers that switch providers should check `Array.isArray(result)` before using record fields. Native inspection rejects a stale checkout or divergent operation heads.
