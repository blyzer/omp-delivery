import { violation, run, creates } from "./oracle.mjs";
for (const c of [
  "gh pr > $(echo o) create",
  "gh pr > o create",
  'gh pr > "$(echo o)" create',
  "gh pr {f}>o create",
  "gh pr >&- create",
  "gh pr <&- create",
  "gh {gh,}pr create",
  "gh pr crea{te,}",
  "gh pr {create,}",
]) {
  const made = run(c).some(creates);
  console.log(
    JSON.stringify(c).padEnd(34),
    "bash-opened=" + made,
    "guard=" + (made ? ((await violation(c)) ? "MISSED" : "blocked") : "-"),
  );
}
