import test from "node:test";
import assert from "node:assert/strict";
import { delivery } from "omp-delivery-core";
import { register } from "omp-delivery-omp";
import { fromMcp } from "omp-delivery-github";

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

test("anonymous GitHub reviews that fail name the credential and CLI options", async (t) => {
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
  await assert.rejects(
    app.invoke(
      "reviews",
      { pr: 7 },
      { cwd, fetch: async () => new Response("", { status: 404 }) },
    ),
    /Provider HTTP 404.*tokenEnv or GH_TOKEN.*routes\.github\.reviews/,
  );
});
