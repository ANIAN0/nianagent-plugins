import { forwardRef, useImperativeHandle, useState } from "react";
import { ArrowDown, ArrowLeft, ArrowUp, Layers, Plus } from "lucide-react";
import { Button } from "@/ui/button";
import { Checkbox } from "@/ui/checkbox";
import { DialogFooter } from "@/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/ui/field";
import { MarkdownEditor } from "@/workbench/plugin-markdown";
import { Choice, ProjectDialog, useDraftProtection } from "./panel-controls";
import {
  invoke,
  type AgentsBinding,
  type ResourceDialogProps,
  type Snippet,
  type Template,
} from "./service";

export type AgentsComposeHandle = {
  open: (options?: { startWithMerge?: boolean }) => void;
};

export const AgentsComposeDialog = forwardRef<
  AgentsComposeHandle,
  ResourceDialogProps & {
    original: string;
    previewing: boolean;
    onOpenLibrary: () => void;
  }
>(function AgentsComposeDialog(
  { projectId, pending, run, buildPreview, original, onOpenLibrary, previewing },
  ref,
) {
  const [library, setLibrary] = useState<Snippet[]>();
  const [templates, setTemplates] = useState<Template[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState("");
  const [merge, setMerge] = useState<string>();
  const [chosen, setChosen] = useState<string[]>([]);

  const [baseline, setBaseline] = useState("");
  const dirty =
    !!library &&
    ((merge !== undefined && merge !== original) ||
      baseline !== JSON.stringify([selectedTemplateId, chosen]));
  useDraftProtection(dirty);
  function close() {
    if (pending || previewing || (dirty && !window.confirm("放弃尚未应用的合并和片段选择？")))
      return;
    setLibrary(undefined);
    setMerge(undefined);
  }

  function openDialog(options?: { startWithMerge?: boolean }) {
    void run(async () => {
      const data = await invoke<{
        snippets: Snippet[];
        templates: Template[];
        binding: AgentsBinding;
      }>("listLibrary", { projectId });
      setBaseline(JSON.stringify([data.binding.templateId, data.binding.snippetIds]));
      setLibrary(data.snippets);
      setTemplates(data.templates);
      setChosen(data.binding.snippetIds);
      setSelectedTemplateId(data.binding.templateId);
      setMerge(options?.startWithMerge ? original : undefined);
    });
  }

  useImperativeHandle(ref, () => ({
    open: openDialog,
  }));

  async function prepare(change: object) {
    await run(async () => {
      await buildPreview(change);
    });
  }

  function applyTemplate(id: string) {
    const tpl = templates.find((t) => t.id === id);
    if (!tpl) return;
    setSelectedTemplateId(tpl.id);
    setChosen(tpl.snippetIds);
  }

  function updateChosen(next: string[]) {
    setChosen(next);
    const matched = templates.find((t) => JSON.stringify(t.snippetIds) === JSON.stringify(next));
    setSelectedTemplateId(matched?.id ?? "");
  }

  function appendSnippetToMerge(snippet: Snippet) {
    const text = snippet.content.trim();
    if (!text) return;
    setMerge((prev) => {
      const base = prev ?? original;
      if (!base.trim()) return text;
      const eol = base.includes("\r\n") ? "\r\n" : "\n";
      const sep = base.endsWith(eol + eol) ? "" : base.endsWith(eol) ? eol : eol + eol;
      return base + sep + text.replace(/\r?\n/g, eol);
    });
  }

  const chosenSnippets = chosen
    .map((id) => library?.find((s) => s.id === id))
    .filter((s): s is Snippet => Boolean(s));
  const isMergeMode = merge !== undefined;

  return (
    <ProjectDialog
      open={Boolean(library) && !previewing}
      onOpenChange={(v) => {
        if (!v && !pending) close();
      }}
      title={isMergeMode ? "手工合并 AGENTS.md" : "选用 AGENTS.md 模板或片段"}
      contentClassName={isMergeMode ? "sm:max-w-3xl" : "sm:max-w-lg"}
    >
      {isMergeMode ? (
        <div className="flex flex-col gap-3">
          {chosenSnippets.length > 0 && (
            <div className="flex flex-col gap-1.5 rounded-lg border bg-muted/30 p-2.5">
              <span className="text-xs font-medium text-muted-foreground">
                已选片段（点击追加到文末）
              </span>
              <div className="flex flex-wrap gap-1.5">
                {chosenSnippets.map((snippet) => (
                  <Button
                    key={snippet.id}
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={pending}
                    onClick={() => appendSnippetToMerge(snippet)}
                  >
                    <Plus data-icon="inline-start" />
                    {snippet.name}
                  </Button>
                ))}
              </div>
            </div>
          )}
          <MarkdownEditor
            disabled={pending}
            value={merge}
            onChange={setMerge}
            ariaLabel="手工合并全文"
          />
        </div>
      ) : (
        <FieldGroup>
          {templates.length > 0 && (
            <Field>
              <FieldLabel>模板</FieldLabel>
              <Choice
                label="选用模板"
                value={selectedTemplateId || undefined}
                placeholder="选择模板"
                options={templates.map((t) => ({ value: t.id, label: t.name }))}
                onChange={applyTemplate}
              />
            </Field>
          )}

          <Field>
            <FieldLabel>可选片段</FieldLabel>
            <div className="flex max-h-[36vh] flex-col gap-0.5 overflow-auto rounded-lg border p-2">
              {library?.length === 0 ? (
                <div className="flex flex-col items-center gap-2 py-4 text-xs text-muted-foreground">
                  <span>片段库为空</span>
                  <Button
                    variant="outline"
                    className="h-8 text-xs"
                    onClick={() => {
                      setLibrary(undefined);
                      setMerge(undefined);
                      onOpenLibrary();
                    }}
                  >
                    <Layers data-icon="inline-start" />
                    管理模板库
                  </Button>
                </div>
              ) : (
                library?.map((s) => (
                  <label
                    key={s.id}
                    className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs hover:bg-muted/50"
                  >
                    <Checkbox
                      checked={chosen.includes(s.id)}
                      onCheckedChange={(v) =>
                        updateChosen(
                          v === true ? [...chosen, s.id] : chosen.filter((id) => id !== s.id),
                        )
                      }
                    />
                    <span className="truncate">{s.name}</span>
                  </label>
                ))
              )}
            </div>
          </Field>

          {chosen.length > 0 && (
            <Field>
              <FieldLabel>已选顺序</FieldLabel>
              <ol className="max-h-36 divide-y overflow-y-auto rounded-lg border">
                {chosen.map((id, i) => (
                  <li
                    key={id}
                    className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs"
                  >
                    <span className="min-w-0 flex-1 truncate tabular-nums">
                      {i + 1}. {library?.find((s) => s.id === id)?.name ?? "已删除的片段"}
                    </span>
                    <div className="flex shrink-0 items-center gap-1">
                      <Button
                        size="icon-xs"
                        variant="outline"
                        aria-label="上移"
                        disabled={i === 0}
                        onClick={() => {
                          const next = [...chosen];
                          [next[i - 1], next[i]] = [next[i], next[i - 1]];
                          updateChosen(next);
                        }}
                      >
                        <ArrowUp />
                      </Button>
                      <Button
                        size="icon-xs"
                        variant="outline"
                        aria-label="下移"
                        disabled={i === chosen.length - 1}
                        onClick={() => {
                          const next = [...chosen];
                          [next[i], next[i + 1]] = [next[i + 1], next[i]];
                          updateChosen(next);
                        }}
                      >
                        <ArrowDown />
                      </Button>
                    </div>
                  </li>
                ))}
              </ol>
            </Field>
          )}
        </FieldGroup>
      )}

      <DialogFooter className="flex flex-wrap items-center justify-between gap-2 sm:justify-between">
        <div>
          {isMergeMode ? (
            <Button
              variant="ghost"
              className="h-8 text-xs"
              disabled={pending}
              onClick={() => {
                if (merge === original || window.confirm("放弃手工修改并返回片段选择？"))
                  setMerge(undefined);
              }}
            >
              <ArrowLeft data-icon="inline-start" />
              返回重选
            </Button>
          ) : (
            <Button
              variant="outline"
              className="h-8 text-xs"
              disabled={pending}
              onClick={() => {
                if (dirty && !window.confirm("放弃尚未应用的片段选择？")) return;
                setLibrary(undefined);
                setMerge(undefined);
                onOpenLibrary();
              }}
            >
              <Layers data-icon="inline-start" />
              管理模板库
            </Button>
          )}
        </div>
        <div className="flex items-center gap-2">
          {!isMergeMode && (original.trim().length > 0 || chosen.length > 0) && (
            <Button
              variant="outline"
              className="h-8 text-xs"
              disabled={pending}
              onClick={() => setMerge(original)}
            >
              手工合并
            </Button>
          )}
          <Button variant="outline" className="h-8 text-xs" disabled={pending} onClick={close}>
            取消
          </Button>
          <Button
            className="h-8 text-xs"
            disabled={pending}
            onClick={() =>
              void prepare({
                kind: "agents.compose",
                ...(selectedTemplateId ? { templateId: selectedTemplateId } : {}),
                snippetIds: chosen,
                ...(isMergeMode ? { resolution: merge } : {}),
              })
            }
          >
            {isMergeMode ? "预览合并" : "预览组合"}
          </Button>
        </div>
      </DialogFooter>
    </ProjectDialog>
  );
});
