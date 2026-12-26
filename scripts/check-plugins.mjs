import { collectPluginDependencies } from "./plugin-dependencies.mjs";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const failures = [];

const readJson = async (rel) => JSON.parse(await readFile(join(root, rel), "utf8"));

const index = await readJson("moon.plugins.json");
const packageDirs = new Set(index.packages ?? []);
const backendDirs = new Set(index.backends ?? []);
const optionalBackendDirs = new Set(index.optionalBackends ?? []);
const allBackendDirs = new Set([...backendDirs, ...optionalBackendDirs]);

async function listSubdirs(rel) {
  const directories = [];
  for (const entry of await readdir(join(root, rel), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = `${rel}/${entry.name}`;
    // Removed plugins can leave ignored dependencies and build output behind.
    if (!existsSync(join(root, dir, "package.json"))) {
      const files = await readdir(join(root, dir));
      if (files.every(name => ["node_modules", ".moon-builds", ".moon-ready.json"].includes(name)))
        continue;
    }
    directories.push(dir);
  }
  return directories.sort();
}

const actualPlugins = await listSubdirs("plugins");
const actualBackends = await listSubdirs("packages/plugin-apps");

for (const dir of actualPlugins) {
  if (!packageDirs.has(dir)) failures.push(`moon.plugins.json 缺少前端插件登记：${dir}`);
}
for (const dir of packageDirs) {
  if (!existsSync(join(root, dir, "package.json")))
    failures.push(`moon.plugins.json 中的 packages 路径不存在：${dir}`);
}
for (const dir of actualBackends) {
  if (!allBackendDirs.has(dir)) failures.push(`moon.plugins.json 缺少后端应用登记：${dir}`);
}
for (const dir of allBackendDirs) {
  if (!existsSync(join(root, dir, "package.json")))
    failures.push(`moon.plugins.json 中的后端路径不存在：${dir}`);
}

const byPluginId = new Map();
for (const dir of [...packageDirs, ...allBackendDirs, "apps/workbench"]) {
  const pkgPath = join(root, dir, "package.json");
  if (!existsSync(pkgPath)) continue;
  const pkg = JSON.parse(await readFile(pkgPath, "utf8"));
  const moon = pkg.moon;
  const moonId = moon?.id;
  if (moon?.schemaVersion !== 2 || !moonId || !moon.ui?.summary || moon.version !== pkg.version)
    failures.push(`${dir}/package.json 缺少有效的 v2 插件清单`);
  if (packageDirs.has(dir) && !pkg.scripts?.["build:web"] &&
    !(moon?.frontendOnly && !moon.web && moon.contributions?.pages?.length &&
      moon.contributions.pages.every(page => page.host === "workbench")))
    failures.push(`${dir} 必须提供前端构建或只声明共享工作台页面`);
  if (moonId) {
    const entry = byPluginId.get(moonId) ?? [];
    entry.push({ dir, pkg });
    byPluginId.set(moonId, entry);
  }
  for (const section of ["dependencies", "devDependencies"]) {
    const sdkSpec = pkg[section]?.["@moon/plugin-sdk"];
    if (typeof sdkSpec === "string" && sdkSpec.startsWith("file:")) {
      const target = resolve(join(root, dir), sdkSpec.slice(5));
      if (!existsSync(target))
        failures.push(`${dir}/package.json 引用的 @moon/plugin-sdk 不存在：${sdkSpec}`);
    }
  }
}

try {
  collectPluginDependencies([...byPluginId.values()].flat().map(({ dir, pkg }) => ({ dir, moon: pkg.moon })));
} catch (error) {
  failures.push(error.message);
}

const modulesSrc = await readFile(
  join(root, "apps/workbench/src/server/workbench-modules.ts"),
  "utf8"
);
for (const match of modulesSrc.matchAll(
  /\{\s*id:\s*"([^"]+)"\s*,\s*plugin:\s*"([^"]+)"/g
)) {
  const [, id, pluginId] = match;
  if (!existsSync(join(root, "apps/workbench/src/app", id))) {
    failures.push(`workbench-modules.ts 注册的模块缺少页面目录：apps/workbench/src/app/${id}`);
  }
  const manifests = byPluginId.get(pluginId) ?? [];
  if (!manifests.some(({ pkg }) => pkg.moon?.dependencies?.includes("moon-workbench") &&
    pkg.moon?.contributions?.pages?.some(page => page.host === "workbench" && page.path === "/" + id))) {
    failures.push(`插件 ${pluginId} 的 package.json 未声明工作台依赖与页面 /${id}`);
  }
}

for (const docRel of ["README.md", "apps/workbench/README.md"]) {
  const docPath = join(root, docRel);
  if (!existsSync(docPath)) continue;
  const text = await readFile(docPath, "utf8");
  for (const match of text.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) {
    const raw = match[1].split("#")[0].split("?")[0];
    if (!raw || /^(?:https?:|mailto:|#)/i.test(match[1])) continue;
    if (!existsSync(resolve(dirname(docPath), raw))) {
      failures.push(`${docRel}: 相对链接指向不存在的目标：${match[1]}`);
    }
  }
}

if (failures.length > 0) {
  console.error("插件仓库一致性检查失败：\n- " + failures.join("\n- "));
  process.exitCode = 1;
} else {
  console.log(
    `插件仓库一致性检查通过：${actualPlugins.length} 个前端插件，${actualBackends.length} 个后端应用。`
  );
}
