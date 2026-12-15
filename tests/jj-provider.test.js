import test from "node:test";
import assert from "node:assert/strict";
import { create, fromMcp, workspace } from "omp-delivery-jj";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const ctx = { cwd: process.cwd() };
const value = {
  root: ctx.cwd,
  revision: "a".repeat(40),
  changeId: "k".repeat(32),
  conflict: false,
  empty: true,
};
test("SDK takes precedence and failed reads never fall through", async () => {
  const mcp = { snapshot: () => value };
  const sdk = { snapshot: () => ({ ...value, conflict: true }) };
  const adapter = create({ sdk, mcp, jjCli: false });
  assert.equal((await adapter.snapshot({}, ctx)).clean, false);
  sdk.snapshot = () => {
    throw Error("sdk failed");
  };
  await assert.rejects(adapter.snapshot({}, ctx), /sdk failed/);
  await assert.rejects(adapter.stack({}, ctx), /Missing JJ capability/);
  await assert.rejects(
    create({
      sdk: {
        origin: () => ({
          fetch: "git@github.com:a/b",
          push: "git@github.com:c/b",
        }),
      },
    }).origin({}, ctx),
    /Different fetch/,
  );
});
test("MCP requires structured identity and binds workspace cleanup to the creator", async (t) => {
  const parent = mkdtempSync(join(tmpdir(), "jj-provider-"));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const calls = [];
  const client = {
    async callTool({ name, arguments: args }) {
      calls.push([name, args]);
      return {
        structuredContent: {
          value: { read: value, root: ctx.cwd, add: true, forget: true }[name],
        },
      };
    },
  };
  const mcp = fromMcp(client, {
    snapshot: "read",
    root: "root",
    add: "add",
    forget: "forget",
  });
  const options = { mcp, jjCli: false };
  assert.equal(
    (await create(options).snapshot({}, ctx)).changeId,
    value.changeId,
  );
  const lease = await workspace(ctx, parent, options);
  mcp.forget = () => {
    throw Error("replacement");
  };
  await Promise.all([lease.release(), lease.release()]);
  assert.deepEqual(
    calls.map(([name]) => name),
    ["read", "root", "add", "forget"],
  );
  assert.equal(calls[2][1].name, lease.name);
  assert.equal(calls[3][1].name, lease.name);
  client.callTool = async () => ({ isError: true });
  await assert.rejects(create(options).snapshot({}, ctx), /Invalid JJ MCP/);
});
test("a failed add is never replayed", async () => {
  let calls = 0;
  const sdk = {
    root: () => ctx.cwd,
    add() {
      throw Error("unknown outcome");
    },
    forget() {},
  };
  const mcp = {
    add() {
      calls++;
    },
    forget() {},
  };
  const parent = mkdtempSync(join(tmpdir(), "jj-failed-"));
  try {
    await assert.rejects(
      workspace(ctx, parent, { sdk, mcp }),
      /unknown outcome/,
    );
    assert.equal(calls, 0);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
test("stack depth reaches the provider and is bounded", async () => {
  const seen = [];
  const sdk = { stack: ({ depth }) => (seen.push(depth), []) };
  const adapter = create({ sdk, jjCli: false });
  await adapter.stack({}, ctx);
  await adapter.stack({ depth: 200 }, ctx);
  assert.deepEqual(seen, [undefined, 200]);
  for (const depth of [0, 1001, 2.5, "20"])
    await assert.rejects(adapter.stack({ depth }, ctx), /Stack depth/);
});
