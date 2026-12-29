"use client";

import { useEffect, useState } from "react";
import { Button } from "@/ui/button";
import { Input } from "@/ui/input";
import { Badge } from "@/ui/badge";
import { Switch } from "@/ui/switch";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/ui/dialog";
import { Composer, type Drafts } from "./composer";
import {
  board,
  labels,
  time,
  message,
  type Snapshot,
  type Task,
  type Thread,
  type History,
  type Message,
} from "./client";

export function MessageRow({ item, open }: { item: Message; open?: (id: string) => void }) {
  return (
    <article className="min-w-0 space-y-1 py-2 text-sm wrap-anywhere">
      <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
        <strong className="font-medium text-foreground">{item.by || "未知用户"}</strong>
        <span>#{item.id}</span>
        <time>{time(item.createdAt)}</time>
        {open && (
          <Button
            size="xs"
            variant="ghost"
            className="ml-auto"
            onClick={() => open(item.threadId || item.id)}
          >
            {item.threadId ? "回复 #" + item.threadId : "查看讨论"}
          </Button>
        )}
      </div>
      <p className="whitespace-pre-wrap">{item.text}</p>
    </article>
  );
}

export function TaskDetails({ task }: { task: Task }) {
  return (
    <div className="space-y-1 rounded-lg bg-muted/40 p-3 text-xs wrap-anywhere">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="secondary">{labels[task.status] ?? task.status}</Badge>
        {task.creator && <span>创建人 {task.creator}</span>}
        {task.assignee && <span>指定执行人 {task.assignee}</span>}
        {task.claimant && <span>认领人 {task.claimant}</span>}
      </div>
      {task.until && <p>租约到期 {time(task.until)}</p>}
      {task.result && <p className="whitespace-pre-wrap">完成结果　{task.result}</p>}
      {task.reason && <p className="whitespace-pre-wrap">原因　{task.reason}</p>}
    </div>
  );
}

type Props = { data: Snapshot; close: () => void; refresh: () => void };
export function Settings({ data, close, refresh }: Props) {
  const [form, set] = useState(data.config);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save() {
    if (busy) return;
    const channel = form.defaultChannel.trim(),
      actor = form.defaultActor.trim();
    if (!/^[a-z0-9][a-z0-9_-]*(\/[a-z0-9][a-z0-9_-]*)*$/.test(channel) || channel.length > 2048) {
      setError("频道名使用小写字母、数字、下划线或短横线，各段以字母或数字开头，可用 / 分级。");
      return;
    }
    if (
      !/^[a-z][a-z0-9-]*(\/[a-z0-9]([a-z0-9_-]*[a-z0-9])?)*$/i.test(actor) ||
      actor.length > 128
    ) {
      setError("发帖身份须以英文字母开头，可包含数字和短横线，最多 128 个字符。");
      return;
    }
    setBusy(true);
    try {
      await board("saveWorkbenchConfiguration", {
        target: data.target,
        revision: data.revision,
        configuration: {
          boardName: form.boardName.trim(),
          defaultChannel: form.defaultChannel.trim(),
          defaultActor: form.defaultActor.trim(),
          readOnly: form.readOnly,
        },
      });
    } catch (e) {
      setError(message(e));
      setBusy(false);
      return;
    }
    close();
    refresh();
  }
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v && !busy) close();
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>看板设置</DialogTitle>
          <DialogDescription>
            {data.managed
              ? "由 Moon 管理，保存时会更新插件配置。"
              : "独立运行，仅保存到此工作台的本地配置。"}
          </DialogDescription>
        </DialogHeader>
        {(
          [
            ["boardName", "看板名称"],
            ["defaultChannel", "默认频道"],
            ["defaultActor", "默认发帖身份"],
          ] as const
        ).map(([field, title]) => (
          <label key={field} className="grid gap-1.5 text-sm">
            {title}
            <Input
              value={form[field]}
              disabled={busy}
              onChange={(e) => set({ ...form, [field]: e.target.value })}
            />
          </label>
        ))}
        <label className="flex items-center justify-between gap-2 text-sm">
          只读模式
          <Switch
            checked={form.readOnly}
            disabled={busy}
            onCheckedChange={(readOnly) => set({ ...form, readOnly })}
          />
        </label>
        <p className="space-y-1 text-xs text-muted-foreground">
          存储目录<code className="block break-all select-all">{data.storageDir}</code>
        </p>
        {error && (
          <p role="alert" className="text-sm text-destructive wrap-anywhere">
            {error}
          </p>
        )}
        <Button
          disabled={
            busy ||
            !form.boardName.trim() ||
            !form.defaultChannel.trim() ||
            !form.defaultActor.trim()
          }
          onClick={() => void save()}
        >
          {busy ? "保存中…" : "保存配置"}
        </Button>
      </DialogContent>
    </Dialog>
  );
}

export function Discussions({
  data,
  id,
  open,
  close,
  refresh,
  drafts,
  scope,
  disabled,
}: {
  id: string;
  open: (id: string) => void;
  drafts: Drafts;
  scope: string;
  disabled: boolean;
} & Props) {
  const { target, channel, cursor } = data;
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [history, setHistory] = useState<History>();
  const [thread, setThread] = useState<Thread>();
  const discussionChannel =
    thread?.root.channel ?? data.tasks.find((task) => task.id === id)?.channel ?? channel;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [pages, setPages] = useState(1);
  const [retry, setRetry] = useState(0);
  const [sent, setSent] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function read() {
      setBusy(true);
      setError("");
      if (id) {
        let next = await board<Thread>("thread", { target, threadId: id, limit: 100 }, signal);
        for (let page = 1; page < pages && next.next; page++) {
          const more = await board<Thread>(
            "thread",
            { target, threadId: id, after: next.next, limit: 100 },
            signal,
          );
          next = { ...more, messages: [...next.messages, ...more.messages] };
        }
        if (!signal.aborted) setThread(next);
      } else {
        let next = await board<History>(
          "history",
          { target, channel, text: search || undefined },
          signal,
        );
        for (let page = 1; page < pages && next.older; page++) {
          const more = await board<History>(
            "history",
            { target, channel, before: next.older, text: search || undefined },
            signal,
          );
          next = { ...more, threads: [...more.threads, ...next.threads] };
        }
        if (!signal.aborted) setHistory(next);
      }
    }
    void read()
      .catch((e) => {
        if (!signal.aborted) setError(message(e));
      })
      .finally(() => {
        if (!signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [id, channel, cursor, target, pages, retry, search, data.expires]);
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) close();
      }}
    >
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{id ? "讨论 #" + id : "历史讨论"}</DialogTitle>
          <DialogDescription className="wrap-anywhere">
            #{discussionChannel}
          </DialogDescription>
        </DialogHeader>
        {!id && (
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              setPages(1);
              setHistory(undefined);
              setSearch(query.trim());
              setRetry((v) => v + 1);
            }}
          >
            <Input
              aria-label="搜索讨论"
              placeholder="搜索频道中的消息与回复"
              maxLength={200}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <Button type="submit" variant="outline">
              搜索
            </Button>
          </form>
        )}
        {error && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 text-sm text-destructive wrap-anywhere"
          >
            {error}
            <Button size="sm" variant="outline" onClick={() => setRetry((v) => v + 1)}>
              重试
            </Button>
          </div>
        )}
        {busy && (
          <span role="status" className="text-xs text-muted-foreground">
            正在读取…
          </span>
        )}
        {history && (
          <div className="max-h-[55dvh] divide-y overflow-y-auto">
            {history.threads.length === 0 && (
              <p className="p-4 text-center text-sm text-muted-foreground">
                {search ? "没有匹配的讨论" : "暂无讨论"}
              </p>
            )}
            {history.threads
              .slice()
              .reverse()
              .map((t) => (
                <button
                  type="button"
                  key={t.root.id}
                  onClick={() => open(t.root.id)}
                  className="block w-full space-y-1 rounded-md p-2 text-left text-sm wrap-anywhere hover:bg-muted"
                >
                  <p className="text-xs text-muted-foreground">
                    #{t.root.id} · {t.root.by} · {time(t.last?.createdAt ?? t.root.createdAt)} ·{" "}
                    {t.replies} 条回复
                  </p>
                  <p className="line-clamp-3">{t.root.text}</p>
                  {t.last && (
                    <p className="line-clamp-1 text-xs text-muted-foreground">
                      最近回复　{t.last.text}
                    </p>
                  )}
                </button>
              ))}
          </div>
        )}
        {thread && (
          <div className="max-h-[48dvh] divide-y overflow-y-auto">
            <MessageRow item={thread.root} />
            {thread.task && <TaskDetails task={thread.task} />}
            {thread.messages.map((m) => (
              <MessageRow key={m.id} item={m} />
            ))}
          </div>
        )}
        {(history?.older || thread?.next) && (
          <Button variant="outline" disabled={busy} onClick={() => setPages((v) => v + 1)}>
            {id ? "继续读取回复" : "更早的讨论"}
          </Button>
        )}
        {sent && (
          <p className="text-xs text-muted-foreground" role="status">
            回复已发送
          </p>
        )}
        {thread && (
          <Composer
            drafts={drafts}
            scope={scope}
            target={target}
            channel={thread.root.channel}
            threadId={thread.root.id}
            disabled={disabled || !!error}
            onSent={() => {
              setSent(true);
              setRetry((v) => v + 1);
              refresh();
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
