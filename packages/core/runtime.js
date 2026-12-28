import { check } from "omp-delivery-contracts";
export class Runtime {
  #active = new Map();
  #closed = false;
  async install(name, load, actions) {
    check(
      !this.#closed && typeof load === "function" && actions.length,
      "Invalid provider",
    );
    const prior = this.#active.get(name);
    const slot = { users: 0, actions: [...actions], load };
    if (prior) {
      await this.#start(slot);
      if (this.#active.get(name) !== prior || this.#closed) {
        await slot.instance.close?.();
        throw new Error("Binding changed during activation");
      }
    }
    this.#active.set(name, slot);
    if (prior) await this.#retire(prior);
  }
  async #start(slot) {
    slot.loading ??= Promise.resolve()
      .then(slot.load)
      .then(async (instance) => {
        for (const a of slot.actions)
          if (
            !Object.hasOwn(instance ?? {}, a) ||
            typeof instance[a] !== "function"
          ) {
            await instance?.close?.();
            throw new Error("Missing action " + a);
          }
        slot.instance = instance;
        return instance;
      })
      .catch((e) => {
        // A failed load is not kept: the next call tries again.
        slot.loading = undefined;
        throw e;
      });
    return slot.loading;
  }
  async #retire(slot) {
    slot.retired = true;
    if (!slot.users && !slot.disposed) {
      slot.disposed = true;
      await slot.instance?.close?.();
    }
  }
  async disable(name) {
    const slot = this.#active.get(name);
    this.#active.delete(name);
    if (slot) await this.#retire(slot);
  }
  async close() {
    this.#closed = true;
    await Promise.all([...this.#active.keys()].map((k) => this.disable(k)));
  }
  async run(steps, context = {}) {
    const plan = steps.map(({ provider, action, args = {} }) => {
      const slot = this.#active.get(provider);
      check(
        slot?.actions.includes(action),
        "Unavailable capability " + provider + "." + action,
      );
      return { slot, action, args };
    });
    const slots = new Set(plan.map((s) => s.slot));
    for (const slot of slots) slot.users++;
    const results = [];
    try {
      for (const { slot, action, args } of plan) {
        context.signal?.throwIfAborted();
        const instance = await this.#start(slot);
        context.signal?.throwIfAborted();
        const result = await instance[action](args, context);
        results.push(result);
        if (result?.ready === false || result?.passed === false) break;
      }
      return results;
    } finally {
      await Promise.all(
        [...slots].map(async (slot) => {
          slot.users--;
          if (slot.retired) await this.#retire(slot);
        }),
      );
    }
  }
}
