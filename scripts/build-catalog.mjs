import { collectPluginDependencies } from "./plugin-dependencies.mjs";
import { workbenchInputs } from "./workbench-inputs.mjs";
import { mkdir, readdir, readFile, unlink, writeFile } from "node:fs/promises";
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
let changes = [];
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
  changes = run("git", ["diff", "--no-renames", "--name-only", ancestor, "HEAD"])
    .split(/\r?\n/)
    .filter(Boolean);
  break;
}
const manifests = new Map();
const pluginManifests = [];
const directories = [...index.packages, ...index.backends, "apps/workbench"];
for (const entry of await readdir(join(root, "packages"), { withFileTypes: true })) {
  if (entry.isDirectory() && entry.name !== "plugin-apps" && entry.name !== "plugin-style")
    directories.push("packages/" + entry.name);
}
for (const directory of directories) {
  const pkg = JSON.parse(await readFile(join(root, directory, "package.json"), "utf8"));
  if (index.packages.includes(directory) || index.backends.includes(directory) || directory === "apps/workbench") {
    const moon = pkg.moon;
    if (moon?.schemaVersion !== 2) throw new Error("插件必须声明 schemaVersion: 2：" + directory);
    pluginManifests.push({ dir: directory, moon });
  }
  manifests.set(pkg.name, {
    directory,
    dependencies: Object.keys({
      ...pkg.dependencies,
      ...pkg.devDependencies,
      ...pkg.optionalDependencies,
      ...pkg.peerDependencies,
    }),
  });
}
const pluginDependencies = collectPluginDependencies(pluginManifests);
catalog.dependencies = pluginDependencies;
function buildInputs(directory) {
  const visited = new Set();
  const walk = (pkg) => {
    if (!pkg || visited.has(pkg.directory)) return;
    visited.add(pkg.directory);
    for (const name of pkg.dependencies) walk(manifests.get(name));
  };
  walk([...manifests.values()].find((pkg) => pkg.directory === directory));
  return [...visited];
}
function reusable(group, id, directory) {
  const coordinate = previous?.[group]?.[id];
  if (coordinate?.schemaVersion !== 2) return false;
  const inputs = buildInputs(directory);
  if (directory === "apps/workbench") inputs.push(...workbenchInputs);
  return changes.every((path) => {
    if (inputs.some((input) => path === input || path.startsWith(input + "/"))) return false;
    if (path.startsWith("packages/plugin-style/"))
      return group !== "plugins" || id === "moon-workbench";
    if (directories.some((input) => path.startsWith(input + "/"))) return true;
    if (/^(plugins\/|packages\/plugin-apps\/|apps\/workbench\/)/.test(path)) return true;
    return path === "README.md" || path === ".gitignore" || path === "moon.plugins.json";
  });
}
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
    catalog[group][id] = reusable(group, id, path)
      ? previous[group][id]
      : await packagePlugin(join(root, path), id, backend, context);
  }
}
if (reusable("plugins", "moon-workbench", "apps/workbench")) {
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
