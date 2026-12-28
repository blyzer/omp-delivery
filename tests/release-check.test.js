import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { alreadyPublished, releaseProblems } from "../scripts/release-check.js";

function workspace(root, packages) {
  const dir = mkdtempSync(join(tmpdir(), "release-"));
  writeFileSync(join(dir, "package.json"), JSON.stringify(root));
  for (const [name, pkg] of Object.entries(packages)) {
    mkdirSync(join(dir, "packages", name), { recursive: true });
    writeFileSync(
      join(dir, "packages", name, "package.json"),
      JSON.stringify(pkg),
    );
  }
  return dir;
}

const good = () =>
  workspace(
    { version: "1.2.0" },
    {
      a: { name: "a", version: "1.2.0" },
      b: { name: "b", version: "1.2.0", dependencies: { a: "1.2.0", x: "^9" } },
    },
  );

test("a consistent workspace passes, with the tag required", () => {
  assert.deepEqual(
    releaseProblems(good(), { tags: ["v1.2.0"], requireTag: true }),
    [],
  );
  assert.deepEqual(releaseProblems(good()), []);
});

test("a missing or different tag fails a real publish", () => {
  assert.deepEqual(
    releaseProblems(good(), { tags: ["v1.1.0"], requireTag: true }),
    ["HEAD is not tagged v1.2.0"],
  );
  assert.deepEqual(releaseProblems(good(), { requireTag: true }), [
    "HEAD is not tagged v1.2.0",
  ]);
});

test("version drift and loose internal pins are reported", () => {
  const dir = workspace(
    { version: "1.2.0" },
    {
      a: { name: "a", version: "1.1.0" },
      b: { name: "b", version: "1.2.0", peerDependencies: { a: "^1.2.0" } },
    },
  );
  assert.deepEqual(releaseProblems(dir), [
    "a is 1.1.0, expected 1.2.0",
    "b pins a@^1.2.0, expected 1.2.0",
  ]);
});

test("prerelease versions are accepted", () => {
  const dir = workspace(
    { version: "1.2.0-rc.1" },
    { a: { name: "a", version: "1.2.0-rc.1" } },
  );
  assert.deepEqual(
    releaseProblems(dir, { tags: ["v1.2.0-rc.1"], requireTag: true }),
    [],
  );
  assert.deepEqual(
    releaseProblems(
      workspace({ version: "1.2" }, { a: { name: "a", version: "1.2" } }),
    ),
    ["Root version 1.2 is not x.y.z or x.y.z-prerelease"],
  );
});

test("the repository itself is consistent", () => {
  assert.deepEqual(
    releaseProblems(fileURLToPath(new URL("..", import.meta.url))),
    [],
  );
});

test("a resumed publish skips only the same content", () => {
  const view = (status, stdout) => ({ status, stdout });
  const state = (v) => alreadyPublished("a@1.0.0", "sha512-x", v);
  assert.equal(state(view(0, '"sha512-x"')), true);
  assert.equal(state(view(0, "")), false);
  assert.equal(state(view(1, '{"error":{"code":"E404"}}')), false);
  assert.throws(() => state(view(0, '"sha512-y"')), /different content/);
  assert.throws(
    () => state(view(1, '{"error":{"code":"E500"}}')),
    /Cannot read/,
  );
  assert.throws(() => state(view(1, "not json")), /Cannot read/);
});
