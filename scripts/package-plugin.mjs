import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

export const root = resolve(import.meta.dirname, "..");
export function run(command, args, cwd = root, inherit = false) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    stdio: inherit ? "inherit" : "pipe",
    shell: command === "pnpm" && process.platform === "win32",
  });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(result.stderr?.trim() || command + " 执行失败。");
  return result.stdout?.trim();
}

export async function packagePlugin(source, id, backend, context) {
  const manifest = JSON.parse(
    await readFile(join(source, "package.json"), "utf8"),
  );
  const moon = manifest.moon;
  if (
    moon?.schemaVersion !== 2 || moon.id !== id ||
    !/^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/.test(manifest.version)
  )
    throw new Error("插件发布清单无效：" + id);
  if (moon.legacyPi !== undefined || moon.appStartup !== undefined)
    throw new Error("插件入口或启动策略已失效，请使用 pi 和 appPolicy：" + id);
  const platform = moon.artifactPlatform ?? "any";
  if (platform !== "any" && platform !== process.platform + "-" + process.arch)
    throw new Error("请在 " + platform + " 上构建插件：" + id);
  const manifestOnly = !backend && moon.frontendOnly && !moon.web &&
    moon.contributions?.pages?.length > 0 &&
    moon.contributions.pages.every((page) => page.host === "workbench");
  let marker;
  if (manifestOnly) {
    marker = { buildId: randomUUID() };
  } else {
    run("pnpm", ["run", backend ? "build:app" : "build:web"], source, true);
    marker = JSON.parse(await readFile(join(source, ".moon-ready.json"), "utf8"));
  }
  if (
    !/^[a-zA-Z0-9_-]{1,100}$/.test(marker.buildId) ||
    (!manifestOnly && (marker.directory !== ".moon-builds/" + marker.buildId ||
      (backend ? !marker.app : !marker.web))) ||
    (marker.web && marker.web !== "index.mjs") ||
    (marker.style && (!marker.web || marker.style !== "styles.css")) ||
    (marker.app && marker.app !== "app.mjs") ||
    (moon.app && !marker.app)
  )
    throw new Error("插件构建标记无效：" + id);
  const asset =
    [context.tag, backend ? "backend" : "plugin", id].join("-") + ".tar.gz";
  const stage = await mkdtemp(join(context.output, ".stage-"));
  try {
    const entries = {};
    for (const field of ["web", "style", "app"]) {
      if (!marker[field]) continue;
      entries[field] = marker[field];
      await copyFile(
        join(source, marker.directory, marker[field]),
        join(stage, marker[field]),
      );
    }
    if (Array.isArray(marker.assets)) {
      for (const extra of marker.assets) {
        if (!/^(?:[\w.-]+\/)*[\w.-]+$/.test(extra) || extra.split("/").some((part) => part === "." || part === ".."))
          throw new Error("插件资产路径无效。");
        await mkdir(dirname(join(stage, extra)), { recursive: true });
        await copyFile(
          join(source, marker.directory, extra),
          join(stage, extra),
        );
      }
    }
    const published = {
      name: manifest.name,
      displayName: manifest.displayName,
      version: manifest.version,
      description: manifest.description,
      type: "module",
      moon: { ...moon, ...entries, buildId: marker.buildId },
    };
    await writeFile(
      join(stage, "package.json"),
      JSON.stringify(published, null, 2),
    );
    run("tar", ["-czf", join(context.output, asset), "-C", stage, "."]);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
  return {
    id,
    name: moon.name,
    description: moon.ui.summary,
    schemaVersion: moon.schemaVersion,
    version: manifest.version,
    buildId: marker.buildId,
    hostRange: moon.hostRange,
    apiVersion: moon.apiVersion,
    webSdkMinor: moon.webSdkMinor,
    compatibility: moon.compatibility,
    requires: moon.requires,
    optional: moon.optional,
    ...(moon.minHostVersion ? { minHostVersion: moon.minHostVersion } : {}),
    platform,
    sourceCommit: context.sourceCommit,
    origin: context.origin,
    tag: context.tag,
    asset,
  };
}
