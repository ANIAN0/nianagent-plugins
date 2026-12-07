import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Alert, AlertDescription } from "./sdk-bridge";
import { Button } from "./sdk-bridge";
import { DialogFooter } from "./sdk-bridge";
import { Field, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "./sdk-bridge";
import { Input } from "./sdk-bridge";
import { Choice } from "./panel-controls";

export type Definition = {
  name: string;
  args: string[];
  command: string;
  url: string;
  envRefs: Record<string, string>;
  headerRefs: Record<string, string>;
  revision?: number;
};

type Row = { id: string; name: string; value: string };

function row(name = "", value = ""): Row {
  return { id: crypto.randomUUID(), name, value };
}

function rows(refs: Record<string, string> = {}) {
  return Object.entries(refs).map(([name, value]) => row(name, value));
}

function Fields({
  items,
  setItems,
  title,
  paired,
}: {
  items: Row[];
  setItems: (items: Row[]) => void;
  title: string;
  paired?: boolean;
}) {
  function update(id: string, field: "name" | "value", value: string) {
    setItems(items.map((item) => (item.id === id ? { ...item, [field]: value } : item)));
  }

  return (
    <FieldSet className="gap-2">
      <FieldLegend variant="label" className="mb-0 text-xs">
        {title}
      </FieldLegend>
      {items.map((item, i) => (
        <div className="flex items-center gap-2" key={item.id}>
          {paired && (
            <Input
              className="h-8 min-w-0 flex-1 text-xs"
              aria-label={title + "名称 " + (i + 1)}
              placeholder="名称"
              value={item.name}
              onChange={(e) => update(item.id, "name", e.target.value)}
            />
          )}
          <Input
            className="h-8 min-w-0 flex-1 text-xs"
            aria-label={title + "值 " + (i + 1)}
            placeholder={paired ? "来源环境变量" : "参数"}
            value={item.value}
            onChange={(e) => update(item.id, "value", e.target.value)}
          />
          <Button
            variant="ghost"
            size="icon"
            type="button"
            aria-label={"移除" + title + (i + 1)}
            onClick={() => setItems(items.filter((r) => r.id !== item.id))}
          >
            <Trash2 className="size-3.5 text-muted-foreground" />
          </Button>
        </div>
      ))}
      <div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setItems([...items, row()])}
        >
          <Plus data-icon="inline-start" />
          添加{title}
        </Button>
      </div>
    </FieldSet>
  );
}

export function DefinitionForm({
  initial,
  busy,
  onCancel,
  save,
}: {
  initial?: Definition;
  busy: boolean;
  onCancel?: () => void;
  save: (definition: Definition) => void;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [transport, setTransport] = useState(initial?.url ? "http" : "stdio");
  const [command, setCommand] = useState(initial?.command ?? "");
  const [url, setUrl] = useState(initial?.url ?? "");
  const [args, setArgs] = useState(() => initial?.args.map((value) => row("", value)) ?? []);
  const [env, setEnv] = useState(() => rows(initial?.envRefs));
  const [headers, setHeaders] = useState(() => rows(initial?.headerRefs));

  const stdio = transport === "stdio";
  const refs = stdio ? env : headers;
  const valid =
    refs.every((r) => r.name.trim() && r.value.trim()) &&
    new Set(refs.map((r) => r.name.trim())).size === refs.length;

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid || busy) return;
        const mapped = Object.fromEntries(refs.map((r) => [r.name.trim(), r.value.trim()]));
        save({
          name: name.trim(),
          command: stdio ? command.trim() : "",
          args: stdio ? args.map((r) => r.value) : [],
          url: stdio ? "" : url.trim(),
          envRefs: stdio ? mapped : {},
          headerRefs: stdio ? {} : mapped,
          revision: initial?.revision,
        });
      }}
    >
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="mcp-def-name">定义名称</FieldLabel>
          <Input
            id="mcp-def-name"
            required
            disabled={!!initial}
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="h-8 text-xs"
          />
        </Field>
        <Field>
          <FieldLabel>传输方式</FieldLabel>
          <Choice
            label="传输方式"
            value={transport}
            options={[
              { value: "stdio", label: "本地命令（stdio）" },
              { value: "http", label: "HTTP" },
            ]}
            onChange={setTransport}
          />
        </Field>
        {stdio ? (
          <>
            <Field>
              <FieldLabel htmlFor="mcp-def-cmd">可执行命令</FieldLabel>
              <Input
                id="mcp-def-cmd"
                required
                value={command}
                onChange={(e) => setCommand(e.target.value)}
                className="h-8 font-mono text-xs"
              />
            </Field>
            <Fields title="参数" items={args} setItems={setArgs} />
            <Fields paired title="环境变量" items={env} setItems={setEnv} />
          </>
        ) : (
          <>
            <Field>
              <FieldLabel htmlFor="mcp-def-url">服务 URL</FieldLabel>
              <Input
                id="mcp-def-url"
                required
                type="url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                className="h-8 font-mono text-xs"
              />
            </Field>
            <Fields paired title="请求头" items={headers} setItems={setHeaders} />
          </>
        )}
      </FieldGroup>

      {!valid && (
        <Alert className="border-destructive/50 text-destructive">
          <AlertDescription className="text-destructive">
            请填写每行的名称和来源环境变量，且名称须唯一。
          </AlertDescription>
        </Alert>
      )}

      <DialogFooter>
        {onCancel && (
          <Button
            type="button"
            variant="outline"
            className="text-xs"
            disabled={busy}
            onClick={onCancel}
          >
            返回
          </Button>
        )}
        <Button type="submit" className="text-xs" disabled={busy || !name.trim() || !valid}>
          保存到定义库
        </Button>
      </DialogFooter>
    </form>
  );
}
