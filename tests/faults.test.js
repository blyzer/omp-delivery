import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { workspace } from "omp-delivery-jj";
import { delivery, Runtime } from "omp-delivery-core";

const CHILD = fileURLToPath(new URL("helpers/fault-fs.js", import.meta.url));

function repo(t) {
  const root = mkdtempSync(join(tmpdir(), "fault-"));
  const state = root + "-state";
  t.after(() =>
    [root, state].forEach((p) =>
      rmSync(p, { recursive: true, force: true, maxRetries: 5 }),
    ),
  );
  const git = (...args) => execFileSync("git", args, { cwd: root });
  git("init", "-q");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "x",
  );
  return { root, state };
}
// Null when the child was killed before it answered.
function run(r, action, session, at = 0, mode = "none") {
  const p = spawnSync(
    process.execPath,
    [CHILD, r.root, r.state, action, session, String(at), mode],
    { encoding: "utf8" },
  );
  return p.stdout.trim() ? JSON.parse(p.stdout) : null;
}
const files = (r, suffix) =>
  existsSync(r.state)
    ? readdirSync(r.state).filter((f) => f.endsWith(suffix))
    : [];

for (const [action, session] of [
  ["claim", "author"],
  ["verify", "reviewer"],
])
  for (const mode of ["kill-before", "kill-after", "enospc"])
    test(`a fault during ${action} (${mode}) leaves usable evidence`, (t) => {
      for (let at = 1; ; at++) {
        assert.ok(at < 30, "the action never finished");
        const r = repo(t);
        if (action === "verify") run(r, "claim", "author");
        const first = run(r, action, session, at, mode);
        if (first?.result && first.calls < at) break;
        for (const f of files(r, ".json"))
          JSON.parse(readFileSync(join(r.state, f), "utf8"));
        const ready = run(r, "freshness", "reviewer").result?.ready;
        // Only a finished verification may report ready.
        if (action === "claim") assert.equal(ready, false, "at " + at);
        const locked = files(r, ".lock").length > 0;
        const retry = run(r, action, session);
        if (locked) assert.match(retry.error, /Evidence is locked by .*\.lock/);
        else assert.ok(retry.result, `at ${at}: ${retry.error}`);
      }
    });

test("an unreadable record names the file and the way out", (t) => {
  const r = repo(t);
  run(r, "claim", "author");
  writeFileSync(join(r.state, files(r, ".json")[0]), "");
  for (const action of ["freshness", "claim"])
    assert.match(
      run(r, action, "author").error,
      /Unreadable evidence record .*\.json: delete it/,
    );
});

test("a record is not trusted beyond what it can show", async (t) => {
  const r = repo(t);
  run(r, "claim", "author");
  run(r, "verify", "reviewer");
  const file = join(r.state, files(r, ".json")[0]);
  const record = JSON.parse(readFileSync(file, "utf8"));
  const blockers = (change) => {
    writeFileSync(file, JSON.stringify({ ...record, ...change }));
    return run(r, "freshness", "reviewer").result.blockers;
  };
  assert.deepEqual(blockers({}), []);
  assert.deepEqual(blockers({ verifier: record.author }), [
    "no-independent-verifier",
  ]);
  assert.deepEqual(blockers({ author: undefined }), [
    "no-independent-verifier",
  ]);
  // A record dated ahead of the clock has no age, so an age limit expires it.
  const app = delivery({
    root: r.root,
    stateDir: r.state,
    actions: ["freshness"],
    checks: [[process.execPath, "-e", "0"]],
    maxAgeMs: 60_000,
  });
  const aged = async (timestamp) => {
    writeFileSync(file, JSON.stringify({ ...record, timestamp }));
    return (await app.invoke("freshness", {}, { cwd: r.root })).blockers;
  };
  assert.deepEqual(await aged(Date.now()), []);
  assert.deepEqual(await aged(Date.now() + 3_600_000), ["expired"]);
});

test("a failed JJ workspace leaves no directory behind", async (t) => {
  const r = repo(t);
  const parent = mkdtempSync(join(tmpdir(), "parent-"));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  for (const add of [async () => false, async () => Promise.reject("boom")]) {
    await assert.rejects(
      workspace({ cwd: r.root }, parent, {
        sdk: { add, forget: async () => true, root: async () => r.root },
      }),
    );
    assert.deepEqual(readdirSync(parent), []);
  }
});

test("a provider that fails to load is loaded again on the next call", async () => {
  const runtime = new Runtime();
  let loads = 0;
  await runtime.install(
    "p",
    async () => {
      if (++loads === 1) throw new Error("transient");
      return { a: async () => "ok" };
    },
    ["a"],
  );
  const steps = [{ provider: "p", action: "a" }];
  await assert.rejects(runtime.run(steps), /transient/);
  assert.deepEqual(await runtime.run(steps), ["ok"]);
  assert.deepEqual(await runtime.run(steps), ["ok"]);
  assert.equal(loads, 2);
});
