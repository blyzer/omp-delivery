import { delivery } from "omp-delivery-core";
import { resolve } from "node:path";
const [dir, repo, pr] = process.argv.slice(2);
const cwd = resolve(dir);
const app = delivery({
  root: cwd,
  forge: "github",
  repo,
  actions: ["target", "snapshot", "pull"],
});
try {
  for (const a of ["target", "snapshot", "pull"])
    console.log(a, await app.invoke(a, { pr: Number(pr) }, { cwd }));
} finally {
  await app.close();
}
