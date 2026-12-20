import { useEffect, useState } from "react";
import type { ConversationChatTool } from "@moon/plugin-sdk";
import { useFileWorkbenchService } from "./file-service";
import { Button } from "./sdk-bridge";
import { Tabs, TabsList, TabsTrigger } from "./sdk-bridge";
import { ReadOnlyPatch } from "./sdk-bridge";
import { GitViewer } from "./git-viewer";

export function ChangesViewer({
  active,
  sessionId,
  requested,
  onOpen,
}: {
  active: boolean;
  sessionId: string;
  requested?: string;
  onOpen: (path: string) => Promise<void>;
}) {
  const service = useFileWorkbenchService();
  const [source, setSource] = useState(requested ? "session" : "git");
  const [tools, setTools] = useState<ConversationChatTool[]>([]);
  const [selected, setSelected] = useState(requested || "");
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(true);
  useEffect(() => {
    if (!active || source !== "session") return;
    setPending(true);
    const controller = new AbortController();
    void service
      .tools(sessionId, controller.signal)
      .then((tools) => {
        if (controller.signal.aborted) return;
        setError("");
        setTools(tools);
        setSelected((prev) => prev || tools[0]?.occurrenceId || tools[0]?.id || "");
      })
      .catch((error) => {
        if (!controller.signal.aborted) setError(error.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setPending(false);
      });
    return () => controller.abort();
  }, [active, source, sessionId, revision, service]);
  const current =
    tools.find((tool) => tool.occurrenceId === selected) ??
    tools.find((tool) => (tool.occurrenceId || tool.id) === selected || tool.id === selected);
  return (
    <section className="file-changes">
      <div className="border-b px-2 pt-1">
        <Tabs value={source} onValueChange={setSource}>
          <TabsList variant="line">
            <TabsTrigger value="session">会话操作</TabsTrigger>
            <TabsTrigger value="git">Git 变更</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>
      {source === "git" ? (
        <GitViewer active={active} sessionId={sessionId} onOpen={onOpen} />
      ) : (
        <>
          <div className="file-body-toolbar">
            <span className="text-xs text-muted-foreground">
              {tools.length ? `共 ${tools.length} 次记录` : "会话文件操作"}
            </span>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setPending(true);
                setError("");
                setRevision((value) => value + 1);
              }}
            >
              刷新
            </Button>
          </div>
          {error && (
            <p className="file-message" role="alert">
              {error}
            </p>
          )}
          <div className="file-change-list">
            {tools.map((tool) => {
              const id = tool.occurrenceId || tool.id;
              return (
                <Button
                  variant="ghost"
                  size="sm"
                  className="file-tree-entry"
                  key={id}
                  aria-pressed={selected === id}
                  onClick={() => setSelected(id)}
                >
                  <span>
                    {tool.artifact?.operation} · {tool.artifact?.displayPath}
                  </span>
                </Button>
              );
            })}
            {!tools.length && (
              <p className="file-message">
                {pending
                  ? "正在读取原会话操作…"
                  : "没有可确认成功的结构化文件操作。其他命令的修改不在此推断。"}
              </p>
            )}
          </div>
          {selected && !current && !pending && !error && (
            <p role="status">未找到对应操作，可刷新或选择其他记录。</p>
          )}
          {current && (
            <>
              <div className="file-body-toolbar" role="tablist">
                <span role="tab" aria-selected="true">
                  差异 · {current.artifact?.displayPath}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    void onOpen(current.artifact!.path).catch((error) => setError(error.message))
                  }
                >
                  打开当前文件
                </Button>
              </div>
              <div className="file-git-patch" role="tabpanel">
                {current.details?.patch ? (
                  <ReadOnlyPatch patch={current.details.patch} />
                ) : current.details?.diff ? (
                  <pre>{current.details.diff}</pre>
                ) : (
                  <>
                    <p className="file-message">此操作没有保存完整前后差异，不能判断新建或覆盖。</p>
                    <pre>{current.result}</pre>
                  </>
                )}
                {current.resultTruncated && (
                  <p className="file-message">原工具结果已截断，仅显示已保存内容。</p>
                )}
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}
