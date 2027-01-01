import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative } from "node:path";
import { dump, JSON_SCHEMA, load } from "js-yaml";
import { installedBinary } from "./software.mjs";

function configPath() {
  const root = process.env.APPDATA;
  if (!root || !isAbsolute(root)) throw new Error("无法定位当前用户的 memos-cli 配置目录。");
  return join(root, "memos-cli", "config.yaml");
}

async function optionalFile(file) {
  return readFile(file, "utf8").catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
}

// Keep the CLI's native lookup order. Reject a different active source rather
// than reporting one account in settings and sending commands to another.
async function checkSource(file) {
  const override = process.env.MEMOS_CLI_CONFIG;
  if (override && relative(file, override))
    throw new Error("MEMOS_CLI_CONFIG 指向其他配置，请先核对并移除覆盖。");
  const dir = dirname(installedBinary());
  for (const folder of [dir, dirname(dir)]) {
    const other = await stat(join(folder, "config.yaml")).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (other?.isFile()) throw new Error("memos-cli 程序目录或上级目录有优先级更高的 config.yaml，请先核对。");
  }
}

function parse(raw) {
  if (!raw?.trim()) return {};
  try {
    const data = load(raw, { schema: JSON_SCHEMA });
    if (data && typeof data === "object" && !Array.isArray(data) &&
        (data.version === undefined || data.version === 1) &&
        typeof (data.instance_url ?? "") === "string" &&
        typeof (data.access_token ?? "") === "string") return data;
  } catch {
    // YAML diagnostics can include the token.
  }
  throw new Error("无法识别 memos-cli 的 config.yaml，已保留原文件。请检查版本、服务地址和 Token 字段。");
}

export async function openConnection(host, legacy, instanceUrl) {
  const file = configPath();
  let snapshot;
  async function save(url, token, signal) {
    const data = parse(snapshot);
    if (data.managed_by === "moon") delete data.managed_by;
    Object.assign(data, { version: 1, instance_url: url, access_token: token });
    const text = dump(data, { schema: JSON_SCHEMA, lineWidth: -1, forceQuotes: true, quotingType: '"' });
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    const temporary = file + "." + randomUUID() + ".tmp";
    try {
      await writeFile(temporary, text, { mode: 0o600, flag: "wx", signal });
      await checkCurrent();
      signal?.throwIfAborted();
      await rename(temporary, file);
      snapshot = text;
    } finally {
      await rm(temporary, { force: true });
    }
  }

  async function checkCurrent() {
    await checkSource(file);
    if (await optionalFile(file) !== snapshot)
      throw new Error("memos-cli 配置已更改，请重新加载。");
  }

  async function retireLegacy() {
    if (!legacy) return;
    await checkCurrent();
    await host.secrets.deleteGroup("default", "credentials.json");
    legacy = null;
  }

  // A standalone installation takes precedence. Never overwrite its account
  // during migration, or reuse an old token with a different server.
  if (instanceUrl) {
    snapshot = await optionalFile(file);
    const matching = legacy?.instanceUrl === instanceUrl && legacy.accessToken;
    if (snapshot === undefined) await save(instanceUrl, matching || "");
    if (matching) {
      const data = parse(snapshot);
      if (data.instance_url === instanceUrl && data.access_token === matching) await retireLegacy();
    }
  }

  return {
    async read() {
      await checkSource(file);
      const raw = await optionalFile(file);
      const data = parse(raw);
      snapshot = raw;
      return { instanceUrl: data.instance_url || "", accessToken: data.access_token || "" };
    },
    async write(url, token, signal) {
      await save(url, token, signal);
      await retireLegacy();
    },
    async requireActive(binary) {
      await checkCurrent();
      const data = parse(snapshot);
      if (!data.instance_url || !data.access_token)
        throw new Error("请先设置 Memos 服务地址和 Access Token。");
      const installed = await stat(binary).catch((error) => {
        if (error.code !== "ENOENT") throw error;
      });
      if (!installed?.isFile()) throw new Error("尚未安装 memos-cli，请在 Memos 设置页安装。");
    },
  };
}
