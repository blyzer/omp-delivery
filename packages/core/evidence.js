import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { branch, check, positive } from "omp-delivery-contracts";
import { run } from "./io.js";
const digest = (value) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
export async function evidence(action, c, ctx, snapshot, pull, checkRunner) {
  const before = await snapshot();
  check(before.clean, "Dirty or conflicting checkout");
  const key = digest([
    before.root,
    before.vcs,
    c.repo,
    c.host,
    c.forge,
    c.checks,
    c.treeSafe,
  ]);
  const file = join(c.stateDir, key + ".json");
  const read = async () => {
    try {
      return JSON.parse(await readFile(file, "utf8"));
    } catch (e) {
      if (e.code === "ENOENT") return null;
      if (e instanceof SyntaxError)
        throw new Error(
          "Unreadable evidence record " +
            file +
            ": delete it and claim the revision again",
        );
      throw e;
    }
  };
  if (action === "readiness" || action === "freshness") {
    const record = await read();
    const blockers = [];
    if (!record?.passed) blockers.push("no-passing-evidence");
    if (
      !record?.verifier ||
      !record.author ||
      record.author === record.verifier
    )
      blockers.push("no-independent-verifier");
    const age = Date.now() - record?.timestamp;
    const exact = before.revision === record?.revision;
    const sameTree =
      !exact &&
      !!before.tree &&
      before.tree === record?.tree &&
      c.treeSafe === true &&
      Number.isSafeInteger(c.reuseMaxAgeMs) &&
      age >= 0 &&
      age < c.reuseMaxAgeMs;
    if (!exact && !sameTree) blockers.push("revision-changed");
    if (c.maxAgeMs !== undefined && !(age >= 0 && age < positive(c.maxAgeMs)))
      blockers.push("expired");
    if (sameTree && action !== "readiness") blockers.push("live-ci-required");
    if (pull) {
      if (!pull.open) blockers.push("not-open");
      if (pull.revision !== before.revision) blockers.push("head-mismatch");
      if (pull.ci !== "passed") blockers.push("ci-" + pull.ci);
      // Opt-in checks. A forge that does not report the field blocks with
      // "-unknown" rather than passing.
      const extra = c.readinessChecks ?? [];
      if (extra.includes("draft") && pull.draft !== false)
        blockers.push(pull.draft === true ? "draft" : "draft-unknown");
      if (extra.includes("approval") && pull.approved !== true)
        blockers.push(
          pull.approved === false ? "not-approved" : "approval-unknown",
        );
      // A stacked PR targets another PR's branch, not trunk; merging it
      // there does not deliver it. The configured trunk wins over the one
      // the forge reports.
      if (extra.includes("stack")) {
        const trunk = branch(c.trunk?.trim()) ?? pull.trunk;
        if (!pull.base || !trunk) blockers.push("stack-unknown");
        else if (pull.base !== trunk) blockers.push("stacked");
      }
    }
    return {
      ready: !blockers.length,
      blockers,
      revision: before.revision,
      verifiedRevision: record?.revision ?? null,
      reused: !!sameTree && !blockers.length,
      ci: pull?.ci,
      base: pull?.base,
      certificate: record?.id,
    };
  }
  const session = ctx.sessionId;
  check(
    typeof session === "string" && session.trim(),
    "A host session is required",
  );
  check(
    Array.isArray(c.checks) &&
      c.checks.length &&
      c.checks.every(
        (a) =>
          Array.isArray(a) && a.length && a.every((x) => typeof x === "string"),
      ),
    "Configure trusted check argv arrays",
  );
  await mkdir(c.stateDir, { recursive: true, mode: 0o700 });
  try {
    await mkdir(file + ".lock");
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
    // The lock is never taken over: its owner may still be running.
    throw new Error(
      "Evidence is locked by " +
        file +
        ".lock. If no claim or verify is running, remove that directory",
    );
  }
  const save = async (record) => {
    const tmp = file + ".lock/next";
    await writeFile(tmp, JSON.stringify(record), { mode: 0o600 });
    await rename(tmp, file);
  };
  try {
    const old = await read();
    if (action === "claim") {
      if (old?.revision === before.revision) {
        check(old.author === session, "Revision already claimed");
        return { revision: before.revision, existing: true };
      }
      await save({ revision: before.revision, author: session, passed: false });
      return { revision: before.revision };
    }
    check(
      action === "verify" && old?.author && old.revision === before.revision,
      "Claim this revision first",
    );
    check(session !== old.author, "A different host session must verify");
    const record = {
      revision: before.revision,
      author: old.author,
      verifier: session,
      passed: false,
    };
    await save(record);
    const outputs = [];
    for (const [cmd, ...args] of c.checks) {
      check(
        checkRunner || c.cliFallback !== false,
        "Missing verification runner",
      );
      const text = await (checkRunner ?? run)(cmd, args, {
        ...ctx,
        cwd: before.root,
        timeout: c.timeoutMs ?? 120000,
      });
      check(typeof text === "string", "Expected successful check output");
      outputs.push(digest(text));
    }
    const after = await snapshot();
    check(
      after.clean &&
        before.revision === after.revision &&
        before.root === after.root,
      "Checkout changed during checks",
    );
    const result = {
      ...record,
      passed: true,
      id: randomUUID(),
      tree: before.tree,
      timestamp: Date.now(),
      outputs,
    };
    await save(result);
    return {
      passed: true,
      revision: result.revision,
      certificate: result.id,
      outputs,
    };
  } finally {
    await rm(file + ".lock", { recursive: true, force: true });
  }
}
