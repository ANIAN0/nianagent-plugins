import type { Dispatch, SetStateAction } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { Button } from "@/ui/button";
import { Checkbox } from "@/ui/checkbox";
import type { AgentsSnippet } from "./service";

export function snippetSummary(content: string, title: string) {
  const normalizedTitle = title
    .trim()
    .replace(/(?:规范|规则)$/, "")
    .trim();
  const lines = content
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !/^---+$/.test(line) && !/^```/.test(line));

  if (lines.length > 1 && /^#{1,6}\s+/.test(lines[0])) {
    const heading = lines[0]
      .replace(/^#{1,6}\s+/, "")
      .replace(/(?:规范|规则)$/, "")
      .trim();
    if (heading === normalizedTitle) lines.shift();
  }

  return lines
    .map((line) =>
      line
        .replace(/^#{1,6}\s+/, "")
        .replace(/^>\s*/, "")
        .replace(/^[-*+]\s+/, "")
        .replace(/^\d+\.\s+/, "")
        .replace(/`([^`]+)`/g, "$1")
        .replace(/\*\*([^*]+)\*\*/g, "$1")
        .replace(/__([^_]+)__/g, "$1")
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
        .trim(),
    )
    .filter(Boolean)
    .join(" ");
}

export function SnippetPicker({
  snippets,
  templateSnippetIds,
  setTemplateSnippetIds,
}: {
  snippets: AgentsSnippet[];
  templateSnippetIds: string[];
  setTemplateSnippetIds: Dispatch<SetStateAction<string[]>>;
}) {
  const snippetMap = new Map(snippets.map((s) => [s.id, s]));
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="flex flex-col gap-2">
        <span className="text-xs font-medium text-foreground">可选片段</span>
        {snippets.length ? (
          <div className="moon-scrollbar max-h-60 space-y-1 overflow-auto rounded-lg border p-2">
            {snippets.map((item) => {
              const checked = templateSnippetIds.includes(item.id);
              return (
                <label
                  key={item.id}
                  className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs hover:bg-muted/50"
                >
                  <Checkbox
                    checked={checked}
                    onCheckedChange={(state) =>
                      setTemplateSnippetIds((prev) =>
                        state === true ? [...prev, item.id] : prev.filter((id) => id !== item.id),
                      )
                    }
                  />
                  <span className="min-w-0">
                    <span className="block truncate">{item.name}</span>
                    <span className="block truncate text-muted-foreground">
                      {snippetSummary(item.content, item.name).slice(0, 100) || "空正文"}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
        ) : (
          <div className="rounded-lg border border-dashed p-4 text-center text-xs text-muted-foreground">
            片段库为空
          </div>
        )}
      </div>

      <div className="flex flex-col gap-2">
        <span className="text-xs font-medium text-foreground">已选顺序</span>
        {templateSnippetIds.length > 0 ? (
          <ol className="moon-scrollbar max-h-60 divide-y overflow-auto rounded-lg border">
            {templateSnippetIds.map((id, index) => (
              <li
                key={id}
                className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs"
              >
                <span className="truncate tabular-nums">
                  {index + 1}. {snippetMap.get(id)?.name ?? "已删除"}
                </span>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    variant="outline"
                    size="icon-xs"
                    aria-label="上移"
                    disabled={index === 0}
                    onClick={() => {
                      const next = [...templateSnippetIds];
                      [next[index - 1], next[index]] = [next[index], next[index - 1]];
                      setTemplateSnippetIds(next);
                    }}
                  >
                    <ArrowUp className="size-3" />
                  </Button>
                  <Button
                    variant="outline"
                    size="icon-xs"
                    aria-label="下移"
                    disabled={index === templateSnippetIds.length - 1}
                    onClick={() => {
                      const next = [...templateSnippetIds];
                      [next[index], next[index + 1]] = [next[index + 1], next[index]];
                      setTemplateSnippetIds(next);
                    }}
                  >
                    <ArrowDown className="size-3" />
                  </Button>
                </div>
              </li>
            ))}
          </ol>
        ) : (
          <div className="rounded-lg border border-dashed p-4 text-center text-xs text-muted-foreground">
            在左侧勾选片段
          </div>
        )}
      </div>
    </div>
  );
}
