import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

if (process.versions.bun || process.release?.name !== "node")
  throw new Error("Run native/prebuilt.mjs with Node.js (recommended Node 24)");

const root = fileURLToPath(new URL(".", import.meta.url));
const target = process.platform + "-" + process.arch;
if (!/^(linux|darwin|win32)-(arm64|x64)$/.test(target))
  throw new Error("Unsupported native target " + target);
if (
  process.platform === "linux" &&
  !process.report?.getReport?.()?.header?.glibcVersionRuntime
)
  throw new Error("Linux prebuilds require glibc");

const name = "delivery-" + target + ".node";
const destination = join(root, "delivery.node");
const [command, directory, expected, ...extra] = process.argv.slice(2);
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

if (command === "pack" && directory && expected === target && !extra.length) {
  const bytes = readFileSync(destination);
  writeFileSync(join(directory, name), bytes, { flag: "wx" });
  console.log(digest(bytes));
} else if (
  command === "install" &&
  directory &&
  /^[a-f0-9]{64}$/i.test(expected) &&
  !extra.length
) {
  const bytes = readFileSync(join(directory, name));
  if (digest(bytes) !== expected.toLowerCase())
    throw new Error("Native SHA-256 mismatch");
  const temp = mkdtempSync(join(root, ".install-"));
  try {
    const staged = join(temp, "delivery.node");
    writeFileSync(staged, bytes, { flag: "wx", mode: 0o600 });
    // Unload the probe before replacing the installed file on Windows.
    execFileSync(
      process.execPath,
      [
        "-e",
        `
      const addon = require(process.argv[1]);
      for (const key of ["gitHead", "gitTree", "gitRoot", "gitOrigin", "gitStrictStatus", "jjOrigin", "jjRoot",
        "jjSnapshot", "jjBookmarks", "jjOperations", "jjStack", "jjWorkspaces",
        "jjAdd", "jjForget"]) {
        if (typeof addon[key] !== "function") throw new Error("Missing export " + key);
      }
    `,
        staged,
      ],
      { timeout: 30000 },
    );
    renameSync(staged, destination);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
} else {
  throw new Error(
    "Usage: node native/prebuilt.mjs install <directory> <sha256> (expects " +
      name +
      ")\n       node native/prebuilt.mjs pack <directory> " +
      target,
  );
}
