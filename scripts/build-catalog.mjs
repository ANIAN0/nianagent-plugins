import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { packagePlugin, root, run } from "./package-plugin.mjs";

const tag = process.env.GITHUB_REF_NAME;
if (
  !/^catalog-v\d+\.\d+\.\d+$/.test(tag) ||
  process.platform !== "win32" ||
  process.arch !== "x64"
)
  throw new Error("请在 Windows x64 上从官方插件集标签构建。");
const sourceCommit = run("git", ["rev-parse", "HEAD"]);
if (
  run("git", ["rev-parse", "refs/tags/" + tag + "^{commit}"]) !==
    sourceCommit ||
  run("git", ["status", "--porcelain"])
)
  throw new Error("插件集必须从标签指向的干净提交构建。");
const origin = run("git", ["remote", "get-url", "origin"]).replace(
  /\.git$/,
  "",
);
const releases = join(root, ".dev", "releases");
await mkdir(releases, { recursive: true });
const output = join(releases, tag);
await mkdir(output);
const context = { tag, sourceCommit, origin, output };
const index = JSON.parse(
  await readFile(join(root, "moon.plugins.json"), "utf8"),
);
const catalog = {
  schema: 1,
  tag,
  sourceCommit,
  origin,
  plugins: {},
  backends: {},
};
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
    catalog[group][id] = await packagePlugin(
      join(root, path),
      id,
      backend,
      context,
    );
  }
}
process.env.MOON_CATALOG_TAG = tag;
run("pnpm", ["--filter", "@moon/workbench", "build"], root, true);
const coordinate = JSON.parse(
  await readFile(join(output, "workbench-coordinate.tmp"), "utf8"),
);
if (
  coordinate.tag !== tag ||
  coordinate.sourceCommit !== sourceCommit ||
  catalog.plugins[coordinate.id]
)
  throw new Error("工作台制品坐标与插件集冲突。");
catalog.plugins[coordinate.id] = coordinate;
await unlink(join(output, "workbench-coordinate.tmp"));
await writeFile(
  join(output, tag + ".json"),
  JSON.stringify(catalog, null, 2) + "\n",
  { flag: "wx" },
);
