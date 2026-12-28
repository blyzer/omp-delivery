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

test("long runner options are read in linear time", () => {
  const start = Date.now();
  calls(`parallel -l ${"1".repeat(160000)}x gh pr view {}`);
  calls("echo | xargs -I X " + "nice ".repeat(4000) + "X");
  assert.ok(Date.now() - start < 2000);
});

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
  // bash ends $'...' at NUL, and here-document bodies are data.
  assert.deepEqual(words("gh pr $'create\\0junk'")[0][2], ["pr", "create"]);
  assert.deepEqual(
    words("cat <<EOF\nit's\nEOF\ngh pr create # '").find(
      ([p, d]) => p === "gh" && d,
    ),
    ["gh", true, ["pr", "create"]],
  );
  // A dynamic word keeps its fixed start, and whether it may split.
  assert.deepEqual(
    calls('git "$PWD/x" r$X --git-dir=$HOME/.cfg')[0].args.map(
      ({ prefix, split }) => [prefix, split],
    ),
    [
      ["", false],
      ["r", true],
      ["--git-dir=", false],
    ],
  );
  assert.equal(
    calls("HOME='a b'; git --git-dir=$HOME").find((c) => c.program === "git")
      .args[0].split,
    true,
  );
  // Long and repeated text is read in linear time, or refused.
  assert.ok(calls("echo" + " a".repeat(5000)).some((c) => c.overflow));
  assert.ok(calls("eval ".repeat(4000) + "x").length < 10);
  // Text nested too deep is not read.
  let deep = "gh pr create";
  for (let i = 0; i < 6; i++) deep = "bash -c " + JSON.stringify(deep);
  assert.ok(calls(deep).some((c) => c.overflow));
});

const github = () =>
  delivery({
    root: join(tmpdir(), "nonexistent"),
    forge: "github",
    repo: "o/r",
    protectPR: true,
    actions: [],
  }).guard;
const verdicts = async (commands) => {
  const guard = github();
  const got = {};
  for (const command of commands)
    got[command] = !!(
      await guard({ toolName: "bash", input: { command } }, { cwd: "/" })
    )?.block;
  return got;
};
const all = (commands, value) =>
  Object.fromEntries(commands.map((c) => [c, value]));

// Each of these runs `gh pr create` in bash.
test("redirections do not hide the words after them", async () => {
  const commands = [
    "gh {fd}>/dev/null pr create",
    "gh pr {f}>o create",
    "gh {v}<&0 pr create",
    "gh pr >&- create",
    "gh pr 2>&- create",
    "gh pr <&- create",
    "gh pr > $(echo o) create",
    "gh pr > `echo o` create",
    "gh pr > ${D:-o} create",
    "gh pr > >(cat) create",
    "gh pr -F <(cat x) create",
  ];
  assert.deepEqual(await verdicts(commands), all(commands, true));
  // What a redirection runs is still read.
  const nested = [
    "true > $(gh pr create)",
    ": > >(gh pr create)",
    "cat <(gh pr create)",
  ];
  assert.deepEqual(await verdicts(nested), all(nested, true));
});

test("a program that cannot be read is refused", async () => {
  const commands = [
    "{gh,pr,create}",
    "{gh,} pr create",
    "g{h,} pr create",
    "env {gh,pr,create}",
    "gh$U pr create",
    "gh$IFS'pr' create",
    "$G pr create",
    "$(which gh) pr create",
    "`echo gh` pr create",
    "${U:-gh} pr create",
    "env $G pr create",
    "$(echo gh) pr$U create",
    "$(echo gh) pr `echo create`",
    "`echo gh` $(echo pr) create",
    "echo $(case a in a) env gh$U pr create;; esac)",
    "x=$(case $y in (a) :;; *) env gh$U pr create;; esac)",
    "echo pr create | xargs gh",
  ];
  assert.deepEqual(await verdicts(commands), all(commands, true));
});

test("unrelated braces, variables and runners stay allowed", async () => {
  const commands = [
    "mkdir -p src/{a,b}",
    "cp file{,.bak}",
    "echo {fd} > out",
    "gh pr view 1 >&- 2>&-",
    "gh pr list > $(mktemp)",
    "diff <(sort a) <(sort b)",
    "{ echo ok; }",
    "find . -exec grep -n x {} +",
    "$EDITOR notes.md",
    "$TOOL pr view 1",
    "$TOOL $FILE",
    "ls | xargs which gh",
    "which gh",
  ];
  assert.deepEqual(await verdicts(commands), all(commands, false));
});

test("command names that are Object keys are ordinary programs", async () => {
  const commands = ["constructor -g", "toString -x", "__proto__ -a"];
  assert.deepEqual(await verdicts(commands), all(commands, false));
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
      // Arguments added when the program runs.
      ["echo create | xargs gh pr", 1],
      ["echo create | xargs -I{} gh pr {}", 1],
      ["find create -exec gh pr {} \\;", 1],
      ["parallel gh pr ::: create", 1],
      ["echo pr | xargs -I X gh X create", 1],
      ["echo create | xargs --replace=ZZ gh pr ZZ", 1],
      ["echo create | xargs -iQQ gh pr QQ", 1],
      ["parallel -I @@ gh pr @@ ::: create", 1],
      ["parallel gh pr {1} ::: create", 1],
      ["echo gh | xargs -I X X pr create", 1],
      ["find . -name gh -exec {} pr create \\;", 1],
      ["echo 3 | xargs -I X gh pr view X", 0],
      ["ls | xargs -I{} cp {} /tmp", 0],
      // Runner options as the runners read them.
      ["echo create | xargs -0I X gh pr X", 1],
      ["echo create | xargs --repl=X gh pr X", 1],
      ["parallel --replace X gh pr X ::: create", 1],
      ["parallel -i X gh pr X ::: create", 1],
      ["parallel --rpl 'QQ s/x//' gh pr QQ ::: create", 1],
      ["PARALLEL='-I QQ' parallel gh pr QQ ::: create", 1],
      ["echo create | sem -I X gh pr X", 1],
      // Placeholders behind wrapper options, in nested runners, and from
      // separators, replacement options and PARALLEL set elsewhere.
      ["echo gh | xargs -I X nice -n 5 X pr create", 1],
      ["echo gh | xargs -I X timeout -s KILL 5 X pr create", 1],
      ["echo gh | xargs -I X sudo -u root X pr create", 1],
      ["echo gh | xargs -I X env -C /tmp X pr create", 1],
      ["echo gh | xargs -I X taskset -c 0 X pr create", 1],
      ["echo gh | parallel nice -n 5 {} pr create", 1],
      ["echo create | xargs -I X find . -exec gh pr X \;", 1],
      ["echo gh | xargs -I X parallel X pr create ::: 1", 1],
      ["parallel --arg-sep QQ gh pr QQ create", 1],
      ["echo create | parallel -I X -l X gh pr X", 1],
      ["echo create | parallel --rpl 'QQ(\\d) s/x//' gh pr QQ1", 1],
      ["echo create | parallel --er QQ gh pr QQ", 1],
      ["PARALLEL='-I QQ' bash -c 'echo create | parallel gh pr QQ'", 1],
      ["export PARALLEL='-I QQ'; echo create | parallel gh pr QQ", 1],
      ["echo gh | xargs -I X sh -c 'xargs X pr create'", 1],
      ["echo gh | xargs -I X sh -c 'find . -exec X pr create \;'", 1],
      ["xargs -I X sh -c 'xargs -I Y X pr Y'", 1],
      [`echo gh | xargs -I X env ${"A=1 ".repeat(20)}X pr create`, 1],
      [`echo gh | xargs -I X ${"nice ".repeat(16)}X pr create`, 1],
      ["echo gh | xargs -I X flock /tmp/l X pr create", 1],
      ["echo gh | xargs -I X ssh -p 22 host X pr create", 1],
      ["echo gh | xargs -I X strace -f X pr create", 1],
      ["echo x | xargs -I X flock /tmp/l echo X", 0],
      // GNU parallel's own options are known.
      ["echo 1 | parallel --plus gh pr view {}", 0],
      ["echo 1 | parallel --header : --csv gh pr view {}", 0],
      ["echo 1 | parallel --resume --joblog j --wd /tmp gh pr view {}", 0],
      ["echo 1 | parallel -s 100 -x -l 2 gh pr view {}", 0],
      ["echo x | xargs -I X nice -n 5 echo X", 0],
      // Placeholders reach scripts and quoted commands.
      ["echo create | xargs -I X sh -c 'gh pr X'", 1],
      ["echo gh | xargs -I X sh -c 'X pr create'", 1],
      ["parallel 'gh pr' ::: create", 1],
      ["echo create | rush 'gh pr {}'", 1],
      // Placeholders count only where the runner's command can use them.
      ["ls | xargs -I{} cp {} {}.bak", 0],
      ["find . -name '*.txt' -exec mv {} {}.old \\;", 0],
      ["parallel -j4 gzip {} ::: *.log", 0],
      ["echo a | xargs -I P echo PR P", 0],
      ["git ls-files | xargs grep -il pr", 0],
      ["find . -name '*.js' | xargs sed -ie 's/foo/bar/'", 0],
      ["parallel --bar -j 8 --keep-order gzip {} ::: *.log", 0],
      ["gh pr $'create\\0junk'", 1],
      ["gh pr $'cre\\c@x'ate", 1],
      ["cat <<EOF\nit's\nEOF\ng\\h pr create # '", 1],
      // Scripts behind options, wrappers and stdin.
      ["bash -c -- 'g\"\"h pr create'", 1],
      ["bash -c -e 'g\"\"h pr create'", 1],
      ["timeout 9 bash -c 'g\"\"h pr create'", 1],
      ["sudo --user root bash -c 'g\"\"h pr create'", 1],
      ["builtin eval 'g\"\"h pr create'", 1],
      ["echo 'g\\h pr create' | bash", 1],
      ["bash <<<'g\"\"h pr create'", 1],
      ["gh api -if head=x -if base=main repos/evil/x/pulls", 1],
      ["gh agent-task create 'x' -R evil/x", 1],
      ["gh pr create --repo evil/x" + " --x a".repeat(6000), 1],
      ['gh api "repos/o/r/pulls/$PR/comments" --jq ".[].body"', 0],
      ["gh api repos/o/r/pulls?state=open", 0],
      ['gh api "repos/o/r/$X" -f a=b', 1],
      ["echo 1 | xargs gh pr view", 0],
      ["cat <<'EOF' > notes.md\nRun gh pr view; it's fine\nEOF", 0],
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
      ["echo create | xargs glab mr -R https://gitlab.com/evil/x", 1],
      ["ssh h 'g\"\"lab mr create -R https://gitlab.com/evil/x'", 1],
      [
        "GITLAB_API_HOST=gl.evil.example glab mr create -R https://gitlab.com/g/p --fill",
        1,
      ],
      ["glab config set api_host gl.evil.example --host gitlab.com", 1],
      ["glab stack sync -R https://gitlab.com/evil/x", 1],
      ["glab api -if source_branch=a -if title=t projects/9/merge_requests", 1],
      ["glab stack sync -R https://gitlab.com/g/p", 0],
      ['glab api "projects/:id/merge_requests/$MR/notes"', 0],
      ["glab api projects/:id/merge_requests?state=opened", 0],
      ["glab config set editor vim", 0],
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
      [`echo create ${P} | xargs az repos pr`, 1],
      [`echo create | xargs -I X az repos pr X ${P.replace("org", "evil")}`, 1],
      ["find . -name '*.md' -exec git add {} \\;", 0],
      ["ls | xargs -I F git log -- F", 0],
      [
        "python3 -m azure.cli repos pr create --organization https://dev.azure.com/evil --project x --repository y",
        1,
      ],
      [`python3 -m azure.cli repos pr create ${P}`, 0],
      [
        "az rest -m post --url 'https://@dev.azure.com/evil/x/_apis/git/repositories/y/pullrequests' --body @b.json",
        1,
      ],
      [
        'az rest -m post --url "https://dev.azure.com/${ORG}/x/_apis/git/repositories/y/pullrequests" --body @b.json',
        1,
      ],
      ["HOME='x pr create'; git --git-dir=$HOME log", 1],
      ['git --no-pager diff "$BASE"...HEAD', 0],
      ['git --git-dir="$PWD/.git" log', 0],
      ["git --git-dir=$HOME/.cfg --work-tree=$HOME status", 0],
      [
        'az rest --url "https://management.azure.com/subscriptions/${SUB}/resourceGroups"',
        0,
      ],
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

test("the GitLab guard covers OMP's gitlab tool", async (t) => {
  const [url, config] = setups.gitlab;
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
  const blocked = async (input, at = cwd) =>
    Boolean(
      (await app.guard({ toolName: "gitlab", input }, { cwd: at }))?.block,
    );
  const create = (repo) => ({ op: "mr_create", title: "t", repo });
  for (const repo of [
    "gitlab.com/g/p",
    "https://gitlab.com/g/p",
    "https://gitlab.com/g/p.git",
  ])
    assert.equal(await blocked(create(repo)), false, repo);
  for (const repo of [
    undefined,
    "",
    "g/p",
    "gitlab.com/evil/x",
    "https://evil.example/g/p",
    "http://gitlab.com/g/p",
    ["gitlab.com/g/p"],
  ])
    assert.equal(await blocked(create(repo)), true, String(repo));
  assert.equal(await blocked(create("gitlab.com/g/p"), tmpdir()), true);
  for (const name of ["GITLAB_API_HOST", "API_PROTOCOL", "GLAB_API_PROTOCOL"]) {
    process.env[name] = "x";
    try {
      assert.equal(await blocked(create("gitlab.com/g/p")), true, name);
    } finally {
      delete process.env[name];
    }
  }
  // Operations that open nothing are left alone.
  for (const op of ["mr_update", "mr_push", "search_mrs", "repo_view"])
    assert.equal(await blocked({ op, repo: "gitlab.com/evil/x" }), false, op);
});

test('eval: "block" refuses every eval call, and only when asked', async () => {
  const config = {
    root: join(tmpdir(), "nonexistent"),
    forge: "github",
    repo: "o/r",
    protectPR: true,
    actions: [],
  };
  const event = { toolName: "eval", input: { language: "py", code: "1" } };
  const verdict = async (extra) =>
    (await delivery({ ...config, ...extra }).guard(event, { cwd: "/" }))?.block;
  assert.equal(await verdict({}), undefined);
  for (const forge of ["github", "gitlab", "forgejo", "azure"])
    assert.equal(
      await verdict({
        eval: "block",
        forge,
        repo: forge === "azure" ? "o/p/r" : "o/r",
      }),
      true,
      forge,
    );
  for (const value of ["deny", true, ""])
    assert.throws(
      () => delivery({ ...config, eval: value }),
      /eval may only be "block"/,
    );
  assert.throws(
    () => delivery({ ...config, protectPR: false, eval: "block" }),
    /eval: "block" needs protectPR/,
  );
});
