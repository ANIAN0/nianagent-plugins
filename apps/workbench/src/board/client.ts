import { callPlugin } from "@/workbench/plugin-client";

export type Config = {
  boardName: string;
  defaultChannel: string;
  defaultActor: string;
  readOnly: boolean;
};
export type Message = {
  id: string;
  channel: string;
  threadId: string | null;
  text: string;
  by: string | null;
  createdAt: string | null;
};
export type Task = {
  id: string;
  channel: string;
  text: string;
  creator: string | null;
  assignee: string | null;
  claimant: string | null;
  until: string | null;
  result: string | null;
  reason: string | null;
  status: string;
  updatedAt: string | null;
};
export type Snapshot = {
  config: Config;
  storageDir: string;
  managed: boolean;
  revision: number;
  target: string;
  cursor: string;
  expires: number | null;
  channels: string[];
  channel: string;
  messages: Message[];
  tasks: Task[];
  total: number;
  offset: number;
  open: number;
};
export type Thread = { root: Message; messages: Message[]; next: string | null; task: Task | null };
export type History = {
  threads: { root: Message; replies: number; last: Message | null }[];
  older: string | null;
};
export const labels: Record<string, string> = {
  ready: "待认领",
  claimed: "已认领",
  waiting: "等待中",
  blocked: "已阻塞",
  completed: "已完成",
  failed: "失败",
  canceled: "已取消",
};
export const message = (e: unknown) => (e instanceof Error ? e.message : "请求未完成，请重试。");
export const time = (date: string | null) =>
  date ? new Date(date).toLocaleString("zh-CN", { hour12: false }) : "";
export async function board<T>(op: string, input: object, signal?: AbortSignal) {
  return (await callPlugin<{ value: T }>("board", op, input, signal)).value;
}
