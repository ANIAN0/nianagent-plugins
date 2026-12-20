import { createHash, randomUUID } from "node:crypto";

function failure(summary, code = "task_rejected") {
  return Object.assign(new Error(summary), {
    name: "MoonOperationError",
    issue: { code, summary, recovery: code === "task_uncertain" ? "check" : "settings" },
  });
}

function target(url) {
  try {
    const parsed = new URL(url);
    if (["http:", "https:"].includes(parsed.protocol) && !parsed.username && !parsed.password)
      return parsed;
  } catch {}
  throw failure("网页地址无效，请核对 HTTP 或 HTTPS 地址。", "task_not_started");
}

// Serialized into the target tab. Return a fixed status, never the field value.
async function fill(href, label, text) {
  const end = Date.now() + 10000;
  const matches = () =>
    [...document.querySelectorAll("input,textarea")].filter((el) => {
      if (
        el.matches(":disabled") ||
        el.readOnly ||
        el.closest("[inert],[aria-disabled=true],[aria-hidden=true]") ||
        !["text", "search", "email", "url", "tel", "textarea"].includes(el.type) ||
        ![...el.getClientRects()].some((r) => r.width > 0 && r.height > 0) ||
        getComputedStyle(el).pointerEvents === "none"
      )
        return false;
      for (let node = el; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (
          style.visibility !== "visible" ||
          Number(style.opacity) === 0 ||
          style.contentVisibility === "hidden"
        )
          return false;
      }
      return [
        el.placeholder,
        el.getAttribute("aria-label"),
        el.name,
        ...Array.from(el.labels || [], (l) => l.textContent),
      ].some((name) => name?.trim() === label);
    });
  do {
    if (location.href !== href) return "moved";
    const fields = matches();
    if (fields.length > 1) return "multiple";
    if (fields.length === 1) {
      const el = fields[0];
      const proto =
        el instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
      if (location.href !== href || !el.isConnected) return "moved";
      Object.getOwnPropertyDescriptor(proto, "value").set.call(el, text);
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      for (const delay of [50, 250]) {
        await new Promise((resolve) => setTimeout(resolve, delay));
        const current = matches();
        if (
          location.href !== href ||
          current.length !== 1 ||
          current[0] !== el ||
          el.value !== text
        )
          return "changed";
      }
      return "filled";
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  } while (Date.now() < end);
  return "missing";
}

function fingerprint({ info, profile }) {
  return createHash("sha256")
    .update(JSON.stringify([info.path, info.version, profile]))
    .digest("hex");
}

export function browserActions({ inspectBrowser, executeTask, releaseSession }) {
  const pages = new Map();
  const preflight = async (_, context, signal) => {
    if (!context.task) throw failure("仅供任务中心使用。");
    try {
      const state = await inspectBrowser(signal);
      return {
        fingerprint: fingerprint(state),
        summary: "OpenCLI " + state.info.version + " · " + state.profile,
      };
    } catch {
      throw failure("请检查 OpenCLI 版本、后台和目标 Browser Bridge 连接。");
    }
  };
  const dispose = async (page, signal) => {
    const resource = pages.get(page);
    if (!resource) return;
    pages.delete(page);
    clearTimeout(resource.timer);
    await releaseSession(resource.session, signal);
  };
  async function run(args, resource, context, signal) {
    let sent = false;
    try {
      return await executeTask(args, resource.session, signal, (state) => {
        if (
          !context.task?.fingerprint ||
          fingerprint(state) !== context.task.fingerprint ||
          (resource.pid &&
            (resource.pid !== state.current.pid ||
              resource.profile !== state.profile ||
              Date.now() >= resource.until))
        )
          throw failure("目标连接或页面已变化，请重新核对任务。");
        resource.pid = state.current.pid;
        resource.profile = state.profile;
        sent = true;
      });
    } catch (error) {
      if (!sent || error.processState === "not_started")
        throw failure(error.issue?.summary || "浏览器未就绪，本步未开始。", "task_not_started");
      throw failure("浏览器操作已发出，请核对实际页面后再运行。", "task_uncertain");
    }
  }
  return {
    endTask: {
      async execute(_, context, signal) {
        if (context.task?.phase !== "shutdown") throw failure("缺少任务收尾上下文。");
        const results = await Promise.allSettled(
          [...pages]
            .filter(([, p]) => p.run === context.task.runId)
            .map(([id]) => dispose(id, signal)),
        );
        if (results.some((r) => r.status === "rejected")) throw new Error("任务页面回收未确认。");
        return {};
      },
    },
    openPage: {
      preflight,
      async execute({ url }, context, signal) {
        if (!context.task?.runId) throw failure("仅供任务中心使用。");
        const parsed = target(url);
        const page = randomUUID();
        const resource = { run: context.task.runId, session: "moon-task-" + page };
        pages.set(page, resource);
        resource.timer = setTimeout(() => void dispose(page).catch(() => {}), 600000);
        resource.timer.unref();
        const { data } = await run(["browser", "open", parsed.href], resource, context, signal);
        const tab = data?.data?.page;
        if (
          data?.ok !== true ||
          typeof tab !== "string" ||
          !tab.trim() ||
          typeof data.data.url !== "string"
        )
          throw failure("未确认实际页面和标签页，请核对打开结果。", "task_uncertain");
        const actual = target(data.data.url);
        if (context.task.outputReferenced !== false && actual.origin !== parsed.origin)
          throw failure("网页跳转到其他来源，已停止后续操作。");
        signal.throwIfAborted();
        Object.assign(resource, { tab, href: actual.href, until: Date.now() + 600000 });
        clearTimeout(resource.timer);
        if (context.task.outputReferenced === false) {
          pages.delete(page);
          // A launch without a consumer leaves the successfully opened page to the user.
          await releaseSession(resource.session, signal, true);
        } else {
          resource.timer = setTimeout(() => void dispose(page).catch(() => {}), 600000);
          resource.timer.unref();
        }
        return { page };
      },
    },
    fillField: {
      preflight,
      async execute({ page, label, text }, context, signal) {
        const resource = pages.get(page);
        if (!resource?.tab || resource.run !== context.task?.runId || resource.until <= Date.now())
          throw failure("本次运行的页面已失效。", "task_not_started");
        if (!label.trim()) throw failure("请填写输入框名称。", "task_not_started");
        const expression =
          "(" +
          fill.toString() +
          ")(..." +
          JSON.stringify([resource.href, label.trim(), text]) +
          ")";
        const { data } = await run(
          ["browser", "eval", expression, "--tab", resource.tab],
          resource,
          context,
          signal,
        );
        const status = data?.ok === true && data.data;
        if (status === "moved") throw failure("页面地址已变化，未填写。");
        if (status === "missing") throw failure("未找到可编辑的输入框，未填写。");
        if (status === "multiple") throw failure("存在多个匹配的输入框，未填写。");
        if (status !== "filled")
          throw failure("输入框或内容发生变化，请核对填写结果。", "task_uncertain");
        return { filled: true };
      },
    },
  };
}
