import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/ui/button";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/ui/dialog";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/ui/sheet";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/ui/alert-dialog";

export function useDraftProtection(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    const leave = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.button !== 0
      )
        return;
      const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (
        link &&
        link.getAttribute("target") !== "_blank" &&
        !window.confirm("放弃尚未保存的内容？")
      ) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener("beforeunload", warn);
    document.addEventListener("click", leave, true);
    return () => {
      window.removeEventListener("beforeunload", warn);
      document.removeEventListener("click", leave, true);
    };
  }, [dirty]);
}

export function Choice({
  label,
  value,
  onChange,
  options,
  placeholder,
  disabled,
}: {
  label: string;
  value?: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
  placeholder?: string;
  disabled?: boolean;
}) {
  return (
    <Select value={value ?? null} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger aria-label={label} className="h-8 w-full text-xs">
        <SelectValue placeholder={placeholder} className="min-w-0 truncate">
          {options.find((option) => option.value === value)?.label ?? placeholder}
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          {options.map((o) => (
            <SelectItem key={o.value} value={o.value} className="text-xs">
              {o.label}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}

const Narrow = createContext(false);

export function ProjectLayout({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setNarrow(entry.contentRect.width < 560));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={ref} className="@container min-w-0">
      <Narrow.Provider value={narrow}>{children}</Narrow.Provider>
    </div>
  );
}

export function ProjectDialog({
  open,
  onOpenChange,
  title,
  contentClassName,
  children,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  title: string;
  contentClassName?: string;
  children: ReactNode;
}) {
  const narrow = useContext(Narrow);
  const [sheet, setSheet] = useState(narrow);
  // Changing dialog primitives while typing would remount the form.
  useEffect(() => {
    if (!open) setSheet(narrow);
  }, [open, narrow]);
  if (sheet) {
    return (
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent className="flex flex-col gap-4 overflow-y-auto p-5 data-[side=right]:w-full sm:data-[side=right]:max-w-none">
          <SheetHeader className="p-0">
            <SheetTitle>{title}</SheetTitle>
          </SheetHeader>
          {children}
        </SheetContent>
      </Sheet>
    );
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={cn(
          "flex max-h-[85dvh] flex-col gap-4 overflow-y-auto sm:max-w-lg",
          contentClassName,
        )}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  );
}

export function useConfirmation() {
  const [question, setQuestion] = useState("");
  const answer = useRef<((accepted: boolean) => void) | undefined>(undefined);

  useEffect(() => () => answer.current?.(false), []);

  function settle(value: boolean) {
    const resolve = answer.current;
    answer.current = undefined;
    setQuestion("");
    resolve?.(value);
  }

  function confirm(text: string) {
    answer.current?.(false);
    setQuestion(text);
    return new Promise<boolean>((resolve) => {
      answer.current = resolve;
    });
  }

  const dialog = (
    <AlertDialog
      open={!!question}
      onOpenChange={(open) => {
        if (!open) settle(false);
      }}
    >
      <AlertDialogContent aria-describedby={undefined}>
        <AlertDialogHeader>
          <AlertDialogTitle>{question}</AlertDialogTitle>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={() => settle(false)}>取消</AlertDialogCancel>
          <AlertDialogAction onClick={() => settle(true)}>确认</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );

  return { confirm, dialog };
}

export function useRetainedValue<T>(value: T | undefined): T | undefined {
  const [retained, setRetained] = useState(() => value);
  if (value !== undefined && !Object.is(value, retained)) setRetained(() => value);
  return value ?? retained;
}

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
