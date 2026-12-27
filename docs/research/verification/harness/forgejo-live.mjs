// Live: a real Gitea server, one commit, the oldest status failing and newer ones passing.
// Needs a throwaway Gitea or Forgejo on 127.0.0.1:3999 and an admin token in ./token.
import { readFileSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
const { delivery } = await import("../../../../packages/core/index.js");
const token = readFileSync("token", "utf8").trim(),
  base = "http://127.0.0.1:3999";
const api = async (p, body) => {
  const r = await fetch(base + "/api/v1" + p, {
    method: body ? "POST" : "GET",
    headers: {
      authorization: "token " + token,
      "content-type": "application/json",
    },
    body: body && JSON.stringify(body),
  });
  if (!r.ok) throw new Error(p + " " + r.status + " " + (await r.text()));
  return r.json();
};
for (const total of [5, 30, 31, 60]) {
  const name = "r" + total + "-" + Date.now();
  await api("/user/repos", { name, auto_init: false, private: false });
  const root = realpathSync(mkdtempSync(join(tmpdir(), "g-")));
  const git = (...a) =>
    execFileSync("git", a, {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.invalid");
  git("config", "user.name", "t");
  git("commit", "-q", "--allow-empty", "-m", "base");
  const push = "http://t:" + token + "@127.0.0.1:3999/t/" + name + ".git";
  git("push", "-q", push, "main");
  git("checkout", "-q", "-b", "f");
  git("commit", "-q", "--allow-empty", "-m", "head");
  git("push", "-q", push, "f");
  let pr;
  for (let k = 0; !pr; k++)
    try {
      pr = await api(`/repos/t/${name}/pulls`, {
        head: "f",
        base: "main",
        title: "x",
      });
    } catch (e) {
      if (k > 20) throw e;
      await new Promise((r) => setTimeout(r, 500));
    }
  const sha = git("rev-parse", "HEAD");
  for (let i = 0; i < total; i++)
    await api(`/repos/t/${name}/statuses/${sha}`, {
      context: "c" + i,
      state: i === 0 ? "failure" : "success",
    });
  git("remote", "add", "origin", "https://codeberg.org/t/" + name + ".git");
  process.env.T = token;
  const app = delivery({
    root,
    stateDir: root + "-s",
    forge: "forgejo",
    repo: "t/" + name,
    tokenEnv: "T",
    actions: ["claim", "verify", "readiness"],
    checks: [["true"]],
  });
  const proxy = (url, init) =>
    fetch(String(url).replace("https://codeberg.org", base), init);
  const ctx = (s) => ({ cwd: root, sessionId: s, fetch: proxy });
  await app.invoke("claim", {}, ctx("a"));
  await app.invoke("verify", {}, ctx("b"));
  const st = await api(`/repos/t/${name}/commits/${sha}/status`);
  const r = await app.invoke("readiness", { pr: pr.number }, ctx("b"));
  console.log(
    `statuses=${total} (1 failing)  server: state=${st.state} total_count=${st.total_count} returned=${st.statuses.length}  delivery: ready=${r.ready} ${JSON.stringify(r.blockers)}`,
  );
}
