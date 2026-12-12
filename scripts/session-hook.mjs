// Local hook adapter. Read one lifecycle or ACP update as JSON from stdin.
import { readFileSync } from "node:fs";

const port = Number(process.env.MOON_WORKBENCH_PORT || 19830);
const token = process.env.MOON_WORKBENCH_LINK_TOKEN;
if (!token || !Number.isInteger(port) || port < 1 || port > 65535)
  throw new Error("需要工作台进程凭据和有效的本机端口。");
const event = JSON.parse(readFileSync(0, "utf8"));
const result = await fetch(`http://127.0.0.1:${port}/api/sessions/ingest`, {
  method: "POST",
  redirect: "error",
  signal: AbortSignal.timeout(5000),
  headers: { "content-type": "application/json", "x-moon-workbench-token": token },
  body: JSON.stringify(event),
});
if (!result.ok) throw new Error(`工作台未接受会话事件 (HTTP ${result.status})`);
console.log(JSON.stringify(await result.json()));
