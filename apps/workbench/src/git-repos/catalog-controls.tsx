import { ArrowDown, ArrowUp, ArrowUpDown, ChevronDown } from "lucide-react";
import { Button } from "@/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  DropdownMenuGroup,
  DropdownMenuItem,
} from "@/ui/dropdown-menu";
import { TableHead, TableHeader, TableRow } from "@/ui/table";
import type { RepoItem, RootItem } from "./types";

const columns = [
  ["name", "仓库", "w-[30%] pl-4"],
  ["branch", "分支", "w-[17%]"],
  ["path", "本地目录", ""],
  ["tags", "标签及备注", "w-[18%]"],
] as const;
export type SortKey = (typeof columns)[number][0];
export type Sort = { key: SortKey; descending: boolean };

export function displayDirectory(repo: RepoItem, roots: RootItem[]) {
  const path = repo.path.replaceAll("\\", "/");
  if (roots.length !== 1 || !repo.rootIds.includes(roots[0].id)) return path;
  const prefix = roots[0].path.replaceAll("\\", "/").replace(/\/+$/, "") + "/";
  return path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

const collator = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });
export function compareRepos(a: RepoItem, b: RepoItem, sort: Sort) {
  const value = (r: RepoItem) =>
    sort.key === "tags" ? [...r.tags, r.note].join(" ") : r[sort.key];
  const order = collator.compare(value(a), value(b));
  return (
    (sort.descending ? -order : order) ||
    collator.compare(a.name, b.name) ||
    collator.compare(a.path, b.path)
  );
}

export function CatalogHeader({ sort, onSort }: { sort: Sort; onSort: (key: SortKey) => void }) {
  return (
    <TableHeader className="sticky top-0 z-10 bg-muted text-xs max-md:hidden">
      <TableRow>
        {columns.map(([key, label, width]) => {
          const active = sort.key === key;
          const Icon = active ? (sort.descending ? ArrowDown : ArrowUp) : ArrowUpDown;
          return (
            <TableHead
              key={key}
              scope="col"
              className={width + " h-9 first:rounded-tl-lg"}
              aria-sort={active ? (sort.descending ? "descending" : "ascending") : "none"}
            >
              <Button variant="ghost" size="xs" className="-ml-2" onClick={() => onSort(key)}>
                {label}
                <Icon className={active ? "size-3.5" : "size-3.5 text-muted-foreground"} />
              </Button>
            </TableHead>
          );
        })}
        <TableHead scope="col" className="h-9 w-[120px] rounded-tr-lg pr-4 text-right">
          操作
        </TableHead>
      </TableRow>
    </TableHeader>
  );
}

export function CatalogMenu<T extends string>({
  label,
  value,
  options,
  onSelect,
  active = false,
}: {
  label: string;
  value: T;
  options: [T, string][];
  onSelect: (v: T) => void;
  active?: boolean;
}) {
  const current = options.find(([key]) => key === value)?.[1] ?? value;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant={active ? "secondary" : "outline"}
            size="sm"
            aria-label={label + "，" + current}
          >
            <span className="max-w-32 truncate">{current}</span>
            <ChevronDown />
          </Button>
        }
      />
      <DropdownMenuContent align="start" className="max-h-72 max-w-72 overflow-y-auto">
        <DropdownMenuGroup>
          {options.map(([key, text]) => (
            <DropdownMenuItem
              key={key}
              className={key === value ? "bg-accent font-medium" : ""}
              onClick={() => onSelect(key)}
            >
              <span className="break-all">{text}</span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function MobileSort({ sort, onSort }: { sort: Sort; onSort: (key: SortKey) => void }) {
  return (
    <div className="md:hidden">
      <CatalogMenu<SortKey>
        label="排序"
        value={sort.key}
        options={columns.map(([key, label]) => [
          key,
          label + (key === sort.key ? (sort.descending ? " ↓" : " ↑") : ""),
        ])}
        onSelect={onSort}
      />
    </div>
  );
}
