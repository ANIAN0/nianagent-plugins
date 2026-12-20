import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from "lucide-react";
import { Button } from "@/ui/button";
import { Select, SelectTrigger, SelectContent, SelectValue, SelectItem } from "@/ui/select";
export function DataTablePagination({
  summary,
  page,
  totalPages,
  pageSize,
  onPageChange,
  onPageSizeChange,
  label,
}: {
  summary: string;
  page: number;
  totalPages: number;
  pageSize: number;
  onPageChange: (next: number) => void;
  onPageSizeChange: (next: number) => void;
  label: string;
}) {
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-3 px-1 text-xs text-muted-foreground"
      aria-label={label}
    >
      <div className="tabular-nums">{summary}</div>
      <div className="flex flex-wrap items-center gap-4">
        <div className="flex items-center gap-2">
          <span>每页</span>
          <Select
            value={String(pageSize)}
            onValueChange={(next) => {
              onPageSizeChange(Number(next));
              onPageChange(1);
            }}
          >
            <SelectTrigger aria-label="每页显示条数" className="w-[68px] text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="end">
              <SelectItem value="10">10</SelectItem>
              <SelectItem value="20">20</SelectItem>
              <SelectItem value="50">50</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <span className="tabular-nums">
          第 {page} / {totalPages} 页
        </span>

        <div className="flex items-center gap-1">
          <Button
            variant="outline"
            size="icon"
            aria-label="第一页"
            disabled={page <= 1}
            onClick={() => onPageChange(1)}
          >
            <ChevronsLeft className="size-4" />
          </Button>
          <Button
            variant="outline"
            size="icon"
            aria-label="上一页"
            disabled={page <= 1}
            onClick={() => onPageChange(Math.max(1, page - 1))}
          >
            <ChevronLeft className="size-4" />
          </Button>
          <Button
            variant="outline"
            size="icon"
            aria-label="下一页"
            disabled={page >= totalPages}
            onClick={() => onPageChange(Math.min(totalPages, page + 1))}
          >
            <ChevronRight className="size-4" />
          </Button>
          <Button
            variant="outline"
            size="icon"
            aria-label="最后一页"
            disabled={page >= totalPages}
            onClick={() => onPageChange(totalPages)}
          >
            <ChevronsRight className="size-4" />
          </Button>
        </div>
      </div>
    </div>
  );
}
