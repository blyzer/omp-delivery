import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { check } from "omp-delivery-contracts";
export async function run(command, args, ctx) {
  ctx.signal?.throwIfAborted();
  try {
    const { stdout } = await promisify(execFile)(command, args, {
      cwd: ctx.cwd,
      signal: ctx.signal,
      timeout: ctx.timeout ?? 30000,
      maxBuffer: 4 * 1024 * 1024,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: "0",
        GH_PROMPT_DISABLED: "1",
      },
    });
    return stdout.trimEnd();
  } catch (e) {
    ctx.signal?.throwIfAborted();
    throw new Error(command + " failed (" + (e.code ?? "timeout") + ")");
  }
}
export function api(base, tokenEnv, ctx, scheme = "Bearer") {
  const root = new URL(base);
  check(
    root.protocol === "https:" && !root.username && !root.password,
    "HTTPS required",
  );
  return async (path) => {
    const url = new URL(path, root);
    check(url.origin === root.origin, "Unexpected API host");
    const headers = { Accept: "application/json" };
    const token = tokenEnv && process.env[tokenEnv];
    if (token)
      headers.Authorization =
        scheme +
        " " +
        (scheme === "Basic"
          ? Buffer.from(":" + token).toString("base64")
          : token);
    const timeout = AbortSignal.timeout(15000);
    const res = await (ctx.fetch ?? fetch)(url, {
      headers,
      redirect: "error",
      signal: ctx.signal ? AbortSignal.any([ctx.signal, timeout]) : timeout,
    });
    check(res.ok, "Provider HTTP " + res.status);
    return res.json();
  };
}
export async function nativeRepo(cwd) {
  let vcs;
  try {
    vcs = await import("@oh-my-pi/pi-natives/vcs");
  } catch (e) {
    if (
      e.code === "ERR_MODULE_NOT_FOUND" &&
      e.message.includes("@oh-my-pi/pi-natives")
    )
      return null;
    throw e;
  }
  return vcs.repo(cwd);
}
