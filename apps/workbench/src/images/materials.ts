import type { Item } from "./model"
import { layers } from "./generation"
export const checksum = async (b: Uint8Array) =>
  Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(b))),
    (v) => v.toString(16).padStart(2, "0")
  ).join("")
export function materialInfo(i: Item) {
  const f = i.fields,
    training = i.kind === "training"
  return {
    schema_version: "1.1",
    taskId: i.id,
    currentProject: i.meta?.project ?? f.project,
    currentScene: i.meta?.scene ?? f.scene,
    recordId: i.id,
    kind: training ? "training" : "generation",
    tool:
      f.tool ||
      (["GPT", "Gemini"].includes(f.provider)
        ? f.provider + " 网页"
        : "人像work"),
    platform: training ? f.platform : f.provider,
    recipeId: f.recipe,
    recipeVersion: f.recipeRev,
    characterId: f.character,
    promptId: f.promptId,
    batch: f.batch,
    configId: f.config,
    datasets: f.sets,
    modelId: f.modelId,
    model: f.modelPath || f.model,
    adapters: training
      ? undefined
      : layers(f)
          .filter((a) => !a.off)
          .map((a) => ({
            id: a.id,
            file: a.file,
            weight: a.weight,
            sha256: a.hash,
            checkpoint: a.checkpoint,
          })),
    inputs: i.photos.map((p, n) => ({
      index: n + 1,
      assetId: p.src,
      role: p.role,
    })),
  }
}
export function experimentSummary(m: Record<string, unknown>) {
  const device = m.hardware as { gpu_name?: string },
    params = m.params as { steps?: number }
  return [
    m.run_id,
    device?.gpu_name,
    m.precision,
    params?.steps && params.steps + " 步",
    m.timestamp,
  ]
    .filter(Boolean)
    .join(" · ")
}
export const filename = (s: string) => s.split(/[\\/]/).pop() || ""
export async function verifyArtifacts(
  files: File[],
  m: { artifacts?: { path: string; sha256: string }[] },
  root: string
) {
  if (!m.artifacts) return
  if (!Array.isArray(m.artifacts) || !m.artifacts.length)
    throw Error("结果清单缺少文件")
  for (const a of m.artifacts) {
    if (!a.path || !a.sha256 || a.path.includes(".."))
      throw Error("结果清单缺少路径或校验值")
    const found = files.filter(
      (f) => (f.webkitRelativePath || f.name) === root + a.path
    )
    if (
      found.length !== 1 ||
      (await checksum(new Uint8Array(await found[0].arrayBuffer()))) !==
        a.sha256
    )
      throw Error("结果文件缺失或校验失败 " + a.path)
  }
}
