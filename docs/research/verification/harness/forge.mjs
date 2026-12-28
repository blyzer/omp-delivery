// Corrupt one field / one response at a time; record whether readiness ever says ready.
import { repo } from "./common.mjs";
const { delivery } = await import("../../../../packages/core/index.js");
const r = repo();
const head = r.git("rev-parse", "HEAD");
const ok = {
  github: [
    "github.com",
    "o/r",
    () => [
      {
        data: {
          repository: {
            nameWithOwner: "o/r",
            pullRequest: {
              state: "OPEN",
              headRefOid: head,
              url: "u",
              isDraft: false,
              commits: {
                nodes: [
                  {
                    commit: {
                      oid: head,
                      statusCheckRollup: {
                        state: "SUCCESS",
                        contexts: {
                          checkRunCountsByState: [
                            { state: "SUCCESS", count: 1 },
                          ],
                          statusContextCountsByState: [],
                        },
                      },
                    },
                  },
                ],
              },
            },
          },
        },
      },
    ],
  ],
  gitlab: [
    "gitlab.com",
    "o/r",
    () => [
      {
        state: "opened",
        sha: head,
        head_pipeline: { sha: head, status: "success" },
        web_url: "u",
      },
    ],
  ],
  forgejo: [
    "codeberg.org",
    "o/r",
    () => [
      { state: "open", head: { sha: head }, html_url: "u" },
      { sha: head, total_count: 1, state: "success" },
    ],
  ],
  azure: [
    "dev.azure.com",
    "o/p/r",
    () => [
      { status: "active", lastMergeSourceCommit: { commitId: head } },
      { value: [{ state: "succeeded" }], count: 1 },
    ],
  ],
  bitbucket: [
    "bitbucket.org",
    "o/r",
    () => [
      {
        state: "OPEN",
        source: { commit: { hash: head } },
        links: { html: { href: "u" } },
      },
      { values: [{ state: "SUCCESSFUL", key: "k" }], size: 1 },
    ],
  ],
};
const paths = (o, p = []) =>
  o && typeof o === "object"
    ? Object.keys(o).flatMap((k) => [[...p, k], ...paths(o[k], [...p, k])])
    : [];
let cases = 0;
const ready = {};
for (const [forge, [host, repoName, make]] of Object.entries(ok)) {
  r.git("remote", "add", forge, "x");
  r.git(
    "config",
    "remote.origin.url",
    forge === "azure"
      ? "https://dev.azure.com/o/p/_git/r"
      : `https://${host}/${repoName}.git`,
  );
  r.git("config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*");
  const app = delivery({
    root: r.root,
    stateDir: r.state + forge,
    forge,
    repo: repoName,
    actions: ["claim", "verify", "readiness"],
    checks: [["true"]],
    tokenEnv: "NO_TOKEN",
  });
  process.env.NO_TOKEN = "x";
  const run = async (responses) => {
    let i = 0;
    const fetch = async () => {
      const b = responses[i++];
      if (b instanceof Error) throw b;
      if (b === 500) return { ok: false, status: 500 };
      return {
        ok: true,
        json: async () => {
          if (b === "junk") return JSON.parse("{");
          return b;
        },
      };
    };
    return app.invoke(
      "readiness",
      { pr: 1 },
      { cwd: r.root, sessionId: "v", fetch },
    );
  };
  const ctx = (s) => ({ cwd: r.root, sessionId: s });
  await app.invoke("claim", {}, ctx("a"));
  await app.invoke("verify", {}, ctx("v"));
  const base = await run(make());
  if (!base.ready) {
    console.log(forge, "baseline not ready", base);
    continue;
  }
  const n = make().length;
  for (let i = 0; i < n; i++) {
    for (const whole of [500, "junk", new Error("ECONNRESET"), {}, [], null]) {
      const m = make();
      m[i] = whole;
      cases++;
      const x = await run(m);
      if (x.ready)
        (ready[forge] ??= []).push(
          "response" + i + "=" + String(JSON.stringify(whole)),
        );
    }
    for (const path of paths(make()[i]))
      for (const value of [
        undefined,
        null,
        "",
        0,
        true,
        "x",
        [],
        {},
        "success",
        "failed",
      ]) {
        const m = make();
        let o = m[i];
        for (const k of path.slice(0, -1)) o = o[k];
        if (JSON.stringify(o[path.at(-1)]) === JSON.stringify(value)) continue;
        o[path.at(-1)] = value;
        cases++;
        let x;
        try {
          x = await run(m);
        } catch {
          continue;
        }
        if (x.ready)
          (ready[forge] ??= []).push(
            "r" + i + "." + path.join(".") + "=" + JSON.stringify(value),
          );
      }
  }
}
console.log("mutated cases", cases);
for (const [f, l] of Object.entries(ready))
  console.log(f, "still ready:", l.length, "\n   ", l.join("\n    "));
