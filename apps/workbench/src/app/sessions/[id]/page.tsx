import { matchesWorkbenchProcess } from "@/server/core"
import { SessionWorkbench } from "@/sessions/SessionWorkbench"

export default async function SessionDetailPage({
  params, searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ workbenchPid?: string | string[] }>
}) {
  if (!matchesWorkbenchProcess((await searchParams).workbenchPid)) {
    return <p>工作台实例已切换，请从桌面浮窗重新打开会话。</p>
  }
  const { id } = await params
  return <SessionWorkbench initialSessionId={decodeURIComponent(id)} />
}
