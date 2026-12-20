import { randomUUID } from "node:crypto";

// This function runs inside the page. Never evaluate a selector or user code.
async function fill(origin, label, text) {
  const end = Date.now() + 10000;
  do {
    if (location.origin !== origin) throw new Error("页面来源已变化");
    const fields = [...document.querySelectorAll("input,textarea")].filter(
      (el) =>
        !el.disabled &&
        !el.readOnly &&
        el.getClientRects().length &&
        ["text", "search", "email", "url", "tel", "textarea"].includes(el.type) &&
        [
          el.placeholder,
          el.getAttribute("aria-label"),
          el.name,
          ...Array.from(el.labels || [], (l) => l.textContent),
        ].some((name) => name?.trim() === label),
    );
    if (fields.length > 1) throw new Error("匹配到多个输入框");
    if (fields.length === 1) {
      const el = fields[0];
      const proto =
        el instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, "value").set.call(el, text);
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return el.value === text;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  } while (Date.now() < end);
  throw new Error("未找到输入框");
}

export function browserActions(execute) {
  const pages = new Map();
  return {
    openPage: {
      async execute({ url }, context, signal) {
        const parsed = new URL(url);
        if (
          !context.task ||
          !["https:", "http:"].includes(parsed.protocol) ||
          parsed.username ||
          parsed.password
        )
          throw new Error("网页地址无效。");
        for (const [id, page] of pages) if (page.until < Date.now()) pages.delete(id);
        const page = randomUUID(),
          session = "moon-task-" + page;
        const result = await execute(
          ["browser", "open", parsed.href, "--session", session],
          undefined,
          signal,
          true,
        );
        if (result.data?.ok === false) throw new Error("网页未打开。");
        pages.set(page, {
          run: context.task.runId,
          session,
          origin: parsed.origin,
          until: Date.now() + 600000,
        });
        return { page };
      },
    },
    fillField: {
      async execute({ page, label, text }, context, signal) {
        const resource = pages.get(page);
        if (!resource || resource.run !== context.task?.runId || resource.until < Date.now())
          throw new Error("本次运行的页面已失效。");
        const expression =
          "(" + fill.toString() + ")(..." + JSON.stringify([resource.origin, label, text]) + ")";
        const result = await execute(
          ["browser", "eval", expression, "--session", resource.session],
          undefined,
          signal,
          true,
        );
        if (result.data?.ok !== true || result.data.data !== true)
          throw new Error("请核对网页来源及输入框。");
        return { filled: true };
      },
    },
  };
}
