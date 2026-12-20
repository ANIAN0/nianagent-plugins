"use client";
import { useEffect, useState, useRef } from "react";
import { Button } from "@/ui/button";
import { Checkbox } from "@/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from "@/ui/dialog";
import { Textarea } from "@/ui/textarea";
import { DiffLines } from "@/ui/diff-lines";
import { callPlugin } from "@/workbench/plugin-client";
import type { AgentsReplacePreview, PreviewDetail } from "./types";

type Props = {
  preview: AgentsReplacePreview;
  pending: boolean;
  error: string;
  close: () => void;
  publish: (paths: string[]) => void;
  merge: (path: string, resolution: string) => void;
};
export function PublicationDialog({ preview, pending, error, close, publish, merge }: Props) {
  const { publicationId, targets } = preview;
  const [index, select] = useState(0);
  const [detail, setDetail] = useState<PreviewDetail>();
  const [failure, setFailure] = useState("");
  const [retry, setRetry] = useState(0);
  const [tab, setTab] = useState<"diff" | "original" | "proposed">("diff");
  const [confirmed, confirm] = useState<string[]>([]);
  const [draft, setDraft] = useState<string>();
  const editor = useRef<HTMLTextAreaElement>(null);
  const target = targets[index];
  const { path } = target;
  const ready = targets.filter((t) => !t.conflict);
  const blocked = ready.some((t) => t.warning && !confirmed.includes(t.path));
  const editing = draft !== undefined;
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setDetail(undefined);
    setFailure("");
    void callPlugin<{ value: PreviewDetail }>(
      "agents-md",
      "previewDetail",
      { publicationId, path },
      signal,
    )
      .then(({ value }) => {
        if (!signal.aborted) setDetail(value);
      })
      .catch((e) => {
        if (!signal.aborted) setFailure(e.message || "读取预览失败");
      });
    return () => controller.abort();
  }, [publicationId, path, retry]);
  useEffect(() => {
    setDraft(undefined);
    confirm([]);
    setTab("diff");
  }, [publicationId]);
  useEffect(() => {
    if (!editing) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [editing]);
  function discard() {
    if (pending || (editing && !window.confirm("放弃尚未预览的合并内容？"))) return false;
    setDraft(undefined);
    setFailure("");
    return true;
  }
  function adopt() {
    const node = editor.current;
    if (!node || !detail || draft === undefined) return;
    const { selectionStart: start, selectionEnd: end } = node;
    if (start === end && draft.length > 0) {
      setFailure("请在合并区选中需要替换的内容，其他规则将保留。");
      node.focus();
      return;
    }
    setFailure("");
    setDraft(draft.slice(0, start) + detail.template.replace(/\r\n/g, "\n") + draft.slice(end));
  }
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v && discard()) close();
      }}
    >
      <DialogContent className="flex max-h-[92dvh] min-w-0 flex-col overflow-y-auto sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>预览 AGENTS.md 更新</DialogTitle>
          <DialogDescription>
            共 {targets.length} 个项目，可处理 {ready.length} 个，跳过{" "}
            {targets.length - ready.length} 个。未解决的冲突不会写入。
          </DialogDescription>
        </DialogHeader>
        <div className="grid min-h-0 min-w-0 gap-3 md:grid-cols-[minmax(12rem,16rem)_minmax(0,1fr)]">
          <div className="max-h-36 divide-y overflow-auto rounded-lg border md:max-h-[58dvh]">
            {targets.map((t, i) => (
              <button
                key={t.path}
                disabled={pending}
                type="button"
                aria-pressed={index === i}
                className="block w-full space-y-1 p-2 text-left text-xs wrap-anywhere hover:bg-muted aria-pressed:bg-accent"
                onClick={() => {
                  if (index !== i && discard()) {
                    select(i);
                    setDetail(undefined);
                    setTab("diff");
                  }
                }}
              >
                <span className="block text-sm font-medium">{t.name}</span>
                <span className="block select-text text-muted-foreground">{t.path}</span>
                <span className={t.warning || t.conflict ? "text-destructive" : ""}>
                  {t.conflict
                    ? "跳过 · " + t.conflict
                    : t.warning || (t.unchanged ? "正文不变，仅核对绑定" : t.actionLabel)}
                </span>
                {!t.conflict && (
                  <span className="ml-2 tabular-nums">
                    +{t.added} −{t.removed}
                  </span>
                )}
              </button>
            ))}
          </div>
          <section className="min-w-0 space-y-3 overflow-y-auto text-sm wrap-anywhere md:max-h-[58dvh]">
            <h3 className="font-medium">
              {target.name} · {target.actionLabel}
            </h3>
            {target.conflict && <p className="text-destructive">{target.conflict}</p>}
            {failure && (
              <p role="alert" className="text-destructive">
                {failure}{" "}
                {!detail && (
                  <Button size="sm" onClick={() => setRetry((n) => n + 1)}>
                    重试
                  </Button>
                )}
              </p>
            )}
            {!detail && !failure && <p role="status">正在读取差异…</p>}
            {detail && (
              <>
                {target.canMerge && !editing && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={pending}
                    onClick={() => setDraft(detail.original.replace(/\r\n/g, "\n"))}
                  >
                    手工合并或采用模板
                  </Button>
                )}
                {editing ? (
                  <div className="space-y-2">
                    <p>
                      从原文开始编辑。要采用模板，请选中需要替换的规则。未选中的项目内容会保留。
                    </p>
                    <details>
                      <summary>查看模板或绑定片段</summary>
                      <pre className="whitespace-pre-wrap text-xs">
                        {detail.template || "空正文"}
                      </pre>
                    </details>
                    <Textarea
                      ref={editor}
                      aria-label="手工合并全文"
                      className="h-52 field-sizing-fixed font-mono"
                      value={draft}
                      disabled={pending}
                      onChange={(e) => {
                        setDraft(e.target.value);
                        setFailure("");
                      }}
                    />
                    <div className="flex flex-wrap gap-2">
                      <Button disabled={pending} variant="outline" onClick={adopt}>
                        用模板替换选中内容
                      </Button>
                      <Button disabled={pending} onClick={() => merge(path, draft!)}>
                        重新预览合并结果
                      </Button>
                      <Button variant="ghost" disabled={pending} onClick={() => discard()}>
                        取消合并
                      </Button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="flex flex-wrap gap-1">
                      {(["diff", "original", "proposed"] as const).map((key) => (
                        <Button
                          key={key}
                          size="sm"
                          variant={tab === key ? "secondary" : "ghost"}
                          aria-pressed={tab === key}
                          onClick={() => setTab(key)}
                        >
                          {
                            {
                              diff: "差异",
                              original: "当前正文",
                              proposed: target.conflict ? "候选正文" : "最终正文",
                            }[key]
                          }
                        </Button>
                      ))}
                    </div>
                    {target.warning && !target.conflict && (
                      <label className="flex items-start gap-2 text-destructive">
                        <Checkbox
                          disabled={pending}
                          checked={confirmed.includes(path)}
                          onCheckedChange={(v) =>
                            confirm((prev) =>
                              v ? [...prev, path] : prev.filter((p) => p !== path),
                            )
                          }
                        />
                        {target.warning} 我已核对并确认
                      </label>
                    )}
                    {tab === "diff" ? (
                      <DiffLines diff={detail.diff} />
                    ) : (
                      <pre className="whitespace-pre-wrap rounded-lg border p-3 text-xs">
                        {detail[tab] || "（空正文）"}
                      </pre>
                    )}
                  </>
                )}
              </>
            )}
          </section>
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive wrap-anywhere">
            {error}
          </p>
        )}
        <DialogFooter className="flex-wrap">
          {blocked && <span className="mr-auto text-sm text-destructive">请逐项确认风险</span>}
          <Button
            disabled={pending}
            variant="outline"
            onClick={() => {
              if (discard()) close();
            }}
          >
            取消
          </Button>
          <Button
            disabled={pending || blocked || editing || !ready.length || !detail || !!failure}
            onClick={() => publish(confirmed)}
          >
            {pending ? "处理中…" : "确认处理 " + ready.length + " 个项目"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
