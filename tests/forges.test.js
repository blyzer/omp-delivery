import { test } from "node:test";
import assert from "node:assert/strict";
import { create as github } from "omp-delivery-github";
import { create as gitlab } from "omp-delivery-gitlab";
import { create as bitbucket } from "omp-delivery-bitbucket";
import { create as azure } from "omp-delivery-azure";
import { create as forgejo } from "omp-delivery-forgejo";
const repo = "team/project";
const revision = "a".repeat(40);
function fixture(host, rows) {
  return {
    fetch: async (url, opts) => {
      assert.equal(url.hostname, host);
      assert.equal(url.protocol, "https:");
      assert.equal(opts.redirect, "error");
      assert.equal(opts.method, undefined);
      const row = rows.shift();
      assert.ok(row);
      return Response.json(row);
    },
  };
}
test("GitHub refuses skipped-only and mismatched CI", async () => {
  const state = { state: "SKIPPED", count: 1 };
  const commit = {
    oid: revision,
    statusCheckRollup: {
      state: "SUCCESS",
      contexts: {
        checkRunCountsByState: [state],
        statusContextCountsByState: [],
      },
    },
  };
  const pullRequest = {
    state: "OPEN",
    headRefOid: revision,
    commits: { nodes: [{ commit }] },
  };
  const ctx = {
    run: async (cmd, args) => {
      assert.equal(cmd, "gh");
      assert.ok(args.includes("owner=team"));
      return JSON.stringify({
        data: { repository: { nameWithOwner: repo, pullRequest } },
      });
    },
  };
  const adapter = github({ repo, tokenEnv: null, host: "enterprise.example" });
  assert.equal((await adapter.pull({ pr: 2 }, ctx)).ci, "missing");
  state.state = "SUCCESS";
  assert.equal((await adapter.pull({ pr: 2 }, ctx)).ci, "passed");
  commit.oid = "b".repeat(40);
  await assert.rejects(adapter.pull({ pr: 2 }, ctx), /Inconsistent/);
});
test("GitLab requires the MR head pipeline", async () => {
  const mr = {
    state: "opened",
    sha: revision,
    head_pipeline: { status: "success", sha: "old" },
  };
  const ctx = fixture("gitlab.com", [mr, mr]);
  const adapter = gitlab({ repo: "group/" + repo });
  assert.equal((await adapter.pull({ pr: 1 }, ctx)).ci, "missing");
  mr.head_pipeline.sha = revision;
  assert.equal((await adapter.pull({ pr: 1 }, ctx)).ci, "passed");
});
test("Bitbucket incomplete pages cannot pass", async () => {
  const pr = {
    state: "OPEN",
    source: { commit: { hash: revision } },
    links: { html: { href: "test" } },
  };
  let key = 0;
  const page = (state, extra = {}) => ({
    values: [{ state, key: "k" + key++ }],
    ...extra,
  });
  const next = { next: "https://untrusted.example/next" };
  const adapter = bitbucket({ repo });
  const run = async (rows) => {
    const urls = [];
    const ctx = fixture("api.bitbucket.org", [pr, ...rows]);
    const fetch = ctx.fetch;
    ctx.fetch = (url, opts) => (urls.push(url.href), fetch(url, opts));
    return { ci: (await adapter.pull({ pr: 1 }, ctx)).ci, urls };
  };
  const statuses =
    "https://api.bitbucket.org/2.0/repositories/team/project/commit/" +
    revision +
    "/statuses?pagelen=100&page=";

  // A failure on a later page is found, and each page URL is built locally.
  const failed = await run([
    page("SUCCESSFUL", next),
    page("FAILED", { size: 2 }),
  ]);
  assert.equal(failed.ci, "failed");
  assert.deepEqual(failed.urls.slice(1), [statuses + 1, statuses + 2]);
  assert.equal((await run([page("SUCCESSFUL")])).ci, "passed");

  // Statuses that change while paging, or more than ten pages, stay unknown.
  assert.equal(
    (await run([page("SUCCESSFUL", next), page("SUCCESSFUL", { size: 3 })])).ci,
    "unknown",
  );
  // A status read twice means another one may have been skipped.
  const repeated = page("SUCCESSFUL");
  assert.equal(
    (
      await run([
        { ...repeated, ...next },
        { ...repeated, size: 2 },
      ])
    ).ci,
    "unknown",
  );
  assert.equal(
    (
      await run([
        { values: [{ state: "SUCCESSFUL" }], ...next },
        { values: [{ state: "SUCCESSFUL" }], size: 2 },
      ])
    ).ci,
    "unknown",
  );
  const endless = await run(
    Array.from({ length: 10 }, () => page("SUCCESSFUL", next)),
  );
  assert.equal(endless.ci, "unknown");
  assert.equal(endless.urls.length, 11);
});
// Gitea and Forgejo compute the combined state from the returned page only.
const forgejoPage = (states, extra = {}) => ({
  sha: revision,
  total_count: states.length,
  state:
    ["failure", "pending"].find((v) => states.some((s) => s[1] === v)) ??
    "success",
  statuses: states.length
    ? states.map(([context, status]) => ({ context, status }))
    : null,
  ...extra,
});
async function forgejoCi(pages) {
  const urls = [];
  const rows = [{ state: "open", head: { sha: revision } }, ...pages];
  const inner = fixture("codeberg.org", rows);
  const ctx = {
    fetch: (url, opts) => (urls.push(String(url)), inner.fetch(url, opts)),
  };
  const { ci } = await forgejo({ repo }).pull({ pr: 2 }, ctx);
  return { ci, urls: urls.slice(1) };
}
const passing = (from, count) =>
  Array.from({ length: count }, (_, i) => ["c" + (from + i), "success"]);
test("Forgejo checks are bound to the revision", async () => {
  const one = await forgejoCi([forgejoPage(passing(0, 1)), forgejoPage([])]);
  assert.equal(one.ci, "passed");
  const stale = await forgejoCi([forgejoPage(passing(0, 1), { sha: "old" })]);
  assert.equal(stale.ci, "missing");
  assert.equal((await forgejoCi([forgejoPage([])])).ci, "missing");
});
test("Forgejo reads every commit status page", async () => {
  const failed = await forgejoCi([
    forgejoPage(passing(0, 50)),
    forgejoPage([["c50", "failure"]]),
    forgejoPage([]),
  ]);
  assert.equal(failed.ci, "failed");
  assert.deepEqual(
    failed.urls.map((u) => u.split("/status?")[1]),
    ["limit=50&page=1", "limit=50&page=2", "limit=50&page=3"],
  );
  // A server with a smaller page cap returns short pages that are not the end.
  const short = await forgejoCi([
    forgejoPage(passing(0, 2)),
    forgejoPage([["c2", "pending"]]),
    forgejoPage([]),
  ]);
  assert.equal(short.ci, "pending");
});
test("Forgejo reports incomplete status reads as unknown", async () => {
  // A status that moved between reads shows up twice and hides another.
  const moved = await forgejoCi([
    forgejoPage(passing(0, 2)),
    forgejoPage(passing(1, 1)),
  ]);
  assert.equal(moved.ci, "unknown");
  const endless = await forgejoCi(
    Array.from({ length: 20 }, (_, i) => forgejoPage(passing(i, 1))),
  );
  assert.equal(endless.ci, "unknown");
  assert.equal(endless.urls.length, 20);
  for (const second of [
    forgejoPage(passing(1, 1), { sha: "old" }),
    forgejoPage(passing(1, 1), { statuses: null }),
    forgejoPage([], { total_count: undefined }),
  ]) {
    const got = await forgejoCi([forgejoPage(passing(0, 1)), second]);
    assert.equal(got.ci, "unknown");
  }
});
test("Azure blocks failed commit status", async () => {
  const ctx = fixture("dev.azure.com", [
    { status: "active", lastMergeSourceCommit: { commitId: revision } },
    { value: [{ state: "failed" }] },
  ]);
  assert.equal(
    (await azure({ repo: "org/" + repo }).pull({ pr: 1 }, ctx)).ci,
    "failed",
  );
});
test("network failures do not leak the server body", async () => {
  const ctx = { fetch: async () => new Response("private", { status: 403 }) };
  await assert.rejects(gitlab({ repo }).pull({ pr: 1 }, ctx), {
    message: "Provider HTTP 403",
  });
});
test("forges report base, head and trunk for the stack check", async () => {
  const stack = { readinessChecks: ["stack"] };
  const read = async (create, config, host, rows) => {
    const urls = [];
    const ctx = fixture(host, rows);
    const fetch = ctx.fetch;
    ctx.fetch = (url, opts) => (urls.push(url.pathname), fetch(url, opts));
    const p = await create(config).pull({ pr: 1 }, ctx);
    return { fields: [p.base, p.head, p.trunk], urls };
  };
  // GitLab reads the project's default branch only when the check needs it.
  const mr = {
    state: "opened",
    sha: revision,
    target_branch: "feature-a",
    source_branch: "feature-b",
    head_pipeline: { status: "success", sha: revision },
  };
  const gl = await read(gitlab, { repo, ...stack }, "gitlab.com", [
    mr,
    { default_branch: "main" },
  ]);
  assert.deepEqual(gl.fields, ["feature-a", "feature-b", "main"]);
  assert.equal(gl.urls.at(-1), "/api/v4/projects/team%2Fproject");
  const named = await read(
    gitlab,
    { repo, ...stack, trunk: "main" },
    "gitlab.com",
    [mr],
  );
  assert.equal(named.urls.length, 1);
  assert.equal(
    (await read(gitlab, { repo }, "gitlab.com", [mr])).urls.length,
    1,
  );

  const bb = await read(bitbucket, { repo, ...stack }, "api.bitbucket.org", [
    {
      state: "OPEN",
      source: { commit: { hash: revision }, branch: { name: "b" } },
      destination: { branch: { name: "a" } },
      links: { html: { href: "x" } },
    },
    { mainbranch: { name: "main" } },
    { values: [{ state: "SUCCESSFUL", key: "k" }] },
  ]);
  assert.deepEqual(bb.fields, ["a", "b", "main"]);
  assert.equal(bb.urls[1], "/2.0/repositories/team/project");

  const az = await read(
    azure,
    { repo: "org/" + repo, ...stack },
    "dev.azure.com",
    [
      {
        status: "active",
        targetRefName: "refs/heads/a",
        sourceRefName: "refs/heads/b",
        lastMergeSourceCommit: { commitId: revision },
      },
      { value: [] },
      { defaultBranch: "refs/heads/main" },
    ],
  );
  assert.deepEqual(az.fields, ["a", "b", "main"]);
  assert.equal(az.urls[2], "/org/team/_apis/git/repositories/project");
  // A configured trunk saves the request; Bitbucket and Azure skip it too.
  const bbRows = () => [
    {
      state: "OPEN",
      source: { commit: { hash: revision }, branch: { name: "b" } },
      destination: { branch: { name: "a" } },
      links: { html: { href: "x" } },
    },
    { values: [{ state: "SUCCESSFUL", key: "k" }] },
  ];
  const bbNamed = await read(
    bitbucket,
    { repo, ...stack, trunk: "main" },
    "api.bitbucket.org",
    bbRows(),
  );
  assert.ok(!bbNamed.urls.includes("/2.0/repositories/team/project"));
  const azNamed = await read(
    azure,
    { repo: "org/" + repo, ...stack, trunk: "main" },
    "dev.azure.com",
    [
      {
        status: "active",
        targetRefName: "refs/heads/a",
        lastMergeSourceCommit: { commitId: revision },
      },
      { value: [] },
    ],
  );
  assert.equal(azNamed.urls.length, 2);

  // Forgejo carries the default branch on the base repository.
  const fj = await read(forgejo, { repo, ...stack }, "codeberg.org", [
    {
      state: "open",
      head: { sha: revision, ref: "b" },
      base: { ref: "a", repo: { default_branch: "main" } },
    },
    { state: "success", sha: revision, total_count: 1 },
  ]);
  assert.deepEqual(fj.fields, ["a", "b", "main"]);

  // A failed default-branch read leaves trunk unknown instead of failing.
  const ctx = {
    fetch: async (url) =>
      url.pathname.endsWith("/merge_requests/1")
        ? Response.json(mr)
        : new Response("{}", { status: 403 }),
  };
  const partial = await gitlab({ repo, ...stack }).pull({ pr: 1 }, ctx);
  assert.deepEqual([partial.base, partial.trunk], ["feature-a", undefined]);
  // An aborted call still throws instead of leaving trunk unknown.
  const controller = new AbortController();
  const aborting = {
    signal: controller.signal,
    fetch: async (url) => {
      if (url.pathname.endsWith("/merge_requests/1")) return Response.json(mr);
      controller.abort();
      throw controller.signal.reason;
    },
  };
  await assert.rejects(gitlab({ repo, ...stack }).pull({ pr: 1 }, aborting), {
    name: "AbortError",
  });
  // Only Azure reports full refs; a bare-name forge keeps the name as is.
  const literal = await read(
    gitlab,
    { repo, ...stack, trunk: "main" },
    "gitlab.com",
    [{ ...mr, target_branch: "refs/heads/main" }],
  );
  assert.equal(literal.fields[0], "refs/heads/main");
});
test("GitHub reports base, head and default branch", async () => {
  const commit = {
    oid: revision,
    statusCheckRollup: {
      state: "SUCCESS",
      contexts: {
        checkRunCountsByState: [{ state: "SUCCESS", count: 1 }],
        statusContextCountsByState: [],
      },
    },
  };
  const ctx = {
    run: async (_, args) => {
      assert.match(args.join(" "), /baseRefName headRefName/);
      assert.match(args.join(" "), /defaultBranchRef\{name\}/);
      return JSON.stringify({
        data: {
          repository: {
            nameWithOwner: repo,
            defaultBranchRef: { name: "main" },
            pullRequest: {
              state: "OPEN",
              headRefOid: revision,
              baseRefName: "a",
              headRefName: "b",
              commits: { nodes: [{ commit }] },
            },
          },
        },
      });
    },
  };
  const p = await github({
    repo,
    tokenEnv: null,
    host: "enterprise.example",
  }).pull({ pr: 2 }, ctx);
  assert.deepEqual([p.base, p.head, p.trunk], ["a", "b", "main"]);
});
test("Bitbucket expands the abbreviated head hash before comparing", async () => {
  const pr = {
    state: "OPEN",
    source: { commit: { hash: revision.slice(0, 12) } },
    links: { html: { href: "u" } },
  };
  const statuses = { values: [{ state: "SUCCESSFUL", key: "ci" }], size: 1 };
  const urls = [];
  const inner = fixture("api.bitbucket.org", [
    pr,
    { hash: revision },
    statuses,
  ]);
  const ctx = {
    fetch: (url, opts) => (urls.push(url.pathname), inner.fetch(url, opts)),
  };
  const got = await bitbucket({ repo }).pull({ pr: 2 }, ctx);
  assert.equal(got.revision, revision);
  assert.equal(got.ci, "passed");
  assert.deepEqual(urls.slice(1), [
    "/2.0/repositories/team/project/commit/" + revision.slice(0, 12),
    "/2.0/repositories/team/project/commit/" + revision + "/statuses",
  ]);
  // Anything that is not the same commit in full is refused.
  for (const hash of ["b".repeat(40), revision.slice(0, 12), undefined]) {
    const wrong = fixture("api.bitbucket.org", [pr, { hash }]);
    await assert.rejects(
      bitbucket({ repo }).pull({ pr: 2 }, wrong),
      /full commit hash/,
    );
  }
});

test("Azure reads only the latest status of each context", async () => {
  const requests = fixture("dev.azure.com", [
    {
      lastMergeSourceCommit: { commitId: "a" },
      sourceRefName: "refs/heads/topic",
      targetRefName: "refs/heads/main",
      status: "active",
    },
    { value: [{ state: "succeeded" }] },
    { defaultBranch: "refs/heads/main" },
  ]);
  const urls = [];
  const inner = requests.fetch;
  requests.fetch = (url, options) => {
    urls.push(new URL(url));
    return inner(url, options);
  };
  await azure({ repo: "org/project/repo" }).pull({ pr: 1 }, requests);
  const statuses = urls.find((u) => u.pathname.endsWith("/statuses"));
  assert.equal(statuses.searchParams.get("latestOnly"), "true");
  assert.equal(statuses.searchParams.get("api-version"), "7.1");
});
