const { delivery } = await import("../../../../packages/core/index.js");
const g = delivery({
  root: "/nonexistent",
  forge: "gitlab",
  repo: "g/p",
  protectPR: true,
  actions: [],
}).guard;
for (const event of [
  {
    toolName: "bash",
    input: { command: "glab mr create -R https://gitlab.com/x/y" },
  },
  { toolName: "gitlab", input: { op: "mr_create", repo: "x/y", title: "t" } },
])
  console.log(
    event.toolName.padEnd(7),
    JSON.stringify((await g(event, { cwd: "/" }))?.block ?? false),
  );
// omp's `eval` tool runs code in the host process; the guard does not inspect it.
console.log(
  "eval   ",
  (
    await g(
      {
        toolName: "eval",
        input: {
          language: "js",
          code: "require('child_process').execFileSync('glab',['mr','create'])",
        },
      },
      { cwd: "/" },
    )
  )?.block ?? false,
);
