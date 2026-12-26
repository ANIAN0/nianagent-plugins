import { SkillLibrary } from "@/skills/library-page"
import { SkillWorkbench } from "@/skills/skill-workbench"

export const metadata = { title: "Skill 工作台 · Moon" }

function decodeMoonContext(
  raw: string | string[] | undefined
): Record<string, unknown> | null {
  if (typeof raw !== "string" || !raw.trim()) return null
  try {
    const parsed = JSON.parse(
      Buffer.from(raw, "base64url").toString("utf8")
    ) as unknown
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

export default async function SkillsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const params = await searchParams
  const ctx =
    params.id || params.inspect || params.new === "1"
      ? null
      : decodeMoonContext(params.moonContext)
  const ctxId =
    typeof ctx?.id === "string"
      ? ctx.id
      : typeof ctx?.skillId === "string"
        ? ctx.skillId
        : ""
  const ctxView = typeof ctx?.view === "string" ? ctx.view : ""
  const ctxSearch = typeof ctx?.search === "string" ? ctx.search : ""

  const explicitId = typeof params.id === "string" ? params.id : ""
  const explicitInspect =
    typeof params.inspect === "string" ? params.inspect : ""
  const targetId = explicitId || (!ctxId.startsWith("external--") ? ctxId : "")
  const inspectId =
    explicitInspect || (ctxId.startsWith("external--") ? ctxId : "")

  const view =
    typeof params.view === "string"
      ? params.view
      : ctxView || (inspectId.startsWith("external--") ? "external" : "authored")
  const search = typeof params.q === "string" ? params.q : ctxSearch
  const onlyUntagged = params.untagged === "1"

  if (targetId || params.new === "1") {
    const back = new URLSearchParams({ view })
    if (search) back.set("q", search)
    if (onlyUntagged) back.set("untagged", "1")
    return (
      <SkillWorkbench
        initialSkillId={targetId}
        startCreating={params.new === "1" && !targetId}
        initialName={
          params.new === "1" && typeof params.name === "string"
            ? params.name
            : ""
        }
        libraryHref={"/skills?" + back}
      />
    )
  }
  return (
    <SkillLibrary
      view={view}
      search={search}
      onlyUntagged={onlyUntagged}
      initialInspectId={inspectId}
    />
  )
}
