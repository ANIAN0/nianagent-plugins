import { useRef, useState } from "react";
import { notifyToast, profileLocalStorage } from "@/workbench/plugin-client";
import { invoke, type Preview, type ChangeResult, type Receipt } from "./service";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const success = (result: ChangeResult) =>
  ["created", "replaced", "written", "unchanged"].includes(result.outcome);
const expired = (reason: string) => /过期|失效|已变化|重新预览|ENOENT/.test(reason);

export function useProjectChange({
  projectId,
  expectedRevision,
  onApplied,
}: {
  projectId: string;
  expectedRevision?: string;
  onApplied: () => void;
}) {
  const [preview, setPreview] = useState<Preview>();
  const [pending, setPending] = useState(false);
  const running = useRef(false);
  const [requestId, setRequestId] = useState("");
  const [originalChange, setOriginalChange] = useState<object>();
  const [lastResult, setLastResult] = useState("");
  const receiptKey = "moon.project-manager.receipt." + projectId;
  const hasReceipt = Boolean(projectId && profileLocalStorage.getItem(receiptKey));

  async function run(action: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setPending(true);
    try {
      await action();
    } catch (e) {
      notifyToast(message(e), { tone: "error" });
    } finally {
      running.current = false;
      setPending(false);
    }
  }

  async function buildPreview(change: object) {
    const result = await invoke<Preview | { conflicts: string[] }>("previewChange", {
      projectId,
      expectedRevision,
      change,
    });
    if ("conflicts" in result) return result.conflicts;
    setOriginalChange(change);
    setPreview({
      ...result,
      format:
        "kind" in change && typeof change.kind === "string" && change.kind.startsWith("agents.")
          ? "diff"
          : "summary",
    });
    setRequestId(crypto.randomUUID());
    return [];
  }

  const prepare = (change: object) =>
    run(async () => {
      await buildPreview(change);
    });

  function finish(result: ChangeResult) {
    profileLocalStorage.setItem(receiptKey, "");
    setPreview(undefined);
    setOriginalChange(undefined);
    setLastResult(result.reason || "修改已应用。");
    notifyToast("修改已应用", { tone: "success" });
    onApplied();
  }

  async function recover() {
    await run(async () => {
      const raw = profileLocalStorage.getItem(receiptKey);
      if (!raw) return;
      const saved = JSON.parse(raw);
      setOriginalChange(undefined);
      try {
        const result = await invoke<Receipt>("getReceipt", { requestId: saved.requestId });
        if (result.previewId !== saved.previewId) throw new Error("回执与预览不匹配。");
        if (success(result)) return finish(result);
        setLastResult(result.reason || "操作尚未完成。");
        setPreview({
          ...result,
          progress: result.reason || "上次操作未完成，请核对原预览。",
          expired: expired(result.reason),
        });
        setRequestId(saved.requestId);
      } catch (error) {
        if (!expired(message(error))) throw error;
        setPreview({
          previewId: saved.previewId,
          diff: "无法恢复原预览，请刷新项目核对磁盘状态后重新预览。",
          expired: true,
        });
      }
    });
  }

  async function apply() {
    if (!preview || preview.expired) return;
    await run(async () => {
      profileLocalStorage.setItem(
        receiptKey,
        JSON.stringify({ previewId: preview.previewId, requestId }),
      );
      try {
        const result = await invoke<ChangeResult>("applyChange", {
          previewId: preview.previewId,
          requestId,
        });
        if (success(result)) return finish(result);
        const progress = result.reason || result.outcome;
        setPreview({ ...preview, written: result.written, progress, expired: expired(progress) });
        setLastResult(progress);
      } catch (error) {
        const progress = message(error);
        setPreview({ ...preview, progress, expired: expired(progress) });
        setLastResult(progress);
      }
    });
  }

  async function repreview() {
    const change = originalChange;
    if (!change) return;
    await run(async () => {
      try {
        const conflicts = await buildPreview(change);
        if (conflicts.length) throw new Error("冲突文件已变化，请重新选择并处理冲突。");
        profileLocalStorage.setItem(receiptKey, "");
      } catch (error) {
        setPreview((current) => current && { ...current, progress: message(error) });
      }
    });
  }

  function reset() {
    setPreview(undefined);
    setOriginalChange(undefined);
    setLastResult("");
  }

  return {
    preview,
    pending,
    lastResult,
    setLastResult,
    hasReceipt,
    run,
    buildPreview,
    prepare,
    recover,
    apply,
    repreview: originalChange && !preview?.written?.length ? repreview : undefined,
    closePreview: () => {
      setPreview(undefined);
      setOriginalChange(undefined);
    },
    reset,
  };
}
