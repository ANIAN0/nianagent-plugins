import { isAbsolute, join } from "node:path";

// Windows processes started before installation still have the old PATH.
export function installedBinary() {
  const root = process.env.LOCALAPPDATA;
  if (!root || !isAbsolute(root)) throw new Error("无法定位当前用户的 memos-cli 安装目录。");
  return join(root, "Programs", "memos-cli", "memos-cli.exe");
}

export async function manageCli(host, action, signal) {
  if (!["status", "install", "upgrade", "uninstall"].includes(action))
    throw new Error("未知的 memos-cli 维护操作。");
  const result = await host.processes.exec({
    binary: join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    args: ["-NoProfile", "-NonInteractive", "-File", join(import.meta.dirname, "manage.ps1"), action, "-Json"],
    label: "memos-cli " + action,
    timeoutMs: 145000,
    maxStdoutBytes: 16384,
    signal,
  });
  signal.throwIfAborted();
  if (result.code !== 0) {
    const message = result.stderr?.trim().split(/\r?\n/)[0]?.slice(0, 300);
    throw new Error(message || "无法管理 memos-cli，请检查安装目录与 PowerShell 脚本运行权限。");
  }
  try {
    return JSON.parse(result.stdout.trim());
  } catch {
    throw new Error("未能确认 memos-cli 状态，请刷新后核对。");
  }
}
