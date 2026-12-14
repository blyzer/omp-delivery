// Exercise a standalone module outside the workspace using the caller's core.
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { delivery, nativeRepo } from "omp-delivery-core";

// The child exits before cleanup so Windows can unload the copied DLL.
const dir = process.argv[2];
if (!dir) {
  const temp = mkdtempSync(join(tmpdir(), "delivery-sdk-"));
  try {
    for (const file of ["index.js", "delivery.node"])
      copyFileSync(new URL(file, import.meta.url), join(temp, file));
    execFileSync(process.execPath, [process.argv[1], temp], {
      stdio: "inherit",
    });
  } finally {
    rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
  }
} else {
  const cwd = process.cwd();
  const original = process.env.OMP_DELIVERY_HOST_ROOT;
  process.env.OMP_DELIVERY_HOST_ROOT = "invalid-relative-root";
  const { providers, standaloneGit } = await import(
    pathToFileURL(join(dir, "index.js")).href
  );
  const git = { ...providers.git };
  const snapshot = async (expected) => {
    const app = delivery(
      { actions: ["snapshot"], cliFallback: false },
      { providers: { git } },
    );
    try {
      if (expected === undefined) {
        await assert.rejects(app.capabilities({ cwd }), /absolute OMP install/);
        await assert.rejects(
          app.invoke("snapshot", {}, { cwd }),
          /absolute OMP install/,
        );
        return;
      }
      const routes = await app.capabilities({ cwd });
      assert.deepEqual(routes.git, {
        root: expected,
        head: expected,
        tree: expected,
        strictStatus: "sdk",
      });
      return await app.invoke("snapshot", {}, { cwd });
    } finally {
      await app.close();
    }
  };
  // Only Bun discovers OMP. Node should use gix even with a bad host path.
  if (process.versions.bun) {
    await snapshot();
  } else {
    assert.equal(
      (await snapshot("standalone")).revision,
      await standaloneGit.head({ cwd }),
    );
  }
  if (original === undefined) delete process.env.OMP_DELIVERY_HOST_ROOT;
  else process.env.OMP_DELIVERY_HOST_ROOT = original;
  const host = await nativeRepo(cwd, "git");
  const calls = [];
  git.standalone = Object.fromEntries(
    Object.entries(standaloneGit).map(([name, fn]) => [
      name,
      (args) => {
        calls.push(name);
        return fn(args);
      },
    ]),
  );
  assert.equal(
    (await snapshot(host ? "omp" : "standalone")).revision,
    await standaloneGit.head({ cwd }),
  );
  assert.deepEqual(calls, host ? [] : ["root", "head", "tree"]);
}
