import { mkdtempSync, readdirSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { repo } from "./common.mjs";
const { workspace } = await import("../../../../packages/jj/index.js");
const r = repo();
for (const [name, add] of [
  [
    "add() throws",
    async () => {
      throw new Error("boom");
    },
  ],
  ["add() returns false", async () => false],
]) {
  const parent = mkdtempSync(join(tmpdir(), "parent-"));
  try {
    await workspace({ cwd: r.root }, parent, {
      sdk: { add, forget: async () => true, root: async () => r.root },
    });
  } catch (e) {
    console.log(
      name,
      "->",
      e.message,
      "| left in parent:",
      readdirSync(parent).map((x) => x.replace(/-\w{6}$/, "-*")),
    );
  }
}
