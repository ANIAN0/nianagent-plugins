import { readFile } from "node:fs/promises"
import { inspectStores } from "./src/server/notes/schema.mjs"

const { directories, buildId } = JSON.parse(process.argv[2])
const actual = (await readFile(new URL("./app/.next/BUILD_ID", import.meta.url), "utf8")).trim()
if (buildId !== actual) throw new Error("工作台构建标识不一致。")
process.stdout.write(JSON.stringify(await inspectStores(directories)))
