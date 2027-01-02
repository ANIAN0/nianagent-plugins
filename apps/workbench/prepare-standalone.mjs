import { workbenchInputs } from "../../scripts/workbench-inputs.mjs";
import { deployArgs } from "./workbench-deploy.mjs";
import { spawnSync } from "node:child_process";
import { cp, lstat, mkdir, mkdtemp, realpath, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { portableLauncher, portableServerFiles } from "./portable-launcher.mjs";

const app = import.meta.dirname;
const root = resolve(app, "../..");
const next = join(app, ".next");
const compiled = join(next, "standalone/apps/workbench");
const version = JSON.parse(await readFile(join(app, "package.json"), "utf8")).version;
const buildId = (await readFile(join(next, "BUILD_ID"), "utf8")).trim();
const platform = `${process.platform}-${process.arch}`;
const id = "moon-workbench";
if (!/^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/.test(version) || !/^[a-zA-Z0-9_-]{1,100}$/.test(buildId))
  throw new Error("工作台发布版本或构建标识无效。");
function run(command, args, inherit = false, env = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    env: {...process.env,...env},
    encoding: "utf8",
    stdio: inherit ? "inherit" : "pipe",
    shell: command === "pnpm" && process.platform === "win32",
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr?.trim() || `${command} 操作未完成。`);
  return result.stdout?.trim();
}
const verifyOnly = process.argv.includes("--verify-only");
const local = process.argv[2] === "--local";
if (local && (verifyOnly || process.env.MOON_CATALOG_TAG ||
    !/^[a-f0-9]{64}$/.test(process.argv[4] ?? "") ||
    !/^[a-f0-9]{64}$/.test(process.argv[3] ?? "")))
  throw new Error("本机构建参数无效。");
if (!local && !verifyOnly && run("git", ["status", "--porcelain", "--", ...workbenchInputs]))
  throw new Error("请先提交工作台源文件及锁文件，再制备正式工作台。");
const sourceCommit = local ? undefined : run("git", ["rev-parse", "HEAD"]);
const origin = local ? undefined : run("git", ["remote", "get-url", "origin"]).replace(/\.git$/, "");
const tag = process.env.MOON_CATALOG_TAG || `${id}-v${version}-${platform}`;
if (process.env.MOON_CATALOG_TAG && !/^catalog-v\d+\.\d+\.\d+$/.test(tag))
  throw new Error("插件集标签无效。");
const artifactName = process.env.MOON_CATALOG_TAG ? `${tag}-${id}-${platform}` : tag;
const coordinateName = process.env.MOON_CATALOG_TAG ? "workbench-coordinate.tmp" : `${tag}.json`;
const asset = `${artifactName}.tar.gz`;
const output = join(root, ".dev/releases", local ? "local" : process.env.MOON_CATALOG_TAG || "");
await mkdir(output, { recursive: true });
if (!local && !verifyOnly &&
  await lstat(join(output, asset)).catch((error) =>
    error.code === "ENOENT" ? null : Promise.reject(error),
  )
)
  throw new Error("该工作台版本制品已存在，请使用新的版本号。");
const stage = await mkdtemp(join(output, "workbench-"));
try {
  const payload = join(stage, "payload");
  const runtime = join(payload, "app");
  await mkdir(runtime, { recursive: true });
  // Materialize Next's external package aliases without creating Windows junctions.
  const repository = await realpath(root);
  const expanded = [];
  async function includeCompiled(name) {
    if (name === join(compiled, ".next/server/route-cache")) return false;
    if (!(await lstat(name)).isSymbolicLink()) return true;
    const alias = relative(compiled, name).split(sep).join("/");
    const match = alias.match(/\/node_modules\/(playwright-core)-[a-f0-9]+$/);
    if (match && !expanded.some(parent => name.startsWith(parent + sep))) {
      const target = await realpath(name);
      const path = relative(repository, target);
      const parts = path.split(sep);
      if (!isAbsolute(path) && parts[0] !== ".." && parts.includes("node_modules") &&
          parts.slice(parts.lastIndexOf("node_modules")).join("/") === "node_modules/" + match[1] &&
          (await lstat(target)).isDirectory()) {
        expanded.push(name);
        return true;
      }
    }
    throw new Error(`工作台构建包含未授权的依赖链接：${alias}`);
  }
  for (const path of ["server.js", "package.json", ".next"]) {
    await cp(join(compiled, path), join(runtime, path), {
      recursive: true,
      dereference: true,
      filter: includeCompiled,
    });
  }
  const launcher = join(runtime, "server.js");
  await writeFile(launcher, portableLauncher(await readFile(launcher, "utf8")));
  const requiredFiles = join(runtime, ".next/required-server-files.json");
  await writeFile(requiredFiles, portableServerFiles(await readFile(requiredFiles, "utf8")));
  await cp(join(next, "static"), join(runtime, ".next/static"), { recursive: true });
  const publicPath = join(app, "public");
  const publicEntry = await lstat(publicPath).catch((error) =>
    error.code === "ENOENT" ? null : Promise.reject(error),
  );
  if (publicEntry) {
    if (!publicEntry.isDirectory() || publicEntry.isSymbolicLink())
      throw new Error("工作台 public 目录必须为真实目录。");
    await cp(publicPath, join(runtime, "public"), { recursive: true });
  }
  const deploy = join(stage, "deploy");
  if (!local) run("pnpm", await deployArgs(root, stage), true);
  // Next traces individual runtime files. pnpm deploy supplies the portable,
  // link-free dependency layout, including nested versions of a dependency.
  const installedModules = local
    ? join(root, ".dev", "workbench-cache", process.argv[3], "node_modules")
    : join(deploy, "node_modules");
  const traced = new Set();
  const nativeDirectories = new Set();
  const key = (path) => path.split(sep + "node_modules" + sep).at(-1);
  const traceRoot = join(next, "standalone");
  for (const entry of await readdir(traceRoot, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    if (!path.includes(sep + "node_modules" + sep)) continue;
    let file = key(path);
    if (extname(file) === ".node") nativeDirectories.add(dirname(file));
    while (file !== "." && !traced.has(file)) {
      traced.add(file);
      file = dirname(file);
    }
  }
  if (!traced.has(join("next", "package.json")))
    throw new Error("工作台缺少 Next standalone 运行依赖清单。");
  await cp(installedModules, join(runtime, "node_modules"), {
    recursive: true,
    filter: (path) => {
      if (basename(path) === "node_modules") return true;
      const file = key(path);
      // Native loaders can resolve companion libraries outside the JS trace.
      // Chromium launch resolves registry, protocol and driver files dynamically.
      return file === "playwright-core" || file.startsWith("playwright-core" + sep) || traced.has(file) ||
        (nativeDirectories.has(dirname(file)) && /\.(dll|dylib|so)(\.\d+)*$/i.test(file));
    },
  });
  if (verifyOnly) {
    run(process.execPath, ["--test", "scripts/session-workbench-cold-start.test.mjs"], true, {
      MOON_TEST_WORKBENCH_ENTRY: launcher,
    });
  } else {
    const sourceManifest = JSON.parse(await readFile(join(import.meta.dirname, "package.json"), "utf8")).moon;
    const service = sourceManifest.services.workbench;
    await cp(join(app, service.inspect), join(payload, service.inspect));
    if (service.migrate) await cp(join(app, service.migrate), join(payload, service.migrate));
    await cp(join(app, "src/server/notes/schema.mjs"), join(payload, "src/server/notes/schema.mjs"));
    if ((await readFile(join(runtime, ".next/BUILD_ID"), "utf8")).trim() !== buildId)
      throw new Error("工作台构建标识与发布目录不一致。");
    const metadata = {
      name: id,
      version,
      type: "module",
      moon: {
        ...sourceManifest,
        buildId,
      },
    };
    await writeFile(join(payload, "package.json"), JSON.stringify(metadata, null, 2));
    if (local) {
      const directory = join(output, id + "-" + buildId);
      await rename(payload, directory);
      console.log("本机源码指纹", process.argv[4]);
      console.log(directory);
    } else {
      const archive = join(stage, asset);
      run("tar", ["-czf", archive, "-C", payload, "."]);
      const coordinate = {
        id,
        version,
        buildId,
        hostRange: sourceManifest.hostRange,
        apiVersion: sourceManifest.apiVersion,
        requires: sourceManifest.requires,
        optional: sourceManifest.optional,
        compatibility: sourceManifest.compatibility,
        minHostVersion: sourceManifest.minHostVersion,
        schemaVersion: sourceManifest.schemaVersion,
        name: sourceManifest.name,
        description: sourceManifest.ui.summary,
        sourceCommit,
        origin,
        platform,
        tag,
        asset,
      };
      await writeFile(join(stage, coordinateName), JSON.stringify(coordinate, null, 2) + "\n");
      await rename(archive, join(output, asset));
      await rename(join(stage, coordinateName), join(output, coordinateName));
      console.log(join(output, asset));
    }
  }
} finally {
  await rm(stage, { recursive: true, force: true, maxRetries: 5 });
}
