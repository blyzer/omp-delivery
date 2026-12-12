import { check } from "omp-delivery-contracts";

// Bind only explicitly mapped tools on an already authenticated client.
export function fromMcp(client, tools) {
  const provider = {};
  for (const op of [
    "snapshot",
    "root",
    "add",
    "forget",
    "bookmarks",
    "workspaces",
    "operations",
    "stack",
    "status",
    "diff",
    "origin",
  ]) {
    const name = tools[op];
    if (name === undefined) continue;
    check(typeof name === "string" && name.trim(), "Invalid JJ tool name");
    provider[op] = async ({ signal, ...args }) => {
      const result = await client.callTool(
        { name, arguments: args },
        undefined,
        { signal },
      );
      check(
        !result.isError &&
          result.structuredContent &&
          Object.hasOwn(result.structuredContent, "value"),
        "Invalid JJ MCP result",
      );
      return result.structuredContent.value;
    };
  }
  return provider;
}

export function select(options) {
  const { sdk, mcp, jjCli = true } = options;
  return (op, ctx, fallback, extra = {}) => {
    ctx.signal?.throwIfAborted();
    for (const provider of [sdk, mcp]) {
      if (provider?.[op])
        return provider[op]({ cwd: ctx.cwd, signal: ctx.signal, ...extra });
    }
    check(jjCli, "Missing JJ capability: " + op);
    return fallback();
  };
}
