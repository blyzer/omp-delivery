import { run, nativeRepo } from "omp-delivery-core";
import { check, remote } from "omp-delivery-contracts";
const git = (ctx, ...args) =>
  run("git", ["--no-replace-objects", "--no-optional-locks", ...args], ctx);
export async function remotes(ctx, dir) {
  const prefix = dir ? ["--git-dir", dir] : [];
  // Avoid leaving a second Git process running if origin is absent.
  const lookup = (...flags) =>
    git(ctx, ...prefix, "remote", "get-url", ...flags, "--all", "origin");
  const fetch = remote(await lookup());
  const push = remote(await lookup("--push"));
  check(fetch === push, "Different fetch and push destinations");
  return fetch;
}
export function create() {
  return {
    async snapshot(_, ctx) {
      const repo = await nativeRepo(ctx.cwd);
      if (repo) check(repo.kind() === "git", "Not a Git checkout");
      const root =
        repo?.root() ?? (await git(ctx, "rev-parse", "--show-toplevel"));
      const revision = await git(ctx, "rev-parse", "--verify", "HEAD");
      const tree = await git(ctx, "rev-parse", revision + "^{tree}");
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
      const repo = await nativeRepo(ctx.cwd);
      if (repo) {
        check(repo.kind() === "git", "Expected Git");
        return repo.statusSummary(ctx.signal);
      }
      return git(ctx, "status", "--porcelain");
    },
    async diff(_, ctx) {
      const repo = await nativeRepo(ctx.cwd);
      if (repo) {
        check(repo.kind() === "git", "Expected Git");
        return repo.uncommittedDiff([], ctx.signal);
      }
      return git(ctx, "diff", "--no-ext-diff", "HEAD", "--");
    },
    async origin(_, ctx) {
      return remotes(ctx);
    },
  };
}
