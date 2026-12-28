export function check(condition, reason) {
  if (!condition) throw new Error(reason);
}
export function positive(x) {
  check(Number.isSafeInteger(x) && x > 0, "Expected a positive integer");
  return x;
}
// How many generations a JJ stack read covers, counting the working copy.
export const maxStackDepth = 1000;
export function stackDepth(x) {
  check(
    Number.isSafeInteger(x) && x >= 1 && x <= maxStackDepth,
    "Stack depth must be an integer from 1 to " + maxStackDepth,
  );
  return x;
}
// An opaque pagination token: 1 to 512 visible ASCII characters. Callers
// percent-encode it into a single query value, so it cannot add parameters.
export const cursorPattern = "^[\\x21-\\x7E]{1,512}$";
const cursorRegex = new RegExp(cursorPattern);
export function cursor(x) {
  check(
    typeof x === "string" && cursorRegex.test(x),
    "Expected an opaque cursor token",
  );
  return x;
}
export function project(path) {
  check(
    typeof path === "string" &&
      /^[\w.-]+(?:\/[\w.-]+)+$/.test(path) &&
      !path.split("/").some((s) => /^\.+$/.test(s)),
    "Invalid repository path",
  );
  return path;
}
export function endpoint(host, path) {
  check(
    typeof host === "string" && /^[a-z0-9][a-z0-9.-]*$/i.test(host),
    "Invalid host",
  );
  return host.toLowerCase() + "/" + project(path);
}
export function remote(url) {
  const m =
    // In the scp form, git@host:22/x, "22" is part of the path, not a port.
    /^(?:(?:https:\/\/(?:[^/@\s]+@)?|ssh:\/\/git@)([\w.-]+)(?::22)?|git@([\w.-]+))[/:]([\w./-]+?)\/?$/i.exec(
      url,
    );
  check(m, "Unsupported remote URL");
  return endpoint(m[1] ?? m[2], m[3].replace(/\.git$/i, ""));
}
export function ci(states) {
  if (!states.length) return "missing";
  if (
    states.some((x) =>
      [
        "failed",
        "failure",
        "error",
        "stopped",
        "cancelled",
        "canceled",
        "declined",
        "expired",
        "timedOut",
        "action_required",
        "stale",
      ].includes(x),
    )
  )
    return "failed";
  if (
    states.some(
      (x) =>
        !["success", "successful", "succeeded", "neutral", "skipped"].includes(
          x,
        ),
    )
  )
    return "pending";
  return states.some((x) => ["success", "successful", "succeeded"].includes(x))
    ? "passed"
    : "missing";
}
export const empty = {
  type: "object",
  properties: {},
  additionalProperties: false,
};
// One page of open pull requests, normalized for stack planning. `limit` is
// the page size asked for; a full page may mean more exist (`truncated`).
export function openPulls(items, limit, map, more) {
  check(Array.isArray(items), "Expected a list of pull requests");
  return {
    pulls: items.map(map).filter((p) => Number.isSafeInteger(p.number)),
    truncated: more ?? items.length >= limit,
  };
}
export const prSchema = {
  type: "object",
  properties: { pr: { type: "integer", minimum: 1 } },
  required: ["pr"],
  additionalProperties: false,
};

// A read that only some readiness checks need. If it fails, the field it
// feeds stays unknown, which those checks report as "-unknown", instead of
// failing the whole pull read. An aborted call still throws.
export async function optional(ctx, read) {
  try {
    return await read();
  } catch (e) {
    if (ctx.signal?.aborted) throw e;
  }
}
// A branch name as a forge reports it, or undefined when it is missing.
export const branchName = (x) => (typeof x === "string" && x ? x : undefined);
// The branch name from a full ref such as refs/heads/main. Only Azure and
// the configured trunk use full refs; other forges report bare names, so a
// branch literally named "refs/heads/main" is not mistaken for main there.
export const branch = (ref) =>
  typeof ref === "string" && ref
    ? ref.replace(/^refs\/heads\//, "")
    : undefined;
// Whether the stack check needs the forge's default branch: not when the
// configuration names the trunk itself.
export const needsTrunk = (c) =>
  !!c.readinessChecks?.includes("stack") && c.trunk === undefined;
