import { useCallback, useEffect, useRef, useState, type ChangeEvent } from "react";
import type { PluginWebModule, PluginWebSDK } from "@moon/plugin-sdk";
import { Copy, ExternalLink, RefreshCw } from "lucide-react";
import "./scope.css";

const states = {
  missing: "未安装", running: "运行中", external: "外部服务",
  stopped: "未运行", occupied: "连接不可用",
};
type Status = {
  version: string;
  latest: string;
  directory: string;
  origin: string;
  inspector: boolean;
  state: keyof typeof states;
  detail: string;
};
type Settings = {
  boardName: string;
  defaultChannel: string;
  defaultActor: string;
  port: number;
  external: boolean;
};
const fields = {
  boardName: "看板名称", defaultChannel: "默认频道", defaultActor: "默认 Agent 身份", port: "本机端口",
};
const confirmText = {
  uninstall: ["卸载全局 Board", "本机其他使用这个 npm 包的工具也会受到影响。看板数据和附件会保留。"],
  authorize: ["确认沿用 Moon 授权", "已授权的 Agent 将可以写入看板。若曾共享 board__run，外部客户端也会恢复写入。请先在 MCP 共享设置中核对授权。"],
  upgrade: ["更新全局 Board", "将通过 npm 更新到最新稳定版。请先停止其他正在使用该全局包的 Board 服务。"],
};
type Confirm = keyof typeof confirmText;

export default function createPlugin(sdk: PluginWebSDK): PluginWebModule {
  const { Button, Input, Badge, Switch, Alert, AlertDescription, Skeleton,
    AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle,
    AlertDialogDescription, AlertDialogFooter, AlertDialogCancel, AlertDialogAction } = sdk.ui;

  function Page() {
    const [status, setStatus] = useState<Status>();
    const [saved, setSaved] = useState<{ revision: number; enabled: boolean; settings: Settings; pendingConsent: boolean }>();
    const [draft, setDraft] = useState<Settings>();
    const [pending, setPending] = useState("status");
    const [error, setError] = useState("");
    const [confirm, setConfirm] = useState<{ action: Confirm; status: Status }>();
    const request = useRef<AbortController | null>(null);
    const busy = !!pending;
    const dirty = JSON.stringify(saved?.settings) !== JSON.stringify(draft);

    const perform = useCallback(async (action: string, change?: typeof saved, expected?: Status) => {
      if (request.current) return;
      const controller = new AbortController();
      request.current = controller;
      const { signal } = controller;
      setPending(action);
      setError("");
      try {
        const item = change ? await sdk.host.configure({
          revision: change.revision, enabled: change.enabled,
          configuration: JSON.stringify({
            ...change.settings, ...(change.pendingConsent && action !== "authorize" && { readOnly: true }),
          }),
        }, signal) : action === "status" ? await sdk.host.readConfiguration(signal) : undefined;
        if (change) sdk.host.refresh();
        if ((action === "status" || change) && !item) throw new Error("无法读取插件配置。");
        const op = action === "open" ? "start" : change ? "status" : action;
        const input = op === "upgrade" ? { version: expected?.version, latest: expected?.latest }
          : op === "uninstall" ? { version: expected?.version } : {};
        const { value, settings } = await sdk.call<{ value: Status; settings?: Settings }>(op, input, undefined, signal);
        if (signal.aborted) return;
        if (item && settings) {
          setSaved({ revision: item.revision, enabled: item.enabled, settings,
            pendingConsent: JSON.parse(item.configuration).readOnly === true });
          setDraft(settings);
        }
        setStatus(value);
        if (action === "open") {
          if (!value.inspector) return;
          await sdk.host.openLocalUrl(value.origin);
        }
      } catch (e) {
        if (!signal.aborted) {
          setError(e instanceof Error ? e.message : "操作未确认，请刷新状态。");
          if (action === "status") setStatus(undefined);
        }
      } finally {
        if (request.current === controller) {
          request.current = null;
          setPending("");
        }
      }
    }, []);
    useEffect(() => {
      void perform("status");
      return () => { request.current?.abort(); request.current = null; };
    }, [perform]);
    useEffect(() => sdk.host.onConfigurationChange(() => {
      if (!dirty && !request.current) {
        setConfirm(undefined);
        void perform("status");
      }
    }), [dirty, perform]);

    function save() {
      if (!draft || !saved) return;
      const settings = {
        ...draft, boardName: draft.boardName.trim(), defaultActor: draft.defaultActor.trim().toLowerCase(),
        defaultChannel: draft.defaultChannel.trim(),
      };
      void perform("save", { ...saved, settings });
    }

    const running = status?.state === "running";
    const blocked = busy || dirty;
    const canReplace = status?.state === "stopped";
    const canOpen = status?.inspector || (status?.state === "stopped" && !saved?.settings.external);
    const command = status?.directory && saved
      ? "vb serve --dir '" + status.directory.replaceAll("'", "''") + "' --port " + saved.settings.port : "";
    async function copyCommand() {
      try {
        await navigator.clipboard.writeText(command);
        sdk.host.notify("已复制 PowerShell 启动命令");
      } catch {
        setError("无法访问剪贴板，请选中启动命令手动复制。");
      }
    }
    return (
      <div className="flex min-w-0 flex-col gap-4 text-sm wrap-anywhere" aria-busy={busy}>
        <div className="flex flex-wrap items-center gap-2">
          <strong>Vercel Board</strong>
          {status && <Badge variant="secondary">{states[status.state]}</Badge>}
          {status?.version && <span className="font-mono text-xs">{status.version}</span>}
          <Button className="ml-auto" variant="outline" size="sm" disabled={busy || dirty}
            onClick={() => void perform("status")}>
            <RefreshCw className={busy ? "size-4 animate-spin" : "size-4"} />刷新
          </Button>
        </div>
        {error && <Alert role="alert"><AlertDescription>{error}</AlertDescription></Alert>}
        {pending && <div role="status" className="text-muted-foreground">
          {pending === "status" ? "正在读取状态…" : "正在处理，请稍候…"}
        </div>}
        {!status && busy && <Skeleton className="h-28 w-full" />}
        {status && (
          <section className="space-y-3 rounded-lg border p-4">
            {status.detail && <p role="status">{status.detail}</p>}
            {saved?.pendingConsent && <Alert><AlertDescription>
              旧版暂停的写入授权尚未恢复。
              <Button size="sm" variant="outline" disabled={blocked}
                onClick={() => setConfirm({ action: "authorize", status })}>核对授权</Button>
            </AlertDescription></Alert>}
            <div className="flex flex-wrap gap-2">
              {!status.version && !running && <Button disabled={blocked} onClick={() => void perform("install")}>
                安装官方 Board
              </Button>}
              {canOpen && <Button disabled={blocked} onClick={() => void perform("open")}>
                <ExternalLink className="size-4" />打开 Inspector
              </Button>}
              {status.version && status.state === "stopped" && !saved?.settings.external &&
                <Button variant="outline" disabled={blocked} onClick={() => void perform("start")}>启动服务</Button>}
              {running && <>
                <Button variant="outline" disabled={blocked} onClick={() => void perform("restart")}>重启</Button>
                <Button variant="outline" disabled={blocked} onClick={() => void perform("stop")}>停止服务</Button>
              </>}
            </div>
            <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2 text-xs">
              <dt className="text-muted-foreground">API</dt><dd className="select-all break-all font-mono">{status.origin}/api/board</dd>
              {command && <><dt className="text-muted-foreground">独立启动</dt>
                <dd className="flex items-start gap-2">
                  <code className="min-w-0 select-all break-all">{command}</code>
                  <Button aria-label="复制 PowerShell 启动命令" title="复制 PowerShell 启动命令"
                    variant="ghost" size="sm" disabled={blocked} onClick={() => void copyCommand()}>
                    <Copy className="size-4" />
                  </Button>
                </dd></>}
            </dl>
            {status.version && <div className="flex flex-wrap items-center gap-2 border-t pt-3">
              <Button variant="outline" size="sm" disabled={blocked} onClick={() => void perform("checkUpdate")}>检查更新</Button>
              {status.latest && (status.version === status.latest ? <span>已是最新版本</span> :
                <Button size="sm" disabled={blocked || !canReplace}
                  onClick={() => setConfirm({ action: "upgrade", status })}>更新至 {status.latest}</Button>)}
              <Button variant="ghost" size="sm" className="ml-auto text-destructive"
                disabled={blocked || !canReplace}
                onClick={() => setConfirm({ action: "uninstall", status })}>卸载程序</Button>
            </div>}
          </section>
        )}
        {draft && <section className="space-y-3 rounded-lg border p-4">
          <label className="flex items-center justify-between gap-2">
            连接已有的本机 vb serve
            <Switch checked={draft.external} disabled={busy || running}
              onCheckedChange={(external: boolean) => setDraft({ ...draft, external })} />
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            {(Object.keys(fields) as (keyof typeof fields)[]).map(key =>
              key === "boardName" && draft.external ? null :
              <label key={key} className="min-w-0 space-y-1">
                <span>{fields[key]}</span>
                <Input type={key === "port" ? "number" : "text"} disabled={busy || running}
                  value={draft[key] || ""} maxLength={key === "boardName" ? 64 : key === "defaultActor" ? 128 : 2048}
                  onChange={(event: ChangeEvent<HTMLInputElement>) => setDraft({
                    ...draft, [key]: key === "port" ? Number(event.target.value) : event.target.value,
                  })} />
              </label>)}
          </div>
          <p className="text-xs text-muted-foreground">
            {running ? "修改配置或独立启动前请先停止服务。" : draft.external ? "请确认端口对应可信的本地 Board。Moon 不会停止外部服务。" : "打开或首次调用时自动启动，退出 Moon 时停止。"}
            同一身份共享收件箱和任务租约。独立 CLI 和 Inspector 使用本机用户权限。
          </p>
          {dirty && <div className="flex flex-wrap gap-2">
            <Button disabled={busy} onClick={save}>保存设置</Button>
            <Button variant="outline" disabled={busy} onClick={() => {setDraft(saved?.settings); setError("");}}>取消</Button>
          </div>}
        </section>}
        <AlertDialog open={!!confirm} onOpenChange={(open: boolean) => { if (!open) setConfirm(undefined); }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{confirm && confirmText[confirm.action][0]}</AlertDialogTitle>
              <AlertDialogDescription>
                {confirm && confirmText[confirm.action][1]}
                {confirm && confirm.action !== "authorize" && <span className="mt-2 block break-all font-mono">
                  {confirm.action === "upgrade" ? confirm.status.version + " → " + confirm.status.latest :
                      "@vercel/board@" + confirm.status.version}
                </span>}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>取消</AlertDialogCancel>
              <AlertDialogAction disabled={blocked}
                onClick={() => confirm && void perform(confirm.action,
                  confirm.action === "authorize" ? saved : undefined, confirm.status)}>确认</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    );
  }
  return { id: "board", apiVersion: 1, ownsConfiguration: true, pages: [{ id: "service", component: Page }] };
}
