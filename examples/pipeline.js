import { Runtime, installPipeline } from "omp-delivery-core";
const runtime = new Runtime();
try {
  await installPipeline(runtime, "local", {
    vcs: process.argv[2] ?? "git",
    actions: ["snapshot", "status"],
  });
  console.log(
    await runtime.run(
      [
        { provider: "local", action: "snapshot" },
        { provider: "local", action: "status" },
      ],
      { cwd: process.cwd() },
    ),
  );
} finally {
  await runtime.close();
}
