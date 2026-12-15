import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { delivery } from "omp-delivery-core";
import { classify, plan, unreleased } from "../packages/core/version.js";

test("conventional commits map to release levels", () => {
  assert.equal(classify("feat: add x"), "minor");
  assert.equal(classify("feat(core): add x"), "minor");
  assert.equal(classify("fix: y"), "patch");
  assert.equal(classify("perf(io): z"), "patch");
  assert.equal(classify("feat!: drop x"), "major");
  assert.equal(classify("refactor(core)!: rename"), "major");
  assert.equal(classify("chore: x", "BREAKING CHANGE: removed y"), "major");
  assert.equal(classify("docs: x"), null);
  assert.equal(classify("Merge branch main"), null);
  assert.equal(classify("feature: not a type"), null);
});
test("the next version follows the highest level", () => {
  assert.deepEqual(plan([1, 2, 3], ["patch", null]).next, "1.2.4");
  assert.deepEqual(plan([1, 2, 3], ["patch", "minor"]).next, "1.3.0");
  assert.deepEqual(plan([1, 2, 3], ["major", "minor"]).next, "2.0.0");
  assert.deepEqual(plan([1, 2, 3], [null]).bump, "none");
  // Below 1.0.0 a breaking change raises the minor version.
  assert.deepEqual(plan([0, 4, 1], ["major"]), {
    bump: "minor",
    next: "0.5.0",
    commits: { total: 1, breaking: 1, features: 0, fixes: 0 },
  });
});
test("the Unreleased section is found and counted", () => {
  const text =
    "# Changelog\n\n## [Unreleased]\n\n- a\n* b\n\n## [1.0.0]\n- c\n";
  assert.deepEqual(unreleased(text), { section: true, entries: 2 });
  assert.deepEqual(unreleased("## Unreleased\n\n## 1.0.0\n- c\n"), {
    section: true,
    entries: 0,
  });
  // Linked headings, a BOM, and lines that are not entries.
  const linked = [
    "\uFEFF## [Unreleased](https://example.invalid/compare/v1...HEAD)",
    "### Added",
    "- one",
    "  - nested",
    "* * *",
    "<!-- - hidden -->",
    "```",
    "- in code",
    "## not a heading",
    "```",
    "- two",
    "## [1.0.0]",
    "- old",
  ].join("\n");
  assert.deepEqual(unreleased(linked), { section: true, entries: 2 });
  assert.deepEqual(unreleased("## [Unreleased][]\n- a\n"), {
    section: true,
    entries: 1,
  });
  assert.deepEqual(unreleased("# Changelog\n## 1.0.0\n"), {
    section: false,
    entries: 0,
  });
});
test("version reads tags and commits from the checkout", async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "version-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 5 }));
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
        "-c",
        "tag.gpgsign=false",
        ...args,
      ],
      { cwd, encoding: "utf8" },
    ).trim();
  const commit = (message) => git("commit", "--allow-empty", "-qm", message);
  git("init", "-q");
  const app = (versioning) =>
    delivery({ root: cwd, actions: ["version"], versioning });
  const version = (instance = app()) => instance.invoke("version", {}, { cwd });

  commit("feat: first");
  const initial = await version();
  assert.deepEqual(
    [initial.tag, initial.current, initial.next, initial.bump],
    [null, null, "0.1.0", "initial"],
  );
  assert.equal(initial.changelog, null);

  git("tag", "v1.2.3");
  git("tag", "v1.10.0-rc.1");
  git("tag", "not-a-version");
  commit("fix: a");
  commit("docs: b");
  writeFileSync(join(cwd, "CHANGELOG.md"), "## Unreleased\n\n- fixed a\n");
  const patch = await version();
  assert.deepEqual(
    [patch.tag, patch.current, patch.next, patch.bump],
    ["v1.2.3", "1.2.3", "1.2.4", "patch"],
  );
  assert.deepEqual(patch.commits, {
    total: 2,
    breaking: 0,
    features: 0,
    fixes: 1,
  });
  assert.deepEqual(
    [patch.changelog.section, patch.changelog.entries],
    [true, 1],
  );

  // The highest version wins over the most recent tag.
  git("tag", "v1.9.0", "HEAD~1");
  commit("feat(api): c\n\nBREAKING CHANGE: removed d");
  const major = await version();
  assert.deepEqual(
    [major.tag, major.next, major.commits.total],
    ["v1.9.0", "2.0.0", 2],
  );

  // A tag on another branch is not reachable from HEAD.
  git("checkout", "-q", "-b", "side", "HEAD~1");
  commit("fix: side");
  git("tag", "v5.0.0");
  git("checkout", "-q", "-");
  assert.equal((await version()).tag, "v1.9.0");

  const plain = await version(app({ tagPrefix: "" }));
  assert.equal(plain.tag, null);
  git("tag", "3.0.0");
  assert.equal((await version(app({ tagPrefix: "" }))).next, "3.0.0");

  for (const bad of [
    { tagPrefix: 1 },
    { initialVersion: "1.0" },
    { initialVersion: ["1.2.3"] },
    { x: 1 },
  ])
    assert.throws(() => app(bad), /versioning/);
  assert.throws(() => app([]), /versioning/);
});
// A temporary repository with an identity and no signing.
function scratch(t) {
  const cwd = mkdtempSync(join(tmpdir(), "version-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 5 }));
  const git = (args, input) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        "-c",
        "commit.gpgsign=false",
        "-c",
        "tag.gpgsign=false",
        ...args,
      ],
      { cwd, encoding: "utf8", input, maxBuffer: 64 * 1024 * 1024 },
    ).trim();
  git(["init", "-q"]);
  const version = (versioning) =>
    delivery({ root: cwd, actions: ["version"], versioning }).invoke(
      "version",
      {},
      { cwd },
    );
  return { cwd, git, version };
}
test("version ignores output settings and odd commit bodies", async (t) => {
  const { git, version } = scratch(t);
  // No commit yet: nothing to plan from, but no failure either.
  const unborn = await version({ initialVersion: "1.0.0" });
  assert.deepEqual([unborn.bump, unborn.next], ["initial", "1.0.0"]);

  git(["commit", "--allow-empty", "-qm", "feat: a"]);
  for (const tag of ["v0.1.0", "v0.2.0", "v0.3.0"]) git(["tag", tag]);
  // Columns would print several tag names on one line.
  git(["config", "column.ui", "always"]);
  git(["config", "log.showSignature", "true"]);
  // A body holding separator characters stays one commit.
  git(["commit", "--allow-empty", "-qm", "docs: a\n\nbody \x1e feat: x \x1f"]);
  // A hyphenated footer is breaking; below 1.0.0 that raises the minor.
  git([
    "commit",
    "--allow-empty",
    "-qm",
    "fix: b\n\nBREAKING-CHANGE: removed c",
  ]);
  const result = await version();
  assert.equal(result.tag, "v0.3.0");
  assert.deepEqual(result.commits, {
    total: 2,
    breaking: 1,
    features: 0,
    fixes: 0,
  });
  assert.deepEqual([result.bump, result.next], ["minor", "0.4.0"]);
});
test("version reads long histories with large bodies", async (t) => {
  const { git, version } = scratch(t);
  // 2100 commits with 3 KB bodies: about 6 MB of messages, more than the
  // 4 MB a single command may print.
  const body = "x".repeat(3000);
  let stream = "";
  for (let i = 1; i <= 2100; i++) {
    const message =
      (i === 2100 ? "feat: last" : "chore: " + i) + "\n\n" + body + "\n";
    stream +=
      "commit refs/heads/main\nmark :" +
      i +
      "\ncommitter T <t@example.invalid> " +
      (1700000000 + i) +
      " +0000\n" +
      "data " +
      Buffer.byteLength(message) +
      "\n" +
      message +
      (i > 1 ? "from :" + (i - 1) + "\n" : "") +
      "\n";
  }
  git(["fast-import", "--quiet"], stream);
  git(["checkout", "-q", "main"]);
  const result = await version();
  assert.equal(result.truncated, true);
  assert.equal(result.commits.total, 2000);
  assert.equal(result.commits.features, 1);
});

let jjFound = true;
try {
  execFileSync("jj", ["--version"], { stdio: "ignore" });
} catch {
  if (process.env.DELIVERY_REQUIRE_JJ === "1")
    throw new Error("JJ required for integration tests");
  jjFound = false;
}
// A JJ repository with an identity; colocate picks the Git layout.
function jjScratch(t, colocate) {
  const parent = mkdtempSync(join(tmpdir(), "version-jj-"));
  t.after(() =>
    rmSync(parent, { recursive: true, force: true, maxRetries: 5 }),
  );
  const cwd = join(parent, "repo");
  const jj = (...args) =>
    execFileSync(
      "jj",
      [
        "--config",
        "user.name=Test",
        "--config",
        "user.email=test@example.invalid",
        "--no-pager",
        "--color",
        "never",
        ...args,
      ],
      { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    ).trim();
  execFileSync(
    "jj",
    ["git", "init", colocate ? "--colocate" : "--no-colocate", cwd],
    { stdio: "pipe" },
  );
  let n = 0;
  // A described change with content, then a new empty working copy.
  const commit = (message) => {
    writeFileSync(join(cwd, "file" + n++), "x");
    jj("commit", "-m", message);
  };
  const version = (options = {}) =>
    delivery({ vcs: "jj", actions: ["version"], ...options }).invoke(
      "version",
      {},
      { cwd },
    );
  return { parent, cwd, jj, commit, version };
}
const summary = (r) => [r.tag, r.next, r.bump, r.commits.total];

test(
  "version reads a JJ checkout without colocated Git",
  { skip: !jjFound },
  async (t) => {
    const { cwd, jj, commit, version } = jjScratch(t, false);
    // Only the root commit: nothing to plan from.
    assert.deepEqual(summary(await version()), [null, "0.1.0", "initial", 0]);

    commit("feat: first");
    commit("docs: second");
    const initial = await version();
    assert.deepEqual(summary(initial), [null, "0.1.0", "initial", 2]);
    assert.equal(initial.commits.features, 1);

    jj("tag", "set", "v1.2.3", "-r", "@-");
    jj("tag", "set", "v1.10.0-rc.1", "not-a-version", "-r", "@-");
    // The backing Git repository does not hold the tag until an export, so
    // the plan must come from JJ's own view.
    const backing = jj("git", "root");
    assert.doesNotMatch(
      execFileSync("git", ["--git-dir", backing, "for-each-ref"], {
        encoding: "utf8",
      }),
      /refs\/tags\/v1\.2\.3/,
    );
    // An empty working copy is not counted.
    assert.deepEqual(summary(await version()), ["v1.2.3", "1.2.3", "none", 0]);

    commit("fix: a");
    writeFileSync(join(cwd, "CHANGELOG.md"), "## Unreleased\n\n- fixed a\n");
    // The working copy now holds content, so it counts, described or not.
    const patch = await version();
    assert.deepEqual(summary(patch), ["v1.2.3", "1.2.4", "patch", 2]);
    assert.deepEqual(
      [patch.current, patch.changelog.path, patch.changelog.entries],
      ["1.2.3", join(realpathSync.native(cwd), "CHANGELOG.md"), 1],
    );
    jj("describe", "-m", "feat(api): b");
    assert.deepEqual(summary(await version()), ["v1.2.3", "1.3.0", "minor", 2]);

    // A breaking-change footer, and a describe-first change with no content.
    jj("commit", "-m", "chore: c\n\nBREAKING CHANGE: removed d");
    jj("describe", "-m", "feat!: not written yet");
    const major = await version();
    assert.deepEqual(summary(major), ["v1.2.3", "2.0.0", "major", 2]);
    assert.deepEqual(major.commits, {
      total: 2,
      breaking: 1,
      features: 0,
      fixes: 1,
    });

    // The highest version wins; a tag on another line of work does not count.
    jj("tag", "set", "v1.9.0", "-r", "@--");
    jj("new", "--no-edit", "-r", "v1.2.3", "-m", "fix: side");
    jj("tag", "set", "v5.0.0", "-r", 'description(substring:"fix: side")');
    const latest = await version();
    assert.deepEqual(summary(latest), ["v1.9.0", "2.0.0", "major", 1]);

    jj("tag", "set", "3.0.0", "-r", "@-");
    assert.equal(
      (await version({ versioning: { tagPrefix: "" } })).tag,
      "3.0.0",
    );
    assert.equal(
      (await version({ versioning: { initialVersion: "1.0.0" } })).next,
      "2.0.0",
    );
  },
);
test(
  "JJ version ignores word wrapping and reads subjects as Git does",
  { skip: !jjFound },
  async (t) => {
    const { parent, cwd, jj, commit } = jjScratch(t, false);
    // jj wraps template output at 80 columns when this is set.
    const config = join(parent, "config.toml");
    writeFileSync(config, "[ui]\nlog-word-wrap = true\n");
    const previous = process.env.JJ_CONFIG;
    process.env.JJ_CONFIG = config;
    t.after(() => {
      if (previous === undefined) delete process.env.JJ_CONFIG;
      else process.env.JJ_CONFIG = previous;
    });
    commit("fix: a");
    jj("tag", "set", "v1.0.0", "-r", "@-");
    // A subject over two lines: Git reads "feat(very-long-scope): add a thing".
    commit("feat(very-long-scope):\nadd a thing\n\nbody " + "x".repeat(120));
    commit("chore: c\n\nsee below\nBREAKING CHANGE: removed d");
    const result = await delivery({ vcs: "jj", actions: ["version"] }).invoke(
      "version",
      {},
      { cwd },
    );
    assert.deepEqual(summary(result), ["v1.0.0", "2.0.0", "major", 2]);
    assert.deepEqual(result.commits, {
      total: 2,
      breaking: 1,
      features: 1,
      fixes: 0,
    });
  },
);
test(
  "JJ and Git plan the same commits the same way",
  { skip: !jjFound },
  async (t) => {
    const { parent, jj, commit } = jjScratch(t, true);
    const cwd = join(parent, "repo");
    const git = (...args) =>
      execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
    const read = (vcs) =>
      delivery({ vcs, actions: ["version"] }).invoke("version", {}, { cwd });
    commit("chore: base");
    const messages = [
      // Git's %s keeps leading whitespace, so these are not features.
      "  feat: a",
      "\tfeat: a",
      "feat:\n  a",
      // A footer counts only after a newline, as Git's --grep reads it.
      "chore: a\rBREAKING CHANGE: x",
      "chore: a\u2028BREAKING CHANGE: x",
      "chore: a\r\nBREAKING CHANGE: x",
      "\n\n  \nfix: a  \r\n \nbody",
      "feat(scope)\n!: a",
      "chore: a\n \nfeat: b",
    ];
    let n = 0;
    for (const message of messages) {
      git("tag", "v1.0." + n++, "HEAD");
      commit(message);
      const [fromGit, fromJj] = [await read("git"), await read("jj")];
      assert.deepEqual(
        [fromJj.tag, fromJj.next, fromJj.commits],
        [fromGit.tag, fromGit.next, fromGit.commits],
        JSON.stringify(message),
      );
    }
  },
);
test("JJ version never reads whole bodies", { skip: !jjFound }, async (t) => {
  const { cwd, jj, commit, version } = jjScratch(t, false);
  commit("fix: base");
  jj("tag", "set", "v1.0.0", "-r", "@-");
  // 5 MB of bodies: more than the 4 MiB a command's output may hold.
  const body = "release note ".repeat(400) + "\n";
  for (let i = 0; i < 12; i++) {
    writeFileSync(join(cwd, "big" + i), "x");
    execFileSync(
      "jj",
      [
        "--config",
        "user.name=Test",
        "--config",
        "user.email=test@example.invalid",
        "describe",
        "--stdin",
      ],
      {
        cwd,
        input: "feat: " + i + "\n\n" + body.repeat(100),
        stdio: ["pipe", "ignore", "ignore"],
      },
    );
    jj("new");
  }
  const result = await version();
  assert.deepEqual(summary(result), ["v1.0.0", "1.1.0", "minor", 12]);
});
test(
  "version reads tags fetched into a JJ clone and colocated checkouts",
  { skip: !jjFound },
  async (t) => {
    const { parent, jj, commit, version } = jjScratch(t, true);
    commit("feat: a");
    // Git tags made outside JJ, including an annotated one.
    const git = (...args) =>
      execFileSync(
        "git",
        [
          "-c",
          "user.name=Test",
          "-c",
          "user.email=test@example.invalid",
          "-c",
          "tag.gpgsign=false",
          ...args,
        ],
        { cwd: join(parent, "repo"), encoding: "utf8" },
      ).trim();
    git("tag", "-a", "-m", "release", "v0.4.0", "HEAD");
    commit("fix!: b");
    const colocated = await version();
    // Below 1.0.0 a breaking change raises the minor version.
    assert.deepEqual(summary(colocated), ["v0.4.0", "0.5.0", "minor", 1]);
    jj("bookmark", "set", "main", "-r", "@-");

    // A clone without colocation keeps fetched tags under refs/jj/.
    const clone = join(parent, "clone");
    execFileSync(
      "jj",
      ["git", "clone", "--no-colocate", join(parent, "repo"), clone],
      { stdio: "pipe" },
    );
    const fetched = await delivery({ vcs: "jj", actions: ["version"] }).invoke(
      "version",
      {},
      { cwd: clone },
    );
    assert.deepEqual(summary(fetched), ["v0.4.0", "0.5.0", "minor", 1]);
  },
);
test("JJ version honours CLI switches and providers", async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "version-jj-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const options of [{ jjCli: false }, { cliFallback: false }]) {
    const app = delivery({ vcs: "jj", actions: ["version"], ...options });
    assert.deepEqual(await app.capabilities({ cwd }), {
      jj: { version: "missing" },
    });
    await assert.rejects(
      app.invoke("version", {}, { cwd }),
      /Missing JJ capability/,
    );
  }
  const value = {
    tag: "v1.0.0",
    current: "1.0.0",
    next: "1.0.1",
    bump: "patch",
    commits: { total: 1, breaking: 0, features: 0, fixes: 1 },
    truncated: false,
    changelog: null,
  };
  const { fromMcp } = await import("omp-delivery-jj");
  const mcp = fromMcp(
    {
      callTool: async ({ name }) => ({
        structuredContent: { value: name === "jj_version" ? value : null },
      }),
    },
    { version: "jj_version" },
  );
  const app = delivery(
    { vcs: "jj", jjCli: false, actions: ["version"] },
    { providers: { jj: { mcp } } },
  );
  assert.deepEqual(await app.invoke("version", {}, { cwd }), value);
  const pinned = delivery({
    vcs: "jj",
    actions: ["version"],
    routes: { jj: { version: "disabled" } },
  });
  assert.deepEqual(await pinned.capabilities({ cwd }), {
    jj: { version: "disabled" },
  });
});

test("the JJ version read is a write-risk tool, Git's is read", async () => {
  const { delivery } = await import("omp-delivery-core");
  const risk = (vcs) =>
    delivery({ vcs, actions: ["version"] }).descriptors.find(
      (d) => d.name === "version",
    ).risk;
  assert.deepEqual([risk("jj"), risk("git")], ["write", "read"]);
});
