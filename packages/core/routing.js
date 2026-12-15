import { check } from "omp-delivery-contracts";

// Validate before registering tools, including dormant rules in shared configs.
export function validateRoutes(routes, overrides, special) {
  if (routes === undefined) return;
  const record = (value) =>
    value !== null &&
    typeof value === "object" &&
    Object.getPrototypeOf(value) === Object.prototype;
  check(record(routes), "Expected provider routes object");
  for (const [id, rules] of Object.entries(routes)) {
    if (id === "verify") {
      check(
        ["runner", "cli", "disabled"].includes(rules),
        "Invalid verify route",
      );
      continue;
    }
    check(
      Object.hasOwn(special, id) && record(rules),
      "Invalid route group " + id,
    );
    check(!overrides[id], "Conflicting adapter and routes for " + id);
    const git = id === "git";
    const vcs = git || id === "jj";
    const ops = vcs
      ? [
          "root",
          "status",
          "diff",
          "origin",
          ...(git ? ["head", "tree", "strictStatus"] : ["snapshot"]),
        ]
      : ["pull", "pulls"];
    for (const [op, route] of Object.entries(rules)) {
      check(
        ops.includes(op) || special[id].includes(op),
        "Unknown operation " + id + "." + op,
      );
      const allowed = ["disabled"];
      if (!vcs) allowed.push("https");
      if (vcs || id === "github") allowed.push("sdk", "mcp", "cli");
      if (vcs && ["status", "diff", "root", "head", "tree"].includes(op))
        allowed.push("omp");
      if (git && ["root", "head", "tree"].includes(op))
        allowed.push("standalone");
      check(allowed.includes(route), "Invalid route for " + id + "." + op);
    }
  }
}

export function verificationRoute(config, runner) {
  const pin = config.routes?.verify;
  if (pin === "disabled") return pin;
  if (pin !== "cli" && runner) return "runner";
  return pin === "runner" || config.cliFallback === false ? "missing" : "cli";
}
