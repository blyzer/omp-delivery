import test from "node:test";
import assert from "node:assert/strict";
import { delivery } from "omp-delivery-core";
import { register } from "omp-delivery-omp";
import { fromMcp } from "omp-delivery-github";
import { cursorPattern } from "omp-delivery-contracts";

const cwd = process.cwd();
const cases = [
  [
    "github",
    "github.com",
    "reviews",
    "team/fork",
    "https://api.github.com/repos/team/fork/pulls/7/reviews?per_page=30&page=2",
  ],
  [
    "gitlab",
    "gitlab.example",
    "discussions",
    "group/team/fork",
    "https://gitlab.example/api/v4/projects/group%2Fteam%2Ffork/merge_requests/7/discussions?per_page=30&page=2",
  ],
  [
    "bitbucket",
    "bitbucket.org",
    "activity",
    "team/fork",
    "https://api.bitbucket.org/2.0/repositories/team/fork/pullrequests/7/activity?pagelen=30&page=2",
  ],
];
for (const [forge, host, action, repo, url] of cases) {
  test(
    forge + " review reads enforce the pinned fork, page and PR",
    async (t) => {
      const fetchURL = "https://" + host + "/" + repo + ".git";
      let push = fetchURL;
      let requests = 0;
      const app = delivery(
        { forge, host, repo, actions: [action], root: cwd, cliFallback: false },
        {
          providers: {
            git: { sdk: { origin: () => ({ fetch: fetchURL, push }) } },
          },
        },
      );
      t.after(() => app.close());
      const result =
        forge === "bitbucket"
          ? { values: [], next: "https://untrusted.example/" }
          : [{ id: 1 }];
      const ctx = {
        cwd,
        fetch: async (target, opts) => {
          requests++;
          assert.equal(target.href, url);
          assert.equal(opts.redirect, "error");
          assert.equal(opts.method, undefined);
          return Response.json(result);
        },
      };
      const [d] = app.descriptors;
      assert.equal(d.risk, "network");
      assert.deepEqual(d.inputSchema.required, ["pr"]);
      assert.equal(d.inputSchema.properties.page.minimum, 1);
      assert.equal((await app.capabilities(ctx))[forge][action], "https");
      assert.deepEqual(
        await app.invoke(action, { pr: 7, page: 2 }, ctx),
        result,
      );
      for (const args of [
        { pr: 0 },
        { pr: 7, page: null },
        { pr: 7, page: "2" },
        { pr: 7, page: 0 },
      ])
        await assert.rejects(app.invoke(action, args, ctx), /positive integer/);
      push = "https://" + host + "/upstream/project.git";
      await assert.rejects(
        app.invoke(action, { pr: 7 }, ctx),
        /Different fetch/,
      );
      assert.equal(requests, 1);
    },
  );
}
test("OMP advertises an optional page and GitHub MCP receives the default review path", async (t) => {
  let tool;
  const omp = {
    registerTool(value) {
      tool = value;
    },
    typebox: {
      Type: {
        Integer: (options) => options,
        Optional: (value) => ({ optional: value }),
        Object: (value) => value,
      },
    },
  };
  const mcp = fromMcp(
    {
      async callTool({ name, arguments: args }) {
        assert.equal(name, "list_reviews");
        assert.equal(
          args.path,
          "repos/team/fork/pulls/9/reviews?per_page=30&page=1",
        );
        return { structuredContent: { value: [] } };
      },
    },
    { reviews: "list_reviews" },
  );
  const app = register(
    omp,
    {
      actions: ["reviews"],
      root: cwd,
      forge: "github",
      host: "enterprise.example",
      repo: "team/fork",
    },
    {
      git: () => ({ origin: () => "enterprise.example/team/fork" }),
      providers: { github: { mcp } },
    },
  );
  t.after(() => app.close());
  assert.equal(tool.name, "delivery_reviews");
  assert.equal(tool.parameters.page.optional.minimum, 1);
  assert.deepEqual(await app.invoke("reviews", { pr: 9 }, { cwd }), []);
});

test("GitHub Enterprise reviews use REST without implicit CLI or credentials", async (t) => {
  const app = delivery(
    {
      actions: ["reviews"],
      root: cwd,
      forge: "github",
      host: "enterprise.example",
      repo: "team/fork",
    },
    { git: () => ({ origin: () => "enterprise.example/team/fork" }) },
  );
  t.after(() => app.close());
  assert.equal((await app.capabilities({ cwd })).github.reviews, "https");
  await app.invoke(
    "reviews",
    { pr: 7 },
    {
      cwd,
      fetch: async (url, opts) => {
        assert.equal(
          url.href,
          "https://enterprise.example/api/v3/repos/team/fork/pulls/7/reviews?per_page=30&page=1",
        );
        assert.equal(opts.headers.Authorization, undefined);
        return Response.json([]);
      },
    },
  );
});

test("a disabled review operation never opens the checkout", async (t) => {
  for (const [forge, host, action, repo] of cases) {
    const app = delivery(
      {
        forge,
        host,
        repo,
        actions: [action],
        root: cwd,
        routes: { [forge]: { [action]: "disabled" } },
      },
      { git: () => assert.fail("disabled operation opened checkout") },
    );
    t.after(() => app.close());
    assert.equal((await app.capabilities({ cwd }))[forge][action], "disabled");
    await assert.rejects(
      app.invoke(action, { pr: 7 }, { cwd }),
      /Disabled operation/,
    );
  }
});

test("anonymous GitHub reads that fail name only the fixes that apply", async (t) => {
  const saved = {
    GH_TOKEN: process.env.GH_TOKEN,
    GITHUB_TOKEN: process.env.GITHUB_TOKEN,
  };
  delete process.env.GH_TOKEN;
  delete process.env.GITHUB_TOKEN;
  t.after(() => {
    for (const [key, value] of Object.entries(saved))
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
  });
  const cases = [
    [
      "enterprise.example",
      "reviews",
      true,
      /tokenEnv or pin routes\.github\.reviews to cli/,
      /GH_TOKEN/,
    ],
    [
      "github.com",
      "reviews",
      true,
      /tokenEnv, GH_TOKEN or GITHUB_TOKEN or pin routes\.github\.reviews to cli/,
    ],
    [
      "enterprise.example",
      "reviews",
      false,
      /To read private resources, set tokenEnv\.$/,
      /cli/,
    ],
    [
      "github.com",
      "rules",
      false,
      /GitHub rules used anonymous REST.*GH_TOKEN/,
      /cli/,
    ],
  ];
  for (const [host, action, cliFallback, expected, absent] of cases) {
    const app = delivery(
      {
        actions: [action],
        root: cwd,
        forge: "github",
        host,
        repo: "team/fork",
        cliFallback,
      },
      { git: () => ({ origin: () => host + "/team/fork" }) },
    );
    t.after(() => app.close());
    const error = await app
      .invoke(
        action,
        { pr: 7 },
        { cwd, fetch: async () => new Response("", { status: 404 }) },
      )
      .then(
        () => assert.fail("expected a 404"),
        (e) => e,
      );
    assert.match(error.message, /^Provider HTTP 404\. /);
    assert.match(error.message, expected);
    if (absent) assert.doesNotMatch(error.message, absent);
  }
});

test("Bitbucket activity follows a cursor token without requesting the next link", async (t) => {
  const repo = "team/fork";
  const fetchURL = "https://bitbucket.org/" + repo + ".git";
  const base =
    "https://api.bitbucket.org/2.0/repositories/team/fork/pullrequests/7/activity?pagelen=30&";
  const app = delivery(
    {
      forge: "bitbucket",
      host: "bitbucket.org",
      repo,
      actions: ["activity"],
      root: cwd,
      cliFallback: false,
    },
    {
      providers: {
        git: { sdk: { origin: () => ({ fetch: fetchURL, push: fetchURL }) } },
      },
    },
  );
  t.after(() => app.close());
  const seen = [];
  const ctx = {
    cwd,
    fetch: async (target) => {
      seen.push(target.href);
      return Response.json({
        values: [],
        next: "https://untrusted.example/activity?ctx=abc",
      });
    },
  };
  const [d] = app.descriptors;
  assert.equal(d.inputSchema.properties.cursor.type, "string");
  assert.equal(d.inputSchema.additionalProperties, false);

  await app.invoke("activity", { pr: 7 }, ctx);
  await app.invoke("activity", { pr: 7, cursor: "aBc-12_x.~+/=" }, ctx);
  // Separators stay inside the single ctx value instead of adding parameters.
  await app.invoke("activity", { pr: 7, cursor: "a&page=9#b?c/../d" }, ctx);
  assert.deepEqual(seen, [
    base + "page=1",
    base + "ctx=aBc-12_x.~%2B%2F%3D",
    base + "ctx=a%26page%3D9%23b%3Fc%2F..%2Fd",
  ]);
  for (const href of seen.slice(1)) {
    const url = new URL(href);
    assert.equal(url.origin, "https://api.bitbucket.org");
    assert.equal(
      url.pathname,
      "/2.0/repositories/team/fork/pullrequests/7/activity",
    );
    assert.deepEqual([...url.searchParams.keys()], ["pagelen", "ctx"]);
  }

  for (const cursor of [
    "",
    "a b",
    "a\nb",
    "caf\u00e9",
    "x".repeat(513),
    5,
    null,
  ])
    await assert.rejects(
      app.invoke("activity", { pr: 7, cursor }, ctx),
      /opaque cursor/,
    );
  await assert.rejects(
    app.invoke("activity", { pr: 7, page: 2, cursor: "abc" }, ctx),
    /either page or cursor/,
  );
  assert.equal(seen.length, 3);
});

test("only Bitbucket activity accepts a cursor", async (t) => {
  const app = delivery(
    {
      forge: "github",
      host: "github.com",
      repo: "team/fork",
      actions: ["reviews"],
      root: cwd,
      cliFallback: false,
    },
    {
      providers: {
        git: {
          sdk: {
            origin: () => ({
              fetch: "https://github.com/team/fork.git",
              push: "https://github.com/team/fork.git",
            }),
          },
        },
      },
    },
  );
  t.after(() => app.close());
  const [d] = app.descriptors;
  assert.equal(d.inputSchema.properties.cursor, undefined);
  await assert.rejects(
    app.invoke("reviews", { pr: 7, cursor: "abc" }, { cwd }),
    /only accepted by Bitbucket activity/,
  );
});

test("OMP advertises an optional cursor for Bitbucket activity only", (t) => {
  let tool;
  const omp = {
    registerTool(value) {
      tool = value;
    },
    typebox: {
      Type: {
        Integer: (options) => ({ integer: options }),
        String: (options) => ({ string: options }),
        Optional: (value) => ({ optional: value }),
        Object: (value) => value,
      },
    },
  };
  const app = register(
    omp,
    {
      actions: ["activity"],
      root: cwd,
      forge: "bitbucket",
      host: "bitbucket.org",
      repo: "team/fork",
    },
    { git: () => ({ origin: () => "bitbucket.org/team/fork" }) },
  );
  t.after(() => app.close());
  assert.equal(tool.name, "delivery_activity");
  assert.deepEqual(tool.parameters.cursor.optional.string, {
    minLength: 1,
    maxLength: 512,
    pattern: cursorPattern,
  });
});

test("Azure threads read every thread of the pinned repository's PR", async (t) => {
  const fetchURL = "https://dev.azure.com/org/team/_git/fork";
  let push = fetchURL;
  const urls = [];
  const app = delivery(
    {
      forge: "azure",
      repo: "org/team/fork",
      actions: ["threads"],
      root: cwd,
      cliFallback: false,
    },
    {
      providers: {
        git: { sdk: { origin: () => ({ fetch: fetchURL, push }) } },
      },
    },
  );
  t.after(() => app.close());
  const result = { value: [{ id: 1, comments: [] }], count: 1 };
  const ctx = {
    cwd,
    fetch: async (target, opts) => {
      urls.push(target.href);
      assert.equal(opts.redirect, "error");
      assert.equal(opts.method, undefined);
      return Response.json(result);
    },
  };
  const [d] = app.descriptors;
  assert.equal(d.name, "threads");
  assert.equal(d.risk, "network");
  assert.deepEqual(d.inputSchema.required, ["pr"]);
  assert.equal(d.inputSchema.properties.page, undefined);
  assert.equal((await app.capabilities(ctx)).azure.threads, "https");
  assert.deepEqual(await app.invoke("threads", { pr: 7 }, ctx), result);
  assert.deepEqual(urls, [
    "https://dev.azure.com/org/team/_apis/git/repositories/fork/pullrequests/7/threads?api-version=7.1",
  ]);
  for (const args of [{ pr: 0 }, { pr: "7" }, { pr: 7, cursor: "x" }])
    await assert.rejects(app.invoke("threads", args, ctx));
  push = "https://dev.azure.com/org/team/_git/upstream";
  await assert.rejects(
    app.invoke("threads", { pr: 7 }, ctx),
    /push|target|origin/i,
  );
  assert.equal(urls.length, 1);
});
