import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("failed native installs preserve the existing module", (t) => {
  if (
    process.platform === "linux" &&
    !process.report.getReport().header.glibcVersionRuntime
  )
    return t.skip("prebuilds require glibc");
  const dir = mkdtempSync(join(tmpdir(), "delivery-prebuild-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = join(dir, "prebuilt.mjs");
  copyFileSync(new URL("../native/prebuilt.mjs", import.meta.url), script);
  const installed = join(dir, "delivery.node");
  writeFileSync(installed, "original");
  const run = (action, value) =>
    execFileSync(process.execPath, [script, action, dir, value], {
      encoding: "utf8",
      stdio: "pipe",
    });
  const target = process.platform + "-" + process.arch;
  assert.throws(() => run("pack", "wrong-target"), /pack <directory>/);
  assert.throws(() => run("install", "0".repeat(64)), /ENOENT/);
  const sha = run("pack", target).trim();
  assert.equal(sha, createHash("sha256").update("original").digest("hex"));
  assert.throws(() => run("install", sha.toUpperCase()), /Command failed/);
  writeFileSync(join(dir, "delivery-" + target + ".node"), "modified");
  assert.throws(() => run("install", sha), /SHA-256 mismatch/);
  assert.throws(() => run("install", "abc"), /Usage/);
  assert.equal(readFileSync(installed, "utf8"), "original");
  assert.equal(readdirSync(dir).length, 3);
});
