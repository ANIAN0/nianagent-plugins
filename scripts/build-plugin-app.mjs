import { randomUUID } from "node:crypto";
import { copyFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { rolldown } from "rolldown";

const root = resolve(import.meta.dirname, "..");
const id = process.argv[2];
if (!/^[a-z][a-z0-9-]{0,63}$/.test(id || "")) throw new Error("请选择一个已登记插件。");
const catalog = JSON.parse(await readFile(join(root, "moon.plugins.json"), "utf8"));
const entries = [...(catalog.backends ?? []), ...(catalog.optionalBackends ?? []), ...catalog.packages];
const registered = entries.find(
  (entry) => entry === `packages/plugin-apps/${id}` || entry === `plugins/${id}`,
);
if (!registered) throw new Error("插件未登记。");
const source = join(root, registered);
const manifest = JSON.parse(await readFile(join(source, "package.json"), "utf8"));
const configuration = await import(pathToFileURL(join(source, "build-app.mjs")));
if (
  JSON.stringify(manifest.moon.operations) !== JSON.stringify(configuration.operations) ||
  JSON.stringify(manifest.moon.piTools) !== JSON.stringify(configuration.piTools) ||
  JSON.stringify(manifest.moon.contributions?.piTools ?? []) !==
    JSON.stringify((configuration.piTools ?? []).map((tool) => tool.name))
)
  throw new Error("插件操作清单与源码契约不一致。");

const buildId = `${Date.now()}-${randomUUID().slice(0, 12)}`;
const directory = `.moon-builds/${buildId}`;
const stage = join(source, ".moon-builds", `.incoming-${buildId}`);
const marker = join(source, `.moon-ready-${buildId}.tmp`);
const destination = join(source, directory);
let committed = false;
await mkdir(stage, { recursive: true });
try {
  const bundle = await rolldown({
    input: join(source, configuration.entry || "host.mjs"),
    platform: "node",
  });
  try {
    const { output } = await bundle.write({
      file: join(stage, "app.mjs"),
      format: "es",
      codeSplitting: false,
      banner:
        'import { createRequire as moonCreateRequire } from "node:module"; const require = moonCreateRequire(import.meta.url);',
    });
    if (output.length !== 1 || output[0].imports.some((name) => !name.startsWith("node:")))
      throw new Error("后台制品须包含应用及其全部非内置依赖。");
  } finally {
    await bundle.close();
  }
  if (Array.isArray(configuration.assets)) {
    const sources = await configuration.prepareAssets?.();
    for (const asset of configuration.assets) {
      if (!/^(?:[\w.-]+\/)*[\w.-]+$/.test(asset) || asset.split("/").some((part) => part === "." || part === ".."))
        throw new Error("后台资产路径无效。");
      await mkdir(dirname(join(stage, asset)), { recursive: true });
      await copyFile(sources?.[asset] ?? join(source, asset), join(stage, asset));
    }
  }
  await writeFile(join(stage, ".moon-generated"), buildId);
  await rename(stage, destination);
  await writeFile(
    marker,
    JSON.stringify({
      buildId,
      directory,
      app: "app.mjs",
      ...(Array.isArray(configuration.assets) ? { assets: configuration.assets } : {}),
      changedEntries: manifest.moon.cli ? ["app", "cli"] : ["app"],
    }),
    { flag: "wx" },
  );
  await rename(marker, join(source, ".moon-ready.json"));
  committed = true;
} finally {
  await rm(marker, { force: true });
  await rm(stage, { recursive: true, force: true });
  if (!committed) await rm(destination, { recursive: true, force: true });
}
