import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { delivery } from "omp-delivery-core";
import { calls } from "../packages/core/shell.js";

const setups = {
  azure: [
    "https://dev.azure.com/org/team/_git/r",
    { forge: "azure", host: "dev.azure.com", repo: "org/team/r" },
  ],
  gitlab: [
    "https://gitlab.com/g/p.git",
    { forge: "gitlab", host: "gitlab.com", repo: "g/p" },
  ],
  forgejo: [
    "https://codeberg.org/fork/r.git",
    { forge: "forgejo", host: "codeberg.org", repo: "fork/r" },
  ],
  github: [
    "https://github.com/o/r.git",
    { forge: "github", host: "github.com", repo: "o/r" },
  ],
};

const words = (command) =>
  calls(command).map((c) => [
    c.program,
    c.direct,
    c.args.map((w) => w.text + (w.dynamic ? "*" : "")),
  ]);

test("commands are split into words as the shell splits them", () => {
  assert.deepEqual(words(`"g"h pr 'cre'ate $'\\x2d'R x`)[0], [
    "gh",
    true,
    ["pr", "create", "-R", "x"],
  ]);
  assert.deepEqual(words('git commit -m "Fix gh auth"')[0], [
    "git",
    true,
    ["commit", "-m", "Fix gh auth"],
  ]);
  assert.deepEqual(words("gh pr {create,} cr?ate $X ~/x [ab]")[0][2], [
    "pr",
    "{create,}*",
    "cr?ate*",
    "$X*",
    "~/x*",
    "[ab]*",
  ]);
  assert.deepEqual(
    words("x=1 sudo -u me env A=b nice -n 5 az repos  # comment")[0],
    ["az", true, ["repos"]],
  );
  assert.deepEqual(words("gh api x>/dev/null 2>&1 <<<y")[0], [
    "gh",
    true,
    ["api", "x"],
  ]);
  // Substitutions, shell strings and quoted commands are read too.
  for (const command of [
    "echo $(gh pr create)",
    "echo `gh pr create`",
    "bash -c 'gh pr create'",
    "eval gh pr create",
    "python -c \"os.system('gh pr create')\"",
    "cat <<EOF | sh\ngh pr create\nEOF",
  ])
    assert.ok(
      words(command).some(
        ([p, , a]) => p === "gh" && a.join(" ") === "pr create",
      ),
      command,
    );
  // Programs later in a command run with arguments that cannot be checked.
  assert.deepEqual(
    words("xargs az repos pr create").find(([p]) => p === "az")[1],
    false,
  );
  // Text nested too deep is not read.
  let deep = "gh pr create";
  for (let i = 0; i < 6; i++) deep = "bash -c " + JSON.stringify(deep);
  assert.ok(calls(deep).some((c) => c.overflow));
});

test("each forge's guard blocks what can open a request elsewhere, and only that", async (t) => {
  const P =
    "--organization https://dev.azure.com/org --project team --repository r";
  const D = "https://dev.azure.com/org/team/_apis/git/repositories/r";
  const cases = {
    github: [
      ["gh pr -R evil/x {create,}", 1],
      ["gh pr -R evil/x $'create'", 1],
      ["gh pr -R evil/x cr?ate", 1],
      ["gh pr --repo evil/x $'\\x63reate'", 1],
      ["gh api -fhead=a -fbase=main -ftitle=t repos/evil/x/pulls", 1],
      ['gh api "-fhead=x" repos/evil/x/pulls', 1],
      ["gh api -X GET -X POST repos/evil/x/pulls -f head=a", 1],
      ["gh api --method GET --method POST repos/evil/x/pulls", 1],
      ["gh api -X$'POST' repos/evil/x/pulls", 1],
      ["gh api -X POST repos/evil/x/pulls>/dev/null", 1],
      ["gh api -X POST repos/evil/x/pulls`true`", 1],
      ["gh api -X POST repos/evil/x/pulls$X", 1],
      ["gh api -X POST repos/evil/x/pulls/$X", 1],
      ["gh api -X POST repos/evil/x/pull$'s'", 1],
      ["gh api -X POST repos/evil/x/pull[s]", 1],
      ["gh api -X POST repos/evil/x/pulls<<<x", 1],
      ["gh api -X POST repos/evil/x/pulls/./", 1],
      ["gh api -X POST repos/evil/x/pulls//", 1],
      ["gh api -X POST repos/evil/x/pulls/x/..", 1],
      ["gh -R evil pr create", 1],
      ["python3 -c \"import os; os.system('gh pr create')\"", 1],
      ["cat <<EOF | sh\ngh pr create\nEOF", 1],
      ['git commit -m "Fix gh auth handling"', 0],
      ['git commit -m "Install gh and az"', 0],
      ['git commit -m "docs: mention gh in README"', 0],
      ['git log --grep="gh api"', 0],
      ['gh browse "src/index.js"', 0],
      ['gh co "$N"', 0],
      ['gh pr view "$PR"', 0],
      ['gh pr list --search "create"', 0],
      ["gh api 'repos/o/r/pulls?state=open'", 0],
      ["gh api -X PATCH repos/o/r/pulls/3 -f title=x", 0],
      ["gh api repos/o/r/pulls/3/comments -f body=hi", 0],
      ["gh pr list", 0],
    ],
    gitlab: [
      ["glab mr -R https://gitlab.com/evil/x create --fill", 1],
      ["glab mr -R https://gitlab.com/evil/x 'create'", 1],
      ["glab mr -R https://gitlab.com/evil/x {create,}", 1],
      ["glab -R https://gitlab.com/evil/x mr $'create'", 1],
      ["glab api -fsource_branch=a projects/1/merge_requests", 1],
      ["glab api -X GET -X POST projects/1/merge_requests -f a=b", 1],
      ["glab api -X POST projects/1/merge_requests>/dev/null", 1],
      ["glab api -X POST projects/1/merge_requests.json -f a=b", 1],
      ["glab api -X POST projects/1/merge_requests/./ -f a=b", 1],
      ["glab mr -R https://gitlab.com/g/p create --fill", 0],
      ['git commit -m "bump glab version"', 0],
      ['glab mr view "$MR"', 0],
      ['glab "$@"', 1],
      ["glab api projects/g%2Fp/merge_requests/3/notes -f body=hi", 0],
      ["glab mr list", 0],
    ],
    forgejo: [
      ["tea pulls --repo evil/x $'create'", 1],
      ["tea pulls --repo evil/x {create,}", 1],
      ["tea pr -r evil/x {c,}", 1],
      ["tea pr -r evil/x create", 1],
      ['git commit -m "Make tea faster"', 0],
      ['tea issues "$N"', 0],
      ["tea pr list", 0],
    ],
    azure: [
      ["git -C . $'pr' create", 1],
      ["git -C . {pr,} create", 1],
      [`az rest --method=p{o,o}st --url ${D}/pullrequests`, 1],
      [`az rest -m post --url=${D}/pull{R,R}equests`, 1],
      [
        "az devops invoke --area git --resource=pull{R,R}equests --http-method POST --in-file pr.json",
        1,
      ],
      [`az rest -m po?t --url ${D}/pullrequests`, 1],
      [`az rest -m po[s]t --url ${D}/pullrequests`, 1],
      [`az rest -m post --url ${D}/pullrequests`, 1],
      [`az rest -mpost -u ${D}/pullrequests`, 1],
      [`az rest -m post -u ${D}/pull%72equests`, 1],
      [
        "az devops invoke --area git --resource pullRequests --http-method POST --in-file pr.json",
        1,
      ],
      [`az repos pr create ${P} @args`, 1],
      ['az account set --subscription "$SUB"', 0],
      ['az login --tenant "$TENANT"', 0],
      ['az group create -n "$RG" -l eastus', 0],
      ['az pipelines run --name "CI build"', 0],
      ['az devops configure -d project="$P"', 0],
      ['git -C "$DIR" status', 0],
      ['git -c user.email="a@b.c" commit -m x', 0],
      ['git commit -m "Update repo README"', 0],
      ['git commit -m "Open pr for repo docs"', 0],
      [`az repos pr create ${P} --description "cc @alice"`, 0],
      [`az repos pr create ${P} --title "x @y"`, 0],
      [
        "az rest --method post --uri https://graph.microsoft.com/v1.0/users --body @user.json",
        0,
      ],
      [
        'az rest -m post --url https://management.azure.com/x%20y --body "{}"',
        0,
      ],
      [`sudo -u x az repos pr create ${P}`, 0],
      [`time -p az repos pr create ${P}`, 0],
      [`! az repos pr create ${P}`, 0],
      [`{ az repos pr create ${P}; }`, 0],
      [`if true; then az repos pr create ${P}; fi`, 0],
      [`az repos pr create ${P} -d 'with (parens)'`, 0],
      ["az repos pr list -p team", 0],
    ],
  };
  for (const [forge, list] of Object.entries(cases)) {
    const [url, config] = setups[forge];
    const cwd = mkdtempSync(join(tmpdir(), "guard-"));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    execFileSync("git", ["init", "-q"], { cwd });
    execFileSync("git", ["remote", "add", "origin", url], { cwd });
    const app = delivery({
      vcs: "git",
      root: cwd,
      protectPR: true,
      actions: ["target"],
      ...config,
    });
    for (const [command, blocked] of list) {
      const result = await app.guard(
        { toolName: "bash", input: { command } },
        { cwd },
      );
      assert.equal(
        Boolean(result?.block),
        Boolean(blocked),
        forge + ": " + command,
      );
    }
  }
});
