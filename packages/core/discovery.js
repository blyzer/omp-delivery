import { checkedOrigin } from "./providers.js";
import { check } from "omp-delivery-contracts";

// Each adapter supplies the actual implementations. Resolving a route never
// invokes a provider or a command. Cache OMP handles only for this request.
export function vcsResolver(options, label, ctx, operations, open) {
  let host;
  async function resolve(op) {
    ctx.signal?.throwIfAborted();
    if (!Object.hasOwn(operations, op)) return { route: "missing" };
    const pin = options.pins?.[op];
    if (pin === "disabled") return { route: "disabled" };
    const { omp, cli } = operations[op];
    const supplied = (kind) => {
      if (pin && pin !== kind) return;
      const provider = options[kind];
      if (!provider?.[op]) return;
      if (typeof provider[op] !== "function") return { route: "missing" };
      const call = (extra) =>
        provider[op]({ cwd: ctx.cwd, signal: ctx.signal, ...extra });
      return {
        route: kind,
        call:
          op === "origin" && kind !== "standalone"
            ? async (extra) => checkedOrigin(await call(extra))
            : call,
      };
    };
    const explicit = supplied("sdk") ?? supplied("mcp");
    if (explicit) return explicit;
    if (omp && (!pin || pin === "omp")) {
      const call = omp(await (host ??= open()));
      if (call) return { route: "omp", call };
    }
    const standalone = supplied("standalone");
    if (standalone) return standalone;
    if (
      (!pin || pin === "cli") &&
      cli &&
      (options.cliFallback === undefined || options.cliFallback === true)
    )
      return { route: "cli", call: cli };
    return { route: "missing" };
  }
  return {
    async route(op) {
      return (await resolve(op)).route;
    },
    async read(op, extra) {
      const { call, route } = await resolve(op);
      ctx.signal?.throwIfAborted();
      check(
        route !== "disabled",
        "Disabled operation " + label.toLowerCase() + "." + op,
      );
      check(call, "Missing " + label + " capability: " + op);
      return call(extra);
    },
  };
}
