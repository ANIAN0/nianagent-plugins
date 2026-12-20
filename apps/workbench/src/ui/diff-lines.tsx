export function DiffLines({ diff }: { diff: string }) {
  if (!diff.trim()) {
    return <p className="p-4 text-xs text-muted-foreground">正文没有差异</p>;
  }

  const rows = diff.replace(/\r\n/g, "\n").split("\n");
  let added = 0,
    removed = 0;
  const lines: (string | string[])[] = [];
  for (let i = 0; i < rows.length;) {
    const start = i;
    while (rows[i]?.startsWith(" ")) i++;
    if (i - start > 10) {
      lines.push(
        ...rows.slice(start, start + 3),
        rows.slice(start + 3, i - 3),
        ...rows.slice(i - 3, i),
      );
    } else lines.push(...rows.slice(start, i));
    if (i < rows.length) {
      const row = rows[i++];
      if (row.startsWith("+")) added++;
      if (row.startsWith("-")) removed++;
      lines.push(row);
    }
  }

  return (
    <div role="region" aria-label="实际文件差异" className="py-1.5 font-mono text-xs leading-5">
      <div className="px-3 py-1 text-xs text-muted-foreground">
        新增 {added} 行 · 删除 {removed} 行
      </div>
      {lines.map((line, index) => {
        if (Array.isArray(line))
          return (
            <details key={index} className="bg-muted/40 px-3 py-1">
              <summary className="cursor-pointer text-xs text-muted-foreground">
                展开 {line.length} 行未修改内容
              </summary>
              <pre className="whitespace-pre-wrap wrap-anywhere">{line.join("\n")}</pre>
            </details>
          );
        if (line.startsWith("@@")) {
          return (
            <div key={index} className="bg-muted/60 px-3 py-1 text-[11px] text-muted-foreground">
              {line}
            </div>
          );
        }

        const isAdded = line.startsWith("+");
        const isRemoved = line.startsWith("-");
        const body = isAdded || isRemoved || line.startsWith(" ") ? line.slice(1) : line;

        return (
          <div
            key={index}
            className={
              isAdded
                ? "flex bg-emerald-500/10 pr-3 text-emerald-950 dark:text-emerald-100"
                : isRemoved
                  ? "flex bg-destructive/10 pr-3 text-destructive"
                  : "flex pr-3 text-muted-foreground"
            }
          >
            <span
              aria-hidden="true"
              className={
                isAdded
                  ? "w-7 shrink-0 text-center font-medium text-emerald-600 select-none dark:text-emerald-400"
                  : isRemoved
                    ? "w-7 shrink-0 text-center font-medium text-destructive select-none"
                    : "w-7 shrink-0 text-center text-muted-foreground/40 select-none"
              }
            >
              {isAdded ? "+" : isRemoved ? "-" : ""}
            </span>
            <span className="min-w-0 flex-1 break-words whitespace-pre-wrap">
              {body || "\u00A0"}
            </span>
          </div>
        );
      })}
    </div>
  );
}
