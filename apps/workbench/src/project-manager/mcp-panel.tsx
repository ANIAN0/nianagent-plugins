import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { ChevronRight, Copy, MoreHorizontal, PlugZap, Plus, RefreshCw, Trash2 } from "lucide-react";
import { Alert, AlertDescription } from "@/ui/alert";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/ui/collapsible";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { Empty, EmptyContent, EmptyHeader, EmptyTitle } from "@/ui/empty";

import { notifyToast } from "@/workbench/plugin-client";
import { Skeleton } from "@/ui/skeleton";
import { Switch } from "@/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableCellText,
  TableHead,
  TableHeader,
  TableRow,
} from "@/ui/table";

import { McpEditor, type McpEditorHandle } from "./mcp-editor";
import { DataTablePagination, useConfirmation } from "./panel-controls";
import { invoke, type McpSection } from "./service";

const clients = ["Moon / Pi", "Codex", "Claude Code", "Antigravity"];

type VerifyResult = {
  state: string;
  testedAt: string;
  error: string;
};

export type McpPanelHandle = {
  openAdd: () => void;
};

export const McpPanel = forwardRef<
  McpPanelHandle,
  {
    projectId: string;
    data: McpSection;
    desktop: boolean;
    previewing: boolean;
    disabled: boolean;
    prepare: (change: object) => Promise<void>;
  }
>(function McpPanel({ projectId, data, disabled, prepare, desktop, previewing }, ref) {
  const editor = useRef<McpEditorHandle>(null);
  const { confirm, dialog } = useConfirmation();
  const [trusted, setTrusted] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const [inheritedOpen, setInheritedOpen] = useState(false);
  const [inheritedLoading, setInheritedLoading] = useState(false);
  const [inherited, setInherited] = useState<McpSection>();
  const [statusError, setStatusError] = useState("");
  const [verifyMap, setVerifyMap] = useState<Record<string, VerifyResult>>({});
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  useEffect(() => {
    if (!desktop) return;
    const controller = new AbortController();
    invoke<boolean>("projectTrust", { projectId }, controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setTrusted(value);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setStatusError(e instanceof Error ? e.message : String(e));
      });
    return () => controller.abort();
  }, [projectId, desktop]);

  async function run(fn: () => Promise<void>) {
    if (busy || disabled) return;
    setBusy(true);
    setStatusError("");
    try {
      await fn();
    } catch (e) {
      setStatusError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  useImperativeHandle(ref, () => ({
    openAdd: () => {
      editor.current?.add();
    },
  }));

  async function handleTrustChange(next: boolean) {
    if (trusted === undefined) return;
    const accepted = await confirm(
      next
        ? "允许 Moon 加载此目录中的项目 MCP 配置？项目服务可启动本机进程。"
        : "关闭后，Moon 将不再加载此目录中的项目级 MCP 配置，确认关闭？",
    );
    if (!accepted) return;
    await run(async () => {
      const result = await invoke<boolean>("projectTrust", {
        projectId,
        trusted: next,
      });
      setTrusted(result);
      setVerifyMap({});
      notifyToast(result ? "已允许加载本项目 MCP" : "已关闭本项目 MCP 加载", {
        tone: "success",
      });
    });
  }

  async function handleInheritedToggle(nextOpen: boolean) {
    setInheritedOpen(nextOpen);
    if (nextOpen && !inherited && !inheritedLoading) {
      setInheritedLoading(true);
      try {
        const res = await invoke<McpSection>("inheritedMcp", { projectId });
        setInherited(res);
      } catch (e) {
        setStatusError(e instanceof Error ? e.message : String(e));
      } finally {
        setInheritedLoading(false);
      }
    }
  }

  function copyPath(path: string) {
    void navigator.clipboard?.writeText(path).then(
      () => notifyToast("已复制配置路径", { tone: "success" }),
      () => notifyToast("复制失败", { tone: "error" }),
    );
  }

  const totalPages = Math.max(1, Math.ceil(data.items.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const pagedItems = data.items.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  return (
    <div className="flex flex-col gap-3">
      {!desktop && (
        <Alert>
          <AlertDescription>
            可查看项目配置。添加、修改、验证和查看个人服务需要连接
            Moon，请从桌面插件页重新打开项目管理。
          </AlertDescription>
        </Alert>
      )}
      {/* 项目级 MCP 加载权限 */}
      <div className="flex items-center justify-between gap-4 rounded-xl border bg-card px-4 py-3">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-sm font-medium text-foreground">允许加载本项目 MCP</span>
          <span className="text-xs text-muted-foreground">
            开启后，Moon 将自动加载并运行此目录中配置的 MCP 服务（可能启动本机进程）。
          </span>
        </div>
        <Switch
          aria-label="允许加载本项目 MCP"
          checked={Boolean(trusted)}
          disabled={busy || disabled || trusted === undefined}
          onCheckedChange={(checked) => void handleTrustChange(checked)}
        />
      </div>

      {data.error && (
        <Alert className="border-destructive/50 text-destructive">
          <AlertDescription className="text-destructive">{data.error}</AlertDescription>
        </Alert>
      )}
      {statusError && (
        <Alert className="border-destructive/50 text-destructive">
          <AlertDescription className="text-destructive">{statusError}</AlertDescription>
        </Alert>
      )}

      {/* 项目级 MCP 列表 */}
      {data.items.length === 0 ? (
        !data.error && (
          <Empty className="rounded-xl border bg-card py-12">
            <EmptyHeader>
              <EmptyTitle>项目中未配置 MCP 服务</EmptyTitle>
            </EmptyHeader>
            <EmptyContent>
              <Button
                className="h-8 text-xs"
                disabled={!desktop || busy || disabled}
                onClick={() => editor.current?.add()}
              >
                <Plus data-icon="inline-start" />
                添加项目服务
              </Button>
            </EmptyContent>
          </Empty>
        )
      ) : (
        <div className="flex flex-col gap-3">
          <div className="overflow-hidden rounded-xl border bg-card">
            <Table className="min-w-[600px] table-fixed">
              <TableHeader className="bg-muted/30">
                <TableRow className="hover:bg-transparent">
                  <TableHead className="w-[152px] pr-3 pl-4 text-xs text-muted-foreground">
                    服务名
                  </TableHead>
                  <TableHead className="w-[116px] px-3 text-xs text-muted-foreground">
                    客户端
                  </TableHead>
                  <TableHead className="px-3 text-xs text-muted-foreground">配置文件</TableHead>
                  <TableHead className="w-[104px] px-3 text-xs text-muted-foreground">
                    状态
                  </TableHead>
                  <TableHead className="w-12 pr-3 pl-0">
                    <span className="sr-only">操作</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {pagedItems.map((row) => {
                  const client = row.client;
                  const rowKey = row.path + ":" + row.name;
                  const verified = verifyMap[rowKey];
                  const connected = verified?.state === "connected" && !verified.error;
                  const statusDot = !verified
                    ? "bg-muted-foreground/40"
                    : connected ? "bg-emerald-500" : "bg-destructive";
                  const statusLabel = !verified
                    ? "未验证"
                    : connected
                      ? "已连通"
                      : verified.state === "needs-auth" ? "需要授权" : "验证失败";
                  const statusTooltip = verified
                    ? [verified.state, verified.testedAt, verified.error]
                        .filter(Boolean)
                        .join(" · ")
                    : undefined;

                  return (
                    <TableRow key={rowKey}>
                      <TableCell className="h-12 pr-3 pl-4">
                        <TableCellText text={row.name} className="font-medium text-foreground" />
                      </TableCell>
                      <TableCell className="h-12 px-3">
                        <div className="flex items-center">
                          <Badge variant="secondary" className="font-normal">
                            {client}
                          </Badge>
                        </div>
                      </TableCell>
                      <TableCell className="h-12 px-3">
                        <TableCellText
                          text={row.path}
                          className="font-mono text-xs text-muted-foreground"
                        />
                      </TableCell>
                      <TableCell className="h-12 px-3">
                        <div
                          title={statusTooltip}
                          className={
                            verified && !connected
                              ? "flex items-center gap-1.5 text-xs text-destructive"
                              : "flex items-center gap-1.5 text-xs text-muted-foreground"
                          }
                        >
                          <span
                            aria-hidden="true"
                            className={`size-1.5 shrink-0 rounded-full ${statusDot}`}
                          />
                          <span className="truncate">{statusLabel}</span>
                        </div>
                      </TableCell>
                      <TableCell className="h-12 pr-3 pl-0">
                        <div className="flex items-center justify-end">
                          <DropdownMenu>
                            <DropdownMenuTrigger
                              render={
                                <Button
                                  variant="ghost"
                                  size="icon-sm"
                                  disabled={busy || disabled}
                                  aria-label={`${row.name} 操作`}
                                >
                                  <MoreHorizontal />
                                </Button>
                              }
                            />
                            <DropdownMenuContent align="end">
                              <DropdownMenuGroup>
                                {client === clients[0] && trusted && (
                                  <>
                                    <DropdownMenuItem
                                      onClick={() =>
                                        void run(async () => {
                                          const r = await invoke<VerifyResult>("verifyMcp", {
                                            projectId,
                                            entryName: row.name,
                                          });
                                          setVerifyMap((prev) => ({
                                            ...prev,
                                            [rowKey]: r,
                                          }));
                                        })
                                      }
                                    >
                                      <PlugZap />
                                      验证连通性
                                    </DropdownMenuItem>
                                    <DropdownMenuSeparator />
                                  </>
                                )}
                                <DropdownMenuItem
                                  disabled={!desktop}
                                  onClick={() => editor.current?.update(row.name, client)}
                                >
                                  <RefreshCw />
                                  更新配置
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                  disabled={!desktop}
                                  onClick={() =>
                                    void run(async () => {
                                      await invoke("importMcp", {
                                        projectId,
                                        target: client,
                                        entryName: row.name,
                                      });
                                      notifyToast("已登记到定义库", {
                                        tone: "success",
                                      });
                                    })
                                  }
                                >
                                  <Plus />
                                  登记到定义库
                                </DropdownMenuItem>
                                <DropdownMenuItem onClick={() => copyPath(row.path)}>
                                  <Copy />
                                  复制配置路径
                                </DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem
                                  disabled={!desktop}
                                  variant="destructive"
                                  onClick={() =>
                                    void prepare({
                                      kind: "mcp.remove",
                                      target: client,
                                      entryName: row.name,
                                    })
                                  }
                                >
                                  <Trash2 />
                                  移除
                                </DropdownMenuItem>
                              </DropdownMenuGroup>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>

          <DataTablePagination
            summary={`共 ${data.items.length} 项`}
            page={currentPage}
            totalPages={totalPages}
            pageSize={pageSize}
            onPageChange={setPage}
            onPageSizeChange={setPageSize}
            label="项目 MCP 分页"
          />
        </div>
      )}

      {/* 全局继承的 MCP（只读参考） */}
      <Collapsible
        open={inheritedOpen}
        onOpenChange={(next) => void handleInheritedToggle(next)}
        className="overflow-hidden rounded-xl border bg-card"
      >
        <CollapsibleTrigger
          render={
            <button
              type="button"
              disabled={!desktop || disabled}
              className="group/trigger flex w-full items-center justify-between gap-2 px-4 py-3 text-left text-xs font-medium text-foreground transition-colors hover:bg-muted/40 disabled:opacity-50"
            >
              <span className="inline-flex items-center gap-1.5">
                <ChevronRight
                  className={
                    inheritedOpen
                      ? "size-3.5 shrink-0 rotate-90 text-muted-foreground transition-transform"
                      : "size-3.5 shrink-0 text-muted-foreground transition-transform"
                  }
                />
                <span>全局继承的 MCP</span>
              </span>
              <span className="font-normal text-muted-foreground tabular-nums">
                {inherited ? `共 ${inherited.items.length} 项 · 只读` : "从本机全局配置继承 · 只读"}
              </span>
            </button>
          }
        />
        <CollapsibleContent className="border-t">
          {inheritedLoading ? (
            <div className="p-3">
              <Skeleton className="h-10 w-full rounded-md" />
            </div>
          ) : inherited?.error ? (
            <div className="p-3">
              <Alert className="border-destructive/50 text-destructive">
                <AlertDescription className="text-destructive">{inherited.error}</AlertDescription>
              </Alert>
            </div>
          ) : !inherited?.items.length ? (
            <p className="px-4 py-4 text-xs text-muted-foreground">
              本机全局配置中未检测到 MCP 服务
            </p>
          ) : (
            <Table className="min-w-[560px] table-fixed">
              <TableHeader className="bg-muted/30">
                <TableRow className="hover:bg-transparent">
                  <TableHead className="w-[152px] pr-3 pl-4 text-xs text-muted-foreground">
                    服务名
                  </TableHead>
                  <TableHead className="w-[116px] px-3 text-xs text-muted-foreground">
                    客户端
                  </TableHead>
                  <TableHead className="px-3 text-xs text-muted-foreground">全局配置文件</TableHead>
                  <TableHead className="w-24 pr-4 pl-0 text-right text-xs text-muted-foreground">
                    <span className="sr-only">操作</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {inherited.items.map((row) => {
                  const duplicatedInPi =
                    row.client === "Moon / Pi" &&
                    data.items.some((p) => p.name === row.name && p.client === "Moon / Pi");
                  return (
                    <TableRow key={row.path + ":" + row.name}>
                      <TableCell className="h-11 pr-3 pl-4">
                        <TableCellText text={row.name} className="font-medium text-foreground" />
                      </TableCell>
                      <TableCell className="h-11 px-3">
                        <div className="flex items-center">
                          <Badge variant="secondary" className="font-normal">
                            {row.client}
                          </Badge>
                        </div>
                      </TableCell>
                      <TableCell className="h-11 px-3">
                        <TableCellText
                          text={row.path}
                          className="font-mono text-xs text-muted-foreground"
                        />
                      </TableCell>
                      <TableCell className="h-11 pr-4 pl-0">
                        <div className="flex items-center justify-end">
                          {duplicatedInPi && (
                            <Button
                              size="xs"
                              variant="outline"
                              disabled={busy || disabled}
                              onClick={() =>
                                void prepare({
                                  kind: "mcp.cleanup",
                                  entryName: row.name,
                                })
                              }
                            >
                              移除重复项
                            </Button>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CollapsibleContent>
      </Collapsible>

      {dialog}
      <McpEditor
        ref={editor}
        disabled={disabled || !desktop}
        busy={busy}
        run={run}
        statusError={statusError}
        previewing={previewing}
        prepare={prepare}
        clients={clients}
      />
    </div>
  );
});
