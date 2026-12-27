// Differential: what host/path does git contact for an origin URL, vs what Delivery reads.
import fc from "fast-check";
import { writeFileSync, readFileSync, chmodSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
const { remote } = await import("../../../../packages/contracts/index.js");
const dir = mkdtempSync(join(tmpdir(), "rm-"));
const ssh = join(dir, "ssh"),
  log = join(dir, "log");
writeFileSync(
  ssh,
  `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a"; done > "${log}"; exit 1\n`,
);
chmodSync(ssh, 0o755);
function gitSees(url) {
  writeFileSync(log, "");
  spawnSync("git", ["ls-remote", url], {
    env: {
      PATH: process.env.PATH,
      GIT_SSH: ssh,
      GIT_SSH_VARIANT: "ssh",
      HOME: dir,
      GIT_TERMINAL_PROMPT: "0",
    },
    timeout: 3000,
  });
  const a = readFileSync(log, "utf8").split("\n").filter(Boolean);
  if (!a.length) return null;
  const cmd = a.at(-1),
    target = a.at(-2),
    m = /^git-upload-pack '(.*)'$/.exec(cmd);
  if (!m) return null;
  return (
    target.split("@").at(-1) +
    "/" +
    m[1]
      .replace(/^\//, "")
      .replace(/\/$/, "")
      .replace(/\.git$/i, "")
  );
}
const seg = fc.constantFrom(
  "o",
  "r",
  "22",
  "a.b",
  "r.git",
  "R",
  ".",
  "..",
  "x-y",
  "%2e",
  "~u",
);
const url = fc
  .tuple(
    fc.constantFrom("git@", "ssh://git@", "ssh://git@", ""),
    fc.constantFrom("h.example", "H.Example", "h.example."),
    fc.constantFrom("", ":22"),
    fc.constantFrom("/", ":", "//"),
    fc.array(seg, { minLength: 1, maxLength: 4 }).map((s) => s.join("/")),
    fc.constantFrom("", "/", ".git", ".GIT/"),
  )
  .map(([s, h, p, sep, path, tail]) => s + h + p + sep + path + tail);
const diffs = new Map();
let accepted = 0,
  compared = 0;
for (const u of fc.sample(url, { seed: 11, numRuns: 3000 })) {
  let mine;
  try {
    mine = remote(u);
  } catch {
    continue;
  }
  accepted++;
  const theirs = gitSees(u);
  if (!theirs) continue;
  compared++;
  const [h, ...p] = theirs.split("/");
  const norm = h.toLowerCase() + "/" + p.join("/");
  if (norm !== mine) {
    const k = /^git@[^/]+:22[/:]/.test(u) ? "scp-style ':22'" : "other";
    (diffs.get(k) ?? diffs.set(k, []).get(k)).push([
      u,
      "delivery=" + mine,
      "git=" + norm,
    ]);
  }
}
console.log({ generated: 3000, accepted, compared });
for (const [k, v] of diffs) {
  v.sort((a, b) => a[0].length - b[0].length);
  console.log(k, v.length);
  v.slice(0, 5).forEach((x) => console.log("   ", x.join("  ")));
}
