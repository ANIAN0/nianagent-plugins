import { Documents } from "./documents.mjs";
import { createGitOperations } from "./git.mjs";
import { fileOperations } from "./contract.mjs";
export async function activate(host) {
  const { gitStatus, gitDiff } = createGitOperations(host.processes.exec);
  const documents = new Documents(host);
  const views = new Map();
  const events = new Map();
  const sweep = () => {
    const now = Date.now();
    for (const [id, view] of views) {
      if (view.expires <= now) {
        views.delete(id);
        events.delete(id);
      }
    }
    for (const [id, queue] of events) {
      const valid = queue.filter((item) => item.until > now);
      if (!valid.length) events.delete(id);
      else if (valid.length !== queue.length) events.set(id, valid);
    }
  };
  const operation = (name, execute) => ({
    ...fileOperations[name],
    execute: async (...args) => ({ value: await execute(...args) }),
  });
  return {
    documents,
    operations: {
      git: operation("git", gitStatus),
      gitDiff: operation("gitDiff", gitDiff),
      tree: operation("tree", documents.tree.bind(documents)),
      info: operation("info", documents.info.bind(documents)),
      text: operation("text", documents.text.bind(documents)),
      bytes: operation("bytes", documents.bytes.bind(documents)),
      state: operation("state", documents.state.bind(documents)),
      reference: operation("reference", documents.reference.bind(documents)),
      selection: operation("selection", async ({ expected, stale, ...input }, context, signal) => {
        if (!stale) {
          const current = await documents.state(input, context);
          if (current.version !== expected)
            throw new Error("来源已变化，请重新选择或明确引用旧选区。");
        }
        return {
          material: await host.materials.selection(
            context,
            { ...input, ...(stale && { stale: true }) },
            signal,
          ),
        };
      }),
      view: operation("view", async (input, context) => {
        sweep();
        const previous = views.get(context.clientId);
        if (!input.active) {
          if (
            previous?.token === input.token &&
            previous.sessionId === context.sessionId &&
            previous.generation === input.generation
          ) {
            previous.until = 0;
            events.delete(context.clientId);
          }
          return { requests: [] };
        }
        if (
          previous &&
          (input.generation < previous.generation ||
            (input.generation === previous.generation &&
              (input.token !== previous.token || previous.until === 0)))
        )
          return { requests: [] };
        if (
          previous?.sessionId !== context.sessionId ||
          previous.token !== input.token ||
          previous.until <= Date.now()
        )
          events.delete(context.clientId);
        if (!previous && views.size >= 512)
          throw new Error("同时查看文件的客户端过多，请稍后重试。");
        views.set(context.clientId, {
          expires: Date.now() + 30000,
          sessionId: context.sessionId,
          token: input.token,
          generation: input.generation,
          until: Date.now() + 15000,
        });
        const requests = (events.get(context.clientId) || []).filter(
          (item) => item.until > Date.now(),
        );
        events.delete(context.clientId);
        return { requests };
      }),
    },
    captureTarget(context, sessionId) {
      sweep();
      const view = views.get(context.clientId);
      return view && view.sessionId === sessionId && view.until > Date.now()
        ? { token: view.token, generation: view.generation }
        : null;
    },
    async requestOpen(input, context, signal) {
      sweep();
      const target = await documents.info(input, context, signal);
      signal?.throwIfAborted();
      const view = views.get(context.clientId);
      const origin = context.targets?.["file-workbench"];
      const requested =
        context.foreground !== false &&
        view?.sessionId === context.sessionId &&
        view.until > Date.now() &&
        origin?.token === view.token &&
        origin.generation === view.generation;
      if (requested) {
        const queue = events.get(context.clientId) || [];
        queue.push({
          path: target.requested,
          until: Date.now() + 14000,
          token: view.token,
        });
        events.set(context.clientId, queue.slice(-8));
        host.emit?.("open-requested", { sessionId: context.sessionId });
      }
      return {
        path: target.path,
        requestedPath: target.requested,
        name: target.name,
        requested,
      };
    },
    presentation(result) {
      const value = result?.details?.moonFileLink;
      if (value && typeof value.path === "string" && typeof value.name === "string")
        return { kind: "file-link", version: 1, payload: JSON.stringify(value) };
    },
    status: () => "可用",
    close() {
      views.clear();
      events.clear();
    },
  };
}
