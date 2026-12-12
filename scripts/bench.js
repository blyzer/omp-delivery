import { performance } from "node:perf_hooks";
import { delivery } from "omp-delivery-core";
import { resolve } from "node:path";
const ctx = { cwd: resolve(process.argv[2] ?? ".") };
for (const name of ["status", "snapshot"]) {
  const app = delivery({ actions: [name] });
  await app.invoke(name, {}, ctx);
  const durations = [];
  for (let i = 0; i < 21; i++) {
    const t = performance.now();
    await app.invoke(name, {}, ctx);
    durations.push(performance.now() - t);
  }
  durations.sort((a, b) => a - b);
  console.log(name, {
    samples: 21,
    medianMs: durations[10].toFixed(2),
    p95Ms: durations[19].toFixed(2),
  });
  await app.close();
}
