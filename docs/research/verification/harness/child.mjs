// Runs one evidence action with a fault at the N-th mutating fs call.
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
const [root, state, action, session, at, mode] = process.argv.slice(2);
let n = 0;
for (const name of ["mkdir", "writeFile", "rename", "rm"]) {
  const real = fs[name];
  fs[name] = async (...a) => {
    if (++n === Number(at)) {
      if (mode === "kill-before") process.kill(process.pid, "SIGKILL");
      if (mode === "enospc")
        throw Object.assign(new Error("ENOSPC injected at " + name), {
          code: "ENOSPC",
        });
      if (mode === "kill-after") {
        await real(...a);
        process.kill(process.pid, "SIGKILL");
      }
    }
    return real(...a);
  };
}
syncBuiltinESMExports();
const { delivery } = await import("../../../../packages/core/index.js");
const app = delivery({
  root,
  stateDir: state,
  actions: ["claim", "verify", "freshness"],
  checks: [["true"]],
});
try {
  const r = await app.invoke(action, {}, { cwd: root, sessionId: session });
  console.log(JSON.stringify({ ok: r, n }));
} catch (e) {
  console.log(JSON.stringify({ err: e.message.slice(0, 90), n }));
}
