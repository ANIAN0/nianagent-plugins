import { useEffect, useState } from "react";
import { Download, FolderOpen, FolderPlus, Plus, X } from "lucide-react";
import type { PluginWebSDK } from "@moon/plugin-sdk";
import {
  deriveFolderName,
  mergeUniqueTags,
  parseTagInput,
  previewTargetPath,
  type RepoItem,
  type RootItem,
  type TagSummary,
} from "./types";

export function createDialogs(ui: PluginWebSDK["ui"]) {
  const {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
    Badge,
    Button,
    Checkbox,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Input,
  } = ui;
  function AddRootDialog({
    open,
    defaultDepth,
    pending,
    onOpenChange,
    onPickDir,
    onSubmit,
  }: {
    open: boolean;
    defaultDepth: number;
    pending: boolean;
    onOpenChange: (open: boolean) => void;
    onPickDir: (setter: (value: string) => void) => void;
    onSubmit: (path: string, maxDepth: number) => Promise<boolean>;
  }) {
    const [path, setPath] = useState("");
    const [depth, setDepth] = useState(String(defaultDepth));

    useEffect(() => {
      if (open) {
        setPath("");
        setDepth(String(defaultDepth));
      }
    }, [open, defaultDepth]);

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
                    if (e.key === "Enter" && path.trim() && !invalidDepth && !pending) {
                      e.preventDefault();
                      void handleSubmit();
                    }
                  }}
                />
                <Button
                  type="button"
                  variant="outline"
                  className="h-8 shrink-0 text-xs"
                  disabled={pending}
                  onClick={() => onPickDir(setPath)}
                >
                  <FolderOpen data-icon="inline-start" />
                  浏览
                </Button>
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

  function AddRepoDialog({
    open,
    pending,
    onOpenChange,
    onPickDir,
    onSubmit,
  }: {
    open: boolean;
    pending: boolean;
    onOpenChange: (open: boolean) => void;
    onPickDir: (setter: (value: string) => void) => void;
    onSubmit: (input: { path: string; tags: string[]; note: string }) => Promise<boolean>;
  }) {
    const [path, setPath] = useState("");
    const [tagsInput, setTagsInput] = useState("");
    const [note, setNote] = useState("");

    useEffect(() => {
      if (open) {
        setPath("");
        setTagsInput("");
        setNote("");
      }
    }, [open]);

    const handleSubmit = async () => {
      const trimmed = path.trim();
      if (!trimmed) return;
      const ok = await onSubmit({
        path: trimmed,
        tags: parseTagInput(tagsInput),
        note: note.trim(),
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
                <Button
                  type="button"
                  variant="outline"
                  className="h-8 shrink-0 text-xs"
                  disabled={pending}
                  onClick={() => onPickDir(setPath)}
                >
                  <FolderOpen data-icon="inline-start" />
                  浏览
                </Button>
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
          </div>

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
              disabled={pending || !path.trim()}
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

  function CloneRepoDialog({
    open,
    roots,
    ghAvailable,
    ghAuthenticated,
    ghVersion,
    pending,
    onOpenChange,
    onPickDir,
    onClone,
  }: {
    open: boolean;
    roots: RootItem[];
    ghAvailable: boolean;
    ghAuthenticated: boolean;
    ghVersion: string;
    pending: boolean;
    onOpenChange: (open: boolean) => void;
    onPickDir: (setter: (value: string) => void) => void;
    onClone: (input: {
      repo: string;
      parentDir: string;
      folderName: string;
      tags: string[];
      note: string;
    }) => Promise<boolean>;
  }) {
    const [repo, setRepo] = useState("");
    const [parentDir, setParentDir] = useState(roots[0]?.path || "");
    const [folderName, setFolderName] = useState("");
    const [tagsInput, setTagsInput] = useState("");
    const [noteInput, setNoteInput] = useState("");

    useEffect(() => {
      if (open) {
        setRepo("");
        setParentDir(roots[0]?.path || "");
        setFolderName("");
        setTagsInput("");
        setNoteInput("");
      }
    }, [open, roots]);

    const effectiveParent = parentDir || roots[0]?.path || "";
    const derivedFolder = deriveFolderName(repo);
    const effectiveFolder = folderName.trim() || derivedFolder;
    const finalPath = previewTargetPath(effectiveParent, effectiveFolder);

    const cliLabel =
      ghAvailable && ghAuthenticated
        ? `${ghVersion} · 已登录`
        : ghAvailable
          ? "gh 未登录（公开仓库自动使用 git；私有仓库请先 gh auth login）"
          : "未检测到 gh（公开仓库使用 git clone）";

    const handleSubmit = async () => {
      if (!repo.trim() || !effectiveParent.trim()) return;
      const ok = await onClone({
        repo: repo.trim(),
        parentDir: effectiveParent.trim(),
        folderName: folderName.trim(),
        tags: parseTagInput(tagsInput),
        note: noteInput.trim(),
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
            <DialogTitle>克隆 GitHub 仓库</DialogTitle>
            <DialogDescription>
              从 GitHub 拉取仓库到本地目录，并在完成后自动登记到索引。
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
                placeholder="owner/repo 或 HTTPS / SSH 地址"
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
                <Button
                  type="button"
                  variant="outline"
                  className="h-8 shrink-0 text-xs"
                  disabled={pending}
                  onClick={() => onPickDir(setParentDir)}
                >
                  <FolderOpen data-icon="inline-start" />
                  浏览
                </Button>
              </div>
              {roots.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                  {roots.map((root) => {
                    const selected = effectiveParent.trim().toLowerCase() === root.path.toLowerCase();
                    return (
                      <Button
                        key={root.id}
                        type="button"
                        size="xs"
                        variant={selected ? "default" : "secondary"}
                        aria-pressed={selected}
                        className="max-w-full rounded-full font-mono text-[11px] font-normal"
                        onClick={() => setParentDir(root.path)}
                      >
                        <span className="truncate">{root.path}</span>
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

            {finalPath && (
              <div className="flex flex-wrap items-center gap-1.5 rounded-lg border bg-muted/40 px-3 py-2 text-xs">
                <span className="shrink-0 text-muted-foreground">落盘路径</span>
                <span className="min-w-0 font-mono break-all text-foreground">{finalPath}</span>
              </div>
            )}

            <p className="font-mono text-[11px] text-muted-foreground">{cliLabel}</p>
          </div>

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
              disabled={pending || !repo.trim() || !effectiveParent.trim()}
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

  function EditRepoDialog({
    repo,
    allTags,
    pending,
    onClose,
    onSave,
  }: {
    repo: RepoItem | null;
    allTags: TagSummary[];
    pending: boolean;
    onClose: () => void;
    onSave: (repo: RepoItem, patch: { tags: string[]; note: string }) => Promise<boolean>;
  }) {
    const [tags, setTags] = useState<string[]>([]);
    const [tagDraft, setTagDraft] = useState("");
    const [note, setNote] = useState("");

    useEffect(() => {
      if (repo) {
        setTags(repo.tags);
        setTagDraft("");
        setNote(repo.note);
      }
    }, [repo]);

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

    const suggestedTags = useMemoSuggestedTags(allTags, tags);

    const handleSave = async () => {
      if (!repo) return;
      const finalTags = tagDraft.trim() ? mergeUniqueTags(tags, parseTagInput(tagDraft)) : tags;
      const ok = await onSave(repo, { tags: finalTags, note: note.trim() });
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
            <DialogTitle>编辑标签与备注</DialogTitle>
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
                    if (e.key === "Enter") {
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
                  if (e.key === "Enter" && !pending) {
                    e.preventDefault();
                    void handleSave();
                  }
                }}
              />
            </div>
          </div>

          <DialogFooter>
            <Button
              variant="outline"
              className="h-8 text-xs"
              disabled={pending}
              onClick={onClose}
            >
              取消
            </Button>
            <Button className="h-8 text-xs" disabled={pending} onClick={() => void handleSave()}>
              保存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  function useMemoSuggestedTags(allTags: TagSummary[], currentTags: string[]): TagSummary[] {
    const existing = new Set(currentTags.map((t) => t.toLowerCase()));
    return allTags.filter((item) => !existing.has(item.tag.toLowerCase()));
  }

  function ConfirmRemoveRepoDialog({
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
              将「{repo?.name}」从本地 Git 仓库索引中移除。磁盘上的仓库文件不会被删除。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending} onClick={onClose}>
              取消
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={pending}
              onClick={() => {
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

  function ConfirmRemoveRootDialog({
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

    useEffect(() => {
      if (root) setRemoveRepos(false);
    }, [root]);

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
              {root?.path}
            </AlertDialogDescription>
          </AlertDialogHeader>

          {root && root.repoCount > 0 && (
            <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground select-none">
              <Checkbox
                checked={removeRepos}
                disabled={pending}
                onCheckedChange={(checked) => setRemoveRepos(checked === true)}
              />
              <span>同时将该目录下扫描到的 {root.repoCount} 个仓库移出索引（不删除磁盘文件）</span>
            </label>
          )}

          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending} onClick={onClose}>
              取消
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={pending}
              onClick={() => {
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
  return { AddRootDialog, AddRepoDialog, CloneRepoDialog, EditRepoDialog, ConfirmRemoveRepoDialog, ConfirmRemoveRootDialog };
}
