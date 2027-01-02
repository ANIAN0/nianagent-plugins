import { redirect } from "next/navigation"
import { decodeMoonContext } from "@/workbench/page-context"
import { sessionPath } from "@/sessions/session-path"
import { SessionWorkbench } from "@/sessions/SessionWorkbench"

export default async function SessionsPage({
  searchParams,
}: {
  searchParams: Promise<{ moonContext?: string; workbenchPid?: string }>
}) {
  const { moonContext, workbenchPid } = await searchParams
  const id = decodeMoonContext(moonContext)?.sessionId
  if (typeof id === "string" && /^[a-zA-Z0-9:_-]{8,160}$/.test(id)) {
    const binding = workbenchPid ? "?workbenchPid=" + encodeURIComponent(workbenchPid) : ""
    redirect(sessionPath(id) + binding)
  }
  return <SessionWorkbench />
}
