import { readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, normalize } from "node:path";
import { workbenchPort } from "@/server/workbench-port";

const windows = process.platform === "win32";
const collator = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });

function localPath(path: string) {
  return !path.includes("\0") && isAbsolute(path) && (!windows || /^[a-z]:[\\/]/i.test(path));
}

async function drives() {
  if (!windows) return ["/"];
  const letters = Array.from("ABCDEFGHIJKLMNOPQRSTUVWXYZ", (letter) => letter + ":\\");
  const available = await Promise.all(
    letters.map((path) =>
      stat(path).then(
        (info) => info.isDirectory(),
        () => false,
      ),
    ),
  );
  return letters.filter((_, index) => available[index]);
}

function reply(data: object, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const host = request.headers.get("host");
  const port = workbenchPort();
  const site = request.headers.get("sec-fetch-site");
  if (
    (host !== "127.0.0.1:" + port && host !== "localhost:" + port) ||
    request.headers.get("origin") !== "http://" + host ||
    (site && site !== "same-origin") ||
    request.headers.get("content-type")?.split(";")[0] !== "application/json"
  )
    return reply({ error: "仅允许工作台同源 JSON 请求。" }, 403);

  const input = await request.json().catch(() => null);
  if (
    !input ||
    typeof input.path !== "string" ||
    input.path.length > 32767 ||
    Object.keys(input).some((key) => key !== "path" && key !== "includeRoots") ||
    (input.includeRoots !== undefined && typeof input.includeRoots !== "boolean")
  )
    return reply({ error: "目录参数无效。" }, 400);
  const path = input.path || homedir();
  if (!localPath(path)) return reply({ error: "请输入本机绝对目录路径。" }, 400);
  try {
    const current = normalize(path);
    if (!localPath(await realpath(current))) return reply({ error: "仅支持本机目录。" }, 400);
    const entries = await readdir(current, { withFileTypes: true });
    const names = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    // Junctions are common in Windows workspaces. Limit concurrent lookups.
    const links = entries.filter((entry) => entry.isSymbolicLink());
    for (let i = 0; i < links.length; i += 16) {
      request.signal.throwIfAborted();
      await Promise.all(
        links.slice(i, i + 16).map(async (entry) => {
          const target = await realpath(join(current, entry.name)).catch(() => null);
          if (
            target &&
            localPath(target) &&
            (await stat(target).then(
              (info) => info.isDirectory(),
              () => false,
            ))
          )
            names.push(entry.name);
        }),
      );
    }
    const parent = dirname(current);
    return reply({
      value: {
        path: current,
        parent: parent === current ? null : parent,
        separator: windows ? "\\" : "/",
        directories: names.sort(collator.compare),
        roots: input.includeRoots ? await drives() : undefined,
      },
    });
  } catch (error) {
    switch ((error as NodeJS.ErrnoException).code) {
      case "ENOENT":
        return reply({ error: "目录不存在或已移动。" }, 404);
      case "EPERM":
      case "EACCES":
        return reply({ error: "没有权限读取此目录。" }, 403);
      case "ENOTDIR":
      case "EINVAL":
      case "ENAMETOOLONG":
        return reply({ error: "请选择有效的目录。" }, 400);
      default:
        return reply({ error: "无法读取目录，请检查磁盘或重试。" }, 500);
    }
  }
}
