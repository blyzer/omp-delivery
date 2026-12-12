import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "delivery packages "));
const npm = (cwd, ...args) =>
  execFileSync(
    process.execPath,
    [
      process.env.npm_execpath,
      ...args,
      "--offline",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
    ],
    { cwd, encoding: "utf8" },
  );
try {
  const packs = JSON.parse(
    npm(
      process.cwd(),
      "pack",
      "--workspaces",
      "--json",
      "--pack-destination",
      dir,
    ),
  );
  const entries = new Set([
    "omp-delivery-contracts",
    "omp-delivery-core",
    "omp-delivery-omp",
    "omp-delivery-fabric",
  ]);
  const minimal = packs.filter((pkg) => entries.has(pkg.name));
  assert.equal(minimal.length, entries.size);
  writeFileSync(join(dir, "package.json"), JSON.stringify({ private: true }));
  copyFileSync(
    new URL("./package-fixture.mjs", import.meta.url),
    join(dir, "fixture.mjs"),
  );
  for (const [mode, packages] of [
    ["minimal", minimal],
    ["full", packs],
  ]) {
    npm(dir, "install", ...packages.map((pkg) => "./" + pkg.filename));
    execFileSync(process.execPath, ["fixture.mjs", mode], {
      cwd: dir,
      stdio: "inherit",
    });
    console.log(
      "Verified",
      mode,
      "installation with",
      packages.length,
      "tarballs",
    );
  }
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
