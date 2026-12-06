import { useEffect, useState } from "react";
import type { PluginWebSDK } from "@moon/plugin-sdk";

type Snippet = {
  id: string;
  title: string;
  text: string;
  group: string;
  tags: string[];
  pinned: boolean;
};
type Library = { items: Snippet[]; groups: string[] };

const message = (error: unknown) => (error instanceof Error ? error.message : "操作失败，请重试。");
const deriveTitle = (text: string) =>
  Array.from(text.trim().replace(/\s+/gu, " ")).slice(0, 40).join("") || "常用文本";

export function createSnippetPage(sdk: PluginWebSDK) {
  const { Button, Input, Alert, AlertDescription } = sdk.ui;

  return function SnippetPage() {
    const [data, setData] = useState<Library>();
    const [draft, setDraft] = useState("");
    const [editing, setEditing] = useState<{ id: string; text: string; pinned: boolean }>();
    const [confirmId, setConfirmId] = useState<string>();
    const [search, setSearch] = useState("");
    const [copiedId, setCopiedId] = useState<string>();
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

    async function mutate(work: () => Promise<unknown>, after?: () => void) {
      setBusy(true);
      setStatus("");
      try {
        await work();
        after?.();
        setRevision((value) => value + 1);
      } catch (error) {
        setStatus(message(error));
      } finally {
        setBusy(false);
      }
    }

    function addSnippet() {
      const text = draft.trim();
      if (!text || busy) return;
      void mutate(
        () =>
          sdk.call("snippetSave", {
            title: deriveTitle(text),
            text,
            group: "",
            tags: [],
            pinned: false,
          }),
        () => setDraft(""),
      );
    }

    const terms = search.toLowerCase().trim().split(/\s+/u).filter(Boolean);
    const items =
      data?.items.filter((item) =>
        terms.every((term) => item.text.toLowerCase().includes(term)),
      ) ?? [];

    return (
      <div className="grid min-w-0 gap-4">
        <div className="flex items-end gap-2">
          <textarea
            rows={2}
            aria-label="输入常用文本"
            placeholder="输入常用文本，Ctrl+Enter 添加"
            maxLength={16_384}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
                event.preventDefault();
                addSnippet();
              }
            }}
            className="min-h-[40px] flex-1 resize-y rounded-lg border bg-background px-3 py-2 text-sm leading-5 outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          <Button
            className="h-9 shrink-0 px-4"
            disabled={busy || !draft.trim()}
            onClick={addSnippet}
          >
            添加
          </Button>
        </div>

        {(data?.items.length ?? 0) > 3 && (
          <Input
            className="h-9"
            aria-label="搜索常用文本"
            placeholder="搜索…"
            value={search}
            maxLength={200}
            onChange={(event) => setSearch(event.target.value)}
          />
        )}

        {status && (
          <Alert>
            <AlertDescription>{status}</AlertDescription>
          </Alert>
        )}

        {loadError ? (
          <Alert>
            <AlertDescription className="flex items-center justify-between gap-2">
              <span>{loadError}</span>
              <Button size="sm" variant="outline" className="h-7" onClick={() => setRevision((v) => v + 1)}>
                重试
              </Button>
            </AlertDescription>
          </Alert>
        ) : !data ? (
          <p role="status" className="py-6 text-center text-sm text-muted-foreground">
            正在读取…
          </p>
        ) : items.length === 0 ? (
          <p className="rounded-xl border border-dashed py-8 text-center text-sm text-muted-foreground">
            {data.items.length ? "没有匹配的文本" : "暂无常用文本"}
          </p>
        ) : (
          <ul className="divide-y rounded-xl border bg-card">
            {items.map((item) => {
              const isEditing = editing?.id === item.id;
              const isConfirming = confirmId === item.id;
              return (
                <li key={item.id} className="grid gap-2.5 p-3">
                  {isEditing ? (
                    <div className="grid gap-2">
                      <textarea
                        autoFocus
                        rows={3}
                        maxLength={16_384}
                        value={editing.text}
                        onChange={(event) =>
                          setEditing((cur) => cur && { ...cur, text: event.target.value })
                        }
                        className="w-full resize-y rounded-lg border bg-background px-3 py-2 text-sm leading-5 outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      />
                      <div className="flex justify-end gap-2">
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 px-2.5 text-xs"
                          disabled={busy}
                          onClick={() => setEditing(undefined)}
                        >
                          取消
                        </Button>
                        <Button
                          size="sm"
                          className="h-7 px-2.5 text-xs"
                          disabled={busy || !editing.text.trim()}
                          onClick={() => {
                            const nextText = editing.text.trim();
                            void mutate(
                              () =>
                                sdk.call("snippetSave", {
                                  id: item.id,
                                  title: deriveTitle(nextText),
                                  text: nextText,
                                  group: "",
                                  tags: [],
                                  pinned: editing.pinned,
                                }),
                              () => setEditing(undefined),
                            );
                          }}
                        >
                          保存
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-start justify-between gap-3">
                      <p className="min-w-0 flex-1 whitespace-pre-wrap break-words text-sm leading-5">
                        {item.pinned && (
                          <span className="mr-1.5 inline-block rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                            置顶
                          </span>
                        )}
                        {item.text}
                      </p>
                      <div className="flex shrink-0 items-center gap-1">
                        {isConfirming ? (
                          <>
                            <Button
                              size="sm"
                              variant="destructive"
                              className="h-7 px-2.5 text-xs"
                              disabled={busy}
                              onClick={() =>
                                void mutate(
                                  () => sdk.call("snippetDelete", { id: item.id }),
                                  () => setConfirmId(undefined),
                                )
                              }
                            >
                              确认删除
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7 px-2.5 text-xs"
                              onClick={() => setConfirmId(undefined)}
                            >
                              取消
                            </Button>
                          </>
                        ) : (
                          <>
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7 px-2.5 text-xs"
                              onClick={() => {
                                void navigator.clipboard.writeText(item.text).then(
                                  () => {
                                    setCopiedId(item.id);
                                    window.setTimeout(
                                      () => setCopiedId((cur) => (cur === item.id ? undefined : cur)),
                                      1400,
                                    );
                                  },
                                  (error) => setStatus(message(error)),
                                );
                              }}
                            >
                              {copiedId === item.id ? "已复制" : "复制"}
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-7 px-2 text-xs"
                              disabled={busy}
                              onClick={() =>
                                void mutate(() =>
                                  sdk.call("snippetSave", {
                                    id: item.id,
                                    title: deriveTitle(item.text),
                                    text: item.text,
                                    group: "",
                                    tags: [],
                                    pinned: !item.pinned,
                                  }),
                                )
                              }
                            >
                              {item.pinned ? "取消置顶" : "置顶"}
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-7 px-2 text-xs"
                              disabled={busy}
                              onClick={() => {
                                setConfirmId(undefined);
                                setEditing({ id: item.id, text: item.text, pinned: item.pinned });
                              }}
                            >
                              编辑
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-7 px-2 text-xs text-destructive hover:text-destructive"
                              disabled={busy}
                              onClick={() => setConfirmId(item.id)}
                            >
                              删除
                            </Button>
                          </>
                        )}
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    );
  };
}
