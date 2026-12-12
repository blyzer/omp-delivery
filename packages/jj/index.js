import { run, nativeRepo, remotes, checkedOrigin } from "omp-delivery-core";
import { check } from "omp-delivery-contracts";
import { select } from "./provider.js";
export { fromMcp } from "./provider.js";
import { isAbsolute } from "node:path";
const jj = (ctx, ...args) =>
  run("jj", ["--no-pager", "--color", "never", ...args], ctx);
async function workspaceRoot(options, read, ctx) {
  if (options.sdk?.root || options.mcp?.root) return read("root", ctx);
  const native = await nativeRepo(ctx.cwd, "jj");
  return native?.root() ?? read("root", ctx, () => jj(ctx, "root"));
}
export function create(options = {}) {
  const read = select(options);
  return {
    async snapshot(_, ctx) {
      const value = await read("snapshot", ctx, async () => {
        const root = await workspaceRoot(options, read, ctx);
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
          ["true", "false"].includes(conflict) &&
            ["true", "false"].includes(empty),
          "Invalid JJ flags",
        );
        return {
          root,
          revision,
          changeId,
          conflict: conflict === "true",
          empty: empty === "true",
        };
      });
      const { root, revision, changeId, conflict, empty } = value;
      check(
        typeof root === "string" &&
          isAbsolute(root) &&
          typeof revision === "string" &&
          /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision) &&
          typeof changeId === "string" &&
          /^[k-z]{32}$/.test(changeId) &&
          typeof conflict === "boolean" &&
          typeof empty === "boolean",
        "Invalid JJ snapshot",
      );
      return { vcs: "jj", root, revision, changeId, clean: !conflict, empty };
    },
    async status(_, ctx) {
      if (options.sdk?.status || options.mcp?.status)
        return read("status", ctx);
      const repo = await nativeRepo(ctx.cwd, "jj");
      return repo?.statusSummary
        ? repo.statusSummary(ctx.signal)
        : read("status", ctx, () => jj(ctx, "status"));
    },
    async diff(_, ctx) {
      if (options.sdk?.diff || options.mcp?.diff) return read("diff", ctx);
      const workspace = await nativeRepo(ctx.cwd, "jj");
      return workspace?.diffText
        ? workspace.diffText([], true, ctx.signal)
        : read("diff", ctx, () => jj(ctx, "diff", "--git"));
    },
    async bookmarks(_, ctx) {
      return read("bookmarks", ctx, () => jj(ctx, "bookmark", "list"));
    },
    async workspaces(_, ctx) {
      return read("workspaces", ctx, () => jj(ctx, "workspace", "list"));
    },
    async operations(_, ctx) {
      return read("operations", ctx, () =>
        jj(ctx, "op", "log", "--limit", "15", "--no-graph"),
      );
    },
    async stack(_, ctx) {
      return read("stack", ctx, () =>
        jj(
          ctx,
          "log",
          "-r",
          "ancestors(@, 20)",
          "--no-graph",
          "-T",
          "builtin_log_oneline",
        ),
      );
    },
    async origin(_, ctx) {
      if (options.sdk?.origin || options.mcp?.origin) {
        return checkedOrigin(await read("origin", ctx));
      }
      return read("origin", ctx, async () => {
        const dir = await jj(ctx, "git", "root");
        return remotes(ctx, dir);
      });
    },
  };
}

// Acquired by trusted host code. The cleanup closure belongs to the creator
// even when a newer provider is selected while the workspace is active.
export async function workspace(ctx, parent, options = {}) {
  const read = select(options);
  const writer = [options.sdk, options.mcp].find((p) => p?.add || p?.forget);
  if (writer)
    check(
      typeof writer.add === "function" && typeof writer.forget === "function",
      "Incomplete JJ workspace provider",
    );
  const add = writer?.add.bind(writer);
  const forget = writer?.forget.bind(writer);
  check(
    writer ||
      (options.jjCli !== false && (options.cliFallback ?? true) === true),
    "Missing JJ workspace provider",
  );
  ctx.signal?.throwIfAborted();
  const { mkdtemp, realpath } = await import("node:fs/promises");
  const { join, isAbsolute, relative, sep } = await import("node:path");
  const { randomUUID } = await import("node:crypto");
  const root = await realpath(await workspaceRoot(options, read, ctx));
  const base = await realpath(parent);
  const rel = relative(root, base);
  check(
    isAbsolute(rel) || rel === ".." || rel.startsWith(".." + sep),
    "Workspace parent must be outside the checkout",
  );
  const dir = await mkdtemp(join(base, "delivery-jj-"));
  const name = "delivery-" + randomUUID();
  const cwd = join(dir, "workspace");
  if (add)
    check(
      (await add({
        cwd: ctx.cwd,
        signal: ctx.signal,
        name,
        path: cwd,
        revision: "@",
        colocate: false,
      })) === true,
      "JJ workspace creation failed",
    );
  else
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
      releasing ??= forget
        ? Promise.resolve().then(async () =>
            check(
              (await forget({ cwd: root, name })) === true,
              "JJ workspace release failed",
            ),
          )
        : jj(
            { ...ctx, cwd: root, signal: undefined },
            "workspace",
            "forget",
            name,
          );
      return releasing;
    },
  };
}
