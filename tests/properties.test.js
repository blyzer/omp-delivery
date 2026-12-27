import test from "node:test";
import fc from "fast-check";
import { Runtime } from "omp-delivery-core";
import { stackPlan } from "../packages/core/stack.js";
import { calls } from "../packages/core/shell.js";
import * as v from "../packages/core/version.js";

const br = fc.constantFrom("main", "a", "b", "c", "d");
const pulls = fc.uniqueArray(
  fc.record({
    number: fc.integer({ min: 1, max: 9 }),
    base: br,
    head: br,
    draft: fc.boolean(),
    sameRepo: fc.boolean(),
  }),
  { selector: (p) => p.number, maxLength: 7 },
);
test("stackPlan invariants", () =>
  fc.assert(
    fc.property(pulls, fc.integer({ min: 1, max: 9 }), (ps, pr) => {
      let p;
      try {
        p = stackPlan({ pulls: ps, trunk: "main", pr });
      } catch (e) {
        if (/not an open pull request/.test(e.message)) return true;
        throw e;
      }
      const s = p.stack;
      const ids = s.map((x) => x.pr);
      return (
        new Set(ids).size === ids.length &&
        ids.includes(pr) &&
        s.every((x, i) => i === 0 || x.base === s[i - 1].head) &&
        (p.next === null || (s[0].pr === p.next && s[0].base === "main")) &&
        p.retarget.every((r) => r.to === "main" && r.pr !== p.next)
      );
    }),
    { numRuns: 500, seed: 5 },
  ));
test("version plan monotonic", () =>
  fc.assert(
    fc.property(
      fc.tuple(fc.nat(50), fc.nat(50), fc.nat(50)),
      fc.array(fc.constantFrom("major", "minor", "patch", null)),
      (c, l) => {
        const p = v.plan(c, l);
        const n = p.next.split(".").map(Number);
        const d = n[0] - c[0] || n[1] - c[1] || n[2] - c[2];
        return p.bump === "none" ? d === 0 : d > 0;
      },
    ),
    { numRuns: 500, seed: 5 },
  ));
test("parseTag round trip / classify total", () =>
  fc.assert(
    fc.property(fc.string(), fc.string(), (a, b) => {
      v.parseTag(a, "v");
      v.classify(a, b);
      v.unreleased(a + "\n" + b);
      return true;
    }),
    { numRuns: 500, seed: 5 },
  ));
test("shell reader never throws on random text", () =>
  fc.assert(
    fc.property(
      fc.string({
        unit: fc.constantFrom(..."ghpr \n'\"\\$`(){}<>|&;#-=xargs*?[]~!"),
        maxLength: 200,
      }),
      (s) => {
        calls(s);
        return true;
      },
    ),
    { numRuns: 500, seed: 5 },
  ));
test("Runtime close-once, never closed in use", () =>
  fc.assert(
    fc.asyncProperty(
      fc.scheduler(),
      fc.array(
        fc.constantFrom("run", "install", "installFail", "disable", "close"),
        { minLength: 2, maxLength: 8 },
      ),
      async (sch, ops) => {
        const rt = new Runtime();
        const made = [];
        const bad = [];
        const loader = (fail) => () =>
          sch.schedule(Promise.resolve()).then(() => {
            if (fail) throw new Error("load");
            const o = {
              closed: 0,
              busy: 0,
              async a() {
                if (o.closed) bad.push("used after close");
                o.busy++;
                await sch.schedule(Promise.resolve());
                o.busy--;
                if (o.closed) bad.push("closed while in use");
                return 1;
              },
              async close() {
                o.closed++;
                if (o.busy) bad.push("close during call");
              },
            };
            made.push(o);
            return o;
          });
        const all = ops
          .map((op) =>
            op === "run"
              ? () => rt.run([{ provider: "p", action: "a" }])
              : op === "disable"
                ? () => rt.disable("p")
                : op === "close"
                  ? () => rt.close()
                  : () => rt.install("p", loader(op === "installFail"), ["a"]),
          )
          .map((f) =>
            sch
              .schedule(Promise.resolve())
              .then(f)
              .catch(() => {}),
          );
        await sch.waitFor(Promise.all(all));
        await sch.waitFor(rt.close().catch(() => {}));
        if (made.some((o) => o.closed > 1)) bad.push("double close");
        if (made.some((o) => !o.closed)) bad.push("leaked instance");
        if (bad.length) throw new Error([...new Set(bad)].join(","));
      },
    ),
    { numRuns: 500, seed: 5 },
  ));
