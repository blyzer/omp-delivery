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
  const checks = { values: [{ state: "SUCCESSFUL" }] };
  const ctx = fixture("api.bitbucket.org", [
    pr,
    { ...checks, next: "page2" },
    pr,
    checks,
  ]);
  const adapter = bitbucket({ repo });
  assert.equal((await adapter.pull({ pr: 1 }, ctx)).ci, "unknown");
  assert.equal((await adapter.pull({ pr: 1 }, ctx)).ci, "passed");
});
test("Forgejo checks are bound to the revision", async () => {
  const p = { state: "open", head: { sha: revision } };
  const ctx = fixture("codeberg.org", [
    p,
    { state: "success", sha: revision, total_count: 1 },
  ]);
  assert.equal((await forgejo({ repo }).pull({ pr: 2 }, ctx)).ci, "passed");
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
