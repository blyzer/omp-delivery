const { Runtime } = await import("../../../../packages/core/runtime.js");
const rt = new Runtime();
let attempts = 0;
rt.install(
  "p",
  async () => {
    if (++attempts === 1) throw new Error("transient");
    return { a: async () => "ok" };
  },
  ["a"],
);
for (let i = 1; i <= 3; i++) {
  try {
    console.log(
      "run",
      i,
      JSON.stringify(await rt.run([{ provider: "p", action: "a" }])),
    );
  } catch (e) {
    console.log("run", i, "->", e.message);
  }
}
console.log("loader calls:", attempts);
