import { forwardRef, useImperativeHandle, useState } from "react";
import { ArrowDown, ArrowUp, ExternalLink } from "lucide-react";
import { Alert, AlertDescription } from "./sdk-bridge";
import { Button } from "./sdk-bridge";
import { Checkbox } from "./sdk-bridge";
import { DialogFooter } from "./sdk-bridge";
import { Field, FieldGroup, FieldLabel } from "./sdk-bridge";
import { MarkdownEditor } from "./sdk-bridge";
import { Choice, ProjectDialog } from "./panel-controls";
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
    openPlugin?: (pluginId: string) => void;
  }
>(function AgentsComposeDialog(
  { projectId, pending, error, run, buildPreview, original, openPlugin },
  ref,
) {
  const [library, setLibrary] = useState<Snippet[]>();
  const [templates, setTemplates] = useState<Template[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState("");
  const [merge, setMerge] = useState<string>();
  const [chosen, setChosen] = useState<string[]>([]);

  function openDialog(options?: { startWithMerge?: boolean }) {
    void run(async () => {
      const data = await invoke<{
        snippets: Snippet[];
        templates: Template[];
        binding: AgentsBinding;
      }>("listLibrary", { projectId });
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
      setLibrary(undefined);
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

  return (
    <ProjectDialog
      open={Boolean(library)}
      onOpenChange={(v) => {
        if (!v && !pending) setLibrary(undefined);
      }}
      title={merge !== undefined ? "手工合并 AGENTS.md" : "选用 AGENTS.md 模板或片段"}
    >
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
                {openPlugin && (
                  <Button
                    variant="outline"
                    className="h-8 text-xs"
                    onClick={() => {
                      setLibrary(undefined);
                      openPlugin("agents-md");
                    }}
                  >
                    <ExternalLink data-icon="inline-start" />
                    管理模板库
                  </Button>
                )}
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

      {error && (
        <Alert className="border-destructive/50 text-destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {error && merge === undefined && (
        <div>
          <Button variant="outline" className="h-8 text-xs" onClick={() => setMerge(original)}>
            手工合并原文
          </Button>
        </div>
      )}
      {merge !== undefined && (
        <MarkdownEditor value={merge} onChange={setMerge} ariaLabel="手工合并全文" />
      )}

      <DialogFooter className="flex flex-wrap items-center justify-between gap-2 sm:justify-between">
        <div>
          {openPlugin && (
            <Button
              variant="outline"
              className="h-8 text-xs"
              disabled={pending}
              onClick={() => {
                setLibrary(undefined);
                openPlugin("agents-md");
              }}
            >
              <ExternalLink data-icon="inline-start" />
              管理模板库
            </Button>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            className="h-8 text-xs"
            disabled={pending}
            onClick={() => setLibrary(undefined)}
          >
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
                ...(merge !== undefined ? { resolution: merge } : {}),
              })
            }
          >
            {merge !== undefined ? "预览合并" : "预览组合"}
          </Button>
        </div>
      </DialogFooter>
    </ProjectDialog>
  );
});
