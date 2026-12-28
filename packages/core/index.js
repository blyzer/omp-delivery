import { homedir } from "node:os";
import { resolve, join } from "node:path";
import { realpathSync, readFileSync } from "node:fs";
import {
  check,
  endpoint,
  empty,
  branch,
  prSchema,
  positive,
  cursor,
  cursorPattern,
  maxStackDepth,
  stackDepth,
} from "omp-delivery-contracts";
export { vcsResolver } from "./discovery.js";
import { validateRoutes, verificationRoute } from "./routing.js";
import { stackPlan } from "./stack.js";
import { Runtime } from "./runtime.js";
import { calls, holds } from "./shell.js";
export { Runtime };
export { bindMcp, selectProvider, checkedOrigin } from "./providers.js";
export { nativeRepo, remotes } from "./vcs.js";
export { run, api } from "./io.js";
export { readJjVersion } from "./version.js";

const hosts = {
  github: "github.com",
  gitlab: "gitlab.com",
  bitbucket: "bitbucket.org",
  forgejo: "codeberg.org",
  azure: "dev.azure.com",
};
const vcsActions = ["snapshot", "status", "diff", "origin"];
const special = {
  git: ["version"],
  jj: ["bookmarks", "workspaces", "operations", "stack", "version"],
  github: ["reviews", "rules", "releases"],
  gitlab: ["discussions", "approvals", "pipelines"],
  bitbucket: ["activity", "pipelines", "restrictions"],
  azure: ["reviewers", "threads"],
  forgejo: ["reviews", "releases"],
};
const prActions = new Set([
  "pull",
  "readiness",
  "approvals",
  "reviewers",
  "reviews",
  "discussions",
  "activity",
  "threads",
]);
const pagedPR = {
  ...prSchema,
  properties: { ...prSchema.properties, page: { type: "integer", minimum: 1 } },
};
// Assumed, not documented in Bitbucket's API spec: activity pages with an
// opaque `ctx` token in its `next` link.
// Callers pass that token back; Delivery never requests the link itself.
const cursorPR = {
  ...pagedPR,
  properties: {
    ...pagedPR.properties,
    cursor: {
      type: "string",
      minLength: 1,
      maxLength: 512,
      pattern: cursorPattern,
    },
  },
};
const stackPlanSchema = {
  type: "object",
  properties: { pr: { type: "integer", minimum: 1 } },
  additionalProperties: false,
};
const stackSchema = {
  type: "object",
  properties: {
    depth: { type: "integer", minimum: 1, maximum: maxStackDepth },
  },
  additionalProperties: false,
};
const evidenceActions = ["claim", "verify", "freshness", "readiness"];
export function settings() {
  const file =
    process.env.OMP_DELIVERY_CONFIG ?? join(homedir(), ".omp", "delivery.json");
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    if (e.code === "ENOENT" && !process.env.OMP_DELIVERY_CONFIG)
      return { actions: [] };
    throw e;
  }
}
function validateOverrides(overrides) {
  const object = (value) =>
    value !== null && typeof value === "object" && !Array.isArray(value);
  check(object(overrides), "Expected overrides object");
  for (const [key, value] of Object.entries(overrides)) {
    if (key === "providers") {
      check(object(value), "Expected providers object");
      for (const [id, config] of Object.entries(value)) {
        check(
          ["git", "jj", "github"].includes(id) && object(config),
          "Invalid provider " + id,
        );
        check(
          !Object.hasOwn(overrides, id),
          "Conflicting adapter and providers for " + id,
        );
        for (const [kind, provider] of Object.entries(config)) {
          check(
            (["sdk", "mcp"].includes(kind) ||
              (id === "git" && kind === "standalone")) &&
              (provider === undefined || object(provider)),
            "Invalid provider type " + kind,
          );
        }
      }
    } else {
      check(
        (key === "checkRunner" || Object.hasOwn(special, key)) &&
          typeof value === "function",
        "Invalid override " + key,
      );
    }
  }
}
export function delivery(options, overrides = {}) {
  validateOverrides(overrides);
  const c = {
    vcs: "git",
    actions: [],
    stateDir: join(homedir(), ".omp", "delivery-evidence"),
    ...structuredClone(options),
  };
  check(
    c.cliFallback === undefined || typeof c.cliFallback === "boolean",
    "Expected boolean cliFallback",
  );
  check(
    c.readinessChecks === undefined ||
      (Array.isArray(c.readinessChecks) &&
        c.readinessChecks.every((x) =>
          ["draft", "approval", "stack"].includes(x),
        )),
    "readinessChecks may list draft, approval and stack",
  );
  check(
    c.trunk === undefined || (typeof c.trunk === "string" && c.trunk.trim()),
    "trunk must name a branch",
  );
  const v = c.versioning;
  check(
    v === undefined ||
      (v !== null &&
        typeof v === "object" &&
        Object.getPrototypeOf(v) === Object.prototype &&
        Object.keys(v).every((k) =>
          ["tagPrefix", "initialVersion"].includes(k),
        ) &&
        (v.tagPrefix === undefined || typeof v.tagPrefix === "string") &&
        (v.initialVersion === undefined ||
          (typeof v.initialVersion === "string" &&
            /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(
              v.initialVersion,
            )))),
    "versioning may set tagPrefix and an x.y.z initialVersion",
  );
  validateRoutes(c.routes, overrides, special);
  check(["git", "jj"].includes(c.vcs), "Choose git or jj");
  const runtime = new Runtime();
  check(Array.isArray(c.actions), "actions must be a list");
  const actions = new Set(c.actions);
  if (c.protectPR)
    check(
      ["github", "gitlab", "forgejo", "azure"].includes(c.forge),
      "PR interception currently requires GitHub, GitLab, Forgejo or Azure",
    );
  // eval runs code that can start processes the guard never sees.
  check(c.eval === undefined || c.eval === "block", 'eval may only be "block"');
  check(c.eval === undefined || c.protectPR, 'eval: "block" needs protectPR');
  const needsForge =
    [...actions].some(
      (a) =>
        !vcsActions.includes(a) &&
        !special[c.vcs].includes(a) &&
        !["target", ...evidenceActions].includes(a),
    ) || actions.has("readiness");
  const needsTarget = needsForge || actions.has("target") || c.protectPR;
  if (needsTarget) {
    check(Object.hasOwn(hosts, c.forge), "Select a forge");
    c.host ??= hosts[c.forge];
    endpoint(c.host, c.repo);
  }
  const allowed = [
    ...vcsActions,
    ...special[c.vcs],
    ...evidenceActions,
    "target",
    ...(needsForge ? ["pull", "stackPlan", ...special[c.forge]] : []),
  ];
  for (const a of actions)
    check(allowed.includes(a), "Unknown capability " + a);
  const needsEvidence = evidenceActions.some((a) => actions.has(a));
  if (needsEvidence || needsTarget)
    check(
      typeof c.root === "string" && resolve(c.root) === c.root,
      "Pin an absolute checkout root",
    );
  const vcsMethods = [...vcsActions, ...special[c.vcs]].filter(
    (a) =>
      actions.has(a) ||
      (a === "snapshot" && needsEvidence) ||
      (a === "origin" && needsTarget) ||
      (a === "stack" && actions.has("stackPlan")),
  );
  const forgeMethods = needsForge
    ? ["pull", "pulls", ...special[c.forge]].filter(
        (a) =>
          actions.has(a) ||
          (a === "pull" && actions.has("readiness")) ||
          (a === "pulls" && actions.has("stackPlan")),
      )
    : [];
  const bindings = [
    [c.vcs, vcsMethods],
    [c.forge, forgeMethods],
  ].filter(([, methods]) => methods.length);
  async function moduleFor(id) {
    const adapter = await (id === "git"
      ? import("./git.js")
      : import("omp-delivery-" + id));
    if (c.routes?.[id] && ["git", "jj", "github"].includes(id))
      check(
        adapter.supportsRoutes === true,
        "Update adapter for route selection: " + id,
      );
    return adapter;
  }
  function optionsFor(id) {
    const { sdk, mcp, standalone } = overrides.providers?.[id] ?? {};
    return { ...c, sdk, mcp, standalone };
  }
  const load = (id) => async () => {
    if (overrides[id]) return overrides[id](c);
    const adapter = await moduleFor(id);
    return adapter.create(optionsFor(id));
  };
  const setup = Promise.all(
    bindings.map(([id, methods]) => runtime.install(id, load(id), methods)),
  );

  async function capabilities(ctx) {
    scope(ctx);
    ctx.signal?.throwIfAborted();
    const result = {};
    for (const [id, methods] of bindings) {
      if (overrides[id]) {
        result[id] = Object.fromEntries(methods.map((op) => [op, "override"]));
        continue;
      }
      const adapter = await moduleFor(id);
      const options = optionsFor(id);
      if (adapter.routes) {
        result[id] = await adapter.routes(methods, options, ctx);
      } else {
        result[id] = Object.fromEntries(
          methods.map((op) => [
            op,
            c.routes?.[id]?.[op] === "disabled"
              ? "disabled"
              : (adapter.route?.(options, op).route ?? "unknown"),
          ]),
        );
      }
    }
    if (actions.has("verify"))
      result.verify = verificationRoute(c, overrides.checkRunner);
    ctx.signal?.throwIfAborted();
    return result;
  }
  const call = async (provider, action, args, ctx) => {
    check(
      c.routes?.[provider]?.[action] !== "disabled",
      "Disabled operation " + provider + "." + action,
    );
    await setup;
    return (await runtime.run([{ provider, action, args }], ctx))[0];
  };
  async function target(ctx) {
    const expected = endpoint(
      c.host,
      c.forge === "azure" ? c.repo.replace(/\/([^/]+)$/, "/_git/$1") : c.repo,
    );
    const actual = await call(c.vcs, "origin", {}, ctx);
    check(
      actual === expected,
      "Origin must match the pinned destination " + expected,
    );
    return { repository: expected };
  }
  function scope(ctx) {
    if (!c.root) return;
    const dir = realpathSync(ctx.cwd);
    const root = realpathSync(c.root);
    check(dir === root, "Run Delivery at the pinned checkout root");
  }
  const paged = (name) =>
    (c.forge === "github" && name === "reviews") ||
    (c.forge === "gitlab" && name === "discussions") ||
    (c.forge === "bitbucket" && name === "activity");
  const cursored = (name) => c.forge === "bitbucket" && name === "activity";
  const descriptors = [...actions].map((name) => ({
    name,
    namespace: "delivery",
    description: "Delivery " + name + " for the configured checkout",
    risk:
      forgeMethods.includes(name) ||
      name === "readiness" ||
      name === "stackPlan"
        ? "network"
        : name === "verify"
          ? "execute"
          : name === "claim" ||
              (c.vcs === "jj" &&
                ["snapshot", "status", "diff", "freshness", "version"].includes(
                  name,
                ))
            ? "write"
            : "read",
    inputSchema: cursored(name)
      ? cursorPR
      : paged(name)
        ? pagedPR
        : prActions.has(name)
          ? prSchema
          : name === "stackPlan"
            ? stackPlanSchema
            : c.vcs === "jj" && name === "stack"
              ? stackSchema
              : empty,
  }));
  // Merge order for the stack holding `pr`, or for the JJ working copy's
  // stack when no pr is given.
  async function plan(args, ctx) {
    if (args.pr !== undefined) positive(args.pr);
    check(
      args.pr !== undefined || c.vcs === "jj",
      "Pass pr to plan a Git stack",
    );
    await target(ctx);
    let changes;
    if (args.pr === undefined) {
      const rows = await call("jj", "stack", {}, ctx);
      check(
        Array.isArray(rows),
        "Planning the JJ working copy needs the native JJ stack provider",
      );
      check(
        rows.every((r) => Array.isArray(r?.bookmarks)),
        "JJ stack rows must list their bookmarks",
      );
      changes = rows;
    }
    const listed = await call(c.forge, "pulls", {}, ctx);
    const trunk = branch(c.trunk?.trim()) ?? listed.trunk;
    if (changes) {
      // Rows come top first. The native provider marks commits on the usual
      // trunk names; a configured trunk is found through its bookmarks too.
      const end = changes.findIndex(
        (r) => r.trunk || (trunk && r.bookmarks.includes(trunk)),
      );
      changes = (end < 0 ? changes : changes.slice(0, end))
        .reverse()
        .map((r) => ({
          changeId: r.changeId,
          revision: r.revision,
          summary: r.summary,
          bookmarks: r.bookmarks,
        }));
    }
    return stackPlan({
      pulls: listed.pulls,
      truncated: listed.truncated,
      trunk,
      pr: args.pr,
      changes,
    });
  }
  async function invoke(name, args = {}, ctx) {
    check(actions.has(name), "Disabled action " + name);
    scope(ctx);
    ctx.signal?.throwIfAborted();
    if (prActions.has(name)) positive(args.pr);
    if (paged(name) && args.page !== undefined) positive(args.page);
    if (args.cursor !== undefined) {
      check(cursored(name), "Cursor is only accepted by Bitbucket activity");
      check(args.page === undefined, "Pass either page or cursor, not both");
      cursor(args.cursor);
    }
    if (args.depth !== undefined) {
      check(
        c.vcs === "jj" && name === "stack",
        "Depth is only accepted by the JJ stack action",
      );
      stackDepth(args.depth);
    }
    if (name === "target") return target(ctx);
    if (name === "stackPlan") return plan(args, ctx);
    if (vcsMethods.includes(name)) return call(c.vcs, name, args, ctx);
    if (forgeMethods.includes(name))
      check(
        c.routes?.[c.forge]?.[name] !== "disabled",
        "Disabled operation " + c.forge + "." + name,
      );
    if (forgeMethods.includes(name) || name === "readiness") await target(ctx);
    if (forgeMethods.includes(name)) return call(c.forge, name, args, ctx);
    let pull;
    if (name === "readiness") {
      try {
        pull = await call(c.forge, "pull", args, ctx);
        check(pull?.revision, "Missing revision");
      } catch {
        ctx.signal?.throwIfAborted();
        return { ready: false, blockers: ["ci-unavailable"] };
      }
      await target(ctx);
    }
    const verification = verificationRoute(c, overrides.checkRunner);
    if (name === "verify" && c.routes?.verify !== undefined) {
      check(verification !== "disabled", "Disabled operation verify");
      check(
        verification === "runner" || verification === "cli",
        "Missing verification runner",
      );
    }
    const { evidence } = await import("./evidence.js");
    return evidence(
      name,
      c,
      ctx,
      () => call(c.vcs, "snapshot", {}, ctx),
      pull,
      verification === "runner" ? overrides.checkRunner : undefined,
    );
  }
  // The PR guard reads Bash commands with shell.js, which splits them into
  // calls with their words as the shell would pass them. Each call of a
  // guarded program is followed through its subcommands: a word leads to a
  // subtree, to "create" (opens a pull request), or to "api"/"azapi" (a raw
  // API call, checked by its method, body and endpoint).
  const teaPull = { create: "create", c: "create" };
  const trees = {
    gh: {
      pr: { create: "create", new: "create" },
      // Asks Copilot to open a pull request in any repository.
      "agent-task": { create: "create" },
      api: "api",
    },
    glab: {
      mr: { create: "create", new: "create" },
      // Opens a merge request for each change of the stack.
      stack: { sync: "create" },
      // api_host and api_protocol send every call to another server.
      config: { set: "config" },
      api: "api",
    },
    tea: { pulls: teaPull, pull: teaPull, pr: teaPull, api: "api" },
    az: {
      repos: { pr: { create: "create" } },
      rest: "azapi",
      devops: { invoke: "azapi" },
    },
    // The aliases `az devops configure --use-git-aliases` installs.
    git: { pr: { create: "create" }, repo: { pr: { create: "create" } } },
  };
  // Options known to take a value, so the next word is not a subcommand.
  const valued = {
    gh: ["-R", "--repo", "--hostname"],
    glab: ["-R", "--repo"],
    tea: ["-r", "--repo", "-l", "--login", "-R", "--remote", "-o", "--output"],
    az: ["--subscription", "-o", "--output", "--query"],
    git: [
      "-C",
      "-c",
      "--git-dir",
      "--work-tree",
      "--namespace",
      "--config-env",
    ],
  };
  // Options known to take no value, so the next word may be a subcommand.
  const flags = {
    gh: [],
    glab: [],
    tea: [],
    az: ["--debug", "--verbose", "--only-show-errors", "-y", "--yes"],
    git: [
      "-p",
      "--paginate",
      "-P",
      "--no-pager",
      "--bare",
      "--no-replace-objects",
      "--literal-pathspecs",
      "--glob-pathspecs",
      "--noglob-pathspecs",
      "--icase-pathspecs",
      "--no-optional-locks",
      "--no-lazy-fetch",
      "--no-advice",
    ],
  };
  const rank = { create: 3, unknown: 3, config: 2, azapi: 2, api: 2 };
  const worse = (a, b) => ((rank[b?.kind] ?? 0) > (rank[a?.kind] ?? 0) ? b : a);
  const unknown = { kind: "unknown" };
  // What a call does: { kind, at } or null. A word the shell rewrites where
  // a subcommand may stand is "unknown", unless its fixed start rules every
  // subcommand out. A word after an option that may or may not take a value
  // is read both ways, and the worse reading counts. With `open` (a program
  // named in another command's words, such as xargs gh pr), more arguments
  // may be added when it runs: a placeholder ({}, :::) or running out of
  // words before a subcommand is reached is "unknown".
  function action(tool, args, open, holders) {
    const root = trees[tool];
    function walk(node, i) {
      let best = null;
      let afterFlag = false;
      for (; i < args.length; i++) {
        const w = args[i];
        const t = w.text;
        if (open && holds(t, holders)) return worse(best, unknown);
        let next;
        if (w.dynamic) {
          // An option with a value the shell fills in.
          if (!w.split && /^--?[\w-]+=/.test(w.prefix)) {
            afterFlag = false;
            continue;
          }
          if (w.split || !w.prefix) return worse(best, unknown);
          if (w.prefix.startsWith("-")) {
            afterFlag = true;
            continue;
          }
          const p = w.prefix.toLowerCase();
          if (Object.keys(node).some((k) => k.startsWith(p)))
            return worse(best, unknown);
        } else {
          if (t === "--") continue;
          if (t.length > 1 && t.startsWith("-")) {
            if (valued[tool].includes(t)) i++;
            else afterFlag = !flags[tool].includes(t) && !t.includes("=");
            continue;
          }
          next = Object.hasOwn(node, t.toLowerCase())
            ? node[t.toLowerCase()]
            : undefined;
        }
        const asCommand =
          next === undefined
            ? null
            : typeof next === "string"
              ? { kind: next, at: i }
              : walk(next, i + 1);
        if (!afterFlag) return worse(best, asCommand);
        // Read the word as the option's value, and go on.
        best = worse(best, asCommand);
        afterFlag = false;
      }
      return worse(best, open && node !== root ? unknown : null);
    }
    return walk(root, 0);
  }
  // Body options, also inside a cluster after -i (-if a=b).
  const bodyFlag =
    /^(?:-i*[fFd]|--(?:field|Field|raw-field|input|data))(?:=|$)|^-i*[fFd]./;
  // gh, glab and tea api: a write to `collection`, or `mutation` anywhere.
  // They send GET unless a method is given or a body is passed. A word the
  // shell rewrites could be the method, a field or the endpoint, unless it
  // starts with fixed text that is not an option and is not split.
  function apiCreates(args, collection, mutation) {
    if (
      args.some(
        (w) => w.dynamic && (w.split || !w.prefix || w.prefix.startsWith("-")),
      )
    )
      return true;
    let method;
    let writes = false;
    const endpoints = [];
    for (let i = 0; i < args.length; i++) {
      const t = args[i].text;
      const m = /^(?:-i*X|--method)(?:=?(.+))?$/.exec(t);
      if (m) method = m[1] ?? args[++i]?.text;
      else if (bodyFlag.test(t)) {
        writes = true;
        if (/^(?:-i*[fFd]|--[\w-]+)$/.test(t)) i++;
      } else if (!t.startsWith("-")) endpoints.push(t);
    }
    if (method !== undefined) writes = !/^get$/i.test(method);
    if (!writes) return false;
    if (args.some((w) => w.dynamic || w.text.includes(mutation))) return true;
    return endpoints.some((t) => endsIn(t, collection));
  }
  // Whether a path names `collection` itself, as a server reads it: decoded
  // once, without query or fragment, with . and .. resolved and empty
  // segments dropped, and with an optional format suffix such as .json.
  function endsIn(path, collection) {
    let decoded = path;
    try {
      decoded = decodeURIComponent(path);
    } catch {
      decoded = path.replace(/%([0-9a-f]{2})/gi, (_, h) =>
        String.fromCharCode(parseInt(h, 16)),
      );
    }
    const parts = [];
    for (const part of decoded.split(/[?#]/)[0].split("/"))
      if (part === "..") parts.pop();
      else if (part && part !== ".") parts.push(part);
    return new RegExp("^" + collection + "(?:\\.\\w+)?$", "i").test(
      parts.at(-1) ?? "",
    );
  }
  // argparse option values: every word that could set one of `names`,
  // including unambiguous prefixes of long names and attached short values.
  function argparse(args, longs, shorts) {
    const values = [];
    for (let i = 0; i < args.length; i++) {
      const t = args[i].text;
      if (t.startsWith("--")) {
        const [name, ...value] = t.slice(2).split("=");
        if (name && longs.some((n) => n.startsWith(name)))
          values.push(value.length ? value.join("=") : args[++i]?.text);
      } else if (t.startsWith("-")) {
        // Short options cluster (-yr): the value follows the option letter,
        // or is the next word when the letter ends the word.
        const at = Math.min(
          ...shorts.map((x) => t.indexOf(x, 1)).filter((x) => x > 0),
        );
        if (Number.isFinite(at))
          values.push(
            at === t.length - 1
              ? args[++i]?.text
              : t.slice(at + 1).replace(/^=/, ""),
          );
      }
    }
    return values;
  }
  // az expands a whole argument starting with @, or a value after =@, into
  // a file's contents, which can hold more options.
  const fromFile = (w) => /^@|=@/.test(w.text);
  // az rest and az devops invoke writing to pull requests. A word the
  // shell rewrites or az reads from a file could name them; az rest to a
  // host other than Azure DevOps is left alone.
  function azApiCreates(args, devopsInvoke) {
    // A file read as the body stays the body; a file anywhere else could
    // hold more options.
    const body = devopsInvoke ? ["in-file"] : ["body"];
    // A URL whose host is fixed text and not Azure DevOps is left alone.
    const elsewhere = (w) => {
      const fixed = w.prefix.replace(/^--?[\w-]+=/, "");
      return (
        !w.split && /^https?:\/\/[^/?#]+[/?#]/i.test(fixed) && !devops(fixed)
      );
    };
    const unknown = args.some(
      (w, i) =>
        (w.dynamic && !(!devopsInvoke && elsewhere(w))) ||
        (fromFile(w) &&
          !(
            i > 0 &&
            (args[i - 1].text === "-b" ||
              (args[i - 1].text.startsWith("--") &&
                body.some((n) => n.startsWith(args[i - 1].text.slice(2)))))
          )),
    );
    const urls = devopsInvoke ? [] : argparse(args, ["url", "uri"], ["u"]);
    if (
      !devopsInvoke &&
      urls.length &&
      urls.every((url) => url && !url.startsWith("@") && !devops(url)) &&
      !unknown
    )
      return false;
    const mentions =
      unknown || args.some((w) => endsInAny(w.text, "pullrequest"));
    const methods = argparse(
      args,
      devopsInvoke ? ["http-method"] : ["method"],
      devopsInvoke ? [] : ["m"],
    );
    const writes =
      unknown ||
      methods.some((m) => !/^get$/i.test(m ?? "")) ||
      argparse(
        args,
        devopsInvoke ? ["in-file"] : ["body"],
        devopsInvoke ? [] : ["b"],
      ).length > 0;
    return mentions && writes;
  }
  // Whether a URL may reach Azure DevOps, as a client reads its host. A URL
  // that does not parse may.
  function devops(url) {
    let host;
    try {
      host = new URL(url ?? "").hostname.toLowerCase().replace(/\.+$/, "");
    } catch {
      return true;
    }
    return (
      host === "dev.azure.com" ||
      host.endsWith(".visualstudio.com") ||
      host === c.host.toLowerCase()
    );
  }
  function endsInAny(text, word) {
    let decoded = text;
    try {
      decoded = decodeURIComponent(text);
    } catch {}
    return decoded.toLowerCase().includes(word);
  }
  // The calls of `tool` in a Bash command, each with what it does.
  function guarded(command, tool) {
    return calls(command)
      .filter((call) => call.program === tool || call.overflow || call.unread)
      .map((call) => ({
        ...call,
        does:
          call.overflow ||
          call.unread ||
          // Run by a runner with no subcommand: its input supplies one.
          (call.fed && call.args.every((w) => w.text.startsWith("-")))
            ? unknown
            : action(tool, call.args, call.indirect === "args", call.holders),
      }));
  }
  // The project named by -R/--repo. pflag lets the last -R win and accepts
  // clustered short flags such as -yR, so every word that could set the
  // repository is counted, and only a lone -R VALUE, --repo VALUE or
  // --repo=VALUE is accepted. glab mr create takes its target from -R unless
  // --target-project names another one, or --recover restores the projects
  // saved by an earlier run; neither can be checked, so both are refused.
  function glabRepo(args) {
    const texts = args.map((w) => w.text);
    if (texts.some((t) => /^--(?:target-project|recover)(?:=|$)/.test(t)))
      return null;
    const flags = texts
      .map((t, i) => [t, i])
      .filter(([t]) => /^-[^-]*R/.test(t) || /^--repo(?:=|$)/.test(t));
    if (flags.length !== 1) return null;
    const [[t, i]] = flags;
    return t === "-R" || t === "--repo"
      ? (texts[i + 1] ?? null)
      : t.startsWith("--repo=")
        ? t.slice(7)
        : null;
  }
  // Only a full https URL is accepted. glab may read a bare or host-prefixed
  // path with three or more parts as host/owner/repo, and GITLAB_HOST can
  // redirect a bare path, so those forms cannot be checked from here.
  function pinnedGitLab(value) {
    if (value == null) return false;
    const name = value.replace(/\/+$/, "").replace(/\.git$/, "");
    return name === "https://" + c.host + "/" + c.repo;
  }
  // An explicit --organization stops az from detecting the organization,
  // project and repository from the git remote, and explicit values replace
  // `az devops configure` defaults, so all three must be given, once each,
  // and match the pin.
  function pinnedAzure(args) {
    const parts = c.repo.split("/");
    if (parts.length !== 3) return false;
    const [org, project, repo] = parts;
    const one = (longs, shorts) => {
      const values = argparse(args, longs, shorts);
      return values.length === 1 ? values[0] : null;
    };
    return (
      one(["organization", "org"], [])?.replace(/\/+$/, "") ===
        "https://" + c.host + "/" + org &&
      one(["project"], ["p"]) === project &&
      one(["repository"], ["r"]) === repo
    );
  }
  // A call allowed to create must run as written: nothing before it that
  // could change its arguments, and no word the shell rewrites.
  const plain = (call) => call.direct && !call.words.some((w) => w.dynamic);
  // A command the guard fails to read is refused.
  const guard = c.protectPR
    ? async (event, ctx) => {
        try {
          return await screen(event, ctx);
        } catch (e) {
          return {
            block: true,
            reason: "The PR guard could not read this command: " + e.message,
          };
        }
      }
    : null;
  const screen = c.protectPR
    ? async (event, ctx) => {
        const input = event.input ?? {};
        const refuse = (reason) => ({ block: true, reason });
        if (c.eval === "block" && event.toolName === "eval")
          return refuse(
            "eval is blocked while pull requests are guarded: use bash, which is checked",
          );
        if (c.forge === "gitlab") {
          const pinned = "https://" + c.host + "/" + c.repo;
          // OMP's gitlab tool opens merge requests through glab. Without
          // `repo`, glab picks the project from the checkout.
          if (event.toolName === "gitlab") {
            if (input.op !== "mr_create") return;
            try {
              const repo = typeof input.repo === "string" ? input.repo : "";
              // A host without a dot or port is read as a group name.
              check(
                pinnedGitLab(repo) ||
                  (/[.:]/.test(c.host) && pinnedGitLab("https://" + repo)),
                "Pass repo " + pinned + " to the gitlab tool",
              );
              check(
                !["GITLAB_API_HOST", "API_PROTOCOL", "GLAB_API_PROTOCOL"].some(
                  (name) => process.env[name],
                ),
                "Unset GITLAB_API_HOST and GLAB_API_PROTOCOL to open merge requests",
              );
              scope(ctx);
              await target(ctx);
            } catch (e) {
              return refuse(e.message);
            }
            return;
          }
          if (event.toolName !== "bash") return;
          const found = guarded(input.command, "glab");
          for (const { args, does } of found) {
            if (does?.kind === "unknown")
              return refuse(
                "Write glab subcommands plainly, without quotes, variables or braces",
              );
            if (
              does?.kind === "config" &&
              args
                .slice(does.at + 1)
                .some(
                  (w) =>
                    w.dynamic ||
                    /^(?:api_host|api_protocol|host)$/i.test(w.text),
                )
            )
              return refuse(
                "glab api_host, api_protocol and host cannot be changed while merge requests are guarded",
              );
            if (
              does?.kind === "api" &&
              apiCreates(
                args.slice(does.at + 1),
                "merge_requests",
                "mergeRequestCreate",
              )
            )
              return refuse(
                "Create merge requests with glab mr create -R " +
                  pinned +
                  "; glab api calls that create one cannot be checked",
              );
          }
          const creates = found.filter((call) => call.does?.kind === "create");
          if (!creates.length) return;
          try {
            // These send glab's API calls to another server or protocol.
            check(
              !/(?:GITLAB_API_HOST|API_PROTOCOL)/i.test(
                String(input.command ?? ""),
              ),
              "Do not set GITLAB_API_HOST or GLAB_API_PROTOCOL with glab mr create",
            );
            for (const call of creates)
              check(
                plain(call) && pinnedGitLab(glabRepo(call.args)),
                "Pass -R " + pinned + " to glab mr create",
              );
            scope(ctx);
            await target(ctx);
          } catch (e) {
            return refuse(e.message);
          }
          return;
        }
        if (c.forge === "forgejo") {
          if (event.toolName !== "bash") return;
          for (const { args, does } of guarded(input.command, "tea"))
            if (
              does?.kind === "create" ||
              does?.kind === "unknown" ||
              (does?.kind === "api" &&
                apiCreates(args.slice(does.at + 1), "pulls", "\0"))
            )
              return refuse(
                "tea cannot be pinned to " +
                  c.host +
                  " from the command line, so pull requests cannot be opened with tea; open them outside the agent and check them with the target action",
              );
          return;
        }
        if (c.forge === "azure") {
          if (event.toolName !== "bash") return;
          const [org, project, repo] = c.repo.split("/");
          const usage =
            "az repos pr create --organization https://" +
            c.host +
            "/" +
            org +
            " --project " +
            project +
            " --repository " +
            repo;
          for (const { does } of guarded(input.command, "git"))
            if (does?.kind === "create" || does?.kind === "unknown")
              return refuse("Create pull requests with " + usage);
          const found = guarded(input.command, "az");
          for (const { args, does } of found) {
            if (does?.kind === "unknown")
              return refuse(
                "Write az subcommands plainly, without quotes, variables or braces",
              );
            if (
              does?.kind === "azapi" &&
              azApiCreates(
                args.slice(does.at + 1),
                args[does.at].text.toLowerCase() === "invoke",
              )
            )
              return refuse(
                "Create pull requests with " +
                  usage +
                  "; az devops invoke and az rest calls that create one cannot be checked",
              );
          }
          const creates = found.filter((call) => call.does?.kind === "create");
          if (!creates.length) return;
          try {
            for (const call of creates)
              check(
                plain(call) &&
                  !call.args.some(fromFile) &&
                  pinnedAzure(call.args),
                "Pass " + usage + " to az repos pr create",
              );
            scope(ctx);
            await target(ctx);
          } catch (e) {
            return refuse(e.message);
          }
          return;
        }
        if (
          event.toolName === "bash" &&
          guarded(input.command, "gh").some(
            ({ args, does }) =>
              does?.kind === "create" ||
              does?.kind === "unknown" ||
              (does?.kind === "api" &&
                apiCreates(
                  args.slice(does.at + 1),
                  "pulls",
                  "createPullRequest",
                )),
          )
        )
          return refuse(
            "Use the github tool with an explicit pinned repository",
          );
        if (event.toolName !== "github" || input.op !== "pr_create") return;
        try {
          scope(ctx);
          check(
            c.forge === "github" &&
              (input.repo === c.host + "/" + c.repo ||
                (c.host === "github.com" &&
                  input.repo === c.repo &&
                  !process.env.GH_HOST)),
            "Use the pinned GitHub repository " + c.host + "/" + c.repo,
          );
          await target(ctx);
        } catch (e) {
          return { block: true, reason: e.message };
        }
      }
    : null;
  return {
    descriptors,
    capabilities,
    invoke,
    guard,
    close: () => runtime.close(),
  };
}

// Programmatic pipeline adapter. The host selects a whole configuration
// before the first step and pins it until the last step settles.
export async function installPipeline(runtime, id, config, overrides = {}) {
  const actions = [...new Set(config.actions)];
  await runtime.install(
    id,
    () => {
      const app = delivery(config, overrides);
      const methods = Object.fromEntries(
        actions.map((name) => [
          name,
          (args, ctx) => app.invoke(name, args, ctx),
        ]),
      );
      return { ...methods, close: app.close };
    },
    actions,
  );
}
