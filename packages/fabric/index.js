import { delivery, settings } from "omp-delivery-core";
export function provider(config, overrides) {
  const app = delivery(config, overrides);
  return {
    name: "delivery",
    description: "Configured delivery actions",
    async list() {
      return app.descriptors;
    },
    async describe(name) {
      return app.descriptors.find((d) => d.name === name);
    },
    async invoke(name, args, ctx) {
      return app.invoke(name, args, {
        cwd: ctx.cwd,
        signal: ctx.signal,
        sessionId: ctx.extensionContext.sessionManager.getSessionId(),
      });
    },
    capabilities: app.capabilities,
    close: app.close,
    guard: app.guard,
  };
}
export default function extension(omp) {
  register(omp, settings());
}
export function register(omp, config, overrides) {
  const first = provider(config, overrides);
  if (first.guard) omp.on("tool_call", first.guard);
  if (!first.guard && !config.actions?.length) return;
  let seen = false;
  omp.events.on("omp-fabric:provider:discover:v1", (event) => {
    if (event.version !== 1) return;
    event.register(seen ? provider(config, overrides) : first, {
      overwrite: seen,
    });
    seen = true;
  });
}
