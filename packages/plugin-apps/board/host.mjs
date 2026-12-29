import { agentTools } from "./agent-tools.mjs";
import { toolSpecifications } from "./tool-catalog.mjs";
import { join } from "node:path";
import { board } from "@vercel/board";
import { local } from "@vercel/board/backend-local";
import {
  createToolRegistry,
  formatToolResult,
  formatToolError,
} from "@moon/plugin-app-kit/tools.mjs";
import { boardOperations, DESTRUCTIVE_TOOLS, READ_ONLY_TOOLS } from "./contract.mjs";

export { READ_ONLY_TOOLS };

function normalizeName(raw, fallback) {
  const value = String(raw || "").trim();
  return value || fallback;
}

export function validateBoardName(raw) {
  const name = normalizeName(raw, "moon");
  if (
    name.length > 64 ||
    name === "." ||
    name === ".." ||
    /[\\/\0<>:"|?*]/.test(name) ||
    name.includes("..")
  ) {
    throw new Error("看板名称包含非法字符或路径片段，请使用普通名称（如 moon）。");
  }
  return name;
}

function summarizeMessage(item) {
  if (!item || typeof item !== "object") return null;
  return {
    id: String(item.id ?? ""),
    channel: String(item.channel ?? ""),
    threadId: item.re ? String(item.re) : null,
    text: String(item.text ?? ""),
    by: item.author?.handle
      ? String(item.author.handle)
      : item.by?.handle
        ? String(item.by.handle)
        : item.by?.actor
          ? String(item.by.actor)
          : item.by?.name
            ? String(item.by.name)
            : typeof item.by === "string"
              ? item.by
              : null,
    createdAt: item.at ? String(item.at) : item.createdAt ? String(item.createdAt) : null,
  };
}

function summarizeTask(item) {
  if (!item || typeof item !== "object") return null;
  // SDK returns ThreadSummaryView ({ message, replies, last }) from tasks.list,
  // ClaimedTask ({ task: MessageView, ... }) from tasks.claim,
  // and MessageView directly from tasks.create / held().complete|fail|release.
  const msg =
    item.message && typeof item.message === "object"
      ? item.message
      : item.task && typeof item.task === "object" && "id" in item.task
        ? item.task
        : item;
  const meta = msg.task ?? {};
  const claim = meta.claim && Date.parse(meta.claim.until) > Date.now() ? meta.claim : null;
  return {
    id: String(msg.id),
    channel: msg.channel,
    text: msg.text,
    status: meta.state === "claimed" && !claim ? "ready" : (meta.state ?? "ready"),
    creator: msg.author?.handle ?? meta.by ?? null,
    owner: claim?.actor ?? meta.for ?? null,
    assignee: meta.for ?? null,
    claimant: claim?.actor ?? null,
    until: claim?.until ?? null,
    result: meta.result ?? null,
    reason: meta.blocked?.reason ?? meta.reason ?? null,
    createdAt: msg.createdAt ?? null,
    updatedAt: item.last?.createdAt ?? msg.createdAt ?? null,
  };
}

export async function activate(host) {
  const storageDir = join(host.directory, "boards");
  const config = {
    boardName: validateBoardName(host.configuration?.boardName),
    defaultChannel: normalizeName(host.configuration?.defaultChannel, "general"),
    defaultActor: normalizeName(host.configuration?.defaultActor, "moon"),
    readOnly: Boolean(host.configuration?.readOnly),
  };

  const backend = local({ dir: storageDir });
  const rootHandle = board({ backend, name: config.boardName });

  let closed = false;
  let frozen = false;
  const lifecycle = new AbortController();

  const actorHandle = (actor) => {
    const name = normalizeName(actor, config.defaultActor);
    return rootHandle.as(name);
  };

  const assertActive = (signal) => {
    host.scope.guard();
    signal?.throwIfAborted();
    if (closed) throw new Error("Board 插件已停用。");
    if (frozen) throw new Error("Board 插件正在更新配置或停用。");
  };

  const assertWritable = () => {
    if (config.readOnly)
      throw Object.assign(new Error("Board 当前处于只读模式，已拒绝写入操作。"), { status: 403 });
  };

  const listChannelsData = async () => {
    const items = [];
    let after;
    do {
      const page = await rootHandle.channels({ after, limit: 500 });
      items.push(...page.channels);
      after = page.next;
    } while (after);
    return items.map((ch) => ({
      name: typeof ch === "string" ? ch : String(ch?.path ?? ch?.name ?? ch?.channel ?? ""),
      messageCount:
        typeof ch?.messages === "number"
          ? ch.messages
          : typeof ch?.count === "number"
            ? ch.count
            : typeof ch?.messageCount === "number"
              ? ch.messageCount
              : null,
    }));
  };

  const readChannelData = async (channel, limit = 30) => {
    const targetChannel = normalizeName(channel, config.defaultChannel);
    const ch = rootHandle.channel(targetChannel);
    const res = typeof ch?.messages === "function" ? await ch.messages({ limit }) : await ch;
    const raw = Array.isArray(res) ? res : Array.isArray(res?.messages) ? res.messages : [];
    return {
      channel: targetChannel,
      messages: raw.map(summarizeMessage).filter(Boolean),
    };
  };

  const listTasksData = async ({ channel, status, after, limit = 30 } = {}) => {
    const state = status ? String(status).trim() : "";
    const query = {
      ...(channel ? { channel: String(channel).trim() } : {}),
      ...(state ? { state } : {}),
      after,
      limit,
    };
    const res = await rootHandle.tasks.list(query);
    const raw = Array.isArray(res) ? res : Array.isArray(res?.tasks) ? res.tasks : [];
    return {
      tasks: raw.map(summarizeTask).filter(Boolean),
      cursor: res.cursor,
    };
  };

  // SDK pages tasks oldest first. Fetch full pages only when an exact count or sorted snapshot is needed.
  async function allTasks(status, signal) {
    const tasks = [];
    let after;
    for (;;) {
      assertActive(signal);
      const page = await listTasksData({ status, after, limit: 200 });
      tasks.push(...page.tasks);
      if (page.tasks.length < 200 || page.cursor === after) return tasks;
      after = page.cursor;
    }
  }

  const postMessageData = async (input, action = "post_message") => {
    assertWritable();
    const text = String(input?.text || "").trim();
    if (!text) throw Object.assign(new Error("消息正文不能为空。"), { status: 400 });
    const channel = normalizeName(input?.channel, config.defaultChannel);
    const handle = actorHandle(input?.actor);
    const created = await handle.post(channel, {
      text,
      ...(input.clientId ? { id: input.clientId } : {}),
      ...(input?.labels ? { labels: input.labels } : {}),
    });
    host.emit?.("board-changed", { action, channel });
    return { message: summarizeMessage(created) };
  };

  const createTaskData = async (input, action = "create_task") => {
    assertWritable();
    const text = String(input?.text || "").trim();
    if (!text) throw Object.assign(new Error("任务描述不能为空。"), { status: 400 });
    const channel = normalizeName(input?.channel, config.defaultChannel);
    const handle = actorHandle(input?.actor);
    const created = await handle.tasks.create(channel, {
      text,
      ...(input.clientId ? { id: input.clientId } : {}),
      ...(input?.labels ? { labels: input.labels } : {}),
    });
    host.emit?.("board-changed", { action, channel });
    return { task: summarizeTask(created) };
  };

  const runners = {
    list_channels: async () => ({ channels: await listChannelsData() }),
    read_channel: async (input) => readChannelData(input?.channel, input?.limit ?? 30),
    list_threads: async ({ channel, text, limit = 30, before }) => {
      const page = await rootHandle.threads({
        channel: normalizeName(channel, config.defaultChannel),
        text,
        limit,
        before,
      });
      return {
        threads: page.threads.map(({ message, replies, last }) => ({
          root: summarizeMessage(message),
          replies,
          last: summarizeMessage(last),
        })),
        older: page.older ?? null,
      };
    },
    read_thread: async ({ threadId, after, fromStart, limit = 50 }) => {
      const page = await rootHandle.thread(threadId, {
        after: after ?? (fromStart ? threadId : undefined),
        limit: limit + 1,
      });
      const more = page.replies.length > limit;
      const forward = Boolean(after || fromStart);
      const messages = (forward ? page.replies.slice(0, limit) : page.replies.slice(-limit)).map(
        summarizeMessage,
      );
      return {
        root: summarizeMessage(page.message),
        messages,
        task: page.message.task ? summarizeTask(page.message) : null,
        next: forward && more ? messages.at(-1).id : null,
        hasEarlier: !forward && more,
      };
    },
    list_tasks: listTasksData,
    post_message: (input) => postMessageData(input, "post_message"),
    reply_thread: async (input) => {
      assertWritable();
      const handle = actorHandle(input?.actor);
      const text = input.text.trim();
      if (!text) throw Object.assign(new Error("回复不能为空。"), { status: 400 });
      const created = await handle.reply(input.threadId, {
        text,
        ...(input.clientId ? { id: input.clientId } : {}),
      });
      host.emit?.("board-changed", {
        action: "reply_thread",
        threadId: String(input.threadId),
      });
      return { message: summarizeMessage(created) };
    },
    create_task: (input) => createTaskData(input, "create_task"),
    claim_task: async (input) => {
      assertWritable();
      const handle = actorHandle(input?.actor);
      const lease = input?.leaseSeconds;
      const claimed = input?.taskId
        ? await handle.tasks.claim(String(input.taskId), lease ? { lease } : undefined)
        : await handle.tasks.claim({
            channel: normalizeName(input?.channel, config.defaultChannel),
            ...(lease ? { lease } : {}),
          });
      if (!claimed) return { claimed: false, task: null, lease: null };
      host.emit?.("board-changed", {
        action: "claim_task",
        taskId: claimed.task.id,
      });
      return {
        claimed: true,
        task: summarizeTask(claimed.task),
        lease: {
          id: claimed.task.id,
          epoch: claimed.epoch,
          token: claimed.token,
          until: claimed.until,
        },
      };
    },
    renew_task: async ({ id, epoch, token, actor, leaseSeconds }) => {
      assertWritable();
      const renewed = await actorHandle(actor).tasks.held(id, { epoch, token }).renew(leaseSeconds);
      host.emit?.("board-changed", { action: "renew_task", taskId: id });
      return {
        task: summarizeTask(renewed.task),
        lease: { id, epoch: renewed.epoch, token: renewed.token, until: renewed.until },
      };
    },
    complete_task: async (input) => {
      assertWritable();
      const handle = actorHandle(input?.actor);
      const res = await handle.tasks
        .held(String(input.id), {
          epoch: Number(input.epoch),
          token: String(input.token),
        })
        .complete(input?.result ? String(input.result) : undefined);
      host.emit?.("board-changed", {
        action: "complete_task",
        taskId: String(input.id),
      });
      return { task: summarizeTask(res) };
    },
    fail_task: async (input) => {
      assertWritable();
      const handle = actorHandle(input?.actor);
      const res = await handle.tasks
        .held(String(input.id), {
          epoch: Number(input.epoch),
          token: String(input.token),
        })
        .fail(String(input.reason));
      host.emit?.("board-changed", {
        action: "fail_task",
        taskId: String(input.id),
      });
      return { task: summarizeTask(res) };
    },
    release_task: async (input) => {
      assertWritable();
      const handle = actorHandle(input?.actor);
      const res = await handle.tasks
        .held(String(input.id), {
          epoch: Number(input.epoch),
          token: String(input.token),
        })
        .release();
      host.emit?.("board-changed", {
        action: "release_task",
        taskId: String(input.id),
      });
      return { task: summarizeTask(res) };
    },
  };
  const toolDefinitions = toolSpecifications.map((spec) => ({ ...spec, run: runners[spec.name] }));

  const buildStatus = async () => {
    const [channels, tasksRes] = await Promise.all([listChannelsData(), allTasks("open")]);
    return {
      boardName: config.boardName,
      defaultChannel: config.defaultChannel,
      defaultActor: config.defaultActor,
      storageDir,
      readOnly: config.readOnly,
      channelCount: channels.length,
      taskCount: tasksRes.length,
      tools: agentTools.describeTools(config.readOnly),
    };
  };

  const { tools, sharedTools } = createToolRegistry(
    toolDefinitions.map((tool) => {
      const readOnly = READ_ONLY_TOOLS.has(tool.name);
      const destructive = DESTRUCTIVE_TOOLS.has(tool.name);
      return {
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
        shareable: tool.shareable !== false,
        annotations: {
          readOnlyHint: readOnly,
          destructiveHint: destructive,
          idempotentHint: readOnly,
          openWorldHint: false,
        },
        async execute(input, _context, signal) {
          try {
            const active = AbortSignal.any(
              signal ? [signal, lifecycle.signal] : [lifecycle.signal],
            );
            assertActive(active);
            const result = await tool.run(input || {});
            return formatToolResult(result);
          } catch (error) {
            if (error.code === "claim_lost")
              return formatToolError(
                "claim_lost：租约已失效，请停止执行并重新查询任务状态，勿重复提交。",
              );
            return formatToolError(error);
          }
        },
      };
    }),
  );

  const operation = (name, handler) => ({
    ...boardOperations[name],
    async execute(input, context) {
      const signal = context?.signal;
      assertActive(signal);
      return { value: await handler(input || {}) };
    },
  });

  return {
    // Only the local workbench adapter consumes these helpers. Worker exports stay manifest-bound.
    boardView: {
      rootHandle,
      config,
      storageDir,
      runners,
      allTasks,
      listChannelsData,
      readChannelData,
    },
    tools,
    sharedTools,
    operations: {
      status: operation("status", buildStatus),
      listChannels: operation("listChannels", async () => ({
        channels: await listChannelsData(),
      })),
      readChannel: operation("readChannel", async (input) =>
        readChannelData(input?.channel, input?.limit ?? 30),
      ),
      postMessage: operation("postMessage", (input) => postMessageData(input, "postMessage")),
      listTasks: operation("listTasks", async (input) =>
        listTasksData({
          channel: input?.channel,
          status: input?.status,
          after: input?.after,
          limit: input?.limit ?? 30,
        }),
      ),
      createTask: operation("createTask", (input) => createTaskData(input, "createTask")),
    },
    status() {
      return config.readOnly ? "read-only" : "ready";
    },
    quiesce() {
      frozen = true;
    },
    resume() {
      frozen = false;
    },
    async close() {
      closed = true;
      frozen = true;
      lifecycle.abort();
      await backend.close();
    },
  };
}
