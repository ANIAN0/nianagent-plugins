import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import release from "./release.json" with { type: "json" };
import { memosOperations } from "./contract.mjs";
import { memosCapabilityOperations } from "./resource-contract.mjs";
import { agentTools } from "./agent-tools.mjs";

export const entry = "app-entry.mjs";
export const operations = {
  ...memosOperations,
  ...memosCapabilityOperations,
  ...agentTools.operations,
};
// Allow the configured HTTP timeout (up to 120s) to expire before the worker deadline.
for (const tool of agentTools.piTools) {
  operations[tool.operation].timeoutMs = Math.max(operations[tool.operation].timeoutMs ?? 0, 125000);
}
export const piTools = agentTools.piTools;

// Pin the release asset, not an executable found on a developer's PATH.
const version = "v" + release.version;
const { sha256 } = release;
const url = `https://github.com/ANIAN0/memos-cli/releases/download/${version}/memos-cli-windows-amd64.exe`;
export const assets = ["memos-cli.exe", "manage.ps1", "release.json"];

export async function prepareAssets() {
  if (process.platform !== "win32" || process.arch !== "x64")
    throw new Error("请在 Windows x64 上构建 Memos 插件。");
  const dir = resolve(import.meta.dirname, "../../../.dev/memos-cli", version);
  const file = resolve(dir, assets[0]);
  const valid = (data) => createHash("sha256").update(data).digest("hex") === sha256;
  const cached = await readFile(file).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!cached || !valid(cached)) {
    const response = await fetch(url, { signal: AbortSignal.timeout(600_000) });
    if (!response.ok) throw new Error(`下载 memos-cli ${version} 失败（HTTP ${response.status}）。`);
    const data = Buffer.from(await response.arrayBuffer());
    if (!valid(data)) throw new Error("memos-cli 发布文件 SHA-256 不匹配。");
    await mkdir(dir, { recursive: true });
    const temporary = file + "." + randomUUID();
    try {
      await writeFile(temporary, data, { flag: "wx" });
      await rename(temporary, file);
    } finally {
      await rm(temporary, { force: true });
    }
  }
  return { [assets[0]]: file };
}
