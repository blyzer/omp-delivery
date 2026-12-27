// Runs one evidence action and fails its N-th mutating filesystem call.
// Usage: node fault-fs.js ROOT STATE ACTION SESSION N MODE
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";

const [root, stateDir, action, sessionId, at, mode] = process.argv.slice(2);
let calls = 0;
for (const name of ["mkdir", "writeFile", "rename", "rm"]) {
  const real = fs[name];
  fs[name] = async (...args) => {
    if (++calls !== Number(at)) return real(...args);
    if (mode === "enospc")
      throw Object.assign(new Error("ENOSPC injected at " + name), {
        code: "ENOSPC",
      });
    if (mode === "kill-after") await real(...args);
    process.kill(process.pid, "SIGKILL");
    await new Promise(() => {});
  };
}
syncBuiltinESMExports();

const { delivery } = await import("../../packages/core/index.js");
const app = delivery({
  root,
  stateDir,
  actions: ["claim", "verify", "freshness"],
  checks: [[process.execPath, "-e", "0"]],
});
try {
  const result = await app.invoke(action, {}, { cwd: root, sessionId });
  console.log(JSON.stringify({ result, calls }));
} catch (e) {
  console.log(JSON.stringify({ error: e.message, calls }));
}
