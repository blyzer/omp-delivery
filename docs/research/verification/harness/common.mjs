import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
export function repo() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "ev-"))),
    state = root + "-state";
  const git = (...a) =>
    execFileSync("git", a, { cwd: root, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.email", "t@example.invalid");
  git("config", "user.name", "t");
  git("commit", "-q", "--allow-empty", "-m", "x");
  return { root, state, git };
}
