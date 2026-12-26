import {
  Check,
  ExternalLink,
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
import { TableCell, TableRow } from "@/ui/table";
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

function remotePage(remote: string) {
  if (!remote) return;
  try {
    const url = new URL(remote);
    if (url.protocol === "ssh:" || url.protocol === "git:") {
      if (url.port || !url.hostname) return;
      return "https://" + url.hostname + url.pathname.replace(/\.git\/?$/i, "");
    }
    if (!["https:", "http:"].includes(url.protocol)) return;
    url.username = url.password = url.search = url.hash = "";
    url.pathname = url.pathname.replace(/\.git\/?$/i, "");
    return url.href;
  } catch {
    return;
  }
}

export function RepoRow({
  directory,
  projectName,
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
  directory: string;
  projectName?: string;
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

  const href = remotePage(repo.remoteUrl);
  return (
    <TableRow className="max-md:grid max-md:grid-cols-[minmax(0,1fr)_auto] max-md:items-center max-md:px-2 max-md:py-2 max-md:[&>td]:py-0.5">
      <TableCell className="min-w-0 whitespace-normal md:pl-4">
        <div className="flex flex-wrap items-center gap-1.5 break-all">
          <span className="font-medium">{repo.name}</span>
          {repo.source === "manual" && (
            <Badge variant="outline" className="text-[11px]">
              手动
            </Badge>
          )}
          {!repo.available && (
            <Badge variant="destructive" className="gap-1 px-1.5 py-0 text-[11px] font-normal">
              <AlertTriangle className="size-3" />
              路径失联
            </Badge>
          )}
          {task?.running && (
            <Badge
              variant="secondary"
              className="h-auto max-w-full px-1.5 py-0 text-[11px] font-normal whitespace-normal break-all"
            >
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
        {repo.resolvedProjectId && (
          <div className="break-all text-xs text-muted-foreground">
            {repo.projectMatchType === "path" ? "所在项目" : projectName ? "关联项目" : "项目待核对"}
            {" · "}{projectName || repo.resolvedProjectId}
          </div>
        )}
        {href ? (
          <a
            href={href}
            title={href}
            target="_blank"
            rel="noopener noreferrer"
            className="flex w-fit max-w-full items-center gap-1 text-xs text-muted-foreground hover:text-primary hover:underline"
          >
            <span className="truncate">{repo.ownerRepo || href}</span>
            <ExternalLink className="size-3 shrink-0" />
          </a>
        ) : (
          repo.ownerRepo && (
            <div className="break-all text-xs text-muted-foreground">{repo.ownerRepo}</div>
          )
        )}
        {task && task.kind !== "clone" && !task.running && task.message && (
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
      </TableCell>
      <TableCell className="min-w-0 whitespace-normal max-md:col-span-2">
        <div className="flex flex-wrap items-center gap-1">
          {repo.branch && (
            <Badge
              variant="secondary"
              title={repo.branch}
              className="max-w-full gap-1 font-mono text-xs font-normal"
            >
              <GitBranch />
              <span className="truncate">{repo.branch}</span>
            </Badge>
          )}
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
        </div>
      </TableCell>
      <TableCell className="min-w-0 max-md:col-span-2">
        <div title={repo.path} className="truncate font-mono text-xs text-muted-foreground">
          {directory}
        </div>
      </TableCell>
      <TableCell className="min-w-0 whitespace-normal max-md:col-span-2 max-md:empty:hidden">
        {hasMeta && (
          <div className="flex flex-wrap items-center gap-1.5">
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
      </TableCell>
      <TableCell className="max-md:col-start-2 max-md:row-start-1 md:pr-3">
        <div className="flex justify-end">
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
            aria-label={`编辑 ${repo.name} 仓库信息`}
            title="编辑仓库信息"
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
                  编辑仓库信息
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => onCopy(repo)}>
                  <Copy />
                  复制本地路径
                </DropdownMenuItem>
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                className="text-destructive focus:text-destructive"
                onClick={() => onRemove(repo)}
              >
                <Trash2 />
                从索引移出
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </TableCell>
    </TableRow>
  );
}
