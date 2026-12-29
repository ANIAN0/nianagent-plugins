import { useCallback, useEffect, useRef, useState } from "react";
import { callPlugin, watchPlugin } from "@/workbench/plugin-client";
import type { GitReposStatus } from "./types";
export const invoke = <T>(operation: string, input: object, signal?: AbortSignal) =>
  callPlugin<{ value: T }>("git-repos", operation, input, signal);
export function useCatalog() {
  const [status, setStatus] = useState<GitReposStatus | null>(null);
  const [stale, setStale] = useState("");
  const alive = useRef(true);
  const request = useRef<symbol | null>(null);
  const loading = useRef(false);
  const lifecycle = useRef<AbortController | null>(null);
  const refresh = useCallback(async (signal?: AbortSignal, background = false) => {
    if (background && loading.current) return;
    loading.current = true;
    const number = Symbol();
    request.current = number;
    try {
      const res = await invoke<GitReposStatus>("status", {}, signal ?? lifecycle.current?.signal);
      if (alive.current && number === request.current) {
        setStatus(res.value);
        setStale("");
      }
    } catch (e) {
      if (alive.current && number === request.current)
        setStale(e instanceof Error ? e.message : String(e));
    } finally {
      if (number === request.current) loading.current = false;
    }
  }, []);
  const busy = !!status?.tasks.some((task) => task.running);
  useEffect(() => {
    alive.current = true;
    lifecycle.current = new AbortController();
    void refresh();
    const off = watchPlugin(() => void refresh(undefined, true));
    return () => {
      alive.current = false;
      request.current = null;
      lifecycle.current?.abort();
      off();
    };
  }, [refresh]);
  useEffect(() => {
    if (!busy) return;
    let closed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      await refresh(undefined, true);
      if (!closed) timer = setTimeout(poll, 1500);
    }
    timer = setTimeout(poll, 1000);
    return () => {
      closed = true;
      clearTimeout(timer);
    };
  }, [busy, refresh]);
  return { status, stale, refresh, alive };
}
