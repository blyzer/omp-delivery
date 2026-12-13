// Run under Bun with a clean Fabric checkout and its dependencies installed.
import { resolve, join } from "node:path";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
const dir = resolve(process.argv[2]);
const native = process.argv.includes("--native");
process.env.OMP_DELIVERY_HOST_ROOT = "invalid-relative-root";
const { nativeRepo } = await import("omp-delivery-core");
await assert.rejects(nativeRepo(dir, "git"), /absolute OMP install/);
if (native) {
  const { providers, git } = await import("../native/index.js");
  assert.throws(() => providers.git.sdk, /absolute OMP install/);
  process.env.OMP_DELIVERY_HOST_ROOT = dir;
  assert.equal(providers.git.sdk, git);
}
process.env.OMP_DELIVERY_HOST_ROOT = dir;
assert.equal((await nativeRepo(dir, "git")).kind(), "git");
execFileSync(
  process.execPath,
  ["test", "tests/delivery.test.js", "-t", "ignore replacement trees"],
  { stdio: "inherit" },
);
const cwd = mkdtempSync(join(tmpdir(), "host-test-"));
try {
  assert.equal(await nativeRepo(cwd, "jj"), null);
  const file = join(cwd, "config.json");
  writeFileSync(
    file,
    JSON.stringify({ actions: ["snapshot"], cliFallback: !native }),
  );
  process.env.OMP_DELIVERY_CONFIG = file;
  const { loadExtensionFromFactory, importExtensionModule } = await import(
    join(
      dir,
      "node_modules/@oh-my-pi/pi-coding-agent/src/extensibility/extensions/loader.ts",
    )
  );
  const { ActionRegistry } = await import(
    join(dir, "src/core/action-registry.ts")
  );
  const bus = new EventTarget();
  const events = {
    on(name, fn) {
      bus.addEventListener(name, (e) => fn(e.detail));
    },
    emit(name, value) {
      bus.dispatchEvent(new CustomEvent(name, { detail: value }));
    },
  };
  const load = async (id) => {
    const path = native
      ? join(process.cwd(), "native", id + ".js")
      : join(process.cwd(), "packages", id, "index.js");
    const prepared = await importExtensionModule(path);
    assert.ok(prepared.factory, prepared.error);
    return prepared.factory;
  };
  const ext = await loadExtensionFromFactory(await load("omp"), dir, events, {
    pendingProviderRegistrations: [],
  });
  const tool = ext.tools.get("delivery_snapshot").definition;
  const ctx = {
    cwd: dir,
    sessionManager: { getSessionId: () => "host-fixture" },
  };
  const res = await tool.execute("test", {}, undefined, () => {}, ctx);
  assert.equal(res.details.vcs, "git");
  const ref = (name) =>
    execFileSync("git", ["rev-parse", name], {
      cwd: dir,
      encoding: "utf8",
    }).trim();
  assert.equal(res.details.revision, ref("HEAD"));
  assert.equal(res.details.tree, ref("HEAD^{tree}"));
  await loadExtensionFromFactory(await load("fabric"), dir, events, {
    pendingProviderRegistrations: [],
  });
  const registry = new ActionRegistry();
  events.emit("omp-fabric:provider:discover:v1", {
    version: 1,
    register: (p, options) => registry.register(p, options),
  });
  const result = await registry.invoke(
    "delivery.snapshot",
    {},
    {
      cwd: dir,
      extensionContext: ctx,
      update() {},
      parentToolCallId: "parent",
      nestedToolCallId: "nested",
      audits: [],
      maxResultChars: 4096,
      async approve() {},
    },
  );
  console.log("Fabric delivery.snapshot", result);
  assert.deepEqual(result, res.details);
  await registry.close();
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
