import { delivery, settings } from "omp-delivery-core";
export function register(omp, config, overrides) {
  const app = delivery(config, overrides);
  if (app.guard) omp.on("tool_call", app.guard);
  for (const d of app.descriptors) {
    const T = omp.typebox.Type;
    const parameters = T.Object(
      {
        ...(d.inputSchema.properties.pr
          ? {
              pr: d.inputSchema.required
                ? T.Integer({ minimum: 1 })
                : T.Optional(T.Integer({ minimum: 1 })),
            }
          : {}),
        ...(d.inputSchema.properties.page
          ? { page: T.Optional(T.Integer({ minimum: 1 })) }
          : {}),
        ...(d.inputSchema.properties.depth
          ? {
              depth: T.Optional(
                T.Integer({
                  minimum: 1,
                  maximum: d.inputSchema.properties.depth.maximum,
                }),
              ),
            }
          : {}),
        ...(d.inputSchema.properties.cursor
          ? {
              cursor: T.Optional(
                T.String({
                  minLength: 1,
                  maxLength: d.inputSchema.properties.cursor.maxLength,
                  pattern: d.inputSchema.properties.cursor.pattern,
                }),
              ),
            }
          : {}),
      },
      { additionalProperties: false },
    );
    omp.registerTool({
      name: "delivery_" + d.name,
      label: d.description,
      description: d.description,
      parameters,
      approval:
        d.risk === "read" ? "read" : d.risk === "write" ? "write" : "exec",
      async execute(id, args, signal, update, ctx) {
        const details = await app.invoke(d.name, args, {
          cwd: ctx.cwd,
          signal,
          sessionId: ctx.sessionManager.getSessionId(),
        });
        return {
          details,
          content: [{ type: "text", text: JSON.stringify(details) }],
        };
      },
    });
  }
  return app;
}
export default function extension(omp) {
  register(omp, settings());
}
