// Stateful test: random claim/verify/commit/dirty/readiness sequences against a small reference model.
import fc from "fast-check";
import assert from "node:assert/strict";
import { writeFileSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { repo } from "./common.mjs";
const { delivery } = await import("../../../../packages/core/index.js");
let steps = 0;
const step = (name, gen) =>
  gen.map((v) => ({ toString: () => name + " " + JSON.stringify(v), name, v }));
const session = fc.constantFrom("a", "b", "c");
const cmds = fc.array(
  fc.oneof(
    step("claim", session),
    step("claim", session),
    step("verify", fc.record({ s: session, pass: fc.boolean() })),
    step("verify", fc.record({ s: session, pass: fc.constant(true) })),
    step("commit", fc.boolean()),
    step("dirty", fc.boolean()),
    step(
      "readiness",
      fc.record({
        open: fc.boolean(),
        head: fc.boolean(),
        ci: fc.constantFrom("passed", "passed", "failed", "pending", "missing"),
      }),
    ),
    step("freshness", fc.constant(0)),
  ),
  { minLength: 4, maxLength: 14 },
);
await fc.assert(
  fc.asyncProperty(cmds, fc.boolean(), async (list, treeSafe) => {
    const r = repo();
    r.git("remote", "add", "origin", "https://github.com/o/r.git");
    let pass = true,
      pull;
    const app = delivery(
      {
        root: r.root,
        stateDir: r.state,
        forge: "github",
        repo: "o/r",
        treeSafe,
        reuseMaxAgeMs: 1e9,
        actions: ["claim", "verify", "freshness", "readiness"],
        checks: [["check"]],
      },
      {
        checkRunner: async () => {
          if (!pass) throw new Error("check failed");
          return "ok";
        },
        github: () => ({ pull: async () => pull }),
      },
    );
    let rev = 1,
      tree = 1,
      dirty = false,
      rec = null,
      n = 0;
    for (const { name, v } of list) {
      steps++;
      const ctx = (s) => ({ cwd: r.root, sessionId: s });
      const attempt = (p) =>
        p.then(
          (x) => ({ x }),
          (e) => ({ e: e.message }),
        );
      if (name === "commit") {
        if (dirty) continue;
        rev++;
        if (v) {
          writeFileSync(join(r.root, "f" + ++n), "x");
          r.git("add", "-A");
          tree++;
        }
        r.git("commit", "-q", "--allow-empty", "-m", "c" + rev);
        continue;
      }
      if (name === "dirty") {
        const f = join(r.root, "untracked");
        v ? writeFileSync(f, "x") : existsSync(f) && rmSync(f);
        dirty = v;
        continue;
      }
      if (name === "claim") {
        const got = await attempt(app.invoke("claim", {}, ctx(v)));
        const ok = !dirty && !(rec?.rev === rev && rec.author !== v);
        assert.equal(!got.e, ok, "claim " + got.e);
        if (ok && rec?.rev !== rev) rec = { rev, author: v, passed: false };
        continue;
      }
      if (name === "verify") {
        pass = v.pass;
        const got = await attempt(app.invoke("verify", {}, ctx(v.s)));
        const allowed = !dirty && rec?.rev === rev && rec.author !== v.s;
        assert.equal(!got.e, allowed && v.pass, "verify " + got.e);
        if (allowed) rec = { rev, author: rec.author, passed: v.pass, tree };
        continue;
      }
      const head = r.git("rev-parse", "HEAD");
      pull =
        name === "readiness"
          ? { open: v.open, revision: v.head ? head : "0".repeat(40), ci: v.ci }
          : undefined;
      const got = await attempt(
        app.invoke(name, name === "readiness" ? { pr: 1 } : {}, ctx("a")),
      );
      if (dirty) {
        assert.ok(got.e, "dirty must throw");
        continue;
      }
      const evidence =
        !!rec?.passed &&
        (rec.rev === rev ||
          (name === "readiness" && treeSafe && rec.tree === tree));
      const ready =
        evidence &&
        (name !== "readiness" || (v.open && v.head && v.ci === "passed"));
      assert.equal(got.x.ready, ready, name + " " + JSON.stringify(got.x));
    }
    rmSync(r.root, { recursive: true, force: true });
    rmSync(r.state, { recursive: true, force: true });
  }),
  { numRuns: 400, seed: 3 },
);
console.log("model test passed; runs 400, steps", steps);
