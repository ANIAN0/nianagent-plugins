import { SkillLibrary } from "@/skills/library-page"
import { SkillWorkbench } from "@/skills/skill-workbench"

export const metadata = { title: "Skill 工作台 · Moon" }

export default async function SkillsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const params = await searchParams
  const view = typeof params.view === "string" ? params.view : "authored"
  const search = typeof params.q === "string" ? params.q : ""
  const onlyUntagged = params.untagged === "1"
  if (typeof params.id === "string" || params.new === "1") {
    const back = new URLSearchParams({ view })
    if (search) back.set("q", search)
    if (onlyUntagged) back.set("untagged", "1")
    return (
      <SkillWorkbench
        startCreating={params.new === "1" && !params.id}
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
    <SkillLibrary view={view} search={search} onlyUntagged={onlyUntagged} />
  )
}
