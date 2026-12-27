// Runs generated commands in real bash with PATH limited to recording shims.
// Differential oracle: run a command in real bash with recording shims for the
// forge CLIs, then compare what bash really ran with what the PR guard decided.
import {
  mkdtempSync,
  writeFileSync,
  chmodSync,
  readFileSync,
  rmSync,
  symlinkSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync, execFileSync } from "node:child_process";
const { delivery } = await import("../../../../packages/core/index.js");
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
export function run(command) {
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
const valued = {
  gh: ["-R", "--repo", "--hostname"],
  glab: ["-R", "--repo"],
  tea: ["-r", "--repo", "-l", "--login"],
  az: ["--subscription", "-o", "--output", "--query"],
};
export function creates([tool, ...args]) {
  const words = [];
  for (let i = 0; i < args.length; i++) {
    if (valued[tool].includes(args[i])) i++;
    else if (!args[i].startsWith("-")) words.push(args[i]);
  }
  const s = words.join(" ");
  return {
    gh: /^(pr (create|new)|agent-task create)(?![^ ])/,
    glab: /^(mr (create|new)|stack sync)(?![^ ])/,
    tea: /^(pulls?|pr) (create|c)(?![^ ])/,
    az: /^repos pr create(?![^ ])/,
  }[tool].test(s);
}
const forges = {
  gh: ["github", "o/r"],
  glab: ["gitlab", "g/p"],
  tea: ["forgejo", "o/r"],
  az: ["azure", "o/p/r"],
};
const guards = Object.fromEntries(
  Object.entries(forges).map(([t, [forge, repo]]) => [
    t,
    delivery({
      root: "/nonexistent-root",
      forge,
      repo,
      protectPR: true,
      actions: [],
    }).guard,
  ]),
);
export async function blocked(command, tool) {
  const r = await guards[tool](
    { toolName: "bash", input: { command } },
    { cwd: "/" },
  );
  return !!r?.block;
}
// Returns a violation when bash opened a request that the guard let through.
export async function violation(command) {
  for (const call of run(command))
    if (creates(call) && !(await blocked(command, call[0]))) return call;
  return null;
}
