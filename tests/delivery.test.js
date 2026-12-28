import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtempSync, rmSync, writeFileSync, unlinkSync } from "node:fs";
import { Runtime, delivery } from "omp-delivery-core";
import {
  maxStackDepth,
  project,
  remote,
  stackDepth,
} from "omp-delivery-contracts";
import { provider } from "omp-delivery-fabric";

function repo(t) {
  const cwd = mkdtempSync(join(tmpdir(), "delivery-"));
  const stateDir = mkdtempSync(join(tmpdir(), "certs-"));
  t.after(() =>
    [cwd, stateDir].forEach((p) =>
      rmSync(p, { recursive: true, force: true, maxRetries: 5 }),
    ),
  );
  const git = (...args) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd, encoding: "utf8" },
    ).trim();
  git("init", "-q");
  git("remote", "add", "origin", "git@github.com:fork/r.git");
  git("remote", "add", "upstream", "https://github.com/parent/r");
  git("config", "remote.upstream.gh-resolved", "base");
  git("commit", "--allow-empty", "-qm", "first");
  const config = {
    root: cwd,
    stateDir,
    forge: "github",
    repo: "fork/r",
    checks: [
      [
        process.execPath,
        "-e",
        'process.exit(require("fs").existsSync(".git/fail")?1:0)',
      ],
    ],
    actions: [
      "claim",
      "verify",
      "readiness",
      "freshness",
      "target",
      "snapshot",
    ],
  };
  return { cwd, config, git };
}

test("protect only the pinned fork, including when gh prefers upstream", async (t) => {
  const { cwd, config, git } = repo(t);
  const app = delivery({ ...config, actions: [], protectPR: true });
  assert.equal(app.descriptors.length, 0);
  const guard = (repo) =>
    app.guard(
      { toolName: "github", input: { op: "pr_create", repo } },
      { cwd },
    );
  for (const name of [undefined, "parent/r", "other/r"])
    assert.ok((await guard(name)).block);
  assert.equal(await guard("github.com/fork/r"), undefined);
  const bash = (command) =>
    app.guard({ toolName: "bash", input: { command } }, { cwd });
  for (const command of [
    "gh pr create --fill",
    "gh pr new --fill",
    "gh -R fork/r pr create",
    "gh pr -R fork/r create",
    "gh pr --repo=fork/r new",
    "env GH_TOKEN=x gh pr create",
    "command gh pr create",
    "sudo /usr/bin/gh pr create",
    "echo `gh pr create`",
    "bash -c 'gh pr create --fill'",
    "git push &&\\\n  gh pr create",
    "gh \\\n  pr create",
    // A second call on the same line is checked too.
    "gh pr list; gh pr create",
    "gh pr list && gh api -X POST repos/parent/r/pulls",
    "gh api repos/parent/r/pulls -f head=me:x -f base=main",
    "gh api -X POST repos/parent/r/pulls --input pr.json",
    "gh api --method=POST repos/parent/r/pulls",
    // The shell drops quotes and backslashes in the command name.
    '"gh" pr create',
    "'gh' pr create",
    "g\\h pr create",
    "gh api graphql -f query='mutation { createPullRequest(input: {}) { clientMutationId } }'",
    // Separators inside quoted values must not end the call early.
    "gh api graphql -f query='mutation($r:ID!){createPullRequest(input:{repositoryId:$r}){pullRequest{url}}}'",
    'gh api -f title="fix (x)" -f head=a -f base=main repos/parent/r/pulls',
    'gh api -f body="a;b" repos/parent/r/pulls',
    "gh api -f x=1 repos/parent/r/pulls;echo",
  ])
    assert.ok((await bash(command))?.block, command);
  for (const command of [
    "gh pr list",
    "gh pr view 3",
    "gh pr checks 3",
    "gh api repos/fork/r/pulls/3/comments",
    "gh api repos/fork/r/pulls/3",
    // Listing pull requests through gh api is a read.
    "gh api repos/fork/r/pulls",
    "gh api 'repos/fork/r/pulls?state=open'",
    "gh api -X GET repos/fork/r/pulls -f state=open",
    "gh repo create",
    "mygh pr create",
    "echo gh",
  ])
    assert.equal(await bash(command), undefined, command);
  git("remote", "set-url", "--push", "origin", "git@github.com:parent/r.git");
  assert.ok((await guard("fork/r")).block);
  git("remote", "remove", "origin");
  assert.ok((await guard("fork/r")).block);
  assert.equal(delivery({ actions: [] }).guard, null);
});
test("protect GitLab merge requests to the pinned project only", async (t) => {
  const { cwd, config, git } = repo(t);
  git("remote", "set-url", "origin", "https://gitlab.com/fork/r.git");
  const app = delivery({
    ...config,
    forge: "gitlab",
    actions: [],
    protectPR: true,
  });
  const run = (command) =>
    app.guard({ toolName: "bash", input: { command } }, { cwd });
  const pinned = "https://gitlab.com/fork/r";
  for (const command of [
    "glab mr create --fill",
    "glab mr new --fill",
    "glab -R https://gitlab.com/parent/r mr create --fill",
    "glab mr create -R https://gitlab.com/parent/r --fill",
    // Bare and host-prefixed paths are ambiguous to glab.
    "glab mr create -R fork/r",
    "glab mr create --repo=gitlab.com/fork/r",
    "GITLAB_HOST=evil.example glab mr create -R fork/r",
    // pflag keeps the last -R, including one inside a cluster.
    `glab mr create -R ${pinned} -R https://gitlab.com/parent/r`,
    `glab mr create -R ${pinned} -yR https://gitlab.com/parent/r`,
    "glab mr create -R" + pinned,
    "glab mr create -R=" + pinned,
    `glab mr create -R ${pinned} \\\n  -R https://gitlab.com/parent/r`,
    // Expansions cannot be checked.
    "glab mr create -R $REPO",
    'glab mr create -R "$(echo fork/r)"',
    // The target can be replaced or restored without -R.
    `glab mr create -R ${pinned} --target-project parent/r`,
    `glab mr create -R ${pinned} --target-project=123`,
    `glab mr create -R ${pinned} --recover`,
    // glab api can open a merge request without -R.
    "glab api projects/fork%2Fr/merge_requests -f source_branch=x -f target_branch=main",
    "glab api -X POST projects/123/merge_requests --input mr.json",
    "glab mr list; glab api -X POST projects/123/merge_requests",
    "glab api graphql -f query='mutation { mergeRequestCreate(input: {}) { errors } }'",
    "'glab' api --method=POST projects/1/merge_requests",
    "glab api graphql -f query='mutation($p:ID!){mergeRequestCreate(input:{projectPath:$p}){errors}}'",
    'glab api -f title="fix (x)" -f source_branch=a projects/1/merge_requests',
    // Wrappers and substitutions are still seen.
    `"glab" mr create -R https://gitlab.com/parent/r`,
    "gl\\ab mr create -R https://gitlab.com/parent/r",
    "env GITLAB_TOKEN=x glab mr create",
    "command glab mr create",
    "echo `glab mr create -R https://gitlab.com/parent/r`",
    "bash -c 'glab mr create'",
    "git push && GITLAB_TOKEN=x /usr/bin/glab mr create",
    `glab mr create -R ${pinned} --fill; glab mr create --fill`,
  ])
    assert.ok((await run(command))?.block, command);
  for (const command of [
    `glab mr create -R ${pinned} --fill`,
    `glab mr create --repo=${pinned}.git`,
    `glab mr create --repo '${pinned}/' --fill`,
    `glab -R ${pinned} mr new`,
    `GITLAB_HOST=evil.example glab mr create -R ${pinned}`,
    `glab mr create --fill \\\n  -R ${pinned}`,
    // --head only picks the source project; the target stays -R.
    `glab mr create -R ${pinned} --head https://gitlab.com/other/r`,
    "glab mr list",
    "glab api projects/fork%2Fr/merge_requests",
    "glab api -X GET projects/fork%2Fr/merge_requests -f state=opened",
    "glab api projects/fork%2Fr/merge_requests/3/notes -f body=hi",
    "gh pr create --fill",
    "echo glab",
    "myglab mr create",
  ])
    assert.equal(await run(command), undefined, command);
  assert.equal(
    await app.guard(
      { toolName: "github", input: { op: "pr_create", repo: "x/y" } },
      { cwd },
    ),
    undefined,
  );
  git(
    "remote",
    "set-url",
    "--push",
    "origin",
    "https://gitlab.com/parent/r.git",
  );
  assert.ok((await run(`glab mr create -R ${pinned}`)).block);
  const hosted = delivery({
    ...config,
    forge: "gitlab",
    host: "gitlab.example",
    actions: [],
    protectPR: true,
  });
  git("remote", "set-url", "origin", "https://gitlab.example/fork/r.git");
  git(
    "remote",
    "set-url",
    "--push",
    "origin",
    "https://gitlab.example/fork/r.git",
  );
  const onHost = (command) =>
    hosted.guard({ toolName: "bash", input: { command } }, { cwd });
  assert.ok((await onHost(`glab mr create -R ${pinned}`)).block);
  assert.ok((await onHost("glab mr create -R gitlab.example/fork/r")).block);
  assert.equal(
    await onHost("glab mr create -R https://gitlab.example/fork/r"),
    undefined,
  );
  // A ( inside quotes or after $ ends the parsed segment early, so a later
  // -R would be missed; such calls are refused.
  for (const command of [
    `glab mr create -R https://gitlab.example/fork/r --title "a (b" -R https://gitlab.example/parent/r`,
    `glab mr create -R https://gitlab.example/fork/r --title $(echo x) -R https://gitlab.example/parent/r`,
    `glab mr create -R https://gitlab.example/fork/r --title a\\;b -R https://gitlab.example/parent/r`,
    // Anything that could add words to the call.
    `glab mr create -R https://gitlab.example/fork/r $EXTRA`,
    `glab mr create -R https://gitlab.example/fork/r {-R,https://gitlab.example/parent/r}`,
    "echo -R https://gitlab.example/parent/r | xargs glab mr create -R https://gitlab.example/fork/r",
    "bash -c 'glab mr create -R https://gitlab.example/fork/r'",
  ])
    assert.ok((await onHost(command))?.block, command);
  assert.throws(
    () =>
      delivery({ ...config, forge: "bitbucket", actions: [], protectPR: true }),
    /GitHub, GitLab, Forgejo or Azure/,
  );
});
test("refuse Forgejo pull requests opened with tea", async (t) => {
  const { cwd, config, git } = repo(t);
  git("remote", "set-url", "origin", "https://codeberg.org/fork/r.git");
  const app = delivery({
    ...config,
    forge: "forgejo",
    actions: [],
    protectPR: true,
  });
  const run = (command) =>
    app.guard({ toolName: "bash", input: { command } }, { cwd });
  for (const command of [
    // tea's host comes from a login that the command cannot pin.
    "tea pulls create --repo fork/r --head x --title t",
    "tea pr create --login codeberg --repo fork/r --head x",
    "tea pull create -l codeberg -r fork/r --head x",
    "tea pr c -r fork/r --head x",
    "tea --debug pr create",
    "tea pr create",
    "tea pr create --agit --topic x",
    "GITEA_INSTANCE_URL=https://codeberg.org GITEA_TOKEN=x tea pr create -r fork/r",
    // Wrappers and quoted names.
    '"tea" pr create -r fork/r',
    "te\\a pr create",
    "env XDG_CONFIG_HOME=/tmp tea pr create",
    "command tea pulls create",
    "echo `tea pr create`",
    "bash -c 'tea pr create'",
    "git push && /usr/bin/tea pr create",
    "tea pr list; tea pr create",
    "tea pr create \\\n  --repo fork/r",
    // tea api POSTs whenever a body is given.
    "tea api /repos/fork/r/pulls -f title=t -f head=x -f base=main",
    "tea api -X POST repos/{owner}/{repo}/pulls -d @pr.json",
    "tea api --method=POST /repos/fork/r/pulls",
    "tea api -X=POST /repos/fork/r/pulls",
    "tea api /repos/fork/r/pulls -F draft=true",
    "tea api '/repos/fork/r/pulls' --data '{\"title\":\"x (y)\"}'",
    "'tea' api -X POST /repos/fork/r/pulls",
    "tea api -X POST $ENDPOINT -d @pr.json",
  ])
    assert.ok((await run(command))?.block, command);
  for (const command of [
    "tea pr list",
    "tea pulls",
    "tea pr 3",
    "tea pr checkout 3",
    "tea api /repos/fork/r/pulls",
    "tea api -X GET /repos/fork/r/pulls",
    "tea api /repos/fork/r/pulls/3/reviews -f body=hi",
    "gh pr create --fill",
    "glab mr create",
    "echo tea",
    "mytea pr create",
  ])
    assert.equal(await run(command), undefined, command);
  assert.equal(
    await app.guard(
      { toolName: "github", input: { op: "pr_create", repo: "x/y" } },
      { cwd },
    ),
    undefined,
  );
});
test("protect Azure pull requests to the pinned repository only", async (t) => {
  const { cwd, config, git } = repo(t);
  git("remote", "set-url", "origin", "https://dev.azure.com/org/team/_git/r");
  const app = delivery({
    ...config,
    forge: "azure",
    repo: "org/team/r",
    actions: [],
    protectPR: true,
  });
  const run = (command) =>
    app.guard({ toolName: "bash", input: { command } }, { cwd });
  const org = "https://dev.azure.com/org";
  const pinned = `--organization ${org} --project team --repository r`;
  for (const command of [
    // Missing values fall back to git detection or az devops defaults.
    "az repos pr create --source-branch x",
    `az repos pr create --org ${org} --project team`,
    `az repos pr create --org ${org} -r r`,
    "az repos pr create -p team -r r --detect false",
    // Wrong organization, project or repository.
    "az repos pr create --org https://dev.azure.com/evil -p team -r r",
    `az repos pr create --org ${org} -p other -r r`,
    `az repos pr create --org ${org} -p team -r fork`,
    "az repos pr create --org https://evil.visualstudio.com -p team -r r",
    `az repos pr create --org ${org}/team -p team -r r`,
    // argparse keeps the last value, accepts prefixes and attached values.
    `az repos pr create ${pinned} -r upstream`,
    `az repos pr create ${pinned} --repo upstream`,
    `az repos pr create ${pinned} --organization=https://dev.azure.com/evil`,
    `az repos pr create ${pinned} --orga https://dev.azure.com/evil`,
    `az repos pr create ${pinned} -pother`,
    `az repos pr create ${pinned} -yr upstream`,
    `az repos pr create ${pinned} \\\n  -r upstream`,
    // Expansions and file values cannot be checked.
    "az repos pr create --org $ORG -p team -r r",
    `az repos pr create --org ${org} -p team -r "$(echo r)"`,
    `az repos pr create --org ${org} -p team -r @repo.txt`,
    // A quoted or escaped separator does not hide a later flag.
    `az repos pr create ${pinned} --title "a (b" -r upstream`,
    `az repos pr create ${pinned} --title "a; b" -r upstream`,
    `az repos pr create ${pinned} --title a\\;b -r upstream`,
    // Anything that could add words to the call.
    `az repos pr create ${pinned} $EXTRA`,
    `az repos pr create ${pinned} {-r,upstream}`,
    `az repos pr create ${pinned} --title "$T"`,
    `echo -r upstream | xargs az repos pr create ${pinned}`,
    `bash -c 'az repos pr create ${pinned}'`,
    `find . -exec az repos pr create ${pinned} {} +`,
    // Wrappers, quoted names and the git aliases.
    `"az" repos pr create ${pinned} -r upstream`,
    `a\\z repos pr create ${pinned} -r upstream`,
    "env AZURE_DEVOPS_EXT_PAT=x az repos pr create",
    "echo `az repos pr create`",
    "bash -c 'az repos pr create'",
    `az repos pr create ${pinned}; az repos pr create -r upstream`,
    `git pr create ${pinned}`,
    "git repo pr create",
    // REST calls that can open a pull request.
    "az devops invoke --area git --resource pullRequests --route-parameters project=team repositoryId=r --http-method POST --in-file pr.json",
    "az devops invoke --area git --resource $RES --http-method POST --in-file pr.json",
    "az rest --method post --url https://dev.azure.com/org/team/_apis/git/repositories/r/pullrequests?api-version=7.1 --body @pr.json",
    "'az' rest -m POST -u https://dev.azure.com/org/team/_apis/git/repositories/r/pullRequests",
  ])
    assert.ok((await run(command))?.block, command);
  for (const command of [
    `az repos pr create ${pinned}`,
    `az repos pr create --org ${org}/ -p team -r r --source-branch x --target-branch main`,
    `az repos pr create --organization=${org} --project=team --repository=r`,
    `az repos pr create ${pinned} --title "fix (x)"`,
    // An attached short value is read as argparse reads it.
    `az repos pr create --org ${org} -pteam -r r`,
    // Quoted names and values run the same program with the same words.
    `"az" repos pr create ${pinned} --description "cc @alice"`,
    `{ az repos pr create ${pinned}; }`,
    `sudo -u x az repos pr create ${pinned}`,
    'az account set --subscription "$SUB"',
    'az group create -n "$RG" -l eastus',
    'git -C "$DIR" status',
    'git commit -m "Open pr for repo docs"',
    'git commit -m "Pin az cli version"',
    `az repos pr create --org '${org}' -p "team" -r r --detect true --title "fix x"`,
    `AZURE_DEVOPS_EXT_PAT=x az repos pr create ${pinned} \\\n  --draft`,
    "az repos pr list",
    "az repos pr show --id 3",
    "az devops invoke --area git --resource pullRequests --route-parameters project=team repositoryId=r",
    "az rest --url https://dev.azure.com/org/team/_apis/git/repositories/r/pullrequests",
    "gh pr create --fill",
    "tea pr create",
    "echo az",
    "baz repos pr create",
  ])
    assert.equal(await run(command), undefined, command);
  git(
    "remote",
    "set-url",
    "--push",
    "origin",
    "https://dev.azure.com/org/team/_git/upstream",
  );
  assert.ok((await run(`az repos pr create ${pinned}`)).block);
});
test("guards read flags, subcommands and endpoints as the shell and server do", async (t) => {
  const { cwd, config, git } = repo(t);
  const P =
    "--organization https://dev.azure.com/org --project team --repository r";
  const forges = {
    azure: [
      "https://dev.azure.com/org/team/_git/r",
      "org/team/r",
      [
        `az repos pr create ${P} "-r" upstream`,
        `az repos pr create ${P} \\-r upstream`,
        `az repos pr create ${P} ""-r upstream`,
        `az repos pr create ${P} "--org=https://dev.azure.com/evil"`,
        `az repos pr create ${P} --description "line" "-r" x`,
        `echo --org=https://dev.azure.com/evil | az repos pr create ${P} @-`,
        "az rest -u @url.txt -m post -b @b.json",
        "az devops invoke --area git --resource @res --http-method POST --in-file pr.json",
        "az rest -mpost -u https://dev.azure.com/org/team/_apis/git/repositories/r/pullrequests",
        "az rest -m post -u https://dev.azure.com/org/_apis/git/repositories/r/pull%72equests",
        "az repos pr $'create' --org https://dev.azure.com/evil -p a -r b",
        "az repos pr {create,}",
        "C=create; az repos pr $C",
        "az repos pr cr?ate",
        "git pr $'create'",
      ],
      [`az repos pr create ${P} --title "fix x"`, 'git commit -m "$MSG"'],
    ],
    gitlab: [
      "https://gitlab.com/g/p.git",
      "g/p",
      [
        'glab mr create -R https://gitlab.com/g/p "-R" https://gitlab.com/evil/p',
        "glab mr create -R https://gitlab.com/g/p '--repo=https://gitlab.com/evil/p'",
        'glab mr create -R https://gitlab.com/g/p "--target-project" evil/p',
        "glab mr $'create' -R evil",
        "glab api -X POST projects/1/merge_requests#x -f a=b",
      ],
      ["glab api projects/g%2Fp/merge_requests/3/notes -f body=hi"],
    ],
    forgejo: [
      "https://codeberg.org/fork/r.git",
      "fork/r",
      [
        "tea pr $'create'",
        "tea pr {create,}",
        "tea $'pr' create",
        "tea api -X POST /repos/o/r/pulls#x -d @pr.json",
        "tea api -X POST /repos/o/r/pull%73 -d @pr.json",
        "tea api -X POST /repos/o/r/pulls/. -d @pr.json",
      ],
      ["tea pr list"],
    ],
    github: [
      "https://github.com/o/r.git",
      "o/r",
      ["gh pr {create,}", "gh api -X POST repos/o/r/pulls#x -f a=b"],
      ["gh api 'repos/o/r/pulls?state=open'", 'gh pr view "$N"'],
    ],
  };
  for (const [forge, [url, pin, blocked, allowed]] of Object.entries(forges)) {
    git("remote", "set-url", "origin", url);
    const host = new URL(url).host;
    const app = delivery({
      ...config,
      forge,
      host,
      repo: pin,
      actions: [],
      protectPR: true,
    });
    for (const [command, want] of [
      ...blocked.map((x) => [x, true]),
      ...allowed.map((x) => [x, false]),
    ]) {
      const result = await app.guard(
        { toolName: "bash", input: { command } },
        { cwd },
      );
      assert.equal(Boolean(result?.block), want, forge + ": " + command);
    }
  }
});

test("identity and time-bounded reuse require a live matching pull", async (t) => {
  const { cwd, config, git } = repo(t);
  let ci = "passed",
    head = git("rev-parse", "HEAD");
  const app = delivery(
    { ...config, treeSafe: true, reuseMaxAgeMs: 60000 },
    { github: () => ({ pull: () => ({ open: true, ci, revision: head }) }) },
  );
  const invoke = (a, sessionId = "author") =>
    app.invoke(a, { pr: 1 }, { cwd, sessionId });
  assert.equal((await invoke("readiness")).ready, false);
  await invoke("claim");
  await assert.rejects(invoke("claim", "other"));
  await assert.rejects(invoke("verify"));
  await invoke("verify", "reviewer");
  assert.equal((await invoke("readiness")).ready, true);
  git("commit", "--allow-empty", "-qm", "second");
  assert.equal((await invoke("readiness")).ready, false);
  head = git("rev-parse", "HEAD");
  assert.equal((await invoke("freshness")).ready, false);
  assert.equal((await invoke("readiness")).reused, true);
  ci = "pending";
  assert.equal((await invoke("readiness")).ready, false);
  ci = "passed";
  writeFileSync(join(cwd, "file"), "edit");
  await assert.rejects(invoke("readiness"), /Dirty/);
  git("add", "file");
  git("commit", "-qm", "different");
  head = git("rev-parse", "HEAD");
  assert.equal((await invoke("readiness")).ready, false);
  await invoke("claim");
  await invoke("verify", "reviewer");
  writeFileSync(join(cwd, ".git/fail"), "");
  await assert.rejects(invoke("verify", "reviewer"));
  unlinkSync(join(cwd, ".git/fail"));
  assert.equal((await invoke("readiness")).ready, false);
});
test("dirty verification cannot issue a certificate", async (t) => {
  const { cwd, config } = repo(t);
  const app = delivery({
    ...config,
    checks: [[process.execPath, "-e", 'require("fs").writeFileSync("x","x")']],
  });
  await app.invoke("claim", {}, { cwd, sessionId: "a" });
  await assert.rejects(
    app.invoke("verify", {}, { cwd, sessionId: "b" }),
    /changed/,
  );
});
test("independent provider tools cannot spoof the verifier via arguments", async (t) => {
  const { config, cwd } = repo(t);
  const p = provider(config);
  const ctx = {
    cwd,
    extensionContext: { sessionManager: { getSessionId: () => "host" } },
  };
  await p.invoke("claim", {}, ctx);
  await assert.rejects(p.invoke("verify", { sessionId: "fake" }, ctx));
  await p.close();
});
test("replacement leaves an in-flight pipeline with its original implementation", async () => {
  const runtime = new Runtime();
  let finish, start;
  const running = new Promise((r) => (start = r));
  const wait = new Promise((r) => (finish = r));
  const events = [];
  await runtime.install(
    "x",
    () => ({
      async read() {
        start();
        await wait;
        return 1;
      },
      close() {
        events.push("closed");
      },
    }),
    ["read"],
  );
  const step = { provider: "x", action: "read" };
  const old = runtime.run([step, step]);
  await running;
  await assert.rejects(runtime.install("x", () => ({}), ["read"]));
  await runtime.install("x", () => ({ read: () => 2 }), ["read"]);
  assert.deepEqual(events, []);
  assert.deepEqual(await runtime.run([step]), [2]);
  finish();
  assert.deepEqual(await old, [1, 1]);
  assert.deepEqual(events, ["closed"]);
  await runtime.disable("x");
  await assert.rejects(runtime.run([step]));
});
test("disabled providers stay unloaded and failed gates stop subsequent actions", async () => {
  const runtime = new Runtime();
  await runtime.install(
    "x",
    () => ({
      gate: () => ({ passed: false }),
      write() {
        assert.fail();
      },
    }),
    ["gate", "write"],
  );
  const steps = ["gate", "write"].map((action) => ({ action, provider: "x" }));
  assert.equal((await runtime.run(steps)).length, 1);
  await assert.rejects(runtime.run(steps, { signal: AbortSignal.abort() }));
  const app = delivery({ actions: [] }, { git: () => assert.fail() });
  await assert.rejects(app.invoke("snapshot", {}, {}));
});
test("normalizes SSH and rejects ambiguous remotes", () => {
  assert.equal(remote("ssh://git@github.com:22/a/b.git"), "github.com/a/b");
  assert.equal(remote("https://github.com:22/a/b"), "github.com/a/b");
  assert.equal(remote("git@github.com:a/b.git"), "github.com/a/b");
  assert.equal(remote("git@github.com:22/a/b"), "github.com/22/a/b");
  for (const url of [
    "file:///tmp/r",
    "https://github.com/a/../r",
    "git@github.com:a/b\ngit@github.com:b/c",
  ])
    assert.throws(() => remote(url));
});
let jj = true;
try {
  execFileSync("jj", ["--version"], { stdio: "ignore" });
} catch {
  if (process.env.DELIVERY_REQUIRE_JJ === "1")
    throw new Error("JJ required for integration tests");
  jj = false;
}
test(
  "pure Jujutsu separates changes from commit IDs",
  { skip: !jj },
  async (t) => {
    const cwd = mkdtempSync(join(tmpdir(), "delivery-jj-"));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    const cmd = (...args) => execFileSync("jj", args, { cwd, stdio: "pipe" });
    cmd("git", "init", "--no-colocate", ".");
    cmd("git", "remote", "add", "origin", "https://github.com/fork/r.git");
    const app = delivery({
      vcs: "jj",
      actions: [
        "snapshot",
        "origin",
        "operations",
        "workspaces",
        "stack",
        "bookmarks",
        "status",
        "diff",
      ],
    });
    const invoke = (a) => app.invoke(a, {}, { cwd });
    const first = await invoke("snapshot");
    writeFileSync(join(cwd, "changed"), "text");
    const next = await invoke("snapshot");
    assert.equal(first.changeId, next.changeId);
    assert.notEqual(first.revision, next.revision);
    assert.equal(await invoke("origin"), "github.com/fork/r");
    for (const a of [
      "operations",
      "workspaces",
      "stack",
      "bookmarks",
      "status",
      "diff",
    ])
      await invoke(a);
  },
);

test(
  "JJ workspace lease keeps the checkout after release",
  { skip: !jj },
  async (t) => {
    const parent = mkdtempSync(join(tmpdir(), "jj-leases-"));
    t.after(() => rmSync(parent, { recursive: true, force: true }));
    const cwd = join(parent, "source");
    execFileSync("jj", ["git", "init", "--no-colocate", cwd], {
      stdio: "pipe",
    });
    const { workspace } = await import("omp-delivery-jj");
    await assert.rejects(workspace({ cwd }, cwd));
    const lease = await workspace({ cwd }, parent);
    const list = () =>
      execFileSync("jj", ["workspace", "list"], { cwd, encoding: "utf8" });
    assert.ok(list().includes(lease.name));
    writeFileSync(join(lease.cwd, "keep"), "x");
    await Promise.all([lease.release(), lease.release()]);
    assert.ok(!list().includes(lease.name));
    assert.equal(
      (await import("node:fs")).readFileSync(join(lease.cwd, "keep"), "utf8"),
      "x",
    );
  },
);
test("a partial delivery pipeline can be replaced without loading unrelated modules", async () => {
  const { installPipeline } = await import("omp-delivery-core");
  const r = new Runtime();
  const steps = [
    { provider: "local", action: "status" },
    { provider: "local", action: "snapshot" },
  ];
  for (const name of ["first", "second"]) {
    await installPipeline(
      r,
      "local",
      { actions: ["status", "snapshot"] },
      {
        git: () => ({ status: () => name, snapshot: () => ({ name }) }),
        github: () => assert.fail(),
      },
    );
    assert.deepEqual(await r.run(steps), [name, { name }]);
  }
  await r.close();
});

test("legacy Git imports share the core adapter and ignore replacement trees", async (t) => {
  const legacy = await import("omp-delivery-git");
  const builtIn = await import("omp-delivery-core/git");
  assert.equal(legacy.create, builtIn.create);
  const { cwd, git } = repo(t);
  const original = git("rev-parse", "HEAD^{tree}");
  writeFileSync(join(cwd, "different"), "replacement");
  git("add", "different");
  const alternate = git("commit-tree", git("write-tree"), "-m", "alternate");
  git("replace", "HEAD", alternate);
  assert.notEqual(git("rev-parse", "HEAD^{tree}"), original);
  if (process.versions.bun && process.env.OMP_DELIVERY_HOST_ROOT) {
    const { nativeRepo } = await import("omp-delivery-core");
    const handle = (await nativeRepo(cwd, "git")).asGit();
    const head = await handle.headSha();
    assert.equal(head, git("rev-parse", "HEAD"));
    // OMP 19.6 bindings follow the replacement; Delivery must detect it.
    assert.equal(await handle.refExists("refs/replace/" + head), true);
  }
  assert.equal((await legacy.create().snapshot({}, { cwd })).tree, original);
});

test(
  "explicit JJ selection reads colocated changes",
  { skip: !jj },
  async (t) => {
    const { cwd } = repo(t);
    execFileSync("jj", ["git", "init", "--colocate", "."], {
      cwd,
      stdio: "pipe",
    });
    writeFileSync(join(cwd, "added"), "colocated-content\n");
    const app = delivery({ vcs: "jj", actions: ["snapshot", "diff"] });
    assert.equal((await app.invoke("snapshot", {}, { cwd })).vcs, "jj");
    assert.match(await app.invoke("diff", {}, { cwd }), /colocated-content/);
  },
);
test("opt-in readiness checks block drafts and missing approvals", async (t) => {
  const { cwd, config } = repo(t);
  let pull;
  const app = (readinessChecks) =>
    delivery(
      { ...config, readinessChecks },
      { github: () => ({ pull: () => pull }) },
    );
  const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd })
    .toString()
    .trim();
  const strict = app(["draft", "approval"]);
  const invoke = (a, sessionId = "author") =>
    strict.invoke(a, { pr: 1 }, { cwd, sessionId });
  await invoke("claim");
  await invoke("verify", "reviewer");
  const blockers = async (fields) => {
    pull = { open: true, ci: "passed", revision: head, ...fields };
    return (await invoke("readiness")).blockers;
  };
  assert.deepEqual(await blockers({ draft: false, approved: true }), []);
  assert.deepEqual(await blockers({ draft: true, approved: false }), [
    "draft",
    "not-approved",
  ]);
  assert.deepEqual(await blockers({}), ["draft-unknown", "approval-unknown"]);
  // Without the option, the same pull is ready.
  pull = { open: true, ci: "passed", revision: head, draft: true };
  const plain = app(undefined);
  assert.equal(
    (await plain.invoke("readiness", { pr: 1 }, { cwd })).ready,
    true,
  );
  for (const bad of ["draft", ["merged"], [1]])
    assert.throws(() => app(bad), /readinessChecks/);
});
test("the stack check blocks PRs that do not target trunk", async (t) => {
  const { cwd, config } = repo(t);
  let pull;
  const app = (extra) =>
    delivery(
      { ...config, readinessChecks: ["stack"], ...extra },
      { github: () => ({ pull: () => pull }) },
    );
  const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd })
    .toString()
    .trim();
  const forge = app({});
  await forge.invoke("claim", { pr: 1 }, { cwd, sessionId: "author" });
  await forge.invoke("verify", { pr: 1 }, { cwd, sessionId: "reviewer" });
  const result = async (instance, fields) => {
    pull = { open: true, ci: "passed", revision: head, ...fields };
    return instance.invoke("readiness", { pr: 1 }, { cwd });
  };
  const onTrunk = await result(forge, { base: "main", trunk: "main" });
  assert.deepEqual([onTrunk.blockers, onTrunk.base], [[], "main"]);
  assert.deepEqual(
    (await result(forge, { base: "feature-a", trunk: "main" })).blockers,
    ["stacked"],
  );
  assert.deepEqual((await result(forge, { base: "main" })).blockers, [
    "stack-unknown",
  ]);
  assert.deepEqual((await result(forge, { trunk: "main" })).blockers, [
    "stack-unknown",
  ]);
  // A configured trunk wins over the forge's default branch.
  assert.deepEqual(
    (
      await result(app({ trunk: "release" }), {
        base: "release",
        trunk: "main",
      })
    ).blockers,
    [],
  );
  assert.deepEqual(
    (
      await result(app({ trunk: "refs/heads/main" }), {
        base: "main",
        trunk: "dev",
      })
    ).blockers,
    [],
  );
  // Surrounding spaces in the configured trunk are ignored.
  assert.deepEqual(
    (await result(app({ trunk: " main " }), { base: "main" })).blockers,
    [],
  );
  for (const trunk of ["", "  ", 3])
    assert.throws(() => app({ trunk }), /trunk/);
});

test("only the JJ stack action takes a depth", async (t) => {
  const { cwd } = repo(t);
  const base = { root: cwd, forge: "github", repo: "fork/project" };
  const jjApp = delivery({ ...base, vcs: "jj", actions: ["stack", "status"] });
  const schema = (app, name) =>
    app.descriptors.find((d) => d.name === name).inputSchema;
  assert.equal(schema(jjApp, "stack").properties.depth.maximum, 1000);
  assert.deepEqual(schema(jjApp, "status").properties, {});
  await assert.rejects(
    jjApp.invoke("status", { depth: 5 }, { cwd }),
    /Depth is only accepted by the JJ stack action/,
  );
  await assert.rejects(
    jjApp.invoke("stack", { depth: 0 }, { cwd }),
    /Stack depth must be an integer/,
  );
});

test("stack depth and repository paths are bounded", () => {
  assert.equal(stackDepth(1), 1);
  assert.equal(stackDepth(maxStackDepth), maxStackDepth);
  for (const x of [0, maxStackDepth + 1, 1.5, "2"])
    assert.throws(() => stackDepth(x), /Stack depth/);
  assert.equal(project("a/b/c"), "a/b/c");
  for (const x of ["a", "/a/b", "a/b/", "a/../b", "a/./b", "a b/c", 1])
    assert.throws(() => project(x), /Invalid repository path/);
});
