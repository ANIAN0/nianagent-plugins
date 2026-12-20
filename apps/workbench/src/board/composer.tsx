"use client";

import { useRef, useState } from "react";
import { ListTodo, Send } from "lucide-react";
import { Button } from "@/ui/button";
import { Textarea } from "@/ui/textarea";
import { board, message } from "./client";

export type Draft = {
  text: string;
  attempt?: { op: string; id: string; text: string; target: string };
};
export type Drafts = Map<string, Draft>;

export function Composer({
  drafts,
  scope,
  target,
  channel,
  threadId,
  disabled,
  onSent,
}: {
  drafts: Drafts;
  scope: string;
  target: string;
  channel: string;
  threadId?: string;
  disabled: boolean;
  onSent: () => void;
}) {
  const key = JSON.stringify([scope, channel, threadId]);
  const [draft, setDraft] = useState<Draft>(() => drafts.get(key) ?? { text: "" });
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  const composing = useRef(false);
  const text = draft.text.trim();
  function update(next: Draft) {
    if (!next.text) delete next.attempt;
    setDraft(next);
    if (next.text) drafts.set(key, next);
    else drafts.delete(key);
  }
  async function send(task = false) {
    if (!text || disabled || lock.current || composing.current) return;
    if (text.length > 10000) {
      setError("消息超过 10,000 个字符，请分段发送。");
      return;
    }
    const op = threadId ? "replyThread" : task ? "createTask" : "postMessage";
    const last = draft.attempt;
    if (last && last.text === text && last.op === op && last.target !== target) {
      setError("配置已经变化，请先核对原提交。如需重新发送，请清空并重新输入。");
      return;
    }
    const id = last && last.text === text && last.op === op ? last.id : crypto.randomUUID();
    const pending = { text: draft.text, attempt: { id, text, op, target } };
    update(pending);
    lock.current = true;
    setSending(true);
    setError("");
    try {
      await board(op, { target, clientId: id, text, ...(threadId ? { threadId } : { channel }) });
      if (drafts.get(key) === pending) update({ text: "" });
      onSent();
    } catch (e) {
      setError(message(e) + " 请核对记录，原样重试会复用本次提交编号。");
    } finally {
      lock.current = false;
      setSending(false);
    }
  }
  const hint = threadId ? "回复讨论" : "向 #" + channel + " 发送消息或创建任务";
  return (
    <div className="space-y-2">
      <Textarea
        value={draft.text}
        className="max-h-44 resize-none overflow-y-auto"
        disabled={disabled || sending}
        aria-label={hint}
        placeholder={hint}
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={() => {
          composing.current = false;
        }}
        onChange={(e) => {
          update({ ...draft, text: e.target.value });
          setError("");
        }}
        onKeyDown={(e) => {
          if (
            e.key === "Enter" &&
            !e.shiftKey &&
            !e.nativeEvent.isComposing &&
            !composing.current &&
            e.nativeEvent.keyCode !== 229
          ) {
            e.preventDefault();
            if (!e.repeat) void send();
          }
        }}
      />
      {error && (
        <p role="alert" className="text-xs text-destructive wrap-anywhere">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <span className="mr-auto text-xs text-muted-foreground">
          {sending
            ? "正在提交…"
            : text.length >= 10000
              ? text.length + " / 10,000"
              : "Shift + Enter 换行"}
        </span>
        {!threadId && (
          <Button
            size="sm"
            variant="outline"
            disabled={disabled || sending || !text}
            onClick={() => void send(true)}
          >
            <ListTodo />
            建任务
          </Button>
        )}
        <Button size="sm" disabled={disabled || sending || !text} onClick={() => void send()}>
          <Send />
          {threadId ? "回复" : "发消息"}
        </Button>
      </div>
    </div>
  );
}
