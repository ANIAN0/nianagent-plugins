import { basename, dirname, isAbsolute } from "node:path";
import { assertLocalPath } from "@moon/plugin-app-kit/local-path.mjs";
import { Documents } from "./documents.mjs";
import { createGitOperations } from "./git.mjs";
import { fileOperations } from "./contract.mjs";

import { fileCapabilityOperations, fileToResourceRef, validateFileRefInput } from "./resource-contract.mjs";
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

  const resolveFileResource = async (ref, purpose, context = {}, signal) => {
    const validationError = validateFileRefInput(ref);
    if (validationError) {
      return { status: "error", ref, purpose, message: validationError };
    }
    try {
      signal?.throwIfAborted();
      if (!context?.cwd && !isAbsolute(ref.id)) throw new Error("相对路径需要工作目录。");
      if (!context?.cwd) {
        assertLocalPath(ref.id, "文件路径");
        context = { ...context, cwd: ref.kind === "directory" ? ref.id : dirname(ref.id) };
      }
      {
        if (ref.kind === "directory") {
          const listing = await documents.tree({ path: ref.id }, context, signal);
          const updatedRef = fileToResourceRef({
            path: listing.path,
            name: basename(listing.path),
            kind: "directory",
          });
          return {
            status: "available",
            ref: updatedRef,
            purpose,
            path: listing.path,
            meta: {
              cwd: listing.cwd,
              entryCount: listing.entries.length,
              truncated: listing.truncated,
            },
          };
        }
        const info = await documents.info({ path: ref.id }, context, signal);
        const updatedRef = fileToResourceRef({
          path: info.path,
          name: info.name,
          kind: ref.kind,
          mimeType: info.mimeType,
          version: info.version,
        });
        if (ref.revision && ref.revision !== info.version) return { status: "modified", ref, purpose };
        let data;
        if (
          (purpose === "read" || purpose === "preview") &&
          (info.kind === "text" || info.kind === "markdown")
        ) {
          const page = await documents.text({ path: info.path, expected: info.version }, context, signal);
          data = {
            content: purpose === "preview" ? page.content.slice(0, 8192) : page.content,
            complete: page.complete && (purpose !== "preview" || page.content.length <= 8192),
            line: page.line,
            endLine: page.endLine,
          };
        }
        return {
          status: "available",
          ref: updatedRef,
          purpose,
          path: info.path,
          mimeType: info.mimeType,
          size: info.bytes,
          ...(data ? { data } : {}),
          meta: {
            requested: info.requested,
            displayPath: info.displayPath,
            kind: info.kind,
            version: info.version,
            changed: Boolean(ref.revision && ref.revision !== info.version),
          },
        };
      }
    } catch (error) {
      if (signal?.aborted) throw error;
      const message = error instanceof Error ? error.message : String(error);
      const missing = error?.code === "ENOENT" || /不存在|无法读取|ENOENT/i.test(message);
      return {
        status: missing ? "missing" : "error",
        ref,
        purpose,
        message,
      };
    }
  };

  async function requestOpen(input, context, signal) {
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
  }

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
      openFile: {
        ...fileCapabilityOperations.openFile,
        async execute(input = {}, context = {}, signal) {
          if (input.ref && (validateFileRefInput(input.ref) || input.path))
            throw new Error("请提供唯一有效文件引用。");
          if (input.ref) {
            const result = await resolveFileResource(input.ref, "open", context, signal);
            if (result.status !== "available") return { ...result, requested: false };
          }
          const target =
            typeof input.path === "string" && input.path.trim()
              ? input.path.trim()
              : typeof input.ref?.id === "string" && input.ref.id.trim()
                ? input.ref.id.trim()
                : "";
          if (!target) throw new Error("请提供有效的文件 path 或 ResourceRef。");
          if (context?.cwd && context?.clientId && context?.sessionId) {
            const opened = await requestOpen({ path: target }, context, signal);
            return {
              ...opened,
              ref: fileToResourceRef({ path: opened.path, name: opened.name }),
            };
          }
          const resolved = await resolveFileResource(
            input.ref || fileToResourceRef({ path: target }),
            "open",
            context,
            signal,
          );
          return {
            path: resolved.path || target,
            name: resolved.ref?.snapshot?.title || basename(target),
            requested: false,
            status: resolved.status,
            ref: resolved.ref,
            ...(resolved.message ? { message: resolved.message } : {}),
          };
        },
      },
      resourceResolve: {
        ...fileCapabilityOperations.resourceResolve,
        async execute(input, context, signal) {
          return resolveFileResource(input.ref, input.purpose, context, signal);
        },
      },
      resourceResolveMany: {
        ...fileCapabilityOperations.resourceResolveMany,
        async execute(input, context, signal) {
          const refs = Array.isArray(input?.refs) ? input.refs : [];
          const items = [];
          for (const ref of refs) {
            signal?.throwIfAborted();
            items.push(await resolveFileResource(ref, input.purpose, context, signal));
          }
          return { items };
        },
      },
      selection: operation("selection", async ({ expected, stale, ...input }, context, signal) => {
        if (!stale) {
          const current = await documents.state(input, context);
          if (current.version !== expected) throw new Error("来源已变化，请重新选择或明确引用旧选区。");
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
        if (!previous && views.size >= 512) throw new Error("同时查看文件的客户端过多，请稍后重试。");
        views.set(context.clientId, {
          expires: Date.now() + 30000,
          sessionId: context.sessionId,
          token: input.token,
          generation: input.generation,
          until: Date.now() + 15000,
        });
        const requests = (events.get(context.clientId) || []).filter((item) => item.until > Date.now());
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
    requestOpen,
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
