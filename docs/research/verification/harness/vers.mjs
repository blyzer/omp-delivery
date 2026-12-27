import fc from "fast-check";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
const { delivery } = await import("../../../../packages/core/index.js");
const msg = fc
  .tuple(
    fc.constantFrom(
      "feat: a",
      "fix: b",
      "perf: c",
      "chore: d",
      "feat!: e",
      "refactor(x)!: f",
      "Feat: g",
      "feat(api): h\ni",
      "docs:j",
      "  fix: lead",
      "wip",
      "fix(a b): k",
    ),
    fc.constantFrom(
      "",
      "",
      "\n\nBREAKING CHANGE: x",
      "\n\nBREAKING-CHANGE: y",
      "\n\nnot BREAKING CHANGE: z",
      "\n\nbody\nfeat: not subject",
    ),
  )
  .map((p) => p.join(""));
const history = fc.array(
  fc.record({
    m: msg,
    tag: fc.option(
      fc.constantFrom("v0.1.0", "v1.2.3", "v10.0.0", "v1.0.0-rc.1", "x"),
      { nil: undefined, freq: 4 },
    ),
  }),
  { minLength: 1, maxLength: 6 },
);
let n = 0;
const r = await fc.check(
  fc.asyncProperty(history, async (h) => {
    n++;
    const root = realpathSync(mkdtempSync(join(tmpdir(), "v-")));
    const env = {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.invalid",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.invalid",
    };
    const git = (...a) =>
      execFileSync("git", a, { cwd: root, env, encoding: "utf8" });
    git("init", "-q");
    const used = new Set();
    h.forEach((c, i) => {
      writeFileSync(join(root, "f" + i), "x");
      git("add", "-A");
      git("commit", "-q", "--cleanup=verbatim", "-m", c.m);
      if (c.tag && !used.has(c.tag)) {
        used.add(c.tag);
        git("tag", c.tag);
      }
    });
    const g = await delivery({ root, actions: ["version"] }).invoke(
      "version",
      {},
      { cwd: root },
    );
    execFileSync("jj", ["git", "init", "--colocate"], {
      cwd: root,
      stdio: "ignore",
    });
    const j = await delivery({ root, vcs: "jj", actions: ["version"] }).invoke(
      "version",
      {},
      { cwd: root },
    );
    rmSync(root, { recursive: true, force: true });
    assert.deepEqual(j, g);
  }),
  { numRuns: 120, seed: 9 },
);
console.log(
  "git vs jj version:",
  r.failed
    ? "DIFFER " +
        JSON.stringify(r.counterexample) +
        " " +
        String(r.errorInstance?.message).slice(0, 600)
    : "agree",
  "histories:",
  n,
);
