import { matchesWorkbenchProcess } from "@/server/core"
import { SessionWorkbench, ExpiredSession } from "@/sessions/SessionWorkbench"

export default async function SessionDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ workbenchPid?: string | string[] }>
}) {
  const { id } = await params
  if (!matchesWorkbenchProcess((await searchParams).workbenchPid))
    return <ExpiredSession id={id} />
  return <SessionWorkbench initialSessionId={id} />
}
