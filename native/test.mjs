import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  writeFileSync,
  readFileSync,
  rmSync,
  renameSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { delivery } from "omp-delivery-core";
import { workspace } from "omp-delivery-jj";
import { standaloneGit, jj, providers as automatic } from "./index.js";

const parent = mkdtempSync(join(tmpdir(), "delivery-native-"));
const env = { ...process.env };
const command = (cwd, cmd, ...args) =>
  execFileSync(cmd, args, { cwd, env, encoding: "utf8", stdio: "pipe" }).trim();
const url = "https://github.com/fork/project.git";

const standalone = { git: { sdk: standaloneGit }, jj: { sdk: jj } };
const app = (vcs, root, providers = standalone) =>
  delivery(
    {
      root,
      vcs,
      forge: "github",
      repo: "fork/project",
      cliFallback: false,
      actions: [
        "target",
        "snapshot",
        ...(vcs === "jj"
          ? ["bookmarks", "operations", "stack", "workspaces"]
          : []),
      ],
    },
    { providers },
  );
try {
  process.env.PATH = join(parent, "no-commands");
  const cwd = join(parent, "git");
  command(parent, "git", "init", "-q", cwd);
  await assert.rejects(
    standaloneGit.strictStatus({ cwd }),
    /does not have any commits/,
  );
  const git = (...args) =>
    command(
      cwd,
      "git",
      "-c",
      "user.name=Example",
      "-c",
      "user.email=test@example.org",
      "-c",
      "commit.gpgsign=false",
      ...args,
    );
  git("remote", "add", "origin", url);
  git("commit", "--allow-empty", "-qm", "base");
  const sub = join(parent, "subrepo");
  command(parent, "git", "init", "-q", sub);
  command(
    sub,
    "git",
    "-c",
    "user.name=Example",
    "-c",
    "user.email=test@example.org",
    "commit",
    "--allow-empty",
    "-qm",
    "sub",
  );
  git("-c", "protocol.file.allow=always", "submodule", "add", "-q", sub, "sub");
  git("commit", "-qm", "track submodule");
  const gitApp = app("git", cwd);
  const read = () => gitApp.invoke("snapshot", {}, { cwd });
  const target = () => gitApp.invoke("target", {}, { cwd });
  const base = await read();
  const auto = app("git", cwd, automatic);
  try {
    assert.deepEqual(await auto.invoke("snapshot", {}, { cwd }), base);
  } finally {
    await auto.close();
  }
  assert.equal(base.clean, true);
  assert.equal(base.tree, git("rev-parse", "HEAD^{tree}"));
  assert.equal((await target()).repository, "github.com/fork/project");
  git("config", "submodule.sub.ignore", "all");
  writeFileSync(join(cwd, "sub", "untracked"), "new");
  assert.equal((await read()).clean, false, "dirty submodule");
  rmSync(join(cwd, "sub", "untracked"));
  git("config", "status.showUntrackedFiles", "no");
  writeFileSync(join(cwd, "added"), "new");
  assert.equal((await read()).clean, false);
  git("add", "added");
  assert.equal((await read()).clean, false);
  git(
    "replace",
    "HEAD",
    git("commit-tree", git("write-tree"), "-m", "replacement"),
  );
  assert.equal((await read()).tree, base.tree);
  git(
    "config",
    "url.https://github.com/upstream/.pushInsteadOf",
    "https://github.com/fork/",
  );
  await assert.rejects(target, /Different fetch/);
  git("remote", "set-url", "--add", "--push", "origin", url);
  git("remote", "set-url", "--add", "--push", "origin", url);
  await assert.rejects(target, /Ambiguous/);
  await gitApp.close();
  for (const mode of ["--no-colocate", "--colocate"]) {
    const cwd = join(parent, mode.slice(2));
    command(parent, "jj", "git", "init", mode, cwd);
    command(cwd, "jj", "git", "remote", "add", "origin", url);
    writeFileSync(join(cwd, ".gitignore"), "ignored.txt\n");
    writeFileSync(join(cwd, "example"), "sample");
    const ids = command(
      cwd,
      "jj",
      "log",
      "-r",
      "@",
      "--no-graph",
      "-T",
      'commit_id ++ "|" ++ change_id',
    );
    const runJJ = (...args) => command(cwd, "jj", ...args);
    runJJ("bookmark", "create", "delivery-test", "-r", "@");
    const jjApp = app("jj", cwd);
    const inspect = (action) => jjApp.invoke(action, {}, { cwd });
    const snapshot = () => jjApp.invoke("snapshot", {}, { cwd });
    const state = await snapshot();
    assert.equal(state.revision + "|" + state.changeId, ids);
    assert.equal(state.empty, false);
    assert.equal(
      (await jjApp.invoke("target", {}, { cwd })).repository,
      "github.com/fork/project",
    );
    writeFileSync(join(cwd, "ignored.txt"), "ignored");
    assert.deepEqual(await snapshot(), state);
    const added = join(cwd, "new.txt");
    writeFileSync(added, "untracked");
    await assert.rejects(snapshot, /unsnapshotted/);
    assert.deepEqual(
      (await inspect("bookmarks")).find((b) => b.name === "delivery-test"),
      {
        name: "delivery-test",
        added: [state.revision],
        removed: [],
        conflict: false,
      },
    );
    const top = (await inspect("stack"))[0];
    assert.equal(top.revision, state.revision);
    assert.deepEqual([top.bookmarks, top.remote], [["delivery-test"], false]);
    await assert.rejects(snapshot, /unsnapshotted/);
    writeFileSync(added, Buffer.alloc(1024 * 1024 + 1));
    await assert.rejects(snapshot, /JJ skipped working files/);
    rmSync(added);
    assert.deepEqual(await snapshot(), state);
    const leaseName = "delivery-00000000-0000-4000-8000-000000000000";
    await assert.rejects(
      () =>
        jj.add({
          cwd,
          path: join(cwd, "inside"),
          name: leaseName,
          revision: "@",
          colocate: false,
        }),
      /Expected external workspace path/,
    );
    const link = join(parent, mode.slice(2) + "-link");
    symlinkSync(cwd, link, process.platform === "win32" ? "junction" : "dir");
    await assert.rejects(
      () =>
        jj.add({
          cwd: link,
          path: join(cwd, "inside"),
          name: leaseName,
          revision: "@",
          colocate: false,
        }),
      /Expected external workspace path/,
    );
    assert.throws(
      () =>
        jj.add({
          cwd,
          path: join(parent, "bad-name"),
          name: "delivery-not-a-uuid",
          revision: "@",
          colocate: false,
        }),
      /Invalid workspace lease/,
    );
    assert.throws(
      () =>
        jj.add({
          cwd,
          path: join(parent, "loose-name"),
          name: "delivery-" + "-".repeat(36),
          revision: "@",
          colocate: false,
        }),
      /Invalid workspace lease/,
    );
    assert.throws(
      () => jj.forget({ cwd, name: "delivery-not-a-uuid" }),
      /Invalid workspace lease/,
    );
    const lease = await workspace({ cwd }, parent, {
      sdk: jj,
      cliFallback: false,
    });
    assert.equal(readFileSync(join(lease.cwd, "example"), "utf8"), "sample");
    assert.equal(
      command(
        lease.cwd,
        "jj",
        "log",
        "-r",
        "@-",
        "--no-graph",
        "-T",
        "commit_id",
      ),
      state.revision,
    );
    assert.ok(command(cwd, "jj", "workspace", "list").includes(lease.name));
    const workspaces = await inspect("workspaces");
    assert.equal(workspaces.find((w) => w.current).revision, state.revision);
    assert.equal(workspaces.find((w) => w.name === lease.name).current, false);
    const operation = () =>
      runJJ("op", "log", "--no-graph", "--limit", "1", "-T", "id");
    const checkoutOp = operation();
    // Rewriting the parent rebases the child without updating its files.
    writeFileSync(join(cwd, "example"), "rewritten parent");
    const idAt = (rev) =>
      runJJ("log", "-r", rev, "--no-graph", "-T", "commit_id");
    const rewritten = idAt("@");
    assert.notEqual(rewritten, state.revision);
    assert.equal(idAt("parents(" + lease.name + "@)"), rewritten);
    await assert.rejects(jj.snapshot({ cwd: lease.cwd }), /Stale JJ workspace/);
    const child = app("jj", lease.cwd);
    const assertStale = async () => {
      for (const action of ["operations", "workspaces", "bookmarks", "stack"]) {
        await assert.rejects(
          child.invoke(action, {}, { cwd: lease.cwd }),
          /Stale JJ workspace/,
        );
      }
    };
    try {
      await assertStale();
      // Simulate GC in the temporary repo, preserving the current head.
      assert.notEqual(checkoutOp, operation());
      const record = join(
        cwd,
        ".jj",
        "repo",
        "op_store",
        "operations",
        checkoutOp,
      );
      const saved = join(parent, "saved-operation");
      renameSync(record, saved);
      try {
        await assertStale();
        // A corrupt object must still report a storage error.
        writeFileSync(record, Buffer.from([0xff]));
        await assert.rejects(jj.stack({ cwd: lease.cwd }), (error) => {
          assert.doesNotMatch(error.message, /Stale JJ workspace/);
          assert.ok(error.message.includes(checkoutOp), error.message);
          return true;
        });
      } finally {
        rmSync(record, { force: true });
        renameSync(saved, record);
      }
    } finally {
      await child.close();
    }
    assert.equal(readFileSync(join(lease.cwd, "example"), "utf8"), "sample");
    await Promise.all([lease.release(), lease.release()]);
    const releasedAt = operation();
    assert.ok(
      !(await inspect("workspaces")).some((w) => w.name === lease.name),
    );
    assert.equal((await inspect("operations"))[0].id, releasedAt);
    // Bypass the lease's cached release promise to exercise native idempotence.
    await jj.forget({ cwd, name: lease.name });
    assert.equal(operation(), releasedAt);
    assert.ok(!command(cwd, "jj", "workspace", "list").includes(lease.name));
    assert.equal(readFileSync(join(lease.cwd, "example"), "utf8"), "sample");
    writeFileSync(join(cwd, "example"), "changed data");
    await assert.rejects(snapshot, /unsnapshotted/);
    // Make two edits to the same line on sibling changes, then merge them.
    runJJ("new");
    writeFileSync(join(cwd, "example"), "left");
    const left = runJJ("log", "-r", "@", "--no-graph", "-T", "commit_id");
    runJJ("new", "@-");
    writeFileSync(join(cwd, "example"), "right");
    runJJ("new", left, "@");
    assert.equal(
      runJJ("log", "-r", "@", "--no-graph", "-T", "conflict"),
      "true",
    );
    assert.equal((await snapshot()).clean, false);
    await assert.rejects(
      workspace({ cwd }, parent, { sdk: jj, cliFallback: false }),
      /Cannot lease a conflicting working copy/,
    );
    const stack = await inspect("stack");
    assert.equal(stack[0].conflict, true);
    assert.equal(stack[0].parents.length, 2);
    assert.ok(stack[0].parents.includes(left));
    for (const parent of stack[0].parents)
      assert.ok(stack.some((row) => row.revision === parent));
    const operations = await inspect("operations");
    const recentIds = runJJ(
      "op",
      "log",
      "--no-graph",
      "--limit",
      "15",
      "-T",
      'id ++ "\\n"',
    ).split(/\r?\n/);
    assert.deepEqual(
      operations.map((row) => row.id),
      recentIds,
    );
    assert.equal(operations[0].id, operation());
    // Trunk is pushed as main, one PR branch is pushed and one is only
    // local. The stack is everything above trunk, pushed or not; `remote`
    // only says which of its changes are on a remote already. The colocated
    // "git" pseudo-remote counts for neither.
    const bare = join(parent, mode.slice(2) + "-remote.git");
    command(parent, "git", "init", "-q", "--bare", bare);
    runJJ("git", "remote", "add", "upstream", bare);
    const author = [
      "--config",
      "user.name=Example",
      "--config",
      "user.email=test@example.org",
    ];
    const change = (message, bookmark, parentRev) => {
      runJJ(...author, "new", parentRev ?? "@", "-m", message);
      writeFileSync(join(cwd, "example"), message);
      runJJ(...author, "bookmark", "create", bookmark, "-r", "@");
    };
    change("base", "main", "root()");
    change("pr1", "feat1");
    change("pr2", "feat2");
    for (const bookmark of ["main", "feat1"])
      runJJ(
        ...author,
        "git",
        "push",
        "--remote",
        "upstream",
        "--bookmark",
        bookmark,
      );
    const rows = await inspect("stack");
    assert.deepEqual(
      rows
        .slice(0, 3)
        .map((row) => [row.summary, row.bookmarks, row.remote, row.trunk]),
      [
        ["pr2", ["feat2"], false, false],
        ["pr1", ["feat1"], true, false],
        ["base", ["main"], true, true],
      ],
    );
    // depth counts generations from the working copy, which is generation 1.
    const shallow = await jjApp.invoke("stack", { depth: 2 }, { cwd });
    assert.deepEqual(
      shallow.map((row) => row.summary),
      rows.slice(0, 2).map((row) => row.summary),
    );
    for (const depth of [
      1001,
      0,
      -1,
      1.5,
      2 ** 32 + 3,
      NaN,
      Infinity,
      -Infinity,
    ])
      await assert.rejects(
        jj.stack({ cwd, depth }),
        /Stack depth must be an integer from 1 to 1000/,
      );
    // The upper bound itself is accepted.
    assert.ok((await jj.stack({ cwd, depth: 1000 })).length >= 1);
    // The root commit is always trunk, even with no trunk bookmark.
    assert.equal(rows.at(-1).revision, "0".repeat(40));
    assert.equal(rows.at(-1).trunk, true);
    // Create two operation heads without letting a CLI read reconcile them.
    const fork = operation();
    runJJ("bookmark", "create", "first-head", "-r", "@");
    runJJ("--at-op", fork, "bookmark", "create", "second-head", "-r", "@");
    for (const action of ["operations", "workspaces", "bookmarks", "stack"]) {
      await assert.rejects(inspect(action), /single JJ operation head/);
    }
    await jjApp.close();
  }
  console.log(
    "Native Git and both JJ workspace modes passed without CLI access",
  );
} finally {
  process.env.PATH = env.PATH;
  rmSync(parent, { recursive: true, force: true, maxRetries: 5 });
}
