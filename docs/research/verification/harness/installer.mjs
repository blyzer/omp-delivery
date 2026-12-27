// Kill native/prebuilt.mjs at each filesystem call, on a copy of it in a temp directory.
// The "addon" is a stand-in that exports the names the installer probes for.
import {
  mkdtempSync,
  mkdirSync,
  copyFileSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
const source = fileURLToPath(new URL("../../../../native/", import.meta.url));
const built = join(source, "delivery.node");
let bytes;
try {
  bytes = readFileSync(built);
} catch {
  console.log("build native/delivery.node first");
  process.exit(1);
}
const dir = mkdtempSync(join(tmpdir(), "inst-"));
mkdirSync(join(dir, "art"));
copyFileSync(join(source, "prebuilt.mjs"), join(dir, "prebuilt.mjs"));
writeFileSync(
  join(dir, "art", `delivery-${process.platform}-${process.arch}.node`),
  bytes,
);
const sha = createHash("sha256").update(bytes).digest("hex");
writeFileSync(
  join(dir, "fault.mjs"),
  `import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module";
let n = 0; for (const name of ["mkdtempSync","writeFileSync","renameSync","rmSync"]) { const real = fs[name]; fs[name] = (...a) => { if (++n === Number(process.env.AT)) process.kill(process.pid, "SIGKILL"); return real(...a); }; }
syncBuiltinESMExports();`,
);
for (let at = 1; at <= 5; at++) {
  writeFileSync(join(dir, "delivery.node"), "OLD");
  for (const f of readdirSync(dir))
    if (f.startsWith(".install-")) rmSync(join(dir, f), { recursive: true });
  const p = spawnSync(
    process.execPath,
    ["--import", "./fault.mjs", "prebuilt.mjs", "install", "art", sha],
    { cwd: dir, env: { ...process.env, AT: String(at) } },
  );
  const now = readFileSync(join(dir, "delivery.node"));
  const state =
    now.toString("utf8", 0, 3) === "OLD"
      ? "old"
      : createHash("sha256").update(now).digest("hex") === sha
        ? "new"
        : "CORRUPT";
  console.log(
    "kill at fs call",
    at,
    "signal",
    p.signal,
    "destination",
    state,
    "leftover",
    readdirSync(dir).filter((f) => f.startsWith(".install-")).length,
  );
}
const bad = spawnSync(
  process.execPath,
  ["prebuilt.mjs", "install", "art", "0".repeat(64)],
  { cwd: dir, encoding: "utf8" },
);
console.log("wrong SHA-256 ->", /Error: .*/.exec(bad.stderr)?.[0]);
rmSync(dir, { recursive: true, force: true });
