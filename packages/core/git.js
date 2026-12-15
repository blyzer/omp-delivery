import { run } from "./io.js";
import { nativeRepo, remotes } from "./vcs.js";
import { check } from "omp-delivery-contracts";
const git = (ctx, ...args) =>
  run("git", ["--no-replace-objects", "--no-optional-locks", ...args], ctx);
export { remotes };
import { vcsResolver } from "./discovery.js";
import { bindMcp } from "./providers.js";
import { isAbsolute } from "node:path";
import { readVersion } from "./version.js";
export function fromMcp(client, tools) {
  return bindMcp(
    client,
    tools,
    [
      "root",
      "head",
      "tree",
      "strictStatus",
      "status",
      "diff",
      "origin",
      "version",
    ],
    "Git",
  );
}
function resolver(options, ctx) {
  return vcsResolver(
    {
      sdk: options.sdk,
      mcp: options.mcp,
      standalone: options.standalone,
      cliFallback: options.cliFallback,
      pins: options.routes?.git,
    },
    "Git",
    ctx,
    {
      root: {
        omp: ({ repo }) => repo?.root && (() => repo.root()),
        cli: () => git(ctx, "rev-parse", "--show-toplevel"),
      },
      head: {
        omp: ({ handle }) =>
          handle?.headSha && (() => handle.headSha(ctx.signal)),
        cli: () => git(ctx, "rev-parse", "--verify", "HEAD"),
      },
      tree: {
        // OMP 19.6 bindings follow refs/replace, which the CLI disables with
        // --no-replace-objects. Use the CLI when the commit is replaced.
        omp: ({ handle }) =>
          handle?.resolveRef &&
          handle.refExists &&
          (async ({ revision }) =>
            (await handle.refExists("refs/replace/" + revision, ctx.signal))
              ? git(ctx, "rev-parse", revision + "^{tree}")
              : handle.resolveRef(revision + "^{tree}", ctx.signal)),
        cli: ({ revision }) => git(ctx, "rev-parse", revision + "^{tree}"),
      },
      // Independently confirm HEAD and include untracked files and submodules.
      strictStatus: {
        cli: async () => {
          const porcelain = await git(
            ctx,
            "-c",
            "core.fsmonitor=false",
            "status",
            "--porcelain=v2",
            "--branch",
            "--untracked-files=normal",
            "--ignore-submodules=none",
          );
          const lines = porcelain.split("\n");
          check(lines[0].startsWith("# branch.oid "), "Missing Git head");
          return {
            revision: lines[0].slice("# branch.oid ".length),
            clean: lines.every((x) => x.startsWith("# branch.")),
          };
        },
      },
      status: {
        omp: ({ repo }) =>
          repo?.statusSummary && (() => repo.statusSummary(ctx.signal)),
        cli: () => git(ctx, "status", "--porcelain"),
      },
      diff: {
        omp: ({ repo }) =>
          repo?.uncommittedDiff && (() => repo.uncommittedDiff([], ctx.signal)),
        cli: () => git(ctx, "diff", "--no-ext-diff", "HEAD", "--"),
      },
      origin: { cli: () => remotes(ctx) },
      version: { cli: () => readVersion(git, ctx, options.versioning) },
    },
    async () => {
      const repo = await nativeRepo(ctx.cwd, "git");
      let handle;
      return {
        repo,
        get handle() {
          return (handle ??= repo?.asGit());
        },
      };
    },
  );
}
export async function routes(methods, options, ctx) {
  const { route } = resolver(options, ctx);
  const result = {};
  for (const op of methods.flatMap((name) =>
    name === "snapshot" ? ["root", "head", "tree", "strictStatus"] : [name],
  ))
    result[op] = await route(op);
  return result;
}
export const supportsRoutes = true;
export function create(options = {}) {
  return {
    async snapshot(_, ctx) {
      const { read } = resolver(options, ctx);
      const root = await read("root");
      check(typeof root === "string" && isAbsolute(root), "Invalid Git root");
      const revision = await read("head");
      check(
        typeof revision === "string" &&
          /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision),
        "Expected a committed Git HEAD",
      );
      const tree = await read("tree", { revision });
      check(
        typeof tree === "string" &&
          tree.length === revision.length &&
          /^[a-f0-9]+$/.test(tree),
        "Unable to resolve Git tree",
      );
      const status = await read("strictStatus", {
        untracked: true,
        submodules: true,
      });
      check(
        status?.revision === revision && typeof status.clean === "boolean",
        "Git head changed",
      );
      return {
        vcs: "git",
        root,
        revision,
        tree,
        clean: status.clean,
      };
    },
    status: (_, ctx) => resolver(options, ctx).read("status"),
    diff: (_, ctx) => resolver(options, ctx).read("diff"),
    origin: (_, ctx) => resolver(options, ctx).read("origin"),
    version: (_, ctx) => resolver(options, ctx).read("version"),
  };
}
