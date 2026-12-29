import { createHash } from "node:crypto";
import { createPluginStorage } from "@moon/workbench-shared/plugin-storage.mjs";
import {
  activate as openBoard,
  validateBoardName,
} from "../../../../packages/plugin-apps/board/host.mjs";
import {
  object,
  int,
  str,
  clientId,
  channelName,
  settingsSchema,
  boardOperations,
} from "../../../../packages/plugin-apps/board/contract.mjs";

const file = "standalone-board.json";
const initial = { revision: 0 };
const stale = () =>
  Object.assign(new Error("看板或配置已变化，请刷新后再操作。草稿已保留。"), { status: 409 });

export async function resolveSettings(settings) {
  if (settings.managed) return settings;
  const { storage } = createPluginStorage(settings.directory);
  const saved = await storage.readJson(file, initial);
  return {
    ...settings,
    revision: saved.revision,
    configuration: saved.configuration ?? settings.configuration,
  };
}

const target = str("页面打开时的配置标识");
const channel = channelName("频道");
const threadId = str("根消息 ID", { minLength: 1 });
const cursor = str("事件或分页游标", { minLength: 1 });
const limit = int("每页条数", 1, 100);
const action = (input, fn) => ({
  input,
  async execute(data, context, signal) {
    return { value: await fn(data, signal) };
  },
});

export async function activate(host) {
  const app = await openBoard(host);
  const { rootHandle, config, storageDir, runners, allTasks, listChannelsData, readChannelData } =
    app.boardView;
  const { managed } = host.settings;
  const stamp = () => createHash("sha256").update(JSON.stringify(host.settings)).digest("hex");
  const check = (data) => {
    host.scope.guard();
    if (data.target !== stamp()) throw stale();
  };
  const guarded = (input, fn) =>
    action(input, (data, signal) => {
      check(data);
      return fn(data, signal);
    });

  // Share a bounded SDK long poll across tabs at the same position. A timeout
  // reopens the poll against SQLite, including changes from the plugin process.
  const lifetime = new AbortController();
  const waiting = new Map();
  function changes({ after }) {
    if (!waiting.has(after)) {
      const request = rootHandle
        .poll({ all: true, after, wait: 8 }, lifetime.signal)
        .then((page) => ({ cursor: page.cursor, changed: page.events.length > 0 }))
        .finally(() => waiting.delete(after));
      waiting.set(after, request);
    }
    return waiting.get(after);
  }

  // Keep one activity-ordered index per board position. Expired leases must
  // invalidate it even when there was no event.
  let index;
  async function overview(position) {
    if (index?.position === position && Date.now() < index.expires) return index;
    // Ordinary posts don't invalidate the task list. A reply to a task does.
    const prior = index;
    let tasks;
    if (prior && Date.now() < prior.expires) {
      const page = await rootHandle.poll(
        { all: true, after: prior.position, wait: 0 },
        lifetime.signal,
      );
      if (
        page.cursor === position &&
        page.events.every(
          (e) => e.type === "message.posted" && e.message && !e.message.task && !e.message.re,
        )
      )
        tasks = prior.tasks;
    }
    const channels = await listChannelsData();
    if (!tasks) tasks = await allTasks("all", lifetime.signal);
    tasks.sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
    let expires = Infinity;
    let open = 0;
    for (const task of tasks) {
      if (task.until) expires = Math.min(expires, Date.parse(task.until));
      if (!["completed", "failed", "canceled"].includes(task.status)) open++;
    }
    index = { position, channels, tasks, expires, open };
    return index;
  }
  const snapshot = action(
    object(
      {
        channel,
        status: str("任务状态"),
        taskChannel: str("任务频道"),
        offset: int("起点", 0),
      },
      [],
    ),
    async (input) => {
      const selected = input.channel || config.defaultChannel;
      const { cursor } = await rootHandle.poll({ all: true, last: 1 });
      const [data, feed] = await Promise.all([overview(cursor), readChannelData(selected)]);
      const tasks = data.tasks.filter(
        (t) =>
          (!input.status || t.status === input.status) &&
          (!input.taskChannel || t.channel === input.taskChannel),
      );
      const offset = Math.min(
        input.offset ?? 0,
        Math.max(0, Math.floor((tasks.length - 1) / 30) * 30),
      );
      return {
        target: stamp(),
        managed,
        revision: host.settings.revision ?? 0,
        config,
        storageDir,
        cursor,
        channels: data.channels.map((ch) => ch.name),
        ...feed,
        tasks: tasks.slice(offset, offset + 30),
        offset,
        total: tasks.length,
        open: data.open,
        expires: Number.isFinite(data.expires) ? data.expires : null,
      };
    },
  );
  const write = (name, run) => {
    const spec = boardOperations[name].input;
    return guarded(object({ ...spec.properties, target }, [...spec.required, "target"]), run);
  };
  return {
    sharedTools: app.sharedTools,
    async close() {
      lifetime.abort();
      await app.close();
    },
    operations: {
      ...app.operations,
      snapshot,
      changes: guarded(object({ target, after: cursor }), changes),
      history: guarded(
        object(
          { target, channel, before: cursor, text: str("搜索内容", { maxLength: 200 }), limit },
          ["target", "channel"],
        ),
        runners.list_threads,
      ),
      thread: guarded(
        object({ target, threadId, after: cursor, limit }, ["target", "threadId"]),
        (input) => runners.read_thread({ ...input, fromStart: true }),
      ),
      replyThread: guarded(
        object({
          target,
          threadId,
          clientId,
          text: boardOperations.postMessage.input.properties.text,
        }),
        runners.reply_thread,
      ),
      postMessage: write("postMessage", runners.post_message),
      createTask: write("createTask", runners.create_task),
      saveWorkbenchConfiguration: guarded(
        object({ target, revision: int("读取版本", 0), configuration: settingsSchema }),
        async (data, signal) => {
          const revision = host.settings.revision ?? 0;
          if (data.revision !== revision) throw stale();
          validateBoardName(data.configuration.boardName);
          if (!data.configuration.defaultChannel.trim() || !data.configuration.defaultActor.trim())
            throw Object.assign(new Error("请填写默认频道和发帖身份。"), { status: 400 });
          if (managed)
            throw Object.assign(new Error("请通过 Moon 保存托管配置。"), { status: 424 });
          const saved = await host.storage.updateJson(
            file,
            initial,
            revision,
            () => ({ configuration: data.configuration }),
            { signal },
          );
          return { revision: saved.revision };
        },
      ),
    },
  };
}
