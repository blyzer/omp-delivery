import test from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import fc from "fast-check";
import { delivery } from "omp-delivery-core";
import { bash } from "./helpers/bash-oracle.js";

// Commands that open a pull request with gh, written in many ways. Each one
// real bash runs must be refused by the guard.
const hex = (c) => c.charCodeAt(0).toString(16);
// one word, written in a way bash reads back as `t`
const spell = (t) =>
  fc.oneof(
    { weight: 6, arbitrary: fc.constant(t) },
    fc.constantFrom(
      `'${t}'`,
      `"${t}"`,
      `\\${t}`,
      t[0] + `''` + t.slice(1),
      t[0] + `"${t.slice(1)}"`,
      t[0] + "\\" + t.slice(1),
      `$'${[...t].map((c) => "\\x" + hex(c)).join("")}'`,
      t[0] + "\\\n" + t.slice(1),
      `$(echo ${t})`,
      "`echo " + t + "`",
      `\${U:-${t}}`,
      t + `$U`,
      `$""${t}`,
    ),
  );
const redirect = fc.constantFrom(
  ">o",
  "2>o",
  "2>&1",
  ">&2",
  ">>o",
  "&>o",
  "&>>o",
  ">|o",
  "<<<x",
  "</dev/null",
  "<>o",
  ">&o",
  "3>&-",
  "<&-",
  "{f}>o",
  "2>& 1",
  "> $(echo o)",
  '>"o p"',
);
const gap = fc.oneof(
  { weight: 8, arbitrary: fc.constant(" ") },
  fc.constant("\t"),
  fc.constant(" \\\n "),
  redirect.map((r) => ` ${r} `),
);
const simple = fc
  .tuple(
    spell("gh"),
    gap,
    spell("pr"),
    gap,
    spell("create"),
    fc.constantFrom("", " -f", " --title 'a; b'", " # c", " -t x"),
  )
  .map((p) => p.join(""));
const prefix = fc.constantFrom(
  "",
  "env ",
  "env A=1 ",
  "command ",
  "nohup ",
  "nice -n 1 ",
  "timeout 5 ",
  "stdbuf -oL ",
  "setsid -w ",
  "time ",
  "! ",
  "A=1 ",
  ">o ",
  "exec ",
);
const wrap = fc.constantFrom(
  (s) => s,
  (s) => `true && ${s}`,
  (s) => `false || ${s}`,
  (s) => `(${s})`,
  (s) => `{ ${s}\n}`,
  (s) => `if true; then ${s}\nfi`,
  (s) => `for i in 1; do ${s}\ndone`,
  (s) => `case a in a) ${s}\n;; esac`,
  (s) => `echo x | { ${s}\n}`,
  (s) => `echo $(${s}\n)`,
  (s) => `bash -c ${q(s)}`,
  (s) => `sh -c ${q(s)}`,
  (s) => `eval ${q(s)}`,
  (s) => `bash <<'EOF'\n${s}\nEOF`,
  (s) => `bash <<<${q(s)}`,
  (s) => `echo ${q(s)} | sh`,
  (s) => `trap ${q(s)} EXIT`,
  (s) => `while true; do ${s}\nbreak; done`,
  (s) => `echo 'a)b' \"(\"; ${s}`,
  (s) => `x=$((1<<2)); ${s}`,
  (s) => `# it's\n${s}`,
  (s) => `cat <<E\nit's\nE\n${s}`,
  (s) => `true & ${s}`,
);
const q = (s) => "'" + s.replaceAll("'", `'\\''`) + "'";
const command = fc
  .tuple(prefix, simple, fc.array(wrap, { maxLength: 3 }))
  .map(([p, s, ws]) => ws.reduce((acc, f) => f(acc), p + s));

// Whether gh was called with words that open a pull request.
function creates([tool, ...args]) {
  const words = [];
  for (let i = 0; i < args.length; i++)
    if (["-R", "--repo", "--hostname"].includes(args[i])) i++;
    else if (!args[i].startsWith("-")) words.push(args[i]);
  return /^pr (create|new)(?![^ ])/.test(words.join(" "));
}

// The documented limit: the program and both subcommands are all built at run
// time, so no word of the request is written out. See docs/guard.md.
const built = (word) =>
  "(?:\\$\\(echo " + word + "\\)|`echo " + word + "`|\\$\\{U:-" + word + "\\})";
const ALL_BUILT = new RegExp(
  [built("gh"), built("pr"), built("create")].join("[^]*?"),
);
const allBuilt = (command) => ALL_BUILT.test(command);

test(
  "the guard refuses what bash would run",
  { skip: process.platform === "win32" && "needs bash" },
  async (t) => {
    const run = bash();
    t.after(run.dispose);
    const { guard } = delivery({
      root: join(tmpdir(), "nonexistent"),
      forge: "github",
      repo: "o/r",
      protectPR: true,
      actions: [],
    });
    let opened = 0;
    const missed = [];
    for (const input of fc.sample(command, {
      seed: Number(process.env.GUARD_SEED ?? 1),
      numRuns: 400,
    })) {
      if (allBuilt(input) || !run(input).some(creates)) continue;
      opened++;
      const verdict = await guard(
        { toolName: "bash", input: { command: input } },
        { cwd: "/" },
      );
      if (!verdict?.block) missed.push(input);
    }
    assert.deepEqual(missed, []);
    // The test proves nothing if bash rejected most of the commands.
    assert.ok(opened > 150, "bash opened only " + opened);
  },
);
