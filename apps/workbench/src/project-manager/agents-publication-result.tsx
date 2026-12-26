import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/ui/dialog";
import type { AgentsReplaceResult } from "./service";

const PUBLICATION_OUTCOME = {
  pending: "尚未开始",
  created: "已新建",
  replaced: "已更新",
  unchanged: "正文未变",
  conflict: "已跳过",
  failed: "写入失败",
  stopped: "已停止",
  unknown: "待核对",
} satisfies Record<AgentsReplaceResult["results"][number]["outcome"], string>;

export function AgentsPublicationResult({
  result,
  close,
}: {
  result: AgentsReplaceResult;
  close: () => void;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>AGENTS.md 更新结果</DialogTitle>
        </DialogHeader>
        <ul className="moon-scrollbar max-h-[50vh] min-w-0 divide-y overflow-auto rounded-lg border text-xs">
          {result.results.map((item) => (
            <li key={item.path} className="flex flex-col gap-1 px-3 py-2">
              <div className="flex flex-wrap justify-between gap-x-3 gap-y-1">
                <span className="font-medium [overflow-wrap:anywhere]">{item.name}</span>
                <span>
                  {item.outcome === "replaced" && item.reason
                    ? "正文未变"
                    : item.outcome === "conflict"
                      ? "已跳过"
                      : PUBLICATION_OUTCOME[item.outcome]}
                </span>
              </div>
              <span className="font-mono [overflow-wrap:anywhere] text-muted-foreground">
                {item.path}
              </span>
              {item.reason && <span>{item.reason}</span>}
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
