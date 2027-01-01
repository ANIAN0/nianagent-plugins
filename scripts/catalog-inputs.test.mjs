import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { JSON_SCHEMA, load } from "js-yaml";
import { catalogChanges } from "./catalog-inputs.mjs";

const read = (name) => readFile(new URL("../" + name, import.meta.url), "utf8");
const index = JSON.parse(await read("moon.plugins.json"));
const lock = load(await read("pnpm-lock.yaml"), { schema: JSON_SCHEMA });
const workbench = "apps/workbench";
const decide = "packages/plugin-apps/decide";
const memos = "packages/plugin-apps/memos";
const targets = [...index.packages, ...index.backends, workbench];

function affected(changes, before = lock, roots = {}) {
  const changed = catalogChanges({ changes, before, after: lock, ...roots });
  return targets.filter((dir) => changed(dir));
}

test("新增独立 Decide 及其空锁文件条目，只构建 Decide", () => {
  const before = structuredClone(lock);
  delete before.importers[decide];
  assert.deepEqual(affected([
    "README.md", "moon.plugins.json", "pnpm-lock.yaml", decide + "/native/main.go",
  ], before), [decide]);
});

test("Memos 引入已有依赖，不重建共用该依赖的工作台或 Memos 前端", () => {
  const before = structuredClone(lock);
  delete before.importers[memos].devDependencies["js-yaml"];
  assert.deepEqual(affected(["pnpm-lock.yaml"], before), [memos]);
});

test("发布脚本、测试及其工具依赖不改变制品", () => {
  const before = structuredClone(lock);
  delete before.importers["."].devDependencies["js-yaml"];
  assert.deepEqual(affected([
    "scripts/build-catalog.mjs", "scripts/catalog-inputs.mjs", "scripts/catalog-inputs.test.mjs",
    "scripts/workbench-inputs.mjs", "package.json", "pnpm-lock.yaml",
  ], before, { oldRoot: {}, newRoot: { scripts: { check: "node --test" }, devDependencies: {} } }), []);
});

test("共享源码按工作区链接及相对引用传播，运行时依赖不参与构建", () => {
  const kit = affected(["packages/plugin-app-kit/src/tools.mjs"]);
  assert.ok(kit.includes(decide) && kit.includes(memos) && kit.includes(workbench));
  assert.ok(!kit.includes("packages/plugin-apps/task-scripts"));
  assert.deepEqual(affected(["packages/plugin-apps/board/host.mjs"]), ["packages/plugin-apps/board"]);
  assert.deepEqual(affected(["scripts/build-plugin-app.mjs"]), index.backends);
});

test("间接依赖的内容变更只传递给使用者", () => {
  const before = structuredClone(lock);
  const yaml = lock.importers[memos].devDependencies["js-yaml"].version;
  const argparse = lock.snapshots["js-yaml@" + yaml].dependencies.argparse;
  before.packages["argparse@" + argparse].resolution.integrity = "previous";
  const changed = affected(["pnpm-lock.yaml"], before);
  assert.ok(changed.includes(memos) && changed.includes(workbench));
  assert.ok(!changed.includes(decide));
});

test("SDK 附件和共享样式只影响引用它们的包", () => {
  const sdk = lock.importers["plugins/memos"].devDependencies["@moon/plugin-sdk"].version;
  const tarball = sdk.slice("file:".length).split("(")[0];
  const changed = affected([tarball]);
  assert.ok(changed.includes("plugins/memos") && !changed.includes(decide));
  const style = catalogChanges({ changes: ["packages/plugin-style/theme.css"], before: lock, after: lock });
  assert.ok(style("plugins/memos", { sharedStyle: true }));
  assert.ok(style("plugins/board", { sharedStyle: true }));
  assert.equal(style("plugins/git-repos", { manifestOnly: true }), undefined);
});

test("公共安装设置变更不能沿用旧构建", () => {
  const before = structuredClone(lock);
  before.settings.autoInstallPeers = !before.settings.autoInstallPeers;
  assert.deepEqual(affected(["pnpm-lock.yaml"], before), targets);
});
