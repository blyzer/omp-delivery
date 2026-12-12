// Executed outside the workspace to exclude npm workspace symlinks.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { register } from "omp-delivery-omp";
import { provider } from "omp-delivery-fabric";
import { delivery } from "omp-delivery-core";

const cwd = process.cwd();
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
if (process.argv[2] === "minimal") {
  for (const name of ["git", "jj", "github"])
    await assert.rejects(import("omp-delivery-" + name), {
      code: "ERR_MODULE_NOT_FOUND",
    });
  git("init", "-q");
  git(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=test@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "--allow-empty",
    "-qm",
    "fixture",
  );
}
const config = { actions: ["snapshot"] };
let tool;
const app = register(
  {
    typebox: { Type: { Object: () => ({}) } },
    registerTool: (t) => {
      tool = t;
    },
  },
  config,
);
const bridge = provider(config);
const ctx = { cwd, sessionManager: { getSessionId: () => "fixture" } };
try {
  const { details } = await tool.execute(
    "fixture",
    {},
    undefined,
    () => {},
    ctx,
  );
  assert.equal(details.revision, git("rev-parse", "HEAD"));
  assert.deepEqual(
    await bridge.invoke("snapshot", {}, { cwd, extensionContext: ctx }),
    details,
  );
} finally {
  await app.close();
  await bridge.close();
}
if (process.argv[2] === "full") {
  assert.equal(
    (await import("omp-delivery-git")).create,
    (await import("omp-delivery-core/git")).create,
  );
  for (const id of ["github", "gitlab", "bitbucket", "forgejo", "azure"]) {
    const adapter = await import("omp-delivery-" + id);
    const repo = id === "azure" ? "org/team/project" : "team/project";
    assert.equal(typeof adapter.create({ repo }).pull, "function");
  }
  const jj = delivery(
    { vcs: "jj", actions: ["status"], cliFallback: false },
    { providers: { jj: { sdk: { status: () => "installed" } } } },
  );
  try {
    assert.equal(await jj.invoke("status", {}, { cwd }), "installed");
  } finally {
    await jj.close();
  }
}
