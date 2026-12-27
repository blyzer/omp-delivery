// Runs a command in real bash with recording stand-ins for the forge CLIs.
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";

export function bash() {
  const bin = mkdtempSync(join(tmpdir(), "shim-"));
  const log = join(bin, "log");
  for (const t of ["gh", "glab", "tea", "az"]) {
    writeFileSync(
      join(bin, t),
      `#!/bin/sh\n{ printf '%s' ${t}; for a in "$@"; do printf '\\037%s' "$a"; done; printf '\\036'; } >> "$SHIM_LOG"\n`,
    );
    chmodSync(join(bin, t), 0o755);
  }
  for (const t of [
    "env",
    "timeout",
    "xargs",
    "bash",
    "sh",
    "find",
    "nice",
    "nohup",
    "setsid",
    "stdbuf",
    "cat",
    "printf",
    "echo",
    "true",
  ]) {
    const p = execFileSync("sh", ["-c", "command -v " + t + " || true"], {
      encoding: "utf8",
    }).trim();
    const real = p.startsWith("/") ? p : "/usr/bin/" + t;
    if (existsSync(real)) symlinkSync(real, join(bin, t));
  }
  function run(command) {
    writeFileSync(log, "");
    const cwd = mkdtempSync(join(tmpdir(), "run-"));
    spawnSync(join(bin, "bash"), ["--norc", "-c", command + "\nwait"], {
      cwd,
      env: { PATH: bin, SHIM_LOG: log, HOME: cwd },
      timeout: 4000,
      input: "",
    });
    const calls = readFileSync(log, "utf8")
      .split("\x1e")
      .filter(Boolean)
      .map((r) => r.split("\x1f"));
    rmSync(cwd, { recursive: true, force: true });
    return calls;
  }
  run.dispose = () => rmSync(bin, { recursive: true, force: true });
  return run;
}
