import { useState } from "react";
import { Button } from "@/ui/button";
import { Input } from "@/ui/input";
import { Switch } from "@/ui/switch";
import { notifyToast } from "@/workbench/plugin-client";
import { invoke } from "./use-catalog";
import type { GitReposStatus } from "./types";
function draftOf({ revision, managed, defaultScanDepth, readOnly }: GitReposStatus) {
  return { revision, managed, depth: String(defaultScanDepth), readOnly };
}
export function Settings({
  status,
  cli,
  refresh,
}: {
  status: GitReposStatus;
  cli: string;
  refresh: () => Promise<void>;
}) {
  const [draft, set] = useState<ReturnType<typeof draftOf> | null>(null);
  const [busy, pending] = useState(false);
  const [error, fail] = useState("");
  const current = draft ?? draftOf(status);
  const { revision, managed, depth, readOnly } = current;
  const stale = revision !== status.revision || managed !== status.managed;
  const invalid = !/^[1-6]$/.test(depth);
  async function save() {
    pending(true);
    fail("");
    try {
      await invoke("saveWorkbenchConfiguration", {
        managed,
        revision,
        configuration: { defaultScanDepth: Number(depth), readOnly },
      });
      set(null);
      notifyToast("插件配置已保存", { tone: "success" });
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
    } finally {
      await refresh();
      pending(false);
    }
  }
  return (
    <section className="mt-3 grid gap-4 rounded-xl border bg-card p-4 text-sm">
      <label className="flex flex-wrap items-center gap-3">
        默认扫描深度
        <Input
          className="w-24"
          type="number"
          min={1}
          max={6}
          aria-invalid={invalid}
          disabled={busy}
          value={depth}
          onChange={(e) => set({ ...current, depth: e.target.value })}
        />
        层（1–6）
      </label>
      <label className="flex items-center justify-between gap-3">
        <span>
          Agent 只读模式
          <span className="block text-xs text-muted-foreground">
            仅允许 Agent 查询，不限制你在页面上的操作。
          </span>
        </span>
        <Switch
          disabled={busy}
          checked={readOnly}
          onCheckedChange={(v) => set({ ...current, readOnly: v })}
        />
      </label>
      <div className="break-all">GitHub CLI · {cli}</div>
      {(stale || error) && (
        <p role="alert" className="text-destructive">
          {stale ? "配置或连接已变化，请重新载入设置。" : error}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-3">
        {draft && (
          <>
            <span>有未保存的修改</span>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                set(null);
                fail("");
                void refresh();
              }}
            >
              重新载入
            </Button>
          </>
        )}
        <Button disabled={!draft || busy || invalid || stale} onClick={() => void save()}>
          {busy ? "保存中…" : "保存配置"}
        </Button>
      </div>
    </section>
  );
}
