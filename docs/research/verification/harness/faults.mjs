import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { repo } from "./common.mjs";
import { fileURLToPath } from "node:url";
const CHILD = fileURLToPath(new URL("child.mjs", import.meta.url));
const go = (r, action, session, at = 0, mode = "none") => {
  const p = spawnSync(
    process.execPath,
    [CHILD, r.root, r.state, action, session, at, mode],
    { encoding: "utf8" },
  );
  return p.signal ? { killed: true } : JSON.parse(p.stdout);
};
let points = 0;
const results = {};
for (const action of ["claim", "verify"])
  for (const mode of ["kill-before", "kill-after", "enospc"])
    for (let at = 1; at < 12; at++) {
      const r = repo();
      if (action === "verify") go(r, "claim", "author");
      const first = go(
        r,
        action,
        action === "claim" ? "author" : "reviewer",
        at,
        mode,
      );
      if (first.ok && first.n < at) break;
      points++;
      const files = existsSync(r.state) ? readdirSync(r.state) : [];
      const locked = files.some((f) => f.endsWith(".lock"));
      let parseable = true;
      for (const f of files.filter((f) => f.endsWith(".json")))
        try {
          JSON.parse(readFileSync(join(r.state, f)));
        } catch {
          parseable = false;
        }
      const fresh = go(r, "freshness", "reviewer").ok;
      const retry = go(r, action, action === "claim" ? "author" : "reviewer");
      const k = `${action} ${mode}`;
      (results[k] ??= []).push({
        at,
        out: first.killed ? "killed" : first.err ? "error" : "ok",
        ready: fresh?.ready,
        locked,
        parseable,
        retry: retry.ok ? "ok" : retry.err,
      });
    }
console.log("fault points:", points);
for (const [k, l] of Object.entries(results))
  console.log(
    k,
    "| false-ready:",
    l.filter((x) => x.ready && !(x.out === "ok" || k.startsWith("verify")))
      .length,
    "| ready-after-fault:",
    l
      .filter((x) => x.ready)
      .map((x) => x.at)
      .join(",") || "none",
    "| stuck-lock:",
    l
      .filter((x) => x.locked)
      .map((x) => x.at)
      .join(",") || "none",
    "| corrupt:",
    l.filter((x) => !x.parseable).length,
    "| retry errors:",
    [
      ...new Set(
        l
          .filter((x) => x.retry !== "ok")
          .map((x) => x.retry.replace(/\/tmp\S+/, "<path>")),
      ),
    ].join(" / ") || "none",
  );
// truncated record (what a power loss without fsync can leave)
const r = repo();
go(r, "claim", "author");
const f = join(r.state, readdirSync(r.state)[0]);
(await import("node:fs")).writeFileSync(f, "");
for (const a of ["freshness", "claim"])
  console.log("empty record ->", a, JSON.stringify(go(r, a, "author")));
// concurrency: 40 sessions claim the same revision at once
const { spawn } = await import("node:child_process");
let multi = 0,
  winners = [];
for (let round = 0; round < 10; round++) {
  const c = repo();
  const out = await Promise.all(
    Array.from(
      { length: 12 },
      (_, i) =>
        new Promise((res) => {
          let s = "";
          const p = spawn(process.execPath, [
            CHILD,
            c.root,
            c.state,
            "claim",
            "s" + i,
            0,
            "none",
          ]);
          p.stdout.on("data", (d) => (s += d));
          p.on("close", () => res(JSON.parse(s)));
        }),
    ),
  );
  const w = out.filter((x) => x.ok).length;
  winners.push(w);
  if (w !== 1) multi++;
}
console.log(
  "concurrent claim rounds with != 1 winner:",
  multi,
  winners.join(""),
);
