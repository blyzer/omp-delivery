import test from "node:test";
import assert from "node:assert/strict";
import { delivery, Runtime, installPipeline } from "omp-delivery-core";
import { provider } from "omp-delivery-fabric";

const ctx = { cwd: process.cwd() };
const unused = () => assert.fail("unexpected fallback");
const forge = {
  root: ctx.cwd,
  repo: "team/fork",
  forge: "github",
  actions: ["rules"],
};
const url = "https://github.com/team/fork";

test("invalid pins and whole-adapter conflicts fail at registration", () => {
  for (const routes of [
    null,
    [],
    { other: {} },
    { git: { strictStatus: "omp" } },
    { git: { origin: "standalone" } },
    { jj: { add: "cli" } },
    { github: { pull: "typo" } },
    { gitlab: { pull: "sdk" } },
    { verify: "sdk" },
  ])
    assert.throws(() => delivery({ routes }), /route|operation/);
  assert.throws(
    () =>
      delivery({ routes: { git: { status: "disabled" } } }, { git: unused }),
    /Conflicting/,
  );
});

test("VCS pins skip competing providers and never retry failures", async (t) => {
  for (const vcs of ["git", "jj"]) {
    const app = delivery(
      {
        vcs,
        actions: ["status", "diff", "origin"],
        routes: { [vcs]: { status: "mcp", diff: "disabled", origin: "sdk" } },
      },
      {
        providers: {
          [vcs]: {
            sdk: { status: unused, diff: unused },
            mcp: {
              status() {
                throw Error("provider failed");
              },
              origin: unused,
            },
          },
        },
      },
    );
    t.after(() => app.close());
    assert.deepEqual((await app.capabilities(ctx))[vcs], {
      status: "mcp",
      diff: "disabled",
      origin: "missing",
    });
    await assert.rejects(app.invoke("status", {}, ctx), /provider failed/);
    await assert.rejects(app.invoke("diff", {}, ctx), /Disabled/);
    await assert.rejects(app.invoke("origin", {}, ctx), /Missing/);
  }
});

test("CLI pins respect global and JJ-specific restrictions", async (t) => {
  for (const config of [
    { vcs: "git", cliFallback: false },
    { vcs: "jj", jjCli: false },
  ]) {
    const app = delivery({
      ...config,
      actions: ["status"],
      routes: { [config.vcs]: { status: "cli" } },
    });
    t.after(() => app.close());
    assert.equal((await app.capabilities(ctx))[config.vcs].status, "missing");
    await assert.rejects(app.invoke("status", {}, ctx), /Missing/);
  }
});

test("Fabric delegates GitHub reads while retaining fork checks", async (t) => {
  let push = url;
  const app = provider(
    {
      ...forge,
      tokenEnv: "UNUSED",
      routes: { git: { origin: "mcp" }, github: { rules: "mcp" } },
    },
    {
      providers: {
        git: {
          sdk: { origin: unused },
          mcp: { origin: () => ({ fetch: url, push }) },
        },
        github: { sdk: { rules: unused }, mcp: { rules: ({ repo }) => repo } },
      },
    },
  );
  t.after(() => app.close());
  const host = {
    ...ctx,
    extensionContext: { sessionManager: { getSessionId: () => "host" } },
  };
  assert.deepEqual(await app.capabilities(ctx), {
    git: { origin: "mcp" },
    github: { rules: "mcp" },
  });
  assert.equal(await app.invoke("rules", {}, host), forge.repo);
  push = "https://github.com/upstream/project";
  await assert.rejects(app.invoke("rules", {}, host), /Different fetch/);
});

test("disabled dependencies block access before any provider runs", async (t) => {
  for (const routes of [
    { git: { origin: "disabled" } },
    { github: { rules: "disabled" } },
  ]) {
    const app = delivery(
      { ...forge, routes },
      {
        providers: {
          git: { sdk: { origin: unused } },
          github: { sdk: { rules: unused } },
        },
      },
    );
    t.after(() => app.close());
    await assert.rejects(app.invoke("rules", {}, ctx), /Disabled/);
  }
  const app = delivery(
    { actions: ["verify"], root: ctx.cwd, routes: { verify: "runner" } },
    { git: unused },
  );
  t.after(() => app.close());
  assert.equal((await app.capabilities(ctx)).verify, "missing");
  await assert.rejects(
    app.invoke("verify", {}, ctx),
    /Missing verification runner/,
  );
});

test("a disabled verify pin and disabled VCS sub-operations say so", async (t) => {
  const verify = delivery(
    { actions: ["verify"], root: ctx.cwd, routes: { verify: "disabled" } },
    { git: unused },
  );
  t.after(() => verify.close());
  assert.equal((await verify.capabilities(ctx)).verify, "disabled");
  await assert.rejects(
    verify.invoke("verify", {}, ctx),
    /Disabled operation verify/,
  );
  for (const vcs of ["git", "jj"]) {
    const op = vcs === "git" ? "head" : "root";
    const app = delivery({
      vcs,
      actions: ["snapshot"],
      routes: { [vcs]: { [op]: "disabled" } },
    });
    t.after(() => app.close());
    await assert.rejects(
      app.invoke("snapshot", {}, ctx),
      new RegExp("Disabled operation " + vcs + "\\." + op),
    );
  }
});

test("replacing a pipeline changes only subsequent runs", async (t) => {
  const runtime = new Runtime();
  t.after(() => runtime.close());
  const config = (route) => ({
    actions: ["status"],
    routes: { git: { status: route } },
  });
  const started = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const overrides = {
    providers: {
      git: {
        sdk: {
          async status() {
            started.resolve();
            await resume.promise;
            return "sdk";
          },
        },
        mcp: { status: () => "mcp" },
      },
    },
  };
  await installPipeline(runtime, "flow", config("sdk"), overrides);
  const step = { provider: "flow", action: "status" };
  const active = runtime.run([step, step], ctx);
  await started.promise;
  try {
    await installPipeline(runtime, "flow", config("mcp"), overrides);
    assert.deepEqual(await runtime.run([step], ctx), ["mcp"]);
  } finally {
    resume.resolve();
  }
  assert.deepEqual(await active, ["sdk", "sdk"]);
});

test("a standalone HEAD pin leaves other Git reads on automatic selection", async (t) => {
  const revision = "a".repeat(40);
  const sdk = {
    root: () => ctx.cwd,
    head: unused,
    tree: () => "b".repeat(40),
    strictStatus: () => ({ revision, clean: true }),
  };
  const app = delivery(
    { actions: ["snapshot"], routes: { git: { head: "standalone" } } },
    { providers: { git: { sdk, standalone: { head: () => revision } } } },
  );
  t.after(() => app.close());
  assert.deepEqual((await app.capabilities(ctx)).git, {
    root: "sdk",
    head: "standalone",
    tree: "sdk",
    strictStatus: "sdk",
  });
  assert.equal((await app.invoke("snapshot", {}, ctx)).revision, revision);
});

test("GitHub transport pins cannot silently use another provider", async (t) => {
  for (const choice of ["https", "mcp", "cli"]) {
    const app = delivery(
      {
        ...forge,
        cliFallback: false,
        tokenEnv: "DELIVERY_TEST_UNSET_TOKEN",
        routes: { github: { rules: choice } },
      },
      {
        git: () => ({ origin: () => "github.com/team/fork" }),
        providers: { github: { sdk: { rules: unused } } },
      },
    );
    t.after(() => app.close());
    assert.equal(
      (await app.capabilities(ctx)).github.rules,
      choice === "https" ? "missing-token" : "missing",
    );
    await assert.rejects(
      app.invoke("rules", {}, ctx),
      /Missing (configured GitHub token|GitHub capability)/,
    );
  }
});
