import { test } from "node:test";
import assert from "node:assert/strict";
import { delivery } from "omp-delivery-core";
import { provider } from "omp-delivery-fabric";

const cwd = process.cwd();
const unused = () => assert.fail("discovery invoked an operation");
const pinned = {
  root: cwd,
  forge: "github",
  host: "forge.example.org",
  repo: "owner/repo",
  cliFallback: false,
};

test("Fabric reports implicit dependencies without invoking providers", async () => {
  const app = provider(
    { ...pinned, actions: ["readiness", "verify"] },
    {
      providers: {
        git: {
          sdk: { root: unused, strictStatus: unused },
          mcp: { root: unused, origin: unused },
          standalone: { head: unused },
        },
        github: { mcp: { pull: unused } },
      },
      checkRunner: unused,
    },
  );
  assert.deepEqual(await app.capabilities({ cwd }), {
    git: {
      root: "sdk",
      head: "standalone",
      tree: "missing",
      strictStatus: "sdk",
      origin: "mcp",
    },
    github: { pull: "mcp" },
    verify: "runner",
  });
  assert.deepEqual(
    (await app.list()).map((d) => d.name),
    ["readiness", "verify"],
  );
  await assert.rejects(app.capabilities({ cwd: ".." }), /pinned/);
  await app.close();
});

test("GitHub discovery reports credential policy without leaking secrets", async (t) => {
  const tokenEnv = "DELIVERY_TEST_DISCOVERY_TOKEN";
  const app = delivery(
    { ...pinned, tokenEnv, actions: ["pull", "rules"] },
    {
      git: unused,
      providers: { github: { sdk: { rules: unused }, mcp: { pull: unused } } },
    },
  );
  t.after(() => app.close());
  const previous = process.env[tokenEnv];
  try {
    delete process.env[tokenEnv];
    assert.equal(
      (await app.capabilities({ cwd })).github.pull,
      "missing-token",
    );
    process.env[tokenEnv] = "private";
    assert.deepEqual(await app.capabilities({ cwd }), {
      git: { origin: "override" },
      github: { pull: "https", rules: "sdk" },
    });
  } finally {
    if (previous === undefined) delete process.env[tokenEnv];
    else process.env[tokenEnv] = previous;
  }
});

test("JJ routes include root only for CLI snapshots and respect jjCli", async () => {
  for (const jjCli of [true, false]) {
    const app = delivery(
      { vcs: "jj", actions: ["snapshot", "stack"], jjCli },
      { providers: { jj: { sdk: { root: unused }, mcp: { stack: unused } } } },
    );
    assert.deepEqual(await app.capabilities({ cwd }), {
      jj: jjCli
        ? { snapshot: "cli", root: "sdk", stack: "mcp" }
        : { snapshot: "missing", stack: "mcp" },
    });
    await app.close();
  }
});

test("no actions probe nothing and cancellation is respected", async () => {
  const app = delivery({});
  assert.deepEqual(await app.capabilities({ cwd }), {});
  await assert.rejects(
    app.capabilities({ cwd, signal: AbortSignal.abort() }),
    /abort/i,
  );
  await app.close();
});

test("HTTPS-only forges reject partial overrides and recognize whole adapters", async () => {
  for (const forge of ["gitlab", "bitbucket", "azure", "forgejo"]) {
    const config = {
      root: cwd,
      forge,
      repo: forge === "azure" ? "org/project/repo" : "owner/repo",
      actions: ["pull"],
    };
    for (const kind of ["sdk", "mcp"]) {
      assert.throws(
        () =>
          delivery(config, {
            providers: { [forge]: { [kind]: { pull: unused } } },
          }),
        /Invalid provider/,
      );
    }
    for (const override of [false, true]) {
      const app = delivery(config, {
        git: unused,
        ...(override ? { [forge]: unused } : {}),
      });
      try {
        assert.deepEqual((await app.capabilities({ cwd }))[forge], {
          pull: override ? "override" : "https",
        });
      } finally {
        await app.close();
      }
    }
  }
});

test("VCS discovery agrees with execution and never invokes the selected method", async () => {
  for (const vcs of ["git", "jj"]) {
    const calls = [];
    const providers = {
      [vcs]: {
        sdk: {
          status() {
            calls.push("sdk");
            return "sdk";
          },
        },
        mcp: {
          status: unused,
          diff() {
            calls.push("mcp");
            return "mcp";
          },
        },
      },
    };
    const app = delivery(
      { vcs, actions: ["status", "diff", "origin"], cliFallback: false },
      { providers },
    );
    try {
      const routes = (await app.capabilities({ cwd }))[vcs];
      assert.deepEqual(calls, []);
      for (const op of ["status", "diff"])
        assert.equal(await app.invoke(op, {}, { cwd }), routes[op]);
      assert.deepEqual(calls, ["sdk", "mcp"]);
      assert.equal(routes.origin, "missing");
      await assert.rejects(
        app.invoke("origin", {}, { cwd }),
        /Missing .* capability: origin/,
      );
    } finally {
      await app.close();
    }
  }
});

test("unknown VCS operations cannot inherit or fall through to CLI", async () => {
  const git = await import("omp-delivery-core/git");
  const jj = await import("omp-delivery-jj");
  for (const adapter of [git, jj]) {
    const routes = await adapter.routes(["future", "toString"], {}, { cwd });
    assert.deepEqual(routes, { future: "missing", toString: "missing" });
  }
});

test("CLI fallback defaults on and rejects non-boolean configuration", async () => {
  const jj = await import("omp-delivery-jj");
  assert.throws(() => delivery({ cliFallback: null }), /boolean cliFallback/);
  for (const cliFallback of [undefined, true, false, null]) {
    const routes = await jj.routes(["stack"], { cliFallback }, { cwd });
    assert.equal(
      routes.stack,
      cliFallback === false || cliFallback === null ? "missing" : "cli",
    );
  }
});
