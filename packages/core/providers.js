import { check, remote } from "omp-delivery-contracts";

export function bindMcp(client, tools, operations, label) {
  const provider = {};
  for (const op of operations) {
    const name = tools[op];
    if (name === undefined) continue;
    check(
      typeof name === "string" && name.trim(),
      "Invalid " + label + " tool name",
    );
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
        "Invalid " + label + " MCP result",
      );
      return result.structuredContent.value;
    };
  }
  return provider;
}

export function selectProvider(options, label, standalone) {
  const { sdk, mcp, cliFallback = true } = options;
  return (op, ctx, fallback, extra = {}) => {
    ctx.signal?.throwIfAborted();
    for (const provider of [sdk, mcp, standalone]) {
      if (provider?.[op])
        return provider[op]({ cwd: ctx.cwd, signal: ctx.signal, ...extra });
    }
    check(
      cliFallback === true && typeof fallback === "function",
      "Missing " + label + " capability: " + op,
    );
    return fallback();
  };
}

export function checkedOrigin({ fetch, push }) {
  check(
    typeof fetch === "string" &&
      typeof push === "string" &&
      remote(fetch) === remote(push),
    "Different fetch and push destinations",
  );
  return remote(fetch);
}
