import { test } from "node:test";
import assert from "node:assert/strict";
import { delivery, Runtime } from "omp-delivery-core";
import registerFabric from "omp-delivery-fabric";
import { create as github } from "omp-delivery-github";
import { create as gitlab } from "omp-delivery-gitlab";
import { create as bitbucket } from "omp-delivery-bitbucket";
import { create as forgejo } from "omp-delivery-forgejo";
import { create as azure } from "omp-delivery-azure";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
test("a missing required provider prevents all writes", async () => {
  const runtime = new Runtime();
  let writes = 0;
  await runtime.install(
    "writer",
    () => ({
      write() {
        writes++;
      },
    }),
    ["write"],
  );
  await assert.rejects(
    runtime.run([
      { provider: "writer", action: "write" },
      { provider: "absent", action: "gate" },
    ]),
  );
  assert.equal(writes, 0);
});
test("a failing mutation is never replayed", async () => {
  const runtime = new Runtime();
  let attempts = 0;
  await runtime.install(
    "writer",
    () => ({
      write() {
        attempts++;
        throw Error("uncertain");
      },
    }),
    ["write"],
  );
  await assert.rejects(runtime.run([{ provider: "writer", action: "write" }]));
  assert.equal(attempts, 1);
});
test("a disabled extension registers no hooks or providers", () => {
  const dir = mkdtempSync(join(tmpdir(), "empty-"));
  const saved = process.env.OMP_DELIVERY_CONFIG;
  try {
    process.env.OMP_DELIVERY_CONFIG = join(dir, "empty.json");
    writeFileSync(process.env.OMP_DELIVERY_CONFIG, "{}");
    registerFabric({
      on: assert.fail,
      events: { on: assert.fail, emit: assert.fail },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
    if (saved === undefined) delete process.env.OMP_DELIVERY_CONFIG;
    else process.env.OMP_DELIVERY_CONFIG = saved;
  }
});
test("target mismatch prevents contacting the forge", async () => {
  const cwd = process.cwd();
  let contacted = false;
  const app = delivery(
    { actions: ["pull"], forge: "github", root: cwd, repo: "me/fork" },
    {
      git: () => ({ origin: () => "github.com/other/fork" }),
      github: () => {
        contacted = true;
        throw Error("Unexpected access");
      },
    },
  );
  await assert.rejects(app.invoke("pull", { pr: 2 }, { cwd }), /pinned/);
  assert.equal(contacted, false);
});
test("vendor-only features stay on their own adapters", async () => {
  const urls = [];
  const ctx = {
    fetch: async (url) => {
      urls.push(url.pathname);
      return Response.json([]);
    },
    run: async (_, args) => {
      urls.push(args.at(-1));
      return "[]";
    },
  };
  const repo = "owner/project";
  for (const [adapter, actions] of [
    [github({ repo }), ["rules", "releases"]],
    [gitlab({ repo }), ["approvals", "pipelines"]],
    [bitbucket({ repo }), ["pipelines", "restrictions"]],
    [forgejo({ repo }), ["reviews", "releases"]],
    [azure({ repo: "org/" + repo }), ["reviewers", "threads"]],
  ]) {
    for (const a of actions) await adapter[a]({ pr: 1 }, ctx);
  }
  assert.equal(urls.length, 10);
  assert.ok(urls.some((x) => x.includes("merge_requests/1/approvals")));
  assert.ok(urls.some((x) => x.endsWith("branch-restrictions")));
  assert.ok(urls.some((x) => x.endsWith("pullrequests/1/reviewers")));
  assert.ok(urls.some((x) => x.endsWith("pullrequests/1/threads")));
});
test("adapters report draft and approval for readiness checks", async () => {
  const urls = [];
  const reply = {
    "/api/v4/projects/owner%2Fproject/merge_requests/1": {
      state: "opened",
      sha: "a",
      draft: true,
      head_pipeline: { sha: "a", status: "success" },
    },
    "/api/v4/projects/owner%2Fproject/merge_requests/1/approvals": {
      approved: false,
    },
  };
  const ctx = {
    fetch: async (url) => {
      urls.push(url.pathname);
      return Response.json(reply[url.pathname]);
    },
  };
  const repo = "owner/project";
  const off = await gitlab({ repo }).pull({ pr: 1 }, ctx);
  assert.equal(off.approved, undefined);
  assert.equal(urls.length, 1);
  const on = await gitlab({ repo, readinessChecks: ["approval"] }).pull(
    { pr: 1 },
    ctx,
  );
  assert.deepEqual([on.draft, on.approved], [true, false]);
  assert.ok(urls.at(-1).endsWith("/merge_requests/1/approvals"));
  // A refused approvals read leaves approval unknown but still reports the MR.
  const refused = {
    fetch: async (url) =>
      url.pathname.endsWith("/approvals")
        ? new Response("{}", { status: 403 })
        : Response.json(reply[url.pathname]),
  };
  const partial = await gitlab({ repo, readinessChecks: ["approval"] }).pull(
    { pr: 1 },
    refused,
  );
  assert.deepEqual([partial.open, partial.approved], [true, undefined]);
});
