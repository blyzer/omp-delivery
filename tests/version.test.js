import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
