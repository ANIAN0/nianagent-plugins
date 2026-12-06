import { useState } from "react";
import type { PluginDeliveryProps, PluginWebFactory } from "@moon/plugin-sdk";
import "./scope.css";
import "./web.css";

const factory: PluginWebFactory = (sdk) => {
  const { Button } = sdk.ui;
  type WorkbenchStatus = {
    running: boolean;
    url: string;
    port: number;
    revision: number;
    issue: string;
    logIssue: string;
  };
  const invoke = async <T,>(name: string, input: object, signal?: AbortSignal) =>
    (await sdk.call<{ value: T }>(name, input, undefined, signal)).value;
  const message = (error: unknown) =>
    error instanceof Error ? error.message : "操作未确认，请重新读取。";

  type NotesPagePayload = {
    draftId: string;
    versionId?: string;
    title?: string;
    summary?: string;
  };

  /** 聊天内交付卡：列出本轮发布或更新的笔记版本，在浏览器工作台打开对应 v2 视图。 */
  function NotesPageDelivery({ delivery, deliveries = [delivery] }: PluginDeliveryProps) {
    const [pending, setPending] = useState(false);
    const [error, setError] = useState("");
    const pages = new Map<string, NotesPagePayload>();
    for (const record of deliveries) {
      const value = JSON.parse(record.payload) as NotesPagePayload;
      if (typeof value.draftId !== "string" || !value.draftId)
        throw new Error("交付草稿标识无效。");
      pages.set(value.versionId ? `${value.draftId}#${value.versionId}` : value.draftId, value);
    }
    const openInWorkbench = async (item: NotesPagePayload) => {
      setPending(true);
      setError("");
      try {
        const status = await invoke<WorkbenchStatus>("status", {});
        if (!status.running || !status.url)
          throw new Error("笔记工作台未运行；请在插件详情页启用后重试。");
        const params = new URLSearchParams({ draft: item.draftId });
        if (item.versionId) params.set("version", item.versionId);
        const url = `${status.url}#v2?${params}`;
        // 桌面 WebView 不处理 window.open，走系统浏览器（与插件详情页同模式）。
        await sdk.host.openLocalUrl(url);
      } catch (reason) {
        setError(message(reason));
      } finally {
        setPending(false);
      }
    };
    return (
      <section className="notes-delivery-card">
        <strong>笔记版本</strong>
        {[...pages.values()].map((page) => (
          <div
            key={page.versionId ? `${page.draftId}#${page.versionId}` : page.draftId}
            className="flex flex-wrap items-center justify-between gap-2"
          >
            <span>
              {page.title || "笔记版本"}
              {page.summary ? ` · ${page.summary}` : ""}
            </span>
            {/* 工作台操作均限本机（remote: false），远程 Web 只展示清单不提供跳转。 */}
            {!sdk.host.isRemote && (
              <Button
                variant="outline"
                size="sm"
                disabled={pending}
                onClick={() => void openInWorkbench(page)}
              >
                在工作台打开
              </Button>
            )}
          </div>
        ))}
        {error && <p className="m-0 text-[12px] text-destructive">{error}</p>}
      </section>
    );
  }

  return {
    id: "notes-workbench",
    apiVersion: 1,
    deliveries: [{ id: "notes-page", version: 1, component: NotesPageDelivery }],
  };
};

export default factory;
