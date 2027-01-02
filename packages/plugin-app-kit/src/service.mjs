// The plugin owns readiness and process identity. Only its own child can be stopped.
export function createServiceLifecycle({ ownership, start, connect, stop }) {
  let pending;
  const external = ownership === "external";
  return {
    get pending() { return pending; },
    start(input, signal) {
      if (!pending) {
        const ready = external ? connect(input, signal) : start(input, signal);
        pending = { signal, ready: ready.finally(() => { pending = undefined; }) };
      }
      return pending;
    },
    async stop() {
      if (!external) await stop();
    },
  };
}
