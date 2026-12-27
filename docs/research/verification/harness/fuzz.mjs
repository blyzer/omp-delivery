import fc from "fast-check";
import { violation, run, creates, blocked } from "./oracle.mjs";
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
const families = new Map();
let ran = 0,
  total = 0;
const documented = (c) => /gh\$U|`echo gh`|\$\(echo gh\)|\$\{U:-gh\}/.test(c);
const known = (c) => /\{f\}>|[<0-9]?[<>]&-|> \$\(echo o\)/.test(c);
for (const seed of (process.env.SEEDS ?? "1,2,3,4").split(",").map(Number)) {
  for (const c of fc.sample(command, { seed, numRuns: 1500 })) {
    total++;
    const calls = run(c);
    if (!calls.some(creates)) continue;
    ran++;
    if (await blocked(c, "gh")) continue;
    if (documented(c)) {
      families.set("documented (program from a variable)", [
        ...(families.get("documented (program from a variable)") ?? []),
        c,
      ]);
      continue;
    }
    const key = known(c) ? "known redirect forms" : "other";
    const list = families.get(key) ?? families.set(key, []).get(key);
    list.push(c);
  }
}
console.log({ total, bashOpened: ran });
for (const [k, l] of families) {
  l.sort((a, b) => a.length - b.length);
  console.log(k, l.length);
  for (const c of l.slice(0, 12)) console.log("   ", JSON.stringify(c));
}
