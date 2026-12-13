import { nativeRepo } from "./vcs.js";

// Probe method presence only. An OMP handle is needed only for operations
// that can actually use it and have no explicit override.
export async function vcsRoutes(id, methods, options, ctx) {
  const git = id === "git";
  const cli = options.cliFallback !== false && (git || options.jjCli !== false);
  const operations = methods.flatMap((op) =>
    git && op === "snapshot" ? ["root", "head", "tree", "strictStatus"] : [op],
  );
  const routes = {};
  let repo, handle;
  const inspect = {
    root: () => repo?.root,
    head: () => (handle ??= repo?.asGit())?.headSha,
    tree: () => (handle ??= repo?.asGit())?.resolveRef,
    status: () => repo?.statusSummary,
    diff: () => (git ? repo?.uncommittedDiff : repo?.diffText),
  };
  for (const op of operations) {
    ctx.signal?.throwIfAborted();
    const explicit = ["sdk", "mcp"].find((kind) => options[kind]?.[op]);
    if (explicit) {
      routes[op] =
        typeof options[explicit][op] === "function" ? explicit : "missing";
      continue;
    }
    if (Object.hasOwn(inspect, op)) {
      if (repo === undefined) repo = await nativeRepo(ctx.cwd, id);
      if (typeof inspect[op]() === "function") {
        routes[op] = "omp";
        continue;
      }
    }
    routes[op] =
      git && options.standalone?.[op]
        ? typeof options.standalone[op] === "function"
          ? "standalone"
          : "missing"
        : cli
          ? "cli"
          : "missing";
    if (!git && op === "snapshot" && routes[op] === "cli")
      operations.push("root");
  }
  return routes;
}
