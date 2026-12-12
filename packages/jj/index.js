import { run, nativeRepo, remotes } from "omp-delivery-core";
import { check } from "omp-delivery-contracts";
const jj = (ctx, ...args) =>
  run("jj", ["--no-pager", "--color", "never", ...args], ctx);
export function create() {
  return {
    async snapshot(_, ctx) {
      const workspace = await nativeRepo(ctx.cwd, "jj");
      const root = workspace?.root() ?? (await jj(ctx, "root"));
      const row = await jj(
        ctx,
        "log",
        "--no-graph",
        "-r",
        "@",
        "-T",
        'commit_id ++ "|" ++ change_id ++ "|" ++ conflict ++ "|" ++ empty',
      );
      const [revision, changeId, conflict, empty] = row.split("|");
      check(
        /^[a-f0-9]{40,64}$/.test(revision) &&
          changeId &&
          ["false", "true"].includes(conflict),
        "Invalid JJ snapshot",
      );
      return {
        vcs: "jj",
        root,
        revision,
        changeId,
        clean: conflict === "false",
        empty: empty === "true",
      };
    },
    async status(_, ctx) {
      const repo = await nativeRepo(ctx.cwd, "jj");
      return repo?.statusSummary
        ? repo.statusSummary(ctx.signal)
        : jj(ctx, "status");
    },
    async diff(_, ctx) {
      const workspace = await nativeRepo(ctx.cwd, "jj");
      return workspace?.diffText
        ? workspace.diffText([], true, ctx.signal)
        : jj(ctx, "diff", "--git");
    },
    async bookmarks(_, ctx) {
      return jj(ctx, "bookmark", "list");
    },
    async workspaces(_, ctx) {
      return jj(ctx, "workspace", "list");
    },
    async operations(_, ctx) {
      return jj(ctx, "op", "log", "--limit", "15", "--no-graph");
    },
    async stack(_, ctx) {
      return jj(
        ctx,
        "log",
        "-r",
        "ancestors(@, 20)",
        "--no-graph",
        "-T",
        "builtin_log_oneline",
      );
    },
    async origin(_, ctx) {
      const dir = await jj(ctx, "git", "root");
      return remotes(ctx, dir);
    },
  };
}

// Acquired by trusted host code. The cleanup closure belongs to the creator
// even when a newer provider is selected while the workspace is active.
export async function workspace(ctx, parent) {
  const { mkdtemp, realpath } = await import("node:fs/promises");
  const { join, isAbsolute, relative, sep } = await import("node:path");
  const { randomUUID } = await import("node:crypto");
  const native = await nativeRepo(ctx.cwd, "jj");
  const root = await realpath(native?.root() ?? (await jj(ctx, "root")));
  const base = await realpath(parent);
  const rel = relative(root, base);
  check(
    isAbsolute(rel) || rel === ".." || rel.startsWith(".." + sep),
    "Workspace parent must be outside the checkout",
  );
  const dir = await mkdtemp(join(base, "delivery-jj-"));
  const name = "delivery-" + randomUUID();
  const cwd = join(dir, "workspace");
  await jj(
    ctx,
    "workspace",
    "add",
    "--no-colocate",
    "--name",
    name,
    "-r",
    "@",
    cwd,
  );
  let releasing;
  return {
    cwd,
    name,
    release() {
      releasing ??= jj(
        { ...ctx, cwd: root, signal: undefined },
        "workspace",
        "forget",
        name,
      );
      return releasing;
    },
  };
}
