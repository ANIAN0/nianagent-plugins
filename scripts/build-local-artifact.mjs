import { mkdir, mkdtemp, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { packagePlugin, root } from "./package-plugin.mjs";

const [id, role = "plugin"] = process.argv.slice(2);
if (!/^[a-z][a-z0-9-]{0,63}$/.test(id || "") || !["plugin", "backend"].includes(role))
  throw new Error("用法：pnpm release:artifact <插件 ID> [backend]");
const index = JSON.parse(await readFile(join(root, "moon.plugins.json"), "utf8"));
const backend = role === "backend";
const source = (backend ? "packages/plugin-apps/" : "plugins/") + id;
const entries = backend
  ? [...(index.backends ?? []), ...(index.optionalBackends ?? [])]
  : index.packages;
if (!entries.includes(source))
  throw new Error("插件未登记：" + id);
const local = join(root, ".dev", "artifacts");
await mkdir(local, { recursive: true });
const output = await mkdtemp(join(local, "local-"));
const result = await packagePlugin(join(root, source), id, backend, {
  tag: basename(output), output,
});
console.log(join(output, result.asset));
