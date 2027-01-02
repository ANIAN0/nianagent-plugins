import { execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { cp, writeFile, lstat, mkdir, readFile, rename, rm, mkdtemp } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { createRequire } from "node:module";
import lock from "proper-lockfile";
import { workbenchInputs } from "../../scripts/workbench-inputs.mjs";
import { deployArgs } from "./workbench-deploy.mjs";

const app = import.meta.dirname;
const root = resolve(app, "../..");
const cache = join(root, ".dev", "workbench-cache");
const require = createRequire(import.meta.url);
const pnpm = process.env.npm_execpath;
if (!pnpm || process.env.MOON_CATALOG_TAG)
  throw new Error("请在本机运行 pnpm --filter @moon/workbench build:local。");

function run(entry, args, cwd) {
  return new Promise((accept, reject) => {
    const native = entry.toLowerCase().endsWith(".exe");
    const child = spawn(native ? entry : process.execPath, native ? args : [entry, ...args], {
      cwd,
      stdio: "inherit",
      windowsHide: true,
    });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0) accept();
      else reject(new Error(`${entry} 构建中止 (${signal ?? code})`));
    });
  });
}

// Include uncommitted edits, new files and deletions without touching the Git index.
async function fingerprint(inputs) {
  const paths = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...inputs],
    { cwd: root, encoding: "utf8", windowsHide: true, maxBuffer: 32 * 1024 * 1024 },
  )
    .split("\0")
    .filter(Boolean)
    .sort();
  const hash = createHash("sha256");
  for (const name of paths) {
    const bytes = await readFile(join(root, name)).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (bytes) hash.update(name).update("\0").update(createHash("sha256").update(bytes).digest());
  }
  return hash.digest("hex");
}

async function dependencyKey() {
  // The shared workspace package is injected into the deployed dependency tree.
  const inputs = await fingerprint([
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    "package.json",
    "apps/workbench/package.json",
    "packages/workbench-shared",
    "vendor",
    "apps/workbench/workbench-deploy.mjs",
    ".npmrc",
    ".pnpmfile.cjs",
    "patches",
  ]);
  return createHash("sha256")
    .update(
      JSON.stringify([
        inputs,
        process.platform,
        process.arch,
        process.version,
        process.env.npm_config_user_agent,
      ]),
    )
    .digest("hex");
}

async function dependencies() {
  const key = await dependencyKey();
  const destination = join(cache, key);
  const modules = join(destination, "node_modules");
  const existing = await lstat(destination).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (existing) {
    if (
      !existing.isDirectory() ||
      !(await lstat(modules)).isDirectory() ||
      !(await lstat(join(modules, "next", "package.json"))).isFile()
    )
      throw new Error("工作台依赖缓存损坏，请移除 " + destination);
    console.log("复用工作台运行依赖");
    return key;
  }
  const stage = await mkdtemp(join(cache, "incoming-"));
  try {
    const deploy = join(stage, "deploy");
    await run(pnpm, await deployArgs(root, stage), root);
    if (key !== (await dependencyKey())) throw new Error("打包期间依赖发生变化，已放弃写入缓存。");
    // Never retain the deploy command's copy of the application sources.
    await rename(join(deploy, "node_modules"), join(stage, "node_modules"));
    await rm(deploy, { recursive: true, force: true, maxRetries: 5 });
    await rm(join(stage, "workspace"), { recursive: true, force: true, maxRetries: 5 });
    await rename(stage, destination);
  } finally {
    await rm(stage, { recursive: true, force: true, maxRetries: 5 });
  }
  return key;
}

async function build(before) {
  console.time("本机工作台构建");
  console.time("运行依赖");
  const cacheKey = await dependencies();
  console.timeEnd("运行依赖");
  console.time("Next.js 构建");
  await run(require.resolve("next/dist/bin/next"), ["build"], app);
  console.timeEnd("Next.js 构建");
  if (before !== (await fingerprint(workbenchInputs)))
    throw new Error("工作台源码在构建期间发生变化，请重新构建。");
  console.time("整理本机目录");
  await run(join(app, "prepare-standalone.mjs"), ["--local", cacheKey, before], app);
  console.timeEnd("整理本机目录");
  console.timeEnd("本机工作台构建");
  return (await readFile(join(app, ".next", "BUILD_ID"), "utf8")).trim();
}

async function optionalJson(file) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

const identifier = /^[a-zA-Z0-9_-]{1,100}$/;
const artifact = (id) => join(root, ".dev/releases/local", "moon-workbench-" + id);
async function intact(id) {
  if (!identifier.test(id ?? "")) return false;
  const dir = artifact(id);
  const manifest = await optionalJson(join(dir, "package.json"));
  if (manifest?.moon?.buildId !== id) return false;
  try {
    return (
      (await readFile(join(dir, "app/.next/BUILD_ID"), "utf8")).trim() === id &&
      (await lstat(join(dir, manifest.moon.services.workbench.entry))).isFile() &&
      (await lstat(join(dir, manifest.moon.services.workbench.inspect))).isFile()
    );
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

const args = process.argv.slice(2);
const [mode, data, expectedBuildId, approved] = args;
const publish = mode === "--publish";
if (
  args.length &&
  !(mode === "--plan" && args.length === 2 && isAbsolute(data)) &&
  !(
    publish &&
    args.length === 4 &&
    isAbsolute(data) &&
    identifier.test(expectedBuildId) &&
    /^[a-f0-9]{64}$/.test(approved)
  )
)
  throw new Error("用法：build:local [--plan 数据目录 | --publish 数据目录 当前构建ID 源码指纹]");

async function current() {
  const pointer = await optionalJson(join(data, "plugin-packages/moon-workbench/current.json"));
  if (!identifier.test(pointer?.buildId ?? "") || pointer.pendingTarget)
    throw new Error("未找到稳定的已安装工作台，请检查数据目录及待处理更新。");
  return pointer.buildId;
}

async function deliver(id, source) {
  const inbox = join(data, "plugin-packages/.inbox");
  const delivery = "workbench-" + id;
  const receipt = await optionalJson(join(data, "plugin-packages/.receipts", delivery + ".json"));
  if (receipt?.phase === "failed" || receipt?.phase === "cancelled")
    throw new Error(receipt.error || "该投递已终止，请重新构建。");
  if ((await current()) === id) return console.log("已安装", id);
  const ready = join(inbox, delivery + ".ready.json");
  const existing = await optionalJson(ready);
  if (existing?.expectedBuildId === expectedBuildId && receipt?.phase !== "done")
    return console.log("已提交", delivery);
  if (existing || receipt || (await current()) !== expectedBuildId)
    throw new Error("正式版本或投递状态已变化，请重新核对。");
  await mkdir(inbox, { recursive: true });
  const staging = await mkdtemp(join(inbox, "incoming-"));
  try {
    const payload = join(staging, "payload");
    await cp(artifact(id), payload, { recursive: true, verbatimSymlinks: true });
    if ((await current()) !== expectedBuildId || (await fingerprint(workbenchInputs)) !== source)
      throw new Error("投递期间源码或正式版本已变化，未发送。");
    const marker = join(staging, "marker");
    await writeFile(marker, JSON.stringify({ expectedBuildId, source }));
    await rename(payload, join(inbox, delivery));
    try {
      await rename(marker, ready);
    } catch (error) {
      await rename(join(inbox, delivery), payload);
      throw error;
    }
    console.log("已提交，等待 Moon 回执", delivery);
  } finally {
    await rm(staging, { recursive: true, force: true, maxRetries: 5 });
  }
}

async function main() {
  const requested = await fingerprint(workbenchInputs);
  if (mode === "--plan") {
    execFileSync("git", ["log", "-1", "--oneline"], {
      cwd: root,
      stdio: "inherit",
      windowsHide: true,
    });
    execFileSync("git", ["status", "--short", "--untracked-files=all", "--", ...workbenchInputs], {
      cwd: root,
      stdio: "inherit",
      windowsHide: true,
    });
    console.log("当前构建 ID", await current(), "源码指纹", requested);
    return;
  }
  if (publish && requested !== approved) throw new Error("源码与确认范围不一致，请重新核对。");
  await mkdir(cache, { recursive: true });
  const release = await lock(cache, {
    stale: 120000,
    retries: { retries: 900, factor: 1, minTimeout: 1000, randomize: true },
  });
  try {
    if (requested !== (await fingerprint(workbenchInputs)))
      throw new Error("排队期间源码已变化，请重新确认构建范围。");
    const result = join(cache, "last-build.json");
    const previous = await optionalJson(result);
    const key = await dependencyKey();
    let id = previous?.id;
    const cached = previous?.source === requested && previous.key === key && (await intact(id));
    const receipt =
      publish && cached
        ? await optionalJson(join(data, "plugin-packages/.receipts", "workbench-" + id + ".json"))
        : undefined;
    const alreadyUsed = receipt && ["failed", "cancelled", "done"].includes(receipt.phase);
    if (cached && (!alreadyUsed || (await current()) === id)) {
      console.log("复用相同工作台构建", artifact(id));
    } else {
      if (publish && (await current()) !== expectedBuildId)
        throw new Error("正式版本已变化，请重新核对。");
      id = await build(requested);
      if (!(await intact(id)) || requested !== (await fingerprint(workbenchInputs)))
        throw new Error("构建产物或源码已变化，未发布。");
      const temp = join(cache, randomUUID() + ".json");
      try {
        await writeFile(temp, JSON.stringify({ source: requested, key, id }));
        await rename(temp, result);
      } finally {
        await rm(temp, { force: true });
      }
    }
    if (publish) await deliver(id, requested);
  } finally {
    await release();
  }
}

await main();
