export function check(condition, reason) {
  if (!condition) throw new Error(reason);
}
export function positive(x) {
  check(Number.isSafeInteger(x) && x > 0, "Expected a positive integer");
  return x;
}
export function cursor(x) {
  check(
    typeof x === "string" && /^[A-Za-z0-9._~+/=-]{1,512}$/.test(x),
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
    /^(?:https:\/\/(?:[^/@\s]+@)?|ssh:\/\/git@|git@)([\w.-]+)(?::22)?[/:]([\w./-]+?)\/?$/i.exec(
      url,
    );
  check(m, "Unsupported remote URL");
  return endpoint(m[1], m[2].replace(/\.git$/i, ""));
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
export const prSchema = {
  type: "object",
  properties: { pr: { type: "integer", minimum: 1 } },
  required: ["pr"],
  additionalProperties: false,
};
