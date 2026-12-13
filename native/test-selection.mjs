// Exercise a standalone module outside the workspace using the caller's core.
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { delivery, nativeRepo } from "omp-delivery-core";

const cwd = process.cwd();
const dir = mkdtempSync(join(tmpdir(), "delivery-sdk-"));
const original = process.env.OMP_DELIVERY_HOST_ROOT;
try {
  for (const file of ["index.js", "delivery.node"])
    copyFileSync(new URL(file, import.meta.url), join(dir, file));
  process.env.OMP_DELIVERY_HOST_ROOT = "invalid-relative-root";
  const { providers, standaloneGit } = await import(
    pathToFileURL(join(dir, "index.js")).href
  );
  const git = { ...providers.git };
  const snapshot = async () => {
    const app = delivery(
      { actions: ["snapshot"], cliFallback: false },
      { providers: { git } },
    );
    try {
      return await app.invoke("snapshot", {}, { cwd });
    } finally {
      await app.close();
    }
  };
  // Only Bun discovers OMP. Node should use gix even with a bad host path.
  if (process.versions.bun) {
    await assert.rejects(snapshot, /absolute OMP install/);
  } else {
    assert.equal((await snapshot()).revision, await standaloneGit.head({ cwd }));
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
  assert.equal((await snapshot()).revision, await standaloneGit.head({ cwd }));
  assert.deepEqual(calls, host ? [] : ["root", "head", "tree"]);
} finally {
  if (original === undefined) delete process.env.OMP_DELIVERY_HOST_ROOT;
  else process.env.OMP_DELIVERY_HOST_ROOT = original;
  rmSync(dir, { recursive: true, force: true });
}
