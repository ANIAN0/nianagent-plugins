"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { History, RefreshCw, Settings2 } from "lucide-react";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";
import { Input } from "@/ui/input";
import { Skeleton } from "@/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/ui/select";
import { notifyToast } from "@/workbench/plugin-client";
import { board, labels, time, message, type Snapshot } from "./client";
import { Composer, type Drafts } from "./composer";
import { Discussions, MessageRow, Settings } from "./details";

type Query = { channel?: string; status?: string; taskChannel?: string; offset?: number };
type View = { data: Snapshot; query: Query };
const emptyStyle = "p-6 text-center text-sm text-muted-foreground";
function Filter({
  label,
  items,
  value,
  change,
}: {
  label: string;
  items: Record<string, string>;
  value?: string;
  change: (s: string) => void;
}) {
  return (
    <Select value={value || "*"} onValueChange={(v) => change(v === "*" ? "" : (v ?? ""))}>
      <SelectTrigger aria-label={label} className="h-8 min-w-28 max-w-full text-xs">
        <SelectValue>{value ? items[value] || value : label}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="*">{label}</SelectItem>
        {Object.entries(items).map(([key, name]) => (
          <SelectItem key={key} value={key}>
            {name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export default function Page() {
  const [view, setView] = useState<View>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [offline, setOffline] = useState(false);
  const [filter, setFilter] = useState("");
  const [discussion, setDiscussion] = useState<string | null>(null);
  const [settings, setSettings] = useState<Snapshot>();
  const [drafts] = useState<Drafts>(() => new Map());
  const request = useRef<AbortController | null>(null);
  const current = useRef<View | undefined>(undefined);
  const mounted = useRef(false);
  const scroll = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const reload = useCallback(async (patch?: Query, reset = false, background = false) => {
    if (!mounted.current || (background && request.current)) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    const previous = current.current;
    let query: Query = reset ? {} : { ...previous?.query, ...patch };
    return board<Snapshot>("snapshot", query, signal).then(async (data) => {
      const changed = previous && previous.data.target !== data.target;
      if (changed && !reset) {
        query = {};
        data = await board<Snapshot>("snapshot", query, signal);
      }
      if (signal.aborted) return;
      if (changed || previous?.data.channel !== data.channel) {
        follow.current = true;
        setDiscussion(null);
        setFilter("");
        if (changed) {
          setSettings(undefined);
          if (!reset) notifyToast("看板配置已变化，已重新读取。原看板的草稿已保留。");
        }
      }
      const next = { data, query: { ...query, channel: data.channel, offset: data.offset } };
      current.current = next;
      setView(next);
      setError("");
      setOffline(false);
    }).catch((e) => {
      if (!signal.aborted) setError(message(e));
    }).finally(() => {
      if (!signal.aborted) {
        request.current = null;
        setLoading(false);
      }
    });
  }, []);
  function load(patch?: Query, reset = false) {
    setLoading(true);
    return reload(patch, reset);
  }
  useEffect(() => {
    mounted.current = true;
    void reload();
    const refresh = () => {
      if (!document.hidden) void reload(undefined, false, true);
    };
    window.addEventListener("focus", refresh);
    const timer = window.setInterval(refresh, 60000);
    return () => {
      mounted.current = false;
      request.current?.abort();
      window.removeEventListener("focus", refresh);
      window.clearInterval(timer);
    };
  }, [reload]);
  useEffect(() => {
    if (!view) return;
    const { target, cursor, expires } = view.data;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number;
    async function wait(after: string) {
      if (document.hidden) {
        timer = window.setTimeout(() => void wait(after), 4000);
        return;
      }
      try {
        const result = await board<{ changed: boolean; cursor: string }>(
          "changes",
          { target, after },
          signal,
        );
        if (signal.aborted) return;
        setOffline(false);
        if (result.changed) await reload(undefined, false, true);
        if (!signal.aborted)
          timer = window.setTimeout(
            () => void wait(result.changed ? after : result.cursor),
            result.changed ? 2000 : 250,
          );
      } catch {
        if (signal.aborted) return;
        setOffline(true);
        timer = window.setTimeout(() => {
          void reload(undefined, false, true);
          void wait(after);
        }, 4000);
      }
    }
    void wait(cursor);
    const lease = expires
      ? window.setTimeout(
          () => void reload(undefined, false, true),
          Math.max(100, expires - Date.now() + 100),
        )
      : undefined;
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      window.clearTimeout(lease);
    };
  }, [view, reload]);
  useEffect(() => {
    const el = scroll.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  }, [view]);
  if (!view && loading)
    return (
      <div className="space-y-4">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  const warning = (error || offline) && (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/40 p-3 text-sm text-destructive wrap-anywhere"
    >
      {error || "同步中断，正在重新连接。"} {view && "当前保留上次读取的内容。"}
      <Button size="sm" variant="outline" disabled={loading} onClick={() => void load()}>
        重新读取
      </Button>
    </div>
  );
  if (!view) return <>{warning}</>;
  const { data, query } = view;
  const { config, channel } = data;
  const scope = JSON.stringify([data.storageDir, config.boardName]);
  const channels = [...new Set([config.defaultChannel, channel, ...data.channels])];
  const visible = channels.filter((c) => c.toLowerCase().includes(filter.trim().toLowerCase()));
  const disabled = loading || !!error || offline || config.readOnly;
  return (
    <div className="mx-auto max-w-6xl space-y-4 pb-3">
      {warning}
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="min-w-0 text-base font-semibold wrap-anywhere">{config.boardName}</h2>
        <Badge variant="outline">频道 {channels.length}</Badge>
        <Badge variant="secondary">未结束任务 {data.open}</Badge>
        {config.readOnly && <Badge variant="destructive">只读</Badge>}
        <div className="ml-auto flex gap-2">
          <Button variant="outline" size="sm" disabled={loading} onClick={() => void load()}>
            <RefreshCw className={loading ? "animate-spin" : ""} />
            {loading ? "读取中" : "刷新"}
          </Button>
          <Button variant="outline" size="sm" onClick={() => setSettings(data)}>
            <Settings2 />
            看板设置
          </Button>
        </div>
      </div>
      <section className="min-w-0 space-y-3 rounded-xl border bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="min-w-0 font-semibold wrap-anywhere">#{channel}</h3>
          <Button variant="ghost" size="sm" onClick={() => setDiscussion("")}>
            <History />
            历史与搜索
          </Button>
        </div>
        {channels.length > 8 && (
          <Input
            placeholder="查找频道"
            aria-label="查找频道"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        )}
        <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
          {visible.map((name) => (
            <Button
              key={name}
              size="xs"
              className="h-auto min-h-6 max-w-full whitespace-normal wrap-anywhere"
              aria-pressed={name === channel}
              variant={name === channel ? "default" : "outline"}
              disabled={loading}
              onClick={() => void load({ channel: name })}
            >
              #{name}
            </Button>
          ))}
          {!visible.length && <span className="text-sm text-muted-foreground">没有匹配的频道</span>}
        </div>
        <div
          ref={scroll}
          onScroll={(e) => {
            const el = e.currentTarget;
            follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
          }}
          className="max-h-[45dvh] min-h-32 divide-y overflow-y-auto rounded-lg border bg-muted/20 px-3"
        >
          {data.messages.length ? (
            data.messages.map((item) => (
              <MessageRow key={item.id} item={item} open={setDiscussion} />
            ))
          ) : (
            <p className={emptyStyle}>这个频道还没有消息</p>
          )}
        </div>
        <Composer
          key={scope + ":" + channel}
          scope={scope}
          target={data.target}
          channel={channel}
          drafts={drafts}
          disabled={disabled}
          onSent={() => {
            follow.current = true;
            notifyToast("已提交到 #" + channel, { tone: "success" });
            void load({ offset: 0 });
          }}
        />
      </section>
      <section className="space-y-3 rounded-xl border bg-card p-4">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="mr-auto text-sm font-semibold">最近任务 · {data.total}</h3>
          <Filter
            label="全部频道"
            items={Object.fromEntries(channels.map((c) => [c, "#" + c]))}
            value={query.taskChannel}
            change={(taskChannel) => void load({ taskChannel, offset: 0 })}
          />
          <Filter
            label="全部状态"
            items={labels}
            value={query.status}
            change={(status) => void load({ status, offset: 0 })}
          />
        </div>
        {data.tasks.length === 0 && (
          <p className={emptyStyle}>
            {query.taskChannel || query.status ? "没有符合筛选条件的任务" : "还没有任务"}
          </p>
        )}
        <div className="divide-y">
          {data.tasks.map((task) => (
            <button
              type="button"
              key={task.id}
              className="flex w-full flex-wrap items-start gap-2 rounded-md px-2 py-3 text-left text-sm wrap-anywhere hover:bg-muted"
              onClick={() => setDiscussion(task.id)}
            >
              <div className="min-w-0 flex-1 basis-52 space-y-1">
                <p className="text-xs text-muted-foreground">
                  #{task.id} · #{task.channel} · {time(task.updatedAt)}
                </p>
                <p className="line-clamp-3 whitespace-pre-wrap">{task.text}</p>
                {(task.creator || task.claimant) && (
                  <p className="text-xs text-muted-foreground">
                    创建人 {task.creator || "未知"}
                    {task.claimant && " · 认领人 " + task.claimant}
                  </p>
                )}
              </div>
              <Badge variant={task.status === "failed" ? "destructive" : "secondary"}>
                {labels[task.status] ?? task.status}
              </Badge>
            </button>
          ))}
        </div>
        {data.total > 30 && (
          <div className="flex flex-wrap items-center justify-end gap-2 text-xs">
            <Button
              size="sm"
              variant="outline"
              disabled={loading || !data.offset}
              onClick={() => void load({ offset: data.offset - 30 })}
            >
              上一页
            </Button>
            {data.offset + 1}–{data.offset + data.tasks.length} / {data.total}
            <Button
              size="sm"
              variant="outline"
              disabled={loading || data.offset + 30 >= data.total}
              onClick={() => void load({ offset: data.offset + 30 })}
            >
              下一页
            </Button>
          </div>
        )}
      </section>
      {settings && (
        <Settings
          data={settings}
          close={() => setSettings(undefined)}
          refresh={() => {
            notifyToast("配置已保存");
            void load(undefined, true);
          }}
        />
      )}
      {discussion !== null && (
        <Discussions
          key={discussion}
          id={discussion}
          open={setDiscussion}
          close={() => setDiscussion(null)}
          refresh={() => void load()}
          data={data}
          drafts={drafts}
          scope={scope}
          disabled={disabled}
        />
      )}
    </div>
  );
}
