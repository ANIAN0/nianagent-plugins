import {
  Check,
  Copy,
  Download,
  GitBranch,
  MoreHorizontal,
  Pencil,
  RefreshCw,
  Trash2,
  AlertTriangle,
} from "lucide-react";
import { formatTime, type RepoItem, type RepoTask } from "./types";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
export function RepoRow({
  repo,
  pending,
  copied,
  task,
  selectedTag,
  onSelectTag,
  onTask,
  onCopy,
  onEdit,
  onRemove,
}: {
  repo: RepoItem;
  pending: boolean;
  copied: boolean;
  task?: RepoTask;
  selectedTag: string;
  onSelectTag: (tag: string) => void;
  onTask: (operation: string, input: object) => void;
  onCopy: (repo: RepoItem) => void;
  onEdit: (repo: RepoItem) => void;
  onRemove: (repo: RepoItem) => void;
}) {
  const hasMeta = repo.tags.length > 0 || Boolean(repo.note);

  return (
    <div className="flex flex-col gap-1.5 px-4 py-3 transition-colors hover:bg-muted/20">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-auto basis-44 break-all">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-sm font-medium text-foreground">{repo.name}</span>
            {repo.ownerRepo && (
              <span className="font-mono text-xs text-muted-foreground">{repo.ownerRepo}</span>
            )}
            {repo.branch && (
              <Badge
                variant="secondary"
                className="max-w-full whitespace-normal break-all gap-1 px-1.5 py-0 font-mono text-[11px] font-normal"
              >
                <GitBranch className="size-3" />
                {repo.branch}
              </Badge>
            )}
            {!repo.available && (
              <Badge variant="destructive" className="gap-1 px-1.5 py-0 text-[11px] font-normal">
                <AlertTriangle className="size-3" />
                路径失联
              </Badge>
            )}
            {task?.running && (
              <Badge variant="secondary" className="px-1.5 py-0 text-[11px] font-normal">
                {task.message}…
              </Badge>
            )}
            {!task?.running && task?.canPull && (
              <Badge
                variant="outline"
                className="border-amber-500/40 bg-amber-500/10 px-1.5 py-0 text-[11px] font-normal text-amber-700 dark:text-amber-300"
              >
                落后 {task.behind} 提交
              </Badge>
            )}
          </div>

          <div className="mt-0.5 font-mono text-xs break-all text-muted-foreground">
            {repo.path}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {task?.canPull && !task.running && (
            <Button
              size="sm"
              disabled={pending || !repo.available}
              onClick={() => onTask("pullUpdates", { id: repo.id, checkId: task.id })}
            >
              拉取更新
            </Button>
          )}
          {task?.running && task.cancellable && (
            <Button
              disabled={pending}
              size="sm"
              variant="outline"
              onClick={() => onTask("cancelTask", { id: task.id })}
            >
              取消
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`复制 ${repo.name} 路径`}
            title="复制本地路径"
            disabled={pending}
            onClick={() => onCopy(repo)}
          >
            {copied ? (
              <Check className="size-3.5 text-emerald-600" />
            ) : (
              <Copy className="size-3.5" />
            )}
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`编辑 ${repo.name} 标签与备注`}
            title="编辑标签与备注"
            disabled={pending}
            onClick={() => onEdit(repo)}
          >
            <Pencil className="size-3.5" />
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`更多 ${repo.name} 操作`}
                  disabled={pending}
                >
                  <MoreHorizontal className="size-3.5" />
                </Button>
              }
            />
            <DropdownMenuContent align="end">
              <DropdownMenuGroup>
                <DropdownMenuItem
                  disabled={!repo.available || Boolean(task?.running)}
                  onClick={() => onTask("checkUpdates", { id: repo.id })}
                >
                  <RefreshCw />
                  检查上游更新
                </DropdownMenuItem>
                {task?.canPull && !task.running && (
                  <DropdownMenuItem
                    disabled={!repo.available}
                    onClick={() => onTask("pullUpdates", { id: repo.id, checkId: task.id })}
                  >
                    <Download />
                    拉取快进更新
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onClick={() => onEdit(repo)}>
                  <Pencil />
                  编辑标签与备注
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => onCopy(repo)}>
                  <Copy />
                  复制本地路径
                </DropdownMenuItem>
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                disabled={!!task?.running}
                className="text-destructive focus:text-destructive"
                onClick={() => onRemove(repo)}
              >
                <Trash2 />
                从索引移出
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {hasMeta && (
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          {repo.tags.map((tag) => {
            const active = selectedTag.toLowerCase() === tag.toLowerCase();
            return (
              <Button
                key={tag}
                type="button"
                size="xs"
                variant={active ? "default" : "secondary"}
                aria-pressed={active}
                className="h-auto max-w-full whitespace-normal break-all rounded-full px-2 text-[11px] font-normal"
                onClick={() => onSelectTag(active ? "" : tag)}
              >
                {tag}
              </Button>
            );
          })}
          {repo.note && (
            <span className="min-w-0 text-xs break-all text-muted-foreground">{repo.note}</span>
          )}
        </div>
      )}

      {task && !task.running && task.message && (
        <div role="status" className="break-all text-[11px] text-muted-foreground">
          {task.checkedAt &&
            task.branch +
              " → " +
              task.upstream +
              " · 领先 " +
              task.ahead +
              " · 落后 " +
              task.behind +
              " · "}
          {task.message}
          {task.checkedAt ? ` · ${formatTime(task.checkedAt)}` : ""}
        </div>
      )}
    </div>
  );
}
