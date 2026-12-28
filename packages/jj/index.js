import {
  vcsResolver,
  run,
  nativeRepo,
  remotes,
  readJjVersion,
} from "omp-delivery-core";
import { check, stackDepth } from "omp-delivery-contracts";
export { fromMcp } from "./provider.js";
import { isAbsolute } from "node:path";
const jj = (ctx, ...args) =>
  run(
    "jj",
    // Templates are parsed line by line, so jj must not wrap them.
    [
      "--no-pager",
      "--color",
      "never",
      "--config",
      "ui.log-word-wrap=false",
      ...args,
    ],
    ctx,
  );
function resolver(options, ctx) {
  const { sdk, mcp, cliFallback, jjCli } = options;
  const reader = vcsResolver(
    {
      sdk,
      mcp,
      pins: options.routes?.jj,
      cliFallback: jjCli === false ? false : cliFallback,
    },
    "JJ",
    ctx,
    {
      root: {
        omp: (repo) => repo?.root && (() => repo.root()),
        cli: () => jj(ctx, "root"),
      },
      snapshot: {
        cli: async () => {
          const root = await reader.read("root");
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
        },
      },
      status: {
        omp: (repo) =>
          repo?.statusSummary && (() => repo.statusSummary(ctx.signal)),
        cli: () => jj(ctx, "status"),
      },
      diff: {
        omp: (repo) =>
          repo?.diffText && (() => repo.diffText([], true, ctx.signal)),
        cli: () => jj(ctx, "diff", "--git"),
      },
      bookmarks: { cli: () => jj(ctx, "bookmark", "list") },
      workspaces: { cli: () => jj(ctx, "workspace", "list") },
      operations: {
        cli: () => jj(ctx, "op", "log", "--limit", "15", "--no-graph"),
      },
      stack: {
        cli: ({ depth = 20 } = {}) =>
          jj(
            ctx,
            "log",
            "--no-graph",
            "-r",
            "ancestors(@, " + stackDepth(depth) + ")",
            "-T",
            "builtin_log_oneline",
          ),
      },
      origin: { cli: async () => remotes(ctx, await jj(ctx, "git", "root")) },
      version: { cli: () => readJjVersion(jj, ctx, options.versioning) },
    },
    () => nativeRepo(ctx.cwd, "jj"),
  );
  return reader;
}
export async function routes(methods, options, ctx) {
  const { route } = resolver(options, ctx);
  const result = {};
  for (const op of methods) result[op] = await route(op);
  if (result.snapshot === "cli") result.root = await route("root");
  return result;
}
export const supportsRoutes = true;
export function create(options = {}) {
  const action = (op) => (_, ctx) => resolver(options, ctx).read(op);
  return {
    async snapshot(_, ctx) {
      const value = await resolver(options, ctx).read("snapshot");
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

    status: action("status"),
    diff: action("diff"),
    bookmarks: action("bookmarks"),
    workspaces: action("workspaces"),
    operations: action("operations"),
    stack: async (args = {}, ctx) =>
      resolver(options, ctx).read(
        "stack",
        args.depth === undefined ? {} : { depth: stackDepth(args.depth) },
      ),
    origin: action("origin"),
    version: action("version"),
  };
}
// Acquired by trusted host code. The cleanup closure belongs to the creator
// even when a newer provider is selected while the workspace is active.
export async function workspace(ctx, parent, options = {}) {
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
  const { mkdtemp, realpath, rmdir } = await import("node:fs/promises");
  const { join, isAbsolute, relative, sep } = await import("node:path");
  const { randomUUID } = await import("node:crypto");
  const root = await realpath(await resolver(options, ctx).read("root"));
  const base = await realpath(parent);
  const rel = relative(root, base);
  check(
    isAbsolute(rel) || rel === ".." || rel.startsWith(".." + sep),
    "Workspace parent must be outside the checkout",
  );
  const dir = await mkdtemp(join(base, "delivery-jj-"));
  const name = "delivery-" + randomUUID();
  const cwd = join(dir, "workspace");
  try {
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
  } catch (e) {
    // Remove the new directory, but only while nothing was put in it.
    await rmdir(dir).catch(() => {});
    throw e;
  }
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
