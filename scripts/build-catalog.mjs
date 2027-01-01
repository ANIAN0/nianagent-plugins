import { collectPluginDependencies } from "./plugin-dependencies.mjs";
import { catalogChanges } from "./catalog-inputs.mjs";
import { JSON_SCHEMA, load } from "js-yaml";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { packagePlugin, root, run } from "./package-plugin.mjs";

const tag = process.env.GITHUB_REF_NAME;
if (!/^catalog-v\d+\.\d+\.\d+$/.test(tag) || process.platform !== "win32" || process.arch !== "x64")
  throw new Error("请在 Windows x64 上从官方插件集标签构建。");
const sourceCommit = run("git", ["rev-parse", "HEAD"]);
if (
  run("git", ["rev-parse", "refs/tags/" + tag + "^{commit}"]) !== sourceCommit ||
  run("git", ["status", "--porcelain"])
)
  throw new Error("插件集必须从标签指向的干净提交构建。");
const origin = run("git", ["remote", "get-url", "origin"]).replace(/\.git$/, "");
const releases = join(root, ".dev", "releases");
await mkdir(releases, { recursive: true });
const output = join(releases, tag);
await mkdir(output);
const context = { tag, sourceCommit, origin, output };
const index = JSON.parse(await readFile(join(root, "moon.plugins.json"), "utf8"));
const catalog = {
  schema: 2,
  dependencies: {},
  tag,
  sourceCommit,
  origin,
  plugins: {},
  backends: {},
};
// 只复用当前标签历史中已公开的制品坐标。
const tags = run("git", [
  "tag",
  "--merged",
  "HEAD",
  "--sort=-version:refname",
  "--list",
  "catalog-v*",
]).split(/\r?\n/);
const current = tags.indexOf(tag);
if (current < 0) throw new Error("缺少当前标签历史。");
let previous;
let changedInput;
for (const ancestor of tags.slice(current + 1)) {
  if (!/^catalog-v\d+\.\d+\.\d+$/.test(ancestor)) continue;
  const url = origin + "/releases/download/" + ancestor + "/" + ancestor + ".json";
  const response = await fetch(url, { signal: AbortSignal.timeout(60000) });
  if (response.status === 404) continue;
  if (!response.ok) throw new Error("读取前次发布目录失败：" + response.status);
  const candidate = await response.json();
  // A different catalog format cannot supply reusable coordinates.
  if (candidate.schema !== catalog.schema) break;
  previous = candidate;
  if (
    previous.origin !== origin ||
    previous.tag !== ancestor ||
    previous.sourceCommit !== run("git", ["rev-parse", ancestor + "^{commit}"])
  )
    throw new Error("前次发布目录与标签不一致。");
  const changes = run("git", ["diff", "--no-renames", "--name-only", "-z", ancestor, "HEAD"])
    .split("\0")
    .filter(Boolean);
  const prior = (file) => run("git", ["show", ancestor + ":" + file]);
  const after = load(await readFile(join(root, "pnpm-lock.yaml"), "utf8"), { schema: JSON_SCHEMA });
  changedInput = catalogChanges({
    changes,
    before: changes.includes("pnpm-lock.yaml")
      ? load(prior("pnpm-lock.yaml"), { schema: JSON_SCHEMA })
      : after,
    after,
    oldRoot: JSON.parse(prior("package.json")),
    newRoot: JSON.parse(await readFile(join(root, "package.json"), "utf8")),
  });
  break;
}
const pluginManifests = [];
const rebuild = new Map();
for (const dir of [...index.packages, ...index.backends, "apps/workbench"]) {
  const { moon } = JSON.parse(await readFile(join(root, dir, "package.json"), "utf8"));
  if (moon?.schemaVersion !== 2) throw new Error("插件必须声明 schemaVersion: 2：" + dir);
  if (moon.id !== (dir === "apps/workbench" ? "moon-workbench" : basename(dir)))
    throw new Error("插件标识与发布目录不一致：" + dir);
  pluginManifests.push({ dir, moon });
  const group = dir.startsWith("packages/plugin-apps/") ? "backends" : "plugins";
  const coordinate = previous?.[group]?.[moon.id];
  let reason = "没有可复用的历史制品";
  if (coordinate?.schemaVersion === 2) {
    const frontend = dir.startsWith("plugins/");
    const styles = frontend && moon.web
      ? await readFile(join(root, dir, "scope.css"), "utf8").catch((error) => {
          if (error.code !== "ENOENT") throw error;
          return "";
        })
      : "";
    reason = changedInput(dir, {
      manifestOnly: frontend && !moon.web && moon.frontendOnly,
      sharedStyle: styles.includes("packages/plugin-style/"),
    });
  }
  if (reason) rebuild.set(dir, reason);
}
const pluginDependencies = collectPluginDependencies(pluginManifests);
catalog.dependencies = pluginDependencies;
console.log("重建 %d 个制品，复用 %d 个制品", rebuild.size, pluginManifests.length - rebuild.size);
for (const [dir, reason] of rebuild) console.log("  %s ← %s", dir, reason);
for (const [group, paths] of [
  ["plugins", index.packages],
  ["backends", index.backends],
]) {
  const backend = group === "backends";
  for (const path of paths) {
    const id = basename(path);
    if (
      !/^[a-z][a-z0-9-]{0,63}$/.test(id) ||
      path !== (backend ? "packages/plugin-apps/" : "plugins/") + id ||
      Object.hasOwn(catalog[group], id)
    )
      throw new Error("插件目录登记无效：" + path);
    catalog[group][id] = rebuild.has(path)
      ? await packagePlugin(join(root, path), id, backend, context)
      : previous[group][id];
  }
}
if (!rebuild.has("apps/workbench")) {
  catalog.plugins["moon-workbench"] = previous.plugins["moon-workbench"];
} else {
  process.env.MOON_CATALOG_TAG = tag;
  run("pnpm", ["--filter", "@moon/workbench", "build"], root, true);
  const coordinate = JSON.parse(await readFile(join(output, "workbench-coordinate.tmp"), "utf8"));
  if (
    coordinate.tag !== tag ||
    coordinate.sourceCommit !== sourceCommit ||
    catalog.plugins[coordinate.id]
  )
    throw new Error("工作台制品坐标与插件集冲突。");
  catalog.plugins[coordinate.id] = coordinate;
  await unlink(join(output, "workbench-coordinate.tmp"));
}
for (const [id, dependencies] of Object.entries(pluginDependencies)) {
  if (dependencies.includes("moon-workbench") && (!catalog.plugins[id] || !catalog.backends[id]))
    throw new Error("工作台模块缺少前端或应用包坐标：" + id);
}
await writeFile(join(output, tag + ".json"), JSON.stringify(catalog, null, 2) + "\n", {
  flag: "wx",
});
