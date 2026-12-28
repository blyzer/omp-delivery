// Real temp repo, real claim/verify/readiness; only the forge responses are faked,
// with source.commit.hash at the 12 characters the live API returns.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
const { delivery } = await import("../../../../packages/core/index.js");
for (const len of [40, 12])
  test("bitbucket readiness with a " + len + "-char head", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "bb-")));
    const git = (...a) =>
      execFileSync("git", a, { cwd: root, encoding: "utf8" }).trim();
    git("init", "-q");
    git("config", "user.email", "t@example.invalid");
    git("config", "user.name", "t");
    git("remote", "add", "origin", "https://bitbucket.org/ws/repo.git");
    git("commit", "-q", "--allow-empty", "-m", "x");
    const head = git("rev-parse", "HEAD");
    const app = delivery({
      root,
      forge: "bitbucket",
      repo: "ws/repo",
      stateDir: join(root, "..", root.split("/").at(-1) + "-state"),
      actions: ["claim", "verify", "readiness"],
      checks: [["true"]],
    });
    const json = (b) => ({ ok: true, json: async () => b });
    const fetch = async (url) =>
      String(url).includes("/statuses")
        ? json({ values: [{ state: "SUCCESSFUL", key: "ci" }], size: 1 })
        : String(url).includes("/commit/")
          ? json({ hash: head })
          : json({
              state: "OPEN",
              source: {
                commit: { hash: head.slice(0, len) },
                branch: { name: "b" },
              },
              destination: { branch: { name: "main" } },
              links: { html: { href: "u" } },
            });
    const ctx = (sessionId) => ({ cwd: root, sessionId, fetch });
    await app.invoke("claim", {}, ctx("author"));
    await app.invoke("verify", {}, ctx("reviewer"));
    const r = await app.invoke("readiness", { pr: 1 }, ctx("reviewer"));
    console.log(len, JSON.stringify({ ready: r.ready, blockers: r.blockers }));
    assert.equal(r.ready, true);
  });
