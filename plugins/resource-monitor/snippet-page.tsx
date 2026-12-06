import { useEffect, useState } from "react";
import type { PluginWebSDK } from "@moon/plugin-sdk";

type Fields = { title: string; text: string; group: string; tags: string[]; pinned: boolean };
type Snippet = Fields & { id: string };
type Editor = Omit<Fields, "tags"> & { id?: string; tags: string };
type Library = { items: Snippet[]; groups: string[] };

const emptyEditor: Editor = { title: "", text: "", group: "", tags: "", pinned: false };
const message = (error: unknown) => (error instanceof Error ? error.message : "操作失败，请重试。");
const fieldClass =
  "w-full min-w-0 rounded-md border bg-background px-3 py-2 text-sm outline-offset-2";

export function createSnippetPage(sdk: PluginWebSDK) {
  const { Button, Alert, AlertDescription } = sdk.ui;
  return function SnippetPage() {
    const [data, setData] = useState<Library>();
    const [editor, setEditor] = useState<Editor>();
    const [confirm, setConfirm] = useState<Snippet>();
    const [search, setSearch] = useState("");
    const [group, setGroup] = useState<string>();
    const [status, setStatus] = useState("");
    const [loadError, setLoadError] = useState("");
    const [busy, setBusy] = useState(false);
    const [revision, setRevision] = useState(0);

    useEffect(() => {
      let disposed = false;
      let inFlight: AbortController | undefined;
      async function refresh() {
        inFlight?.abort();
        const controller = new AbortController();
        inFlight = controller;
        try {
          const value = await sdk.call<Library>("snippetList", {}, undefined, controller.signal);
          if (!disposed && !controller.signal.aborted) {
            setData(value);
            setLoadError("");
          }
        } catch (error) {
          if (!disposed && !controller.signal.aborted) setLoadError(message(error));
        }
      }
      const stop = sdk.onEvent?.("snippet.invalidated", () => void refresh());
      void refresh();
      return () => {
        disposed = true;
        inFlight?.abort();
        stop?.();
      };
    }, [revision]);

    async function mutate(work: () => Promise<unknown>, success: string, close?: () => void) {
      setBusy(true);
      setStatus("");
      try {
        await work();
        close?.();
        setStatus(success);
        setRevision((value) => value + 1);
      } catch (error) {
        setStatus(message(error));
      } finally {
        setBusy(false);
      }
    }

    const terms = search.toLowerCase().trim().split(/\s+/u).filter(Boolean);
    const items =
      data?.items.filter(
        (item) =>
          (group === undefined || group === item.group) &&
          terms.every((term) =>
            [item.title, item.text, item.group, ...item.tags]
              .join("\n")
              .toLowerCase()
              .includes(term),
          ),
      ) ?? [];

    const suggestions = (data?.groups ?? []).filter(Boolean);
    function change<Key extends keyof Editor>(key: Key, value: Editor[Key]) {
      setEditor((current) => current && { ...current, [key]: value });
    }

    return (
      <div className="grid min-w-0 gap-4">
        <div className="flex flex-wrap gap-2">
          <input
            className={`${fieldClass} basis-48 grow`}
            aria-label="搜索常用文本"
            placeholder="搜索标题、正文或标签"
            value={search}
            maxLength={200}
            onChange={(event) => setSearch(event.target.value)}
          />
          <select
            aria-label="按分组筛选"
            className="max-w-full rounded-md border bg-background px-2 text-sm"
            value={group === undefined ? "all" : `group:${group}`}
            onChange={(event) =>
              setGroup(event.target.value === "all" ? undefined : event.target.value.slice(6))
            }
          >
            <option value="all">全部分组</option>
            {data?.groups.map((name) => (
              <option key={name} value={`group:${name}`}>
                {name || "未分组"}
              </option>
            ))}
          </select>
          <Button
            onClick={() => {
              setStatus("");
              setConfirm(undefined);
              setEditor(emptyEditor);
            }}
            disabled={busy}
          >
            新建常用文本
          </Button>
        </div>

        {editor && (
          <form
            className="grid gap-3 rounded-lg border p-3"
            onSubmit={(event) => {
              event.preventDefault();
              const tags = [
                ...new Set(
                  editor.tags
                    .split(/[,，]/u)
                    .map((tag) => tag.trim())
                    .filter(Boolean),
                ),
              ];
              if (tags.length > 12 || tags.some((tag) => tag.length > 32)) {
                setStatus("最多可填写 12 个标签，每个标签最多 32 个字符。");
                return;
              }
              void mutate(
                () => sdk.call("snippetSave", { ...editor, tags }),
                "已保存常用文本",
                () => setEditor(undefined),
              );
            }}
          >
            <h2 className="text-sm font-semibold">{editor.id ? "编辑常用文本" : "新建常用文本"}</h2>
            <label className="grid gap-1 text-sm">
              标题
              <input
                autoFocus
                className={fieldClass}
                maxLength={100}
                required
                value={editor.title}
                onChange={(event) => change("title", event.target.value)}
              />
            </label>
            <label className="grid gap-1 text-sm">
              正文
              <textarea
                className={`min-h-28 ${fieldClass}`}
                maxLength={16_384}
                required
                value={editor.text}
                onChange={(event) => change("text", event.target.value)}
              />
            </label>
            <div className="grid gap-2 sm:grid-cols-2">
              <label className="grid gap-1 text-sm">
                分组
                <input
                  className={fieldClass}
                  list="moon-snippet-groups"
                  maxLength={64}
                  value={editor.group}
                  onChange={(event) => change("group", event.target.value)}
                />
                <datalist id="moon-snippet-groups">
                  {suggestions.map((name) => (
                    <option key={name} value={name} />
                  ))}
                </datalist>
              </label>
              <label className="grid gap-1 text-sm">
                标签
                <input
                  className={fieldClass}
                  placeholder="用逗号分隔"
                  maxLength={400}
                  value={editor.tags}
                  onChange={(event) => change("tags", event.target.value)}
                />
              </label>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={editor.pinned}
                onChange={(event) => change("pinned", event.target.checked)}
              />
              置顶
            </label>
            <div className="flex gap-2">
              <Button type="submit" disabled={busy || !editor.title.trim() || !editor.text.trim()}>
                保存
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => setEditor(undefined)}
              >
                取消
              </Button>
            </div>
          </form>
        )}

        {loadError ? (
          <Alert>
            <AlertDescription>
              {loadError}{" "}
              <Button size="xs" variant="outline" onClick={() => setRevision((value) => value + 1)}>
                重试
              </Button>
            </AlertDescription>
          </Alert>
        ) : !data ? (
          <p role="status" className="text-sm text-muted-foreground">
            正在读取常用文本…
          </p>
        ) : (
          items.length === 0 && (
            <p className="text-sm text-muted-foreground">
              {data.items.length ? "没有匹配的常用文本" : "暂无常用文本"}
            </p>
          )
        )}
        {status && (
          <p role="status" className="break-words text-sm">
            {status}
          </p>
        )}

        <ul className="grid min-w-0 gap-2">
          {items.map(({ id, title, text, group, tags, pinned }) => {
            const fields = { title, text, group, tags, pinned };
            return (
              <li key={id} className="grid min-w-0 gap-2 rounded-lg border p-3">
                <div>
                  <h3 className="break-words text-sm font-medium">
                    {fields.pinned ? "置顶 · " : ""}
                    {fields.title}
                  </h3>
                  {(fields.group || fields.tags.length > 0) && (
                    <p className="break-words text-xs text-muted-foreground">
                      {[fields.group, ...fields.tags].filter(Boolean).join(" · ")}
                    </p>
                  )}
                </div>
                <p className="line-clamp-4 whitespace-pre-wrap break-words text-sm">
                  {fields.text}
                </p>
                <div className="flex flex-wrap gap-1">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      void navigator.clipboard.writeText(fields.text).then(
                        () => setStatus("已复制"),
                        (error) => setStatus(message(error)),
                      );
                    }}
                  >
                    复制
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => {
                      setConfirm(undefined);
                      setEditor({ id, ...fields, tags: fields.tags.join("，") });
                    }}
                  >
                    编辑
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy || editor?.id === id}
                    onClick={() =>
                      void mutate(
                        () => sdk.call("snippetSave", { id, ...fields, pinned: !fields.pinned }),
                        fields.pinned ? "已取消置顶" : "已置顶",
                      )
                    }
                  >
                    {fields.pinned ? "取消置顶" : "置顶"}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => setConfirm({ id, ...fields })}
                  >
                    删除
                  </Button>
                </div>
                {confirm?.id === id && (
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span>删除此常用文本？</span>
                    <Button
                      variant="destructive"
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        void mutate(
                          () => sdk.call("snippetDelete", { id }),
                          "已删除",
                          () => {
                            setConfirm(undefined);
                            if (editor?.id === id) setEditor(undefined);
                          },
                        )
                      }
                    >
                      确认删除
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => setConfirm(undefined)}>
                      取消
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    );
  };
}
