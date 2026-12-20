import { useState } from "react";
import { invoke } from "./service";
import { Button } from "@/ui/button";
import { DialogFooter } from "@/ui/dialog";
import { ProjectDialog, useRetainedValue } from "./panel-controls";
import type { Preview } from "./service";

import { DiffLines } from "@/ui/diff-lines";

export function PreviewDialog({
  projectId,
  projectName,
  preview,
  pending,
  onClose,
  onApply,
  onRepreview,
}: {
  projectId: string;
  projectName: string;
  preview?: Preview;
  pending: boolean;
  onClose: () => void;
  onApply: () => void;
  onRepreview?: () => void;
}) {
  const [values, setValues] = useState("");
  const [error, setError] = useState("");
  const [reading, setReading] = useState(false);
  async function reveal() {
    if (!preview || reading) return;
    if (values) {
      setValues("");
      return;
    }
    setReading(true);
    setError("");
    try {
      setValues(await invoke<string>("revealChange", { projectId, previewId: preview.previewId }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setReading(false);
    }
  }
  const displayPreview = useRetainedValue(preview);
  const isDiff = displayPreview?.format === "diff";

  return (
    <ProjectDialog
      open={!!preview}
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
      title={`确认修改 ${projectName}`}
      contentClassName={isDiff ? "overflow-hidden sm:max-w-3xl" : "sm:max-w-lg"}
    >
      {displayPreview?.warning && (
        <p role="alert" className="whitespace-pre-wrap text-xs text-destructive wrap-anywhere">
          {displayPreview.warning}
        </p>
      )}
      {displayPreview?.progress && (
        <p
          role="status"
          className="max-h-32 overflow-auto whitespace-pre-wrap text-sm wrap-anywhere"
        >
          {displayPreview.progress}
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      <div className="moon-scrollbar max-h-[60vh] overflow-y-auto rounded-lg border bg-card">
        {isDiff ? (
          <DiffLines diff={displayPreview?.diff ?? ""} />
        ) : (
          <p className="p-4 font-mono text-xs leading-5 wrap-anywhere whitespace-pre-wrap text-foreground">
            {values || displayPreview?.diff}
          </p>
        )}
      </div>
      <DialogFooter className="flex-wrap gap-2">
        {preview?.reveal && !preview.expired && (
          <Button variant="ghost" disabled={pending || reading} onClick={reveal}>
            {values ? "隐藏配置值" : "查看变更值"}
          </Button>
        )}
        <Button variant="outline" className="text-xs" disabled={pending} onClick={onClose}>
          取消
        </Button>
        {preview?.expired ? (
          <Button disabled={pending} onClick={onRepreview ?? onClose}>
            {onRepreview ? "重新预览" : "返回项目"}
          </Button>
        ) : (
          <Button
            className="text-xs"
            disabled={pending || reading}
            onClick={() => {
              setValues("");
              onApply();
            }}
          >
            {preview?.progress ? "继续未完成的操作" : "应用到项目"}
          </Button>
        )}
      </DialogFooter>
    </ProjectDialog>
  );
}
