import { forwardRef, useImperativeHandle, useState } from "react";
import { Alert, AlertDescription } from "@/ui/alert";
import { Button } from "@/ui/button";
import { Plus } from "lucide-react";
import { invoke } from "./service";
import { Choice, ProjectDialog, useDraftProtection } from "./panel-controls";
import { Checkbox } from "@/ui/checkbox";
import { DialogFooter } from "@/ui/dialog";
import { Field, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/ui/field";
import { Input } from "@/ui/input";
import { DefinitionForm, type Definition } from "./definition-form";
type MoonMcpItem = {
  source: "moon" | "definition";
  name: string;
  transport: "stdio" | "http";
  command: string;
  url: string;
  description: string;
  enabled: boolean;
};

export type McpEditorHandle = {
  add: () => void;
  update: (name: string, client: string) => void;
};

export const McpEditor = forwardRef<
  McpEditorHandle,
  {
    disabled: boolean;
    busy: boolean;
    statusError: string;
    previewing: boolean;
    clients: string[];
    run: (action: () => Promise<void>) => Promise<void>;
    prepare: (change: object) => Promise<void>;
  }
>(function McpEditor({ disabled, busy, run, statusError, previewing, prepare, clients }, ref) {
  const [open, setOpen] = useState(false);
  const [moonMcps, setMoonMcps] = useState<MoonMcpItem[]>([]);
  const [definition, setDefinition] = useState("");
  const [name, setName] = useState("");
  const [updating, setUpdating] = useState(false);
  const [initial, setInitial] = useState<Definition>();
  const [creating, setCreating] = useState(false);
  const [targets, setTargets] = useState<string[]>(["Moon / Pi"]);
  const [dirty, setDirty] = useState(false);
  useDraftProtection(open && (dirty || creating));
  function closeDialog() {
    if (busy || disabled || previewing) return;
    if ((dirty || creating) && !window.confirm("放弃尚未保存的 MCP 配置？")) return;
    setCreating(false);
    setDirty(false);
    setOpen(false);
  }
  async function loadOptions(): Promise<MoonMcpItem[]> {
    const [global, local] = await Promise.all([
      invoke<MoonMcpItem[]>("listMoonMcps"),
      invoke<string[]>("listDefinitions"),
    ]);
    return [
      ...global.map((item) => ({ ...item, source: "moon" as const })),
      ...local.map((name) => ({
        name,
        source: "definition" as const,
        transport: "stdio" as const,
        command: "",
        url: "",
        description: "项目定义",
        enabled: true,
      })),
    ];
  }
  const optionId = (item: MoonMcpItem) => item.source + ":" + item.name;
  const chosen = moonMcps.find((item) => optionId(item) === definition);

  async function openAddDialog() {
    if (busy || disabled) return;
    await run(async () => {
      const items = await loadOptions();
      setMoonMcps(items);
      setDefinition(items.length ? optionId(items[0]) : "");
      setName(items[0]?.name ?? "");
      setUpdating(false);
      setTargets([clients[0]]);
      setInitial(undefined);
      setCreating(false);
      setOpen(true);
    });
  }

  useImperativeHandle(ref, () => ({
    add: () => void openAddDialog(),
    update: (name, client) =>
      void run(async () => {
        const items = await loadOptions();
        const matches = items.filter((m) => m.name === name);
        setMoonMcps(items);
        setDefinition(matches.length === 1 ? optionId(matches[0]) : "");
        setName(name);
        setTargets([client]);
        setUpdating(true);
        setInitial(undefined);
        setCreating(false);
        setOpen(true);
      }),
  }));
  return (
    <ProjectDialog
      open={open && !previewing}
      onOpenChange={(v) => {
        if (!v) closeDialog();
      }}
      title={
        creating
          ? initial
            ? "编辑 MCP 定义"
            : "新建 MCP 定义"
          : updating
            ? "更新项目服务"
            : "添加项目服务"
      }
    >
      {statusError && (
        <Alert className="border-destructive/50 text-destructive">
          <AlertDescription className="wrap-anywhere text-destructive">
            {statusError}
          </AlertDescription>
        </Alert>
      )}
      {creating ? (
        <DefinitionForm
          busy={busy}
          initial={initial}
          onCancel={() => {
            if (!busy && window.confirm("放弃尚未保存的服务定义？")) setCreating(false);
          }}
          save={({ revision, ...fields }) =>
            void run(async () => {
              await invoke("saveDefinition", {
                ...fields,
                expectedRevision: revision,
              });
              const items = await loadOptions();
              setMoonMcps(items);
              setDirty(true);
              setDefinition("definition:" + fields.name);
              if (!updating) setName(fields.name);
              setCreating(false);
            })
          }
        />
      ) : moonMcps.length === 0 ? (
        <>
          <Alert>
            <AlertDescription>
              暂无可选服务。可在 Moon 的「设置 → 入站 MCP
              服务」添加全局服务，也可以在这里新建项目定义。
            </AlertDescription>
          </Alert>
          <DialogFooter>
            <Button
              variant="outline"
              className="text-xs"
              disabled={busy || disabled}
              onClick={() => {
                setCreating(true);
                setInitial(undefined);
              }}
            >
              <Plus data-icon="inline-start" />
              新建项目定义
            </Button>
            <Button className="text-xs" onClick={closeDialog}>
              关闭
            </Button>
          </DialogFooter>
        </>
      ) : (
        <>
          <FieldGroup>
            <Field>
              <div className="flex items-center justify-between gap-2">
                <FieldLabel>MCP 服务来源</FieldLabel>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={busy || disabled}
                  onClick={() => {
                    setCreating(true);
                    setInitial(undefined);
                  }}
                >
                  <Plus data-icon="inline-start" />
                  新建定义
                </Button>
              </div>
              <Choice
                label="MCP 服务来源"
                disabled={busy || disabled}
                placeholder="请选择要写入的服务来源"
                value={definition || undefined}
                options={moonMcps.map((item) => ({
                  value: optionId(item),
                  label: `${item.name} (${item.source === "moon" ? "Moon · " + item.transport : "项目定义"})`,
                }))}
                onChange={(value) => {
                  setDirty(true);
                  setDefinition(value);
                  if (!updating)
                    setName(moonMcps.find((item) => optionId(item) === value)?.name ?? "");
                }}
              />
              {updating && !chosen && (
                <p className="text-xs text-muted-foreground">
                  未找到唯一的同名来源，请明确选择要替换此服务的配置。
                </p>
              )}
              {chosen?.source === "moon" && (
                <p className="font-mono text-[11px] wrap-anywhere text-muted-foreground">
                  {[chosen.description, chosen.transport === "http" ? chosen.url : chosen.command]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              )}
            </Field>
            <Field>
              <FieldLabel htmlFor="mcp-entry-name">项目中的服务名</FieldLabel>
              <Input
                id="mcp-entry-name"
                disabled={updating || busy || disabled}
                value={name}
                onChange={(e) => {
                  setDirty(true);
                  setName(e.target.value);
                }}
                className="h-8 text-xs"
              />
            </Field>
            <FieldSet className="gap-2">
              <FieldLegend variant="label" className="mb-0 text-xs">
                写入目标
              </FieldLegend>
              <div className="grid grid-cols-2 gap-2">
                {clients.map((c) => (
                  <label
                    key={c}
                    className="flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-2 text-xs hover:bg-muted/50"
                  >
                    <Checkbox
                      disabled={updating || busy || disabled}
                      checked={targets.includes(c)}
                      onCheckedChange={(v) => {
                        setDirty(true);
                        setTargets((current) =>
                          v ? [...current, c] : current.filter((x) => x !== c),
                        );
                      }}
                    />
                    <span>{c}</span>
                  </label>
                ))}
              </div>
            </FieldSet>
          </FieldGroup>

          <DialogFooter>
            <Button
              variant="outline"
              className="text-xs"
              disabled={busy || disabled}
              onClick={closeDialog}
            >
              取消
            </Button>
            <Button
              className="text-xs"
              disabled={busy || disabled || !targets.length || !name || !chosen}
              onClick={() => {
                void prepare(
                  updating
                    ? {
                        kind: "mcp.update",
                        target: targets[0],
                        definitionId: chosen!.name,
                        definitionSource: chosen!.source,
                        entryName: name,
                      }
                    : {
                        kind: "mcp.bind",
                        definitionId: chosen!.name,
                        definitionSource: chosen!.source,
                        entryName: name,
                        targets,
                      },
                );
              }}
            >
              预览写入
            </Button>
          </DialogFooter>
        </>
      )}
    </ProjectDialog>
  );
});
