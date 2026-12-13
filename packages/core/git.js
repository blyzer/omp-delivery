import { run } from "./io.js";
import { nativeRepo, remotes } from "./vcs.js";
import { check } from "omp-delivery-contracts";
const git = (ctx, ...args) =>
  run("git", ["--no-replace-objects", "--no-optional-locks", ...args], ctx);
export { remotes };
import { bindMcp, selectProvider, checkedOrigin } from "./providers.js";
import { isAbsolute } from "node:path";
export function fromMcp(client, tools) {
  return bindMcp(
    client,
    tools,
    ["root", "head", "tree", "strictStatus", "status", "diff", "origin"],
    "Git",
  );
}
export function create(options = {}) {
  // Only explicit overrides preempt OMP. Standalone reads fill missing methods.
  const read = selectProvider(options, "Git", options.standalone);
  const supplied = (op) => options.sdk?.[op] || options.mcp?.[op];
  return {
    async snapshot(_, ctx) {
      const repo = ["root", "head", "tree"].every(supplied)
        ? null
        : await nativeRepo(ctx.cwd, "git");
      const handle = repo?.asGit();
      const root =
        (supplied("root") ? null : repo?.root()) ??
        (await read("root", ctx, () =>
          git(ctx, "rev-parse", "--show-toplevel"),
        ));
      check(typeof root === "string" && isAbsolute(root), "Invalid Git root");
      const revision =
        !supplied("head") && handle?.headSha
          ? await handle.headSha(ctx.signal)
          : await read("head", ctx, () =>
              git(ctx, "rev-parse", "--verify", "HEAD"),
            );
      check(
        typeof revision === "string" &&
          /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision),
        "Expected a committed Git HEAD",
      );
      const tree =
        !supplied("tree") && handle?.resolveRef
          ? await handle.resolveRef(revision + "^{tree}", ctx.signal)
          : await read(
              "tree",
              ctx,
              () => git(ctx, "rev-parse", revision + "^{tree}"),
              { revision },
            );
      check(
        typeof tree === "string" &&
          tree.length === revision.length &&
          /^[a-f0-9]+$/.test(tree),
        "Unable to resolve Git tree",
      );
      // Keep the independent branch OID check and explicit submodule/untracked settings.
      const status = await read(
        "strictStatus",
        ctx,
        async () => {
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
        { untracked: true, submodules: true },
      );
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
    async status(_, ctx) {
      if (supplied("status")) return read("status", ctx);
      const repo = await nativeRepo(ctx.cwd, "git");
      if (repo?.statusSummary) {
        return repo.statusSummary(ctx.signal);
      }
      return read("status", ctx, () => git(ctx, "status", "--porcelain"));
    },
    async diff(_, ctx) {
      if (supplied("diff")) return read("diff", ctx);
      const repo = await nativeRepo(ctx.cwd, "git");
      if (repo?.uncommittedDiff) {
        return repo.uncommittedDiff([], ctx.signal);
      }
      return read("diff", ctx, () =>
        git(ctx, "diff", "--no-ext-diff", "HEAD", "--"),
      );
    },
    async origin(_, ctx) {
      if (options.sdk?.origin || options.mcp?.origin)
        return checkedOrigin(await read("origin", ctx));
      return read("origin", ctx, () => remotes(ctx));
    },
  };
}
