import { Alert, AlertDescription } from "./sdk-bridge";
import { Button } from "./sdk-bridge";
import { DialogFooter } from "./sdk-bridge";
import { ProjectDialog, useRetainedValue } from "./panel-controls";
import type { Preview } from "./service";

function DiffLines({ diff }: { diff: string }) {
  if (!diff.trim()) {
    return <p className="p-4 text-xs text-muted-foreground">正文没有差异</p>;
  }

  const lines = diff.replace(/\r\n/g, "\n").split("\n");

  return (
    <div role="region" aria-label="实际文件差异" className="py-1.5 font-mono text-xs leading-5">
      {lines.map((line, index) => {
        if (line.startsWith("@@")) {
          return (
            <div key={index} className="bg-muted/60 px-3 py-1 text-[11px] text-muted-foreground">
              {line}
            </div>
          );
        }

        const isAdded = line.startsWith("+");
        const isRemoved = line.startsWith("-");
        const body = isAdded || isRemoved || line.startsWith(" ") ? line.slice(1) : line;

        return (
          <div
            key={index}
            className={
              isAdded
                ? "flex bg-emerald-500/10 pr-3 text-emerald-950 dark:text-emerald-100"
                : isRemoved
                  ? "flex bg-destructive/10 pr-3 text-destructive"
                  : "flex pr-3 text-muted-foreground"
            }
          >
            <span
              aria-hidden="true"
              className={
                isAdded
                  ? "w-7 shrink-0 text-center font-medium text-emerald-600 select-none dark:text-emerald-400"
                  : isRemoved
                    ? "w-7 shrink-0 text-center font-medium text-destructive select-none"
                    : "w-7 shrink-0 text-center text-muted-foreground/40 select-none"
              }
            >
              {isAdded ? "+" : isRemoved ? "-" : ""}
            </span>
            <span className="min-w-0 flex-1 break-words whitespace-pre-wrap">
              {body || "\u00A0"}
            </span>
          </div>
        );
      })}
    </div>
  );
}

export function PreviewDialog({
  projectName,
  preview,
  pending,
  error,
  onClose,
  onApply,
}: {
  projectName: string;
  preview?: Preview;
  pending: boolean;
  error: string;
  onClose: () => void;
  onApply: () => void;
}) {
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
      <div className="moon-scrollbar max-h-[60vh] overflow-y-auto rounded-lg border bg-card">
        {isDiff ? (
          <DiffLines diff={displayPreview?.diff ?? ""} />
        ) : (
          <p className="p-4 font-mono text-xs leading-5 break-words whitespace-pre-wrap text-foreground">
            {displayPreview?.diff}
          </p>
        )}
      </div>
      {error && (
        <Alert className="border-destructive/50 text-destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <DialogFooter>
        <Button variant="outline" className="text-xs" disabled={pending} onClick={onClose}>
          取消
        </Button>
        <Button className="text-xs" disabled={pending} onClick={onApply}>
          应用到项目
        </Button>
      </DialogFooter>
    </ProjectDialog>
  );
}
