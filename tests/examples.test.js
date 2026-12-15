import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { delivery } from "omp-delivery-core";

// Every example config must load as written, so a renamed or removed action
// or option shows up here rather than for a user copying the example.
const dir = new URL("../examples/", import.meta.url);
const configs = readdirSync(dir).filter((name) => name.endsWith(".json"));

test("example configs list at least one per forge", () => {
  const forges = new Set(
    configs.map((name) => JSON.parse(readFileSync(new URL(name, dir))).forge),
  );
  for (const forge of ["github", "gitlab", "bitbucket", "forgejo", "azure"])
    assert.ok(forges.has(forge), forge);
});
for (const name of configs) {
  test("example " + name + " loads with every listed action", () => {
    const config = JSON.parse(readFileSync(new URL(name, dir), "utf8"));
    // Examples pin POSIX paths; Windows needs a drive letter to call a
    // path absolute, so substitute one there. The rest is used as written.
    if (config.root && process.platform === "win32") config.root = tmpdir();
    const app = delivery(config);
    try {
      assert.deepEqual(
        app.descriptors.map((d) => d.name).sort(),
        [...config.actions].sort(),
      );
      assert.equal(Boolean(app.guard), Boolean(config.protectPR));
    } finally {
      app.close();
    }
  });
}
