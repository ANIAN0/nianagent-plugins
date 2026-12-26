import { createContext, useContext, useState } from "react";
import { Download, FolderPlus, Plus, X } from "lucide-react";
import {
  deriveFolderName,
  mergeUniqueTags,
  parseTagInput,
  previewTargetPath,
  type RepoItem,
  type RootItem,
  type TagSummary,
  type ProjectSummary,
} from "./types";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/ui/alert-dialog";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";
import { Checkbox } from "@/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog";
import { BrowseDirectoryButton } from "@/workbench/directory-picker";
import { Input } from "@/ui/input";
import { tagError } from "./types";

export const DialogErrorContext = createContext("");
function DialogError() {
  const error = useContext(DialogErrorContext);
  return error ? (
    <p role="alert" className="break-all text-sm text-destructive">
      {error}
    </p>
  ) : null;
}

function cloneDirectories(roots: RootItem[], repos: RepoItem[]) {
  const counts = new Map<string, number>();
  for (const { path, available } of repos) {
    if (!available) continue;
    const end = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
    if (end <= 0 || (end === 2 && path[1] === ":")) continue;
    const dir = path.slice(0, end);
    counts.set(dir, (counts.get(dir) ?? 0) + 1);
  }
  const common = [...counts]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([dir]) => dir);
  return [...new Set([...roots.map((root) => root.path), ...common])];
}

export function AddRootDialog({
  open,
  defaultDepth,
  pending,
  onOpenChange,
  onSubmit,
}: {
  open: boolean;
  defaultDepth: number;
  pending: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (path: string, maxDepth: number) => Promise<boolean>;
}) {
  const [path, setPath] = useState("");
  const [depth, setDepth] = useState(String(defaultDepth));

  const parsedDepth = Number(depth);
  const invalidDepth = !Number.isInteger(parsedDepth) || parsedDepth < 1 || parsedDepth > 6;

  const handleSubmit = async () => {
    const trimmed = path.trim();
    if (!trimmed || invalidDepth) return;
    const ok = await onSubmit(trimmed, parsedDepth);
    if (ok) onOpenChange(false);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !pending) onOpenChange(false);
      }}
    >
      <DialogContent className="flex max-h-[85dvh] flex-col gap-4 overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>添加扫描根目录</DialogTitle>
          <DialogDescription>
            选择一个存放多个 Git 仓库的本地父目录，插件将按设定深度自动扫描并索引。
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="git-add-root-path" className="text-xs font-medium text-foreground">
              目录路径
            </label>
            <div className="flex items-center gap-2">
              <Input
                id="git-add-root-path"
                className="h-8 min-w-0 flex-1 font-mono text-xs"
                value={path}
                disabled={pending}
                placeholder="例如 D:\projects"
                onChange={(e) => setPath(e.target.value)}
                onKeyDown={(e) => {
                  if (
                    !e.nativeEvent.isComposing &&
                    e.key === "Enter" &&
                    path.trim() &&
                    !invalidDepth &&
                    !pending
                  ) {
                    e.preventDefault();
                    void handleSubmit();
                  }
                }}
              />
              <BrowseDirectoryButton value={path} disabled={pending} onSelect={setPath} />
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="git-add-root-depth" className="text-xs font-medium text-foreground">
              最大扫描深度
            </label>
            <div className="flex items-center gap-2">
              <Input
                id="git-add-root-depth"
                type="number"
                min={1}
                max={6}
                className="h-8 w-24 font-mono text-xs"
                value={depth}
                disabled={pending}
                aria-invalid={invalidDepth}
                onChange={(e) => setDepth(e.target.value)}
              />
              <span className="text-xs text-muted-foreground">层（1–6，默认 {defaultDepth}）</span>
            </div>
          </div>
        </div>

        <DialogError />
        <DialogFooter>
          <Button
            variant="outline"
            className="h-8 text-xs"
            disabled={pending}
            onClick={() => onOpenChange(false)}
          >
            取消
          </Button>
          <Button
            className="h-8 text-xs"
            disabled={pending || !path.trim() || invalidDepth}
            onClick={() => void handleSubmit()}
          >
            <FolderPlus data-icon="inline-start" />
            添加并扫描
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ProjectSelect({
  id,
  value,
  projects,
  projectsError,
  disabled,
  onChange,
}: {
  id: string;
  value: string;
  projects: ProjectSummary[];
  projectsError: string | null;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  if (projects.length === 0 && !value && !projectsError) return null;
  const known = projects.some((item) => item.id === value);
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-xs font-medium text-foreground">
        关联项目（可选）
      </label>
      <select
        id={id}
        value={value}
        disabled={disabled || !!projectsError}
        onChange={(e) => onChange(e.target.value)}
        className="h-8 w-full rounded-md border border-input bg-transparent px-2.5 text-xs text-foreground outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50"
      >
        <option value="">无显式关联（按目录匹配）</option>
        {value && !known && <option value={value}>待核对 · {value}</option>}
        {projects.map((ws) => (
          <option key={ws.id} value={ws.id}>
            {ws.name}
            {ws.path ? ` (${ws.path})` : ""}
          </option>
        ))}
      </select>
      {projectsError && <span className="text-xs text-destructive">项目列表暂不可用</span>}
    </div>
  );
}

export function AddRepoDialog({
  open,
  projects = [],
  projectsError,
  defaultProjectId = "",
  pending,
  onOpenChange,
  onSubmit,
}: {
  open: boolean;
  projects?: ProjectSummary[];
  projectsError: string | null;
  defaultProjectId?: string;
  pending: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (input: {
    path: string;
    tags: string[];
    note: string;
    projectId?: string;
  }) => Promise<boolean>;
}) {
  const [path, setPath] = useState("");
  const [tagsInput, setTagsInput] = useState("");
  const [note, setNote] = useState("");
  const [projectId, setProjectId] = useState(defaultProjectId);

  const handleSubmit = async () => {
    const trimmed = path.trim();
    if (!trimmed || tagError(parseTagInput(tagsInput))) return;
    const ok = await onSubmit({
      path: trimmed,
      tags: parseTagInput(tagsInput),
      note: note.trim(),
      ...(projectId ? { projectId } : {}),
    });
    if (ok) onOpenChange(false);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !pending) onOpenChange(false);
      }}
    >
      <DialogContent className="flex max-h-[85dvh] flex-col gap-4 overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>登记单个本地仓库</DialogTitle>
          <DialogDescription>
            将本机已有的单个 Git 仓库路径直接加入索引，无需添加父级扫描目录。
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="git-add-repo-path" className="text-xs font-medium text-foreground">
              仓库路径
            </label>
            <div className="flex items-center gap-2">
              <Input
                id="git-add-repo-path"
                className="h-8 min-w-0 flex-1 font-mono text-xs"
                value={path}
                disabled={pending}
                placeholder="包含 .git 的本机绝对路径"
                onChange={(e) => setPath(e.target.value)}
              />
              <BrowseDirectoryButton value={path} disabled={pending} onSelect={setPath} />
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="git-add-repo-tags" className="text-xs font-medium text-foreground">
              初始标签（可选）
            </label>
            <Input
              id="git-add-repo-tags"
              className="h-8 text-xs"
              value={tagsInput}
              disabled={pending}
              placeholder="多个标签用逗号分隔，例如 react, ui"
              onChange={(e) => setTagsInput(e.target.value)}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="git-add-repo-note" className="text-xs font-medium text-foreground">
              备注（可选）
            </label>
            <Input
              id="git-add-repo-note"
              className="h-8 text-xs"
              maxLength={500}
              value={note}
              disabled={pending}
              placeholder="说明仓库用途，方便 Agent 按场景检索"
              onChange={(e) => setNote(e.target.value)}
            />
          </div>

          <ProjectSelect
            id="git-add-repo-project"
            value={projectId}
            projects={projects}
            projectsError={projectsError}
            disabled={pending}
            onChange={setProjectId}
          />
        </div>
        <p role="status" className="text-xs text-destructive empty:hidden">
          {tagError(parseTagInput(tagsInput))}
        </p>
        <DialogError />
        <DialogFooter>
          <Button
            variant="outline"
            className="h-8 text-xs"
            disabled={pending}
            onClick={() => onOpenChange(false)}
          >
            取消
          </Button>
          <Button
            className="h-8 text-xs"
            disabled={pending || !path.trim() || !!tagError(parseTagInput(tagsInput))}
            onClick={() => void handleSubmit()}
          >
            <Plus data-icon="inline-start" />
            确认登记
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function CloneRepoDialog({
  open,
  roots,
  repos,
  projects = [],
  projectsError,
  defaultProjectId = "",
  ghAvailable,
  ghAuthenticated,
  ghVersion,
  pending,
  onOpenChange,
  onClone,
}: {
  open: boolean;
  roots: RootItem[];
  repos: RepoItem[];
  projects?: ProjectSummary[];
  projectsError: string | null;
  defaultProjectId?: string;
  ghAvailable: boolean;
  ghAuthenticated: boolean;
  ghVersion: string;
  pending: boolean;
  onOpenChange: (open: boolean) => void;
  onClone: (input: {
    repo: string;
    parentDir: string;
    folderName: string;
    tags: string[];
    note: string;
    projectId?: string;
  }) => Promise<boolean>;
}) {
  const [repo, setRepo] = useState("");
  const [directories] = useState(() => cloneDirectories(roots, repos));
  const [parentDir, setParentDir] = useState(
    roots[0]?.path ?? (directories.length === 1 ? directories[0] : ""),
  );
  const [folderName, setFolderName] = useState("");
  const [tagsInput, setTagsInput] = useState("");
  const [noteInput, setNoteInput] = useState("");
  const [projectId, setProjectId] = useState(defaultProjectId);

  const effectiveParent = parentDir;
  const derivedFolder = deriveFolderName(repo);
  const effectiveFolder = folderName.trim() || derivedFolder;
  const finalPath = previewTargetPath(effectiveParent, effectiveFolder);

  const normalizePath = (path: string) => {
    const value = path.replaceAll("\\", "/").replace(/\/+$/, "");
    return /^(?:[a-z]:\/|\/\/)/i.test(value) ? value.toLowerCase() : value;
  };
  const target = normalizePath(finalPath);
  const registered =
    !!target && repos.some((item) => item.available && normalizePath(item.path) === target);
  const cliLabel =
    ghAvailable && ghAuthenticated
      ? `${ghVersion} · 已登录`
      : ghAvailable
        ? "gh 未登录（使用本机 Git 认证）"
        : "未检测到 gh（使用本机 Git）";

  const handleSubmit = async () => {
    if (registered || tagError(parseTagInput(tagsInput)) || !repo.trim() || !effectiveParent.trim())
      return;
    const ok = await onClone({
      repo: repo.trim(),
      parentDir: effectiveParent.trim(),
      folderName: folderName.trim(),
      tags: parseTagInput(tagsInput),
      note: noteInput.trim(),
      ...(projectId ? { projectId } : {}),
    });
    if (ok) onOpenChange(false);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !pending) onOpenChange(false);
      }}
    >
      <DialogContent className="flex max-h-[85dvh] flex-col gap-4 overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>克隆 Git 仓库</DialogTitle>
          <DialogDescription>
            支持 GitHub 简写以及各 Git 服务的 HTTP、HTTPS 和 SSH 地址，克隆后自动登记。
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="git-clone-repo" className="text-xs font-medium text-foreground">
              仓库地址
            </label>
            <Input
              id="git-clone-repo"
              className="h-8 font-mono text-xs"
              value={repo}
              disabled={pending}
              placeholder="owner/repo 或 HTTP / HTTPS / SSH 地址"
              onChange={(e) => setRepo(e.target.value)}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="git-clone-parent" className="text-xs font-medium text-foreground">
              存放父目录
            </label>
            <div className="flex items-center gap-2">
              <Input
                id="git-clone-parent"
                className="h-8 min-w-0 flex-1 font-mono text-xs"
                value={effectiveParent}
                disabled={pending}
                placeholder="存放到的本地父目录路径"
                onChange={(e) => setParentDir(e.target.value)}
              />
              <BrowseDirectoryButton value={parentDir} disabled={pending} onSelect={setParentDir} />
            </div>
            {directories.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                {directories.map((dir) => {
                  const selected = effectiveParent.trim().toLowerCase() === dir.toLowerCase();
                  return (
                    <Button
                      key={dir}
                      disabled={pending}
                      title={dir}
                      type="button"
                      size="xs"
                      variant={selected ? "default" : "secondary"}
                      aria-pressed={selected}
                      className="max-w-full rounded-full font-mono text-[11px] font-normal"
                      onClick={() => setParentDir(dir)}
                    >
                      <span className="truncate">{dir}</span>
                    </Button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="git-clone-folder" className="text-xs font-medium text-foreground">
                目录名（可选）
              </label>
              <Input
                id="git-clone-folder"
                className="h-8 font-mono text-xs"
                value={folderName}
                disabled={pending}
                placeholder={derivedFolder ? `默认 ${derivedFolder}` : "留空使用仓库名"}
                onChange={(e) => setFolderName(e.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="git-clone-tags" className="text-xs font-medium text-foreground">
                初始标签（可选）
              </label>
              <Input
                id="git-clone-tags"
                className="h-8 text-xs"
                value={tagsInput}
                disabled={pending}
                placeholder="逗号分隔"
                onChange={(e) => setTagsInput(e.target.value)}
              />
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="git-clone-note" className="text-xs font-medium text-foreground">
              备注（可选）
            </label>
            <Input
              id="git-clone-note"
              className="h-8 text-xs"
              maxLength={500}
              value={noteInput}
              disabled={pending}
              placeholder="说明仓库用途"
              onChange={(e) => setNoteInput(e.target.value)}
            />
          </div>

          <ProjectSelect
            id="git-clone-project"
            value={projectId}
            projects={projects}
            projectsError={projectsError}
            disabled={pending}
            onChange={setProjectId}
          />

          {finalPath && (
            <div className="flex flex-wrap items-center gap-1.5 rounded-lg border bg-muted/40 px-3 py-2 text-xs">
              <span className="shrink-0 text-muted-foreground">落盘路径</span>
              <span className="min-w-0 font-mono break-all text-foreground">{finalPath}</span>
            </div>
          )}

          {registered && (
            <p role="status" className="text-xs text-muted-foreground">
              目标路径已登记。如需另一份副本，请更换目录名或存放位置。
            </p>
          )}
          <p className="font-mono text-[11px] text-muted-foreground">{cliLabel}</p>
        </div>
        <p role="status" className="text-xs text-destructive empty:hidden">
          {tagError(parseTagInput(tagsInput))}
        </p>
        <DialogError />
        <DialogFooter>
          <Button
            variant="outline"
            className="h-8 text-xs"
            disabled={pending}
            onClick={() => onOpenChange(false)}
          >
            取消
          </Button>
          <Button
            className="h-8 text-xs"
            disabled={
              pending ||
              !!tagError(parseTagInput(tagsInput)) ||
              !repo.trim() ||
              registered ||
              !effectiveParent.trim()
            }
            onClick={() => void handleSubmit()}
          >
            <Download data-icon="inline-start" />
            开始克隆
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function EditRepoDialog({
  repo,
  latest,
  allTags,
  projects = [],
  projectsError,
  pending,
  onClose,
  onSave,
}: {
  repo: RepoItem | null;
  latest?: RepoItem;
  allTags: TagSummary[];
  projects?: ProjectSummary[];
  projectsError: string | null;
  pending: boolean;
  onClose: () => void;
  onSave: (
    repo: RepoItem,
    patch: { tags: string[]; note: string; projectId: string },
  ) => Promise<boolean>;
}) {
  const [base, setBase] = useState(repo);
  const conflict = base && latest && base.updatedAt !== latest.updatedAt;
  const [tags, setTags] = useState<string[]>(repo?.tags ?? []);
  const [tagDraft, setTagDraft] = useState("");
  const [note, setNote] = useState(repo?.note ?? "");
  const [projectId, setProjectId] = useState(repo?.projectId ?? "");

  const addDraftTags = () => {
    const incoming = parseTagInput(tagDraft);
    if (incoming.length === 0) return;
    setTags((prev) => mergeUniqueTags(prev, incoming));
    setTagDraft("");
  };

  const removeTag = (target: string) => {
    const lower = target.toLowerCase();
    setTags((prev) => prev.filter((item) => item.toLowerCase() !== lower));
  };

  const suggestedTags = suggestedRepoTags(allTags, tags);

  const handleSave = async () => {
    if (!base || !latest || conflict) return;
    const finalTags = tagDraft.trim() ? mergeUniqueTags(tags, parseTagInput(tagDraft)) : tags;
    const ok = await onSave(base, { tags: finalTags, note: note.trim(), projectId });
    if (ok) onClose();
  };

  return (
    <Dialog
      open={Boolean(repo)}
      onOpenChange={(next) => {
        if (!next && !pending) onClose();
      }}
    >
      <DialogContent className="flex max-h-[85dvh] flex-col gap-4 overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>编辑仓库信息</DialogTitle>
          <DialogDescription className="font-mono text-xs break-all">
            {repo ? `${repo.name} · ${repo.path}` : ""}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-2">
            <label htmlFor="git-edit-tag-input" className="text-xs font-medium text-foreground">
              标签
            </label>
            <div className="flex items-center gap-2">
              <Input
                id="git-edit-tag-input"
                className="h-8 min-w-0 flex-1 text-xs"
                value={tagDraft}
                disabled={pending}
                placeholder="输入新标签后按回车（支持逗号分隔）"
                onChange={(e) => setTagDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (!e.nativeEvent.isComposing && e.key === "Enter") {
                    e.preventDefault();
                    addDraftTags();
                  }
                }}
              />
              <Button
                type="button"
                variant="outline"
                className="h-8 shrink-0 text-xs"
                disabled={pending || !tagDraft.trim()}
                onClick={addDraftTags}
              >
                添加
              </Button>
            </div>

            {tags.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {tags.map((tag) => (
                  <Badge key={tag} variant="secondary" className="gap-1 pr-1 font-normal">
                    <span>{tag}</span>
                    <button
                      type="button"
                      disabled={pending}
                      aria-label={`移除标签 ${tag}`}
                      className="rounded-sm p-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                      onClick={() => removeTag(tag)}
                    >
                      <X className="size-3" />
                    </button>
                  </Badge>
                ))}
              </div>
            )}

            {suggestedTags.length > 0 && (
              <div className="flex flex-col gap-1.5 pt-1">
                <span className="text-[11px] text-muted-foreground">快速选用已有标签</span>
                <div className="flex flex-wrap gap-1.5">
                  {suggestedTags.slice(0, 12).map((item) => (
                    <Button
                      key={item.tag}
                      type="button"
                      size="xs"
                      variant="outline"
                      className="rounded-full font-normal text-muted-foreground hover:text-foreground"
                      onClick={() => setTags((prev) => mergeUniqueTags(prev, [item.tag]))}
                    >
                      + {item.tag}
                    </Button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="git-edit-note-input" className="text-xs font-medium text-foreground">
              备注说明
            </label>
            <Input
              id="git-edit-note-input"
              className="h-8 text-xs"
              maxLength={500}
              value={note}
              disabled={pending}
              placeholder="简述仓库技术栈或参考价值，方便 Agent 匹配"
              onChange={(e) => setNote(e.target.value)}
              onKeyDown={(e) => {
                if (!e.nativeEvent.isComposing && e.key === "Enter" && !pending) {
                  e.preventDefault();
                  void handleSave();
                }
              }}
            />
          </div>

          <ProjectSelect
            id="git-edit-project-select"
            value={projectId}
            projects={projects}
            projectsError={projectsError}
            disabled={pending}
            onChange={setProjectId}
          />
        </div>

        <div className="text-xs break-all" role="status">
          {note.length > 500 && "合并后备注超过 500 个字符，请缩短后保存。"}
          {tagError(mergeUniqueTags(tags, parseTagInput(tagDraft)))}
          {!latest && "仓库已移出索引，草稿仍可复制。"}
          {conflict && latest && (
            <div className="grid gap-2">
              仓库信息已更新。最新显式关联为{" "}
              {projects.find((p) => p.id === latest.projectId)?.name || latest.projectId || "无"}。
              当前标签为 {latest.tags.join("、") || "无"}，备注为{" "}
              {latest.note || "空"}。
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  onClick={() => {
                    setTags(latest.tags);
                    setTagDraft("");
                    setNote(latest.note);
                    setProjectId(latest.projectId ?? "");
                    setBase(latest);
                  }}
                >
                  载入最新内容
                </Button>
                <Button
                  variant="outline"
                  onClick={() => {
                    if (projectId === (base?.projectId ?? "")) setProjectId(latest.projectId ?? "");
                    setTags(mergeUniqueTags(latest.tags, tags));
                    if (base?.note === note) setNote(latest.note);
                    else if (latest.note && latest.note !== base?.note && latest.note !== note)
                      setNote(latest.note + "\n" + note);
                    setBase(latest);
                  }}
                >
                  合并后编辑
                </Button>
                <Button variant="outline" onClick={() => setBase(latest)}>
                  使用草稿覆盖，待保存
                </Button>
              </div>
            </div>
          )}
        </div>
        <DialogError />
        <DialogFooter>
          <Button variant="outline" className="h-8 text-xs" disabled={pending} onClick={onClose}>
            取消
          </Button>
          <Button
            className="h-8 text-xs"
            disabled={
              pending ||
              Boolean(conflict) ||
              note.length > 500 ||
              !latest ||
              !!tagError(mergeUniqueTags(tags, parseTagInput(tagDraft)))
            }
            onClick={() => void handleSave()}
          >
            保存
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function suggestedRepoTags(allTags: TagSummary[], currentTags: string[]): TagSummary[] {
  const existing = new Set(currentTags.map((t) => t.toLowerCase()));
  return allTags.filter((item) => !existing.has(item.tag.toLowerCase()));
}

export function ConfirmRemoveRepoDialog({
  repo,
  pending,
  onClose,
  onConfirm,
}: {
  repo: RepoItem | null;
  pending: boolean;
  onClose: () => void;
  onConfirm: (repo: RepoItem) => void;
}) {
  return (
    <AlertDialog
      open={Boolean(repo)}
      onOpenChange={(next) => {
        if (!next && !pending) onClose();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>移出仓库索引？</AlertDialogTitle>
          <AlertDialogDescription>
            将「{repo?.name}」从本地 Git
            仓库索引中移除。磁盘上的仓库文件不会被删除。若仍在扫描范围内，下次扫描会重新发现该仓库，原标签和备注会丢失。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <DialogError />
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending} onClick={onClose}>
            取消
          </AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={pending}
            onClick={(event) => {
              event.preventDefault();
              if (repo) onConfirm(repo);
            }}
          >
            移出索引
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function ConfirmRemoveRootDialog({
  root,
  pending,
  onClose,
  onConfirm,
}: {
  root: RootItem | null;
  pending: boolean;
  onClose: () => void;
  onConfirm: (root: RootItem, removeRepos: boolean) => void;
}) {
  const [removeRepos, setRemoveRepos] = useState(false);

  return (
    <AlertDialog
      open={Boolean(root)}
      onOpenChange={(next) => {
        if (!next && !pending) onClose();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>移除扫描根目录？</AlertDialogTitle>
          <AlertDialogDescription className="font-mono text-xs break-all">
            {root?.path}{" "}
            {root &&
              " · 共 " +
                root.total +
                " 个，可用 " +
                root.repoCount +
                " 个，失效 " +
                (root.total - root.repoCount) +
                " 个"}
          </AlertDialogDescription>
        </AlertDialogHeader>

        {root && (
          <p className="text-sm text-muted-foreground" aria-live="polite">
            {removeRepos
              ? "手动登记或关联其他目录的 " + (root.total - root.removable) + " 条索引将保留。"
              : "保留全部仓库索引、标签和备注。" +
                (root.removable ? "仅由此目录扫描到的仓库将转为手动登记。" : "")}
            磁盘文件不受影响。
          </p>
        )}
        {root && root.removable > 0 && (
          <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground select-none">
            <Checkbox
              checked={removeRepos}
              disabled={pending}
              onCheckedChange={(checked) => setRemoveRepos(checked === true)}
            />
            <span>同时移除仅由此目录扫描到的 {root.removable} 条索引（包括标签和备注）</span>
          </label>
        )}

        <DialogError />
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending} onClick={onClose}>
            取消
          </AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={pending}
            onClick={(event) => {
              event.preventDefault();
              if (root) onConfirm(root, removeRepos);
            }}
          >
            确认移除
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
