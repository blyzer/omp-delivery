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
      ["github", "gitlab"].includes(c.forge),
      "PR interception currently requires GitHub or GitLab",
    );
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
  // `glab mr create` (alias `new`) anywhere in a shell segment, so that
  // `env`, `command`, backticks and `bash -c` forms are seen too. A segment
  // runs up to the next separator, so its flags can be inspected.
  const glabCreate =
    /(?:^|[^\w.-])glab(?:\.exe)?\s+((?:[^;&|()\n]*?\s)?mr\s+(?:create|new)\b[^;&|()\n]*)/gi;
  // The project named by -R/--repo. pflag lets the last -R win and accepts
  // clustered short flags such as -yR, so every token that could set the
  // repository is counted, and only a lone -R VALUE, --repo VALUE or
  // --repo=VALUE is accepted.
  // glab mr create takes its target from -R unless --target-project names
  // another one, or --recover restores the projects saved by an earlier
  // run. Neither can be checked against the pin, so both are refused.
  function glabRepo(segment) {
    const tokens = segment.trim().split(/\s+/);
    if (
      tokens.some((token) => /^--(?:target-project|recover)(?:=|$)/.test(token))
    )
      return null;
    const flags = tokens
      .map((token, i) => [token, i])
      .filter(
        ([token]) => /^-[^-]*R/.test(token) || /^--repo(?:=|$)/.test(token),
      );
    if (flags.length !== 1) return null;
    const [[token, i]] = flags;
    const value =
      token === "-R" || token === "--repo"
        ? tokens[i + 1]
        : token.startsWith("--repo=")
          ? token.slice(7)
          : null;
    return value?.replace(/^(["'])(.*)\1$/, "$2") ?? null;
  }
  // Only a full https URL is accepted. glab may read a bare or host-prefixed
  // path with three or more parts as host/owner/repo, and GITLAB_HOST can
  // redirect a bare path, so those forms cannot be checked from here.
  // Anything glab would expand (variables, substitution, globs) is refused.
  function pinnedGitLab(value) {
    if (value == null || /[$`*?[\]{}~\\"']/.test(value)) return false;
    const name = value.replace(/\/+$/, "").replace(/\.git$/, "");
    return name === "https://" + c.host + "/" + c.repo;
  }
  // A Bash call that opens a GitHub pull request: `gh pr create` (alias
  // `new`, with flags anywhere), or `gh api` POSTing to a repository's
  // pulls collection or running the createPullRequest mutation. As with
  // glab, gh is matched anywhere in a segment, so `env`, `command`,
  // backticks and `bash -c` forms are seen, and continued lines are joined.
  // The shell drops quotes and backslashes in a command name, so `"gh"`,
  // `'gh'` and `g\h` all run gh. The command is checked as written and with
  // them removed.
  function ghCreates(command) {
    const text = joinLines(command);
    return ghCreatesIn(text) || ghCreatesIn(unquote(text));
  }
  function ghCreatesIn(text) {
    for (const [args, line] of invocations(text, "gh")) {
      if (/^(?:\S+\s+)*?pr\s+(?:\S+\s+)*?(?:create|new)\b/i.test(args))
        return true;
      if (apiCreates(args, line, "pulls", "createPullRequest")) return true;
    }
    return false;
  }
  // glab api can open a merge request too, by POSTing to a project's
  // merge_requests collection or running the mergeRequestCreate mutation.
  // Its target can't be checked, so such calls are refused outright.
  function glabApiCreates(text) {
    return [...invocations(text, "glab")].some(([args, line]) =>
      apiCreates(args, line, "merge_requests", "mergeRequestCreate"),
    );
  }
  // Every call of `tool`: its arguments up to the next shell separator, and
  // the rest of its line. Separators inside quotes (a GraphQL `mutation($x)`
  // or a field value such as "fix (x)") would end the first early, so api
  // calls are checked against the whole line.
  function* invocations(text, tool) {
    const call = new RegExp(
      "(?:^|[^\\w.-])" + tool + "(?:\\.exe)?\\s+([^;&|()\\n]*)([^\\n]*)",
      "gi",
    );
    for (const [, args, rest] of text.matchAll(call)) yield [args, args + rest];
  }
  // `<tool> api` creating an entry in `collection`: gh and glab both send GET
  // unless a method is given or fields are passed, so reads stay allowed.
  // This reads the whole line, so a write elsewhere on the same line can
  // block a read of the collection; that errs toward refusing.
  function apiCreates(args, line, collection, mutation) {
    if (!/^(?:\S+\s+)*?api\s/i.test(args)) return false;
    args = line;
    if (args.includes(mutation)) return true;
    const method = /(?:^|\s)(?:-X\s*|--method[=\s]+)(\w+)/i.exec(args)?.[1];
    const writes = method
      ? !/^get$/i.test(method)
      : /(?:^|\s)(?:-[fF]|--field|--raw-field|--input)(?:[\s=]|$)/.test(args);
    return (
      writes &&
      new RegExp("/" + collection + "/?(?:$|[\\s?\"';&|)])", "i").test(args)
    );
  }
  function joinLines(command) {
    return String(command ?? "").replace(/\\\r?\n/g, " ");
  }
  function unquote(text) {
    return text.replace(/["'\\]/g, "");
  }
  const guard = c.protectPR
    ? async (event, ctx) => {
        const input = event.input ?? {};
        if (c.forge === "gitlab") {
          if (event.toolName !== "bash") return;
          // Join continued lines so flags after a trailing backslash count.
          const command = joinLines(input.command);
          if (glabApiCreates(command) || glabApiCreates(unquote(command)))
            return {
              block: true,
              reason:
                "Create merge requests with glab mr create -R https://" +
                c.host +
                "/" +
                c.repo +
                "; glab api calls that create one cannot be checked",
            };
          const creates = [...command.matchAll(glabCreate)];
          // A glab call hidden by quotes or backslashes in its name cannot
          // be parsed reliably, so any such call is refused.
          if (
            [...unquote(command).matchAll(glabCreate)].length !== creates.length
          )
            return {
              block: true,
              reason: "Write glab mr create without quotes in the command name",
            };
          if (!creates.length) return;
          try {
            for (const [, segment] of creates)
              check(
                pinnedGitLab(glabRepo(segment)),
                "Pass -R https://" +
                  c.host +
                  "/" +
                  c.repo +
                  " to glab mr create",
              );
            scope(ctx);
            await target(ctx);
          } catch (e) {
            return { block: true, reason: e.message };
          }
          return;
        }
        if (event.toolName === "bash" && ghCreates(input.command)) {
          return {
            block: true,
            reason: "Use the github tool with an explicit pinned repository",
          };
        }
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
