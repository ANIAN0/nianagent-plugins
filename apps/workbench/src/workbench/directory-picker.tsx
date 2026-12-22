"use client";

import { useEffect, useState } from "react";
import {
  ArrowRight,
  ArrowUp,
  ChevronRight,
  Folder,
  FolderOpen,
  Home,
  LoaderCircle,
} from "lucide-react";
import { Button } from "@/ui/button";
import { callPlugin } from "@/workbench/plugin-client";
import { Input } from "@/ui/input";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/ui/dialog";

type Listing = {
  path: string;
  parent: string | null;
  separator: string;
  directories: string[];
  roots?: string[];
};

type PickerProps = {
  initialPath?: string;
  pending?: boolean;
  submitError?: string;
  onEdit?: (typing: boolean) => void;
  confirmLabel?: string;
  onSelect: (path: string) => void;
  onCancel: () => void;
};

const pageSize = 100;
// Keep shortcuts in this tab only. No paths are written to the browser profile.
let recent: string[] = [];

export function DirectoryPicker({
  initialPath = "",
  pending = false,
  submitError,
  onEdit,
  confirmLabel = "选择此目录",
  onSelect,
  onCancel,
}: PickerProps) {
  const [location, setLocation] = useState({ path: initialPath, includeRoots: true });
  const [draft, setDraft] = useState(initialPath);
  const [listing, setListing] = useState<Listing>();
  const [roots, setRoots] = useState<string[]>([]);
  const [filter, setFilter] = useState("");
  const [limit, setLimit] = useState(pageSize);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [shortcuts] = useState(() => recent);

  function navigate(path: string) {
    setDraft(path);
    setError("");
    setLoading(true);
    setLocation({ path, includeRoots: roots.length === 0 });
    onEdit?.(false);
    setFilter("");
    setLimit(pageSize);
  }

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      try {
        const { value: data } = await callPlugin<{ value: Listing }>(
          "directories",
          "list",
          location,
          signal,
        );
        if (signal.aborted) return;
        setListing(data);
        setDraft(data.path);
        if (data.roots) setRoots(data.roots);
      } catch (e) {
        if (!signal.aborted) setError(e instanceof Error ? e.message : "目录读取失败。");
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [location]);

  const query = filter.trim().toLowerCase();
  const names = listing?.directories.filter((name) => name.toLowerCase().includes(query)) ?? [];
  const changed = draft !== listing?.path;
  const path = draft.trim();
  const busy = pending || loading;
  return (
    <>
      <div className="flex min-w-0 flex-col gap-2">
        <div className="flex items-center gap-1">
          <Button
            variant="outline"
            size="icon-sm"
            title="主目录"
            aria-label="主目录"
            disabled={pending}
            onClick={() => navigate("")}
          >
            <Home />
          </Button>
          <Button
            variant="outline"
            size="icon-sm"
            title="上级目录"
            aria-label="上级目录"
            disabled={busy || !listing?.parent}
            onClick={() => listing?.parent && navigate(listing.parent)}
          >
            <ArrowUp />
          </Button>
          <Input
            className="h-8 min-w-0 flex-1 font-mono text-xs"
            aria-label="目录绝对路径"
            placeholder="输入绝对路径，回车前往"
            disabled={busy}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              onEdit?.(true);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                navigate(path);
              }
            }}
          />
          <Button
            variant="outline"
            size="icon-sm"
            title="前往目录"
            aria-label="前往目录"
            disabled={busy}
            onClick={() => navigate(path)}
          >
            <ArrowRight />
          </Button>
        </div>
        <div className="flex flex-wrap gap-1">
          {[...new Set([...roots, ...shortcuts])].map((dir) => (
            <Button
              key={dir}
              title={dir}
              size="xs"
              variant="secondary"
              className="max-w-full"
              disabled={pending}
              onClick={() => navigate(dir)}
            >
              <span className="truncate">{dir}</span>
            </Button>
          ))}
        </div>
        {loading ? (
          <div
            role="status"
            className="flex h-32 items-center justify-center gap-2 text-sm text-muted-foreground"
          >
            <LoaderCircle className="size-4 animate-spin" />
            正在读取目录…
          </div>
        ) : error ? (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
            {error}
            <Button size="sm" variant="outline" onClick={() => navigate(path)}>
              重试
            </Button>
            {listing && (
              <Button size="sm" variant="ghost" onClick={() => navigate(listing.path)}>
                返回原目录
              </Button>
            )}
          </div>
        ) : (
          listing && (
            <>
              <Input
                type="search"
                className="h-8 text-xs"
                aria-label="筛选子目录"
                placeholder="筛选子目录"
                value={filter}
                disabled={pending}
                onChange={(e) => {
                  setFilter(e.target.value);
                  setLimit(pageSize);
                }}
              />
              <div
                key={filter}
                aria-label="子目录"
                role="group"
                className="h-[min(35dvh,20rem)] overflow-y-auto overscroll-contain rounded-lg border bg-card p-1"
              >
                {names.length === 0 && (
                  <div className="grid h-full place-items-center text-sm text-muted-foreground">
                    {query ? "没有匹配的子目录" : "没有子目录"}
                  </div>
                )}
                {names.slice(0, limit).map((name) => (
                  <Button
                    key={name}
                    title={name}
                    size="sm"
                    variant="ghost"
                    className="flex w-full justify-start font-normal"
                    disabled={pending}
                    onClick={() =>
                      navigate(
                        listing.path +
                          (listing.path.endsWith(listing.separator) ? "" : listing.separator) +
                          name,
                      )
                    }
                  >
                    <Folder className="text-muted-foreground" />
                    <span className="truncate">{name}</span>
                    <ChevronRight className="ml-auto text-muted-foreground" />
                  </Button>
                ))}
                {names.length > limit && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="w-full"
                    onClick={() => setLimit(limit + pageSize)}
                  >
                    显示更多（{names.length - limit}）
                  </Button>
                )}
              </div>
            </>
          )
        )}
      </div>
      {submitError && (
        <p role="alert" className="text-sm break-all text-destructive">
          {submitError}
        </p>
      )}
      <DialogFooter>
        <Button size="sm" variant="outline" disabled={pending} onClick={onCancel}>
          取消
        </Button>
        <Button
          size="sm"
          disabled={busy || !path || (!changed && !!error)}
          onClick={() => {
            if (changed || error) return navigate(path);
            recent = [draft, ...recent.filter((dir) => dir !== draft)].slice(0, 3);
            onSelect(draft);
          }}
        >
          {changed || error ? "前往目录" : confirmLabel}
        </Button>
      </DialogFooter>
    </>
  );
}

export function BrowseDirectoryButton({
  value,
  disabled,
  onSelect,
}: {
  value: string;
  disabled?: boolean;
  onSelect: (path: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={
          <Button type="button" size="sm" variant="outline" disabled={disabled}>
            <FolderOpen data-icon="inline-start" />
            浏览
          </Button>
        }
      />
      <DialogContent className="flex max-h-[90dvh] flex-col gap-3 overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>选择目录</DialogTitle>
        </DialogHeader>
        {open && (
          <DirectoryPicker
            initialPath={value.trim()}
            onCancel={() => setOpen(false)}
            onSelect={(path) => {
              onSelect(path);
              setOpen(false);
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
