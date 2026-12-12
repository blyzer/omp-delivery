import { run } from "./io.js";
import { nativeRepo, remotes } from "./vcs.js";
import { check } from "omp-delivery-contracts";
const git = (ctx, ...args) =>
  run("git", ["--no-replace-objects", "--no-optional-locks", ...args], ctx);
export { remotes };
export function create() {
  return {
    async snapshot(_, ctx) {
      const repo = await nativeRepo(ctx.cwd, "git");
      const handle = repo?.asGit();
      const root =
        repo?.root() ?? (await git(ctx, "rev-parse", "--show-toplevel"));
      const revision = handle?.headSha
        ? await handle.headSha(ctx.signal)
        : await git(ctx, "rev-parse", "--verify", "HEAD");
      check(
        revision && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision),
        "Expected a committed Git HEAD",
      );
      const tree = handle?.resolveRef
        ? await handle.resolveRef(revision + "^{tree}", ctx.signal)
        : await git(ctx, "rev-parse", revision + "^{tree}");
      check(
        tree && tree.length === revision.length && /^[a-f0-9]+$/.test(tree),
        "Unable to resolve Git tree",
      );
      // Keep the independent branch OID check and explicit submodule/untracked settings.
      const status = await git(
        ctx,
        "-c",
        "core.fsmonitor=false",
        "status",
        "--porcelain=v2",
        "--branch",
        "--untracked-files=normal",
        "--ignore-submodules=none",
      );
      const lines = status.split("\n");
      check(lines[0] === "# branch.oid " + revision, "Git head changed");
      return {
        vcs: "git",
        root,
        revision,
        tree,
        clean: lines.every((x) => x.startsWith("# branch.")),
      };
    },
    async status(_, ctx) {
      const repo = await nativeRepo(ctx.cwd, "git");
      if (repo?.statusSummary) {
        return repo.statusSummary(ctx.signal);
      }
      return git(ctx, "status", "--porcelain");
    },
    async diff(_, ctx) {
      const repo = await nativeRepo(ctx.cwd, "git");
      if (repo?.uncommittedDiff) {
        return repo.uncommittedDiff([], ctx.signal);
      }
      return git(ctx, "diff", "--no-ext-diff", "HEAD", "--");
    },
    async origin(_, ctx) {
      return remotes(ctx);
    },
  };
}
