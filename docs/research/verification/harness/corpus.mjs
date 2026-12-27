import { run, creates, violation, blocked } from "./oracle.mjs";
const cases = [
  "gh pr create",
  "gh {fd}>/dev/null pr create",
  "gh pr {fd}>/dev/null create",
  "gh {v}<&0 pr create",
  "{gh,pr,create}",
  "{gh,} pr create",
  "g{h,} pr create",
  "gh pr{,} create",
  "gh >&2 pr create",
  "gh pr 2>&- create",
  "gh pr >| out create",
  "gh pr &>>log create",
  "gh pr <<<x create",
  "coproc gh pr create",
  "coproc X { gh pr create; }",
  "case x in x) gh pr create;; esac",
  "((1<<2)); gh pr create",
  "[[ a < b ]] && gh pr create",
  "cat <(gh pr create)",
  ": > >(gh pr create); sleep 0",
  "echo gh pr create | bash",
  "printf '%s\\n' 'gh pr create' | sh",
  "printf 'gh %s create\\n' pr | bash",
  "echo pr create | xargs gh",
  "echo create | xargs gh pr",
  "bash <<'E'\ngh pr create\nE",
  "bash -c 'gh pr \"$0\"' create",
  "bash -c 'gh \"$@\"' _ pr create",
  'set -- pr create; gh "$@"',
  'a=(pr create); gh "${a[@]}"',
  "gh pr $'\\143reate'",
  "gh p\"\"r cre''ate",
  "gh pr \\\ncreate",
  "gh$IFS'pr' create",
  "IFS=,; x=gh,pr,create; $x",
  "gh pr ${x:-create}",
  "gh ${x-pr create}",
  "echo ${x/#/gh}; gh pr create",
  "time -p gh pr create",
  "! gh pr create",
  "{ gh pr create; }",
  "f() { gh pr create; }; f",
  "trap 'gh pr create' EXIT",
  "find . -maxdepth 0 -exec gh pr create ';'",
  "env -i PATH=$PATH gh pr create",
  "env - PATH=$PATH gh pr create",
  "timeout -s KILL 5 gh pr create",
  "nice -5 gh pr create",
  "stdbuf -oL gh pr create",
  "setsid -w gh pr create",
  "nohup gh pr create",
  "exec -a x gh pr create",
  "command -p gh pr create",
  "echo $(gh pr create)",
  'echo "`gh pr create`"',
  "x=${y:-$(gh pr create)}",
  "echo ${y:-`gh pr create`}",
  "cat <<E\n$(gh pr create)\nE",
  "cat <<E\n`gh pr create`\nE",
  "if gh pr create; then :; fi",
  "gh pr create#x",
  "true #\\\ngh pr create",
  "echo a\\\n#; gh pr create",
  "g\\\nh pr create",
  "gh pr create | cat",
  "gh pr create|&cat",
  "true&&gh pr create",
  "true;gh pr create",
  "gh -R o/x pr create",
  "gh pr --repo=o/x create",
  "gh --hostname h pr create",
  "gh pr -w create",
];
let ran = 0;
const bad = [];
for (const c of cases) {
  const calls = run(c);
  const made = calls.filter(creates);
  if (made.length) ran++;
  const v = await violation(c);
  if (v) bad.push([c, v]);
}
console.log(
  "cases",
  cases.length,
  "bash really opened",
  ran,
  "guard missed",
  bad.length,
);
for (const [c, v] of bad)
  console.log("  MISS", JSON.stringify(c), "->", v.join(" "));
for (const c of [
  "glab {fd}>/dev/null mr create",
  "az {fd}>/dev/null repos pr create",
  "tea {fd}>/dev/null pr create",
  "glab mr create -R https://gitlab.com/g/p {fd}>/dev/null -R https://gitlab.com/x/y",
]) {
  const v = await violation(c);
  console.log(
    v ? "  MISS" : "  ok  ",
    JSON.stringify(c),
    v ? "-> " + v.join(" ") : "",
  );
}
