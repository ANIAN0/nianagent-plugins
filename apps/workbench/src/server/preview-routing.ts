export {
  classifyPreviewPath,
  previewBridgePath,
} from "./notes/preview-path.mjs"

export const previewPathHeader = "x-moon-preview-path"
export const previewHostHeader = "x-moon-preview-host"
export const previewContentRoute = "/api/v2/preview/content"

export function creatorPreviewId(host: string | null, port: number) {
  const match = /^creator-([0-9a-f]{32})\.localhost:(\d+)$/.exec(host ?? "")
  return match && Number(match[2]) === port ? match[1] : null
}
