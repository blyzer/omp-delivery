import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { delivery } from "omp-delivery-core";
import { create as github } from "omp-delivery-github";
import { fromMcp } from "omp-delivery-git";
import { create as jj, workspace } from "omp-delivery-jj";
const ctx = { cwd: process.cwd() };
const repo = "team/project";
const url = "https://github.com/" + repo;
test("Git MCP origin and SDK checks support CLI-free delivery", async (t) => {
  const stateDir = mkdtempSync(join(tmpdir(), "no-cli-"));
  t.after(() => rmSync(stateDir, { recursive: true, force: true }));
  let push = url;
  const mcp = fromMcp(
    {
      async callTool({ name }) {
        assert.equal(name, "urls");
        return { structuredContent: { value: { fetch: url, push } } };
      },
    },
    { origin: "urls" },
  );
  const revision = "a".repeat(40);
  const sdk = {
    root: () => ctx.cwd,
    head: () => revision,
    tree: () => "b".repeat(40),
    strictStatus: ({ untracked, submodules }) => ({
      clean: untracked && submodules,
      revision,
    }),
  };
  const options = {
    root: ctx.cwd,
    stateDir,
    cliFallback: false,
    actions: ["target", "snapshot", "claim", "verify"],
    checks: [["example-check"]],
    forge: "github",
    repo,
  };
  let checks = 0;
  const app = delivery(options, {
    providers: { git: { sdk, mcp } },
    checkRunner: async (cmd) => {
      assert.equal(cmd, "example-check");
      checks++;
      return "ok";
    },
  });
  t.after(() => app.close());
  assert.equal(
    (await app.invoke("target", {}, ctx)).repository,
    "github.com/" + repo,
  );
  push = "https://github.com/upstream/project";
  await assert.rejects(app.invoke("target", {}, ctx), /Different fetch/);
  push = url;

  await app.invoke("claim", {}, { ...ctx, sessionId: "a" });
  await app.invoke("verify", {}, { ...ctx, sessionId: "b" });
  assert.equal(checks, 1);
  sdk.strictStatus = () => ({ revision: "0".repeat(40), clean: true });
  await assert.rejects(app.invoke("snapshot", {}, ctx), /Git head changed/);
});
test("global CLI policy blocks absent Git and JJ capabilities", async () => {
  const app = delivery({ actions: ["origin"], cliFallback: false });
  await assert.rejects(app.invoke("origin", {}, ctx), /Missing Git capability/);
  await app.close();
  await assert.rejects(
    jj({ cliFallback: false, jjCli: true }).stack({}, ctx),
    /Missing JJ capability/,
  );
  await assert.rejects(
    workspace(ctx, tmpdir(), { cliFallback: false }),
    /Missing JJ workspace provider/,
  );
});
test("GitHub sends GraphQL and REST directly and never retries HTTP failures", async (t) => {
  const key = "DELIVERY_TEST_ONLY_TOKEN";
  process.env[key] = "test";
  t.after(() => delete process.env[key]);
  const adapter = github({ repo, tokenEnv: key });
  const calls = [];
  const context = {
    run() {
      assert.fail("unexpected CLI");
    },
    fetch: async (url, opts) => {
      calls.push(url.href);
      assert.equal(opts.headers.Authorization, "Bearer test");
      assert.equal(opts.redirect, "error");
      if (opts.method === "POST") {
        assert.deepEqual(JSON.parse(opts.body).variables, {
          owner: "team",
          name: "project",
          pr: 42,
        });
        return new Response("", { status: 403 });
      }
      return Response.json([]);
    },
  };
  await assert.rejects(adapter.pull({ pr: 42 }, context), /HTTP 403/);
  await adapter.rules({}, context);
  await adapter.releases({}, context);
  assert.deepEqual(calls, [
    "https://api.github.com/graphql",
    "https://api.github.com/repos/team/project/rulesets",
    "https://api.github.com/repos/team/project/releases?per_page=10",
  ]);
});
test("Enterprise uses only explicitly supplied credentials or providers", async () => {
  const config = { repo, host: "enterprise.example", cliFallback: false };
  await assert.rejects(
    github(config).pull({ pr: 1 }, {}),
    /Missing GitHub capability/,
  );
  const mcp = {
    pull: ({ path }) => {
      assert.equal(path, "/api/graphql");
      throw Error("provider failed");
    },
  };
  await assert.rejects(
    github({ ...config, mcp }).pull({ pr: 1 }, {}),
    /provider failed/,
  );
});
test("GitHub REST keeps signed-in gh when no token or provider is configured", async () => {
  const config = { repo, host: "enterprise.example" };
  const calls = [];
  const context = {
    run: async (cmd, args) => {
      calls.push([cmd, ...args]);
      return "[]";
    },
    fetch: async () => {
      assert.fail("unexpected anonymous request");
    },
  };
  await github(config).rules({}, context);
  await github(config).releases({}, context);
  assert.deepEqual(
    calls,
    ["rulesets", "releases?per_page=10"].map((path) => [
      "gh",
      "api",
      "--hostname",
      config.host,
      "repos/" + repo + "/" + path,
    ]),
  );
  await github({ ...config, cliFallback: false }).rules(
    {},
    {
      fetch: async (url, options) => {
        assert.equal(options.headers.Authorization, undefined);
        return Response.json([]);
      },
    },
  );
});
test("explicit Git and JJ operations precede native discovery", async () => {
  for (const vcs of ["git", "jj"]) {
    const app = delivery(
      { vcs, actions: ["status", "diff"], cliFallback: false },
      {
        providers: {
          [vcs]: {
            sdk: { status: () => "sdk" },
            mcp: { status: () => "unused", diff: () => "mapped" },
          },
        },
      },
    );
    assert.equal(await app.invoke("status", {}, ctx), "sdk");
    assert.equal(await app.invoke("diff", {}, ctx), "mapped");
    await app.close();
  }
});
test("invalid and conflicting overrides fail before registration", () => {
  for (const overrides of [
    { provider: {} },
    { checkRunner: true },
    { git: () => ({}), providers: { git: { sdk: {} } } },
    { providers: { gti: {} } },
    { providers: { git: { sddk: {} } } },
    { providers: { git: { sdk: 1 } } },
  ]) {
    assert.throws(() => delivery({}, overrides), /Invalid|Conflicting/);
  }
});
