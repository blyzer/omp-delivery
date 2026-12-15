import { test } from "node:test";
import assert from "node:assert/strict";
import { stackPlan } from "../packages/core/stack.js";
import { create as github } from "omp-delivery-github";
import { create as gitlab } from "omp-delivery-gitlab";
import { create as bitbucket } from "omp-delivery-bitbucket";
import { create as azure } from "omp-delivery-azure";
import { create as forgejo } from "omp-delivery-forgejo";

const pr = (number, base, head, extra) => ({
  number,
  base,
  head,
  draft: false,
  revision: String(number).repeat(40).slice(0, 40),
  sameRepo: true,
  ...extra,
});
// main <- a (#1) <- b (#2) <- c (#3), plus an unrelated #9 and a fork #7.
const pulls = [
  pr(3, "b", "c"),
  pr(1, "main", "a"),
  pr(2, "a", "b"),
  pr(9, "main", "other"),
  pr(7, "main", "a", { sameRepo: false }),
];

test("a stack is ordered bottom first from any of its PRs", () => {
  for (const start of [1, 2, 3]) {
    const plan = stackPlan({ pulls, trunk: "main", pr: start });
    assert.deepEqual(
      plan.stack.map((p) => p.pr),
      [1, 2, 3],
    );
    assert.equal(plan.next, 1);
    assert.deepEqual(plan.retarget, [{ pr: 2, from: "a", to: "main" }]);
    assert.deepEqual(plan.notes, []);
  }
  assert.deepEqual(stackPlan({ pulls, trunk: "main", pr: 9 }).stack.length, 1);
});

test("forks never chain, and a missing PR or trunk leaves no next step", () => {
  // The fork #7 also has head "a" but is ignored.
  assert.equal(stackPlan({ pulls, trunk: "main", pr: 3 }).next, 1);
  assert.throws(
    () => stackPlan({ pulls, trunk: "main", pr: 7 }),
    /not an open pull request from this repository/,
  );
  const gap = stackPlan({
    pulls: pulls.filter((p) => p.number !== 2),
    trunk: "main",
    pr: 3,
  });
  assert.deepEqual(
    [gap.stack.map((p) => p.pr), gap.next, gap.retarget],
    [[3], null, []],
  );
  assert.match(gap.notes[0], /Branch b under #3 has no open pull request/);
  const unknown = stackPlan({ pulls, pr: 2, truncated: true });
  assert.equal(unknown.next, null);
  assert.deepEqual(unknown.notes, [
    "Only the first page of open pull requests was read",
    "Trunk is unknown; set trunk in the configuration",
  ]);
});

test("branching and duplicate heads are reported, not guessed", () => {
  const forked = stackPlan({
    pulls: [...pulls, pr(4, "a", "d")],
    trunk: "main",
    pr: 1,
  });
  assert.deepEqual(
    forked.stack.map((p) => p.pr),
    [1],
  );
  assert.match(
    forked.notes[0],
    /#1 has more than one pull request on top: #2, #4/,
  );
  // Both #2 and #4 still need retargeting once #1 merges.
  assert.deepEqual(
    forked.retarget.map((r) => r.pr),
    [2, 4],
  );
  const twice = stackPlan({
    pulls: [...pulls, pr(5, "main", "a")],
    trunk: "main",
    pr: 2,
  });
  assert.match(twice.notes[0], /More than one open pull request has head a/);
});

test("a JJ stack is matched to PRs through bookmarks", () => {
  const change = (changeId, bookmarks) => ({
    changeId,
    revision: changeId.repeat(4),
    summary: changeId,
    bookmarks,
  });
  const plan = stackPlan({
    pulls,
    trunk: "main",
    changes: [
      change("kkkk", ["a"]),
      change("llll", ["b"]),
      change("mmmm", []),
      change("nnnn", ["c", "scratch"]),
    ],
  });
  assert.deepEqual(
    plan.changes.map((c) => c.pr),
    [1, 2, null, 3],
  );
  assert.deepEqual(
    plan.stack.map((p) => p.pr),
    [1, 2, 3],
  );
  assert.equal(plan.next, 1);
  const none = stackPlan({
    pulls,
    trunk: "main",
    changes: [change("kkkk", [])],
  });
  assert.deepEqual(
    [none.stack, none.next, none.changes[0].pr],
    [[], null, null],
  );
});

test("each forge lists open pull requests the same way", async () => {
  const read = async (create, config, host, rows) => {
    const urls = [];
    const ctx = {
      fetch: async (url, opts) => {
        assert.equal(url.hostname, host);
        assert.equal(opts.redirect, "error");
        urls.push(url.pathname + url.search);
        return Response.json(rows.shift());
      },
    };
    return { result: await create(config).pulls({}, ctx), urls };
  };
  const repo = "team/project";
  const sha = "a".repeat(40);
  const expect = [
    {
      number: 2,
      base: "a",
      head: "b",
      draft: true,
      revision: sha,
      sameRepo: true,
    },
    {
      number: 3,
      base: "main",
      head: "x",
      draft: false,
      revision: sha,
      sameRepo: false,
    },
  ];

  const gh = (number, base, head, draft, owner) => ({
    number,
    draft,
    base: { ref: base, repo: { full_name: repo, default_branch: "main" } },
    head: { ref: head, sha, repo: owner && { full_name: owner } },
  });
  const g = await read(
    github,
    { repo, tokenEnv: "TOKEN_X" },
    "api.github.com",
    [
      [
        gh(2, "a", "b", true, "Team/Project"),
        gh(3, "main", "x", false, "fork/project"),
      ],
    ],
  ).catch((e) => e);
  // GitHub needs its token present for authenticated REST.
  assert.match(String(g), /Missing configured GitHub token/);
  process.env.TOKEN_X = "t";
  try {
    const ok = await read(
      github,
      { repo, tokenEnv: "TOKEN_X" },
      "api.github.com",
      [
        [
          gh(2, "a", "b", true, "Team/Project"),
          gh(3, "main", "x", false, "fork/project"),
        ],
      ],
    );
    assert.deepEqual(ok.result, {
      pulls: expect,
      truncated: false,
      trunk: "main",
    });
    assert.deepEqual(ok.urls, [
      "/repos/team/project/pulls?state=open&per_page=100",
    ]);
  } finally {
    delete process.env.TOKEN_X;
  }

  const mr = (iid, base, head, draft, source) => ({
    iid,
    target_branch: base,
    source_branch: head,
    draft,
    sha,
    source_project_id: source,
    target_project_id: 1,
  });
  const gl = await read(gitlab, { repo }, "gitlab.com", [
    [mr(2, "a", "b", true, 1), mr(3, "main", "x", false, 9)],
    { default_branch: "main" },
  ]);
  assert.deepEqual(gl.result, {
    pulls: expect,
    truncated: false,
    trunk: "main",
  });
  assert.deepEqual(gl.urls, [
    "/api/v4/projects/team%2Fproject/merge_requests?state=opened&per_page=100&order_by=created_at",
    "/api/v4/projects/team%2Fproject",
  ]);
  const named = await read(gitlab, { repo, trunk: "main" }, "gitlab.com", [[]]);
  assert.deepEqual([named.urls.length, named.result.trunk], [1, undefined]);

  const bbItem = (id, base, head, draft, source) => ({
    id,
    draft,
    source: {
      branch: { name: head },
      commit: { hash: sha },
      repository: { full_name: source },
    },
    destination: { branch: { name: base }, repository: { full_name: repo } },
  });
  const bb = await read(bitbucket, { repo }, "api.bitbucket.org", [
    {
      values: [
        bbItem(2, "a", "b", true, repo),
        bbItem(3, "main", "x", false, "fork/project"),
      ],
      next: "https://api.bitbucket.org/next",
    },
    { mainbranch: { name: "main" } },
  ]);
  assert.deepEqual(bb.result, {
    pulls: expect,
    truncated: true,
    trunk: "main",
  });
  assert.deepEqual(bb.urls, [
    "/2.0/repositories/team/project/pullrequests?state=OPEN&pagelen=50",
    "/2.0/repositories/team/project",
  ]);

  const fj = await read(forgejo, { repo }, "codeberg.org", [
    [gh(2, "a", "b", true, repo), gh(3, "main", "x", false, "fork/project")],
  ]);
  assert.deepEqual(fj.result, {
    pulls: expect,
    truncated: false,
    trunk: "main",
  });
  assert.deepEqual(fj.urls, [
    "/api/v1/repos/team/project/pulls?state=open&limit=50",
  ]);

  const az = (id, base, head, draft, fork) => ({
    pullRequestId: id,
    targetRefName: "refs/heads/" + base,
    sourceRefName: "refs/heads/" + head,
    isDraft: draft,
    lastMergeSourceCommit: { commitId: sha },
    ...(fork ? { forkSource: { repository: {} } } : {}),
  });
  const azr = await read(azure, { repo: "org/team/project" }, "dev.azure.com", [
    { value: [az(2, "a", "b", true, false), az(3, "main", "x", false, true)] },
    { defaultBranch: "refs/heads/main" },
  ]);
  assert.deepEqual(azr.result, {
    pulls: expect,
    truncated: false,
    trunk: "main",
  });
  assert.deepEqual(azr.urls, [
    "/org/team/_apis/git/repositories/project/pullrequests?searchCriteria.status=active&$top=100&api-version=7.1",
    "/org/team/_apis/git/repositories/project?api-version=7.1",
  ]);
});

test("stackPlan runs through Delivery for Git and JJ", async (t) => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { execFileSync } = await import("node:child_process");
  const { delivery } = await import("omp-delivery-core");
  const cwd = mkdtempSync(join(tmpdir(), "plan-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q"], { cwd });
  execFileSync(
    "git",
    ["remote", "add", "origin", "git@github.com:team/r.git"],
    {
      cwd,
    },
  );
  const base = {
    root: cwd,
    forge: "github",
    repo: "team/r",
    actions: ["stackPlan"],
  };
  const forge = {
    github: () => ({ pulls: () => ({ pulls, truncated: false }) }),
  };
  const ctx = { cwd };

  const git = delivery({ ...base, vcs: "git", trunk: "main" }, forge);
  const descriptor = git.descriptors.find((d) => d.name === "stackPlan");
  assert.deepEqual(
    [descriptor.risk, descriptor.inputSchema.required],
    ["network", undefined],
  );
  assert.equal((await git.invoke("stackPlan", { pr: 3 }, ctx)).next, 1);
  await assert.rejects(
    git.invoke("stackPlan", {}, ctx),
    /Pass pr to plan a Git stack/,
  );
  // Without a configured trunk the forge's default branch is used.
  const fromForge = delivery(
    { ...base, vcs: "git" },
    {
      github: () => ({
        pulls: () => ({ pulls, truncated: false, trunk: "main" }),
      }),
    },
  );
  assert.equal((await fromForge.invoke("stackPlan", { pr: 2 }, ctx)).next, 1);

  const rows = [
    {
      changeId: "nnnn",
      revision: "n",
      summary: "c",
      bookmarks: ["c"],
      trunk: false,
    },
    {
      changeId: "llll",
      revision: "l",
      summary: "b",
      bookmarks: ["b"],
      trunk: false,
    },
    {
      changeId: "kkkk",
      revision: "k",
      summary: "a",
      bookmarks: ["a"],
      trunk: false,
    },
    {
      changeId: "zzzz",
      revision: "z",
      summary: "base",
      bookmarks: ["main"],
      trunk: true,
    },
  ];
  let stack = rows;
  const jj = delivery(
    { ...base, vcs: "jj", trunk: "main" },
    {
      ...forge,
      jj: () => ({
        origin: () => "github.com/team/r",
        stack: () => stack,
      }),
    },
  );
  const plan = await jj.invoke("stackPlan", {}, ctx);
  assert.deepEqual(
    [plan.changes.map((c) => [c.changeId, c.pr]), plan.next],
    [
      [
        ["kkkk", 1],
        ["llll", 2],
        ["nnnn", 3],
      ],
      1,
    ],
  );
  stack = "text from the CLI";
  await assert.rejects(
    jj.invoke("stackPlan", {}, ctx),
    /native JJ stack provider/,
  );
});
