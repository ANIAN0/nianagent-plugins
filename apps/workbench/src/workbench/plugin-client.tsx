"use client";

import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import Link from "next/link";
import { Home } from "lucide-react";
import { useWorkbenchTheme } from "@/ui/workbench-shell";
import { buttonVariants } from "@/ui/button";

export async function callPlugin<T>(
  plugin: string,
  operation: string,
  input: object,
  signal?: AbortSignal,
): Promise<T> {
  const options = {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
    signal,
    cache: "no-store" as const,
  };
  const path = `${encodeURIComponent(plugin)}/${encodeURIComponent(operation)}`;
  const response = await fetch(`/api/${path}`, options);
  const reply = await response.json().catch(() => null);
  if (response.ok && reply) return reply as T;
  if (response.status === 424 && !reply?.desktop)
    throw new Error("此操作需要桌面授权。请连接 Moon，并从插件页重新打开本应用。");
  if (response.status !== 424) throw new Error(reply?.error || "工作台请求失败，请刷新页面重试。");
  const host = await fetch(`/api/plugins/${path}`, options);
  const result = await host.json().catch(() => null);
  if (!host.ok || typeof result?.result?.payload !== "string")
    throw new Error(result?.error || "此操作需要连接 Moon 桌面端。");
  return JSON.parse(result.result.payload) as T;
}

export function watchPlugin(refresh: () => void) {
  const update = () => {
    if (!document.hidden) refresh();
  };
  const timer = window.setInterval(update, 15000);
  window.addEventListener("focus", update);
  return () => {
    window.clearInterval(timer);
    window.removeEventListener("focus", update);
  };
}

export const profileLocalStorage = {
  getItem(key: string) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  setItem(key: string, value: string) {
    try {
      localStorage.setItem(key, value);
    } catch {
      /* Optional recovery receipt. */
    }
  },
};

type Notice = { message: string; tone?: string };
export function notifyToast(message: string, options?: { tone?: string }) {
  window.dispatchEvent(
    new CustomEvent<Notice>("plugin-notice", { detail: { message, ...options } }),
  );
}

export function openPlugin(id: string) {
  const path = id === "skill-workbench" ? "skills" : id;
  window.open("/" + encodeURIComponent(path), "_blank", "noopener,noreferrer");
}

const subscribeReady = () => () => {};

export function PluginPage({
  title,
  children,
  edgeScroll = false,
}: {
  title: string;
  children: ReactNode;
  edgeScroll?: boolean;
}) {
  useWorkbenchTheme();
  const [notice, setNotice] = useState<Notice>();
  const ready = useSyncExternalStore(subscribeReady, () => true, () => false);
  useEffect(() => {
    const receive = (event: Event) => setNotice((event as CustomEvent<Notice>).detail);
    window.addEventListener("plugin-notice", receive);
    return () => window.removeEventListener("plugin-notice", receive);
  }, []);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(undefined), 4000);
    return () => window.clearTimeout(timer);
  }, [notice]);
  const content = ready ? children : "正在加载…";
  return (
    <main
      className={
        edgeScroll
          ? "flex min-h-0 w-full flex-1 flex-col"
          : "mx-auto flex min-h-0 w-full max-w-screen-2xl flex-1 flex-col gap-4 p-4 sm:p-6"
      }
    >
      <header
        className={
          edgeScroll
            ? "mx-auto flex w-full max-w-screen-2xl items-center gap-3 px-4 py-3 sm:px-6"
            : "flex items-center gap-3"
        }
      >
        <Link
          href="/"
          aria-label="工作台首页"
          className={buttonVariants({ variant: "ghost", size: "icon" })}
        >
          <Home aria-hidden />
        </Link>
        <h1 className="text-lg font-semibold">{title}</h1>
      </header>
      <div className="min-h-0 flex-1 overflow-auto">
        {edgeScroll ? (
          <div className="mx-auto w-full max-w-screen-2xl px-4 pb-4 sm:px-6">{content}</div>
        ) : (
          content
        )}
      </div>
      {notice && (
        <div
          role="status"
          className="fixed bottom-6 left-1/2 z-50 max-w-[90vw] -translate-x-1/2 rounded-lg border bg-popover px-4 py-2 text-sm break-words shadow-lg"
          data-tone={notice.tone}
        >
          {notice.message}
        </div>
      )}
    </main>
  );
}
