import fc from "fast-check";
const base = "../../../../packages/";
const { stackPlan } = await import(base + "core/stack.js");
const { Runtime } = await import(base + "core/runtime.js");
const { calls } = await import(base + "core/shell.js");
const v = await import(base + "core/version.js");
const run = async (name, prop, n = 3000) => {
  const t = Date.now();
  const r = await fc.check(prop, { numRuns: n, seed: 5 });
  console.log(
    r.failed ? "FAIL" : "pass",
    name,
    "runs=" + r.numRuns,
    "ms=" + (Date.now() - t),
    r.failed
      ? JSON.stringify(r.counterexample).slice(0, 400) +
          " :: " +
          String(r.errorInstance?.message ?? r.error).slice(0, 200)
      : "",
  );
};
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
await run(
  "stackPlan invariants",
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
  20000,
);
await run(
  "version plan monotonic",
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
);
await run(
  "parseTag round trip / classify total",
  fc.property(fc.string(), fc.string(), (a, b) => {
    v.parseTag(a, "v");
    v.classify(a, b);
    v.unreleased(a + "\n" + b);
    return true;
  }),
  20000,
);
await run(
  "shell reader never throws on random text",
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
  20000,
);
await run(
  "Runtime close-once, never closed in use",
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
  5000,
);
for (const [n, mk] of [
  ["redirects", (k) => "echo " + ">a ".repeat(k)],
  ["quoted words", (k) => "echo " + "'a b' ".repeat(k)],
  ["semicolons", (k) => "a;".repeat(k)],
  ["open $(", (k) => "$(".repeat(k)],
  ["<<E", (k) => "<<E\n".repeat(k)],
]) {
  const t = [1000, 4000, 16000, 64000].map((k) => {
    const s = mk(k);
    const t0 = performance.now();
    try {
      calls(s);
    } catch (e) {
      return "throw";
    }
    return Math.round(performance.now() - t0);
  });
  console.log("timing ms", n, t.join(" "));
}
