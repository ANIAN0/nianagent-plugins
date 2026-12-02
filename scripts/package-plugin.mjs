import { spawnSync } from "node:child_process";
import { copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { relative, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const id = process.argv[2];
if (!/^[a-z][a-z0-9-]{0,63}$/.test(id || "")) throw new Error("请选择一个已登记插件。");
const backend = process.argv[3] === "backend";
const catalog = JSON.parse(await readFile(resolve(root, "moon.plugins.json"), "utf8"));
const registration = backend ? `packages/plugin-apps/${id}` : `plugins/${id}`;
if (!(backend ? catalog.backends : catalog.packages)?.includes(registration))
  throw new Error("插件未登记。");
const source = resolve(root, registration);
const manifest = JSON.parse(await readFile(resolve(source, "package.json"), "utf8"));
const marker = JSON.parse(await readFile(resolve(source, ".moon-ready.json"), "utf8"));
const moon = manifest.moon;
if (
  moon.id !== id ||
  !/^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/.test(manifest.version) ||
  !/^[a-zA-Z0-9_-]{1,100}$/.test(marker.buildId) ||
  marker.directory !== `.moon-builds/${marker.buildId}` ||
  (!marker.web && !marker.app) ||
  (marker.web && marker.web !== "index.mjs") ||
  (marker.style && (!marker.web || marker.style !== "styles.css")) ||
  (marker.app && marker.app !== "app.mjs")
)
  throw new Error("插件发布清单或构建标记无效。");
function processOutput(command, args) {
  const result = spawnSync(command, args, { cwd: root, encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr.trim() || `${command} 未完成。`);
  return result.stdout.trim();
}
if (
  processOutput("git", [
    "status",
    "--porcelain",
    "--",
    relative(root, source),
    "pnpm-lock.yaml",
    "package.json",
    "pnpm-workspace.yaml",
    "moon-sdk.json",
    "moon.plugins.json",
    "packages/plugin-style",
    "packages/plugin-app-kit",
    "packages/workbench-shared",
    "scripts/package-plugin.mjs",
    "scripts/build-plugin-app.mjs",
  ])
)
  throw new Error("请先提交本插件和发布配置，再从该提交构建制品。");
const sourceCommit = processOutput("git", ["rev-parse", "HEAD"]);
const origin = processOutput("git", ["remote", "get-url", "origin"]).replace(/\.git$/, "");
const tag = `${id}-v${manifest.version}`;
const output = resolve(root, ".dev/releases");
const asset = `${tag}.tar.gz`;
const stage = resolve(output, `stage-${tag}-${marker.buildId}`);
const build = resolve(source, marker.directory);
await mkdir(output, { recursive: true });
await mkdir(stage);
const entries = {};
for (const field of ["web", "style", "app"]) {
  if (!marker[field]) continue;
  await copyFile(resolve(build, marker[field]), resolve(stage, marker[field]));
  entries[field] = marker[field];
}
if (moon.legacyPi) {
  if (moon.legacyPi !== "pi.mjs") throw new Error("旧 Pi 入口必须是包内 pi.mjs。");
  await copyFile(resolve(source, moon.legacyPi), resolve(stage, moon.legacyPi));
}
const published = {
  name: manifest.name,
  displayName: manifest.displayName,
  version: manifest.version,
  description: manifest.description,
  type: "module",
  moon: { ...moon, ...entries, buildId: marker.buildId },
};
await writeFile(resolve(stage, "package.json"), JSON.stringify(published, null, 2));
const archive = resolve(output, asset);
if (
  await stat(archive).catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  })
)
  throw new Error("此版本制品已经存在，请使用新的版本号。");
processOutput("tar", ["-czf", archive, "-C", stage, "."]);
const coordinate = {
  id,
  version: manifest.version,
  buildId: marker.buildId,
  hostRange: moon.hostRange,
  platform: "any",
  sourceCommit,
  origin,
  tag,
  asset,
};
await writeFile(resolve(output, `${tag}.json`), JSON.stringify(coordinate, null, 2) + "\n", {
  flag: "wx",
});
console.log(`${archive}\n${resolve(output, `${tag}.json`)}`);
