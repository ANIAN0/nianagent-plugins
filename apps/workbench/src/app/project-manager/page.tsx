import { connection } from "next/server"
import { activePluginConfig } from "@/server/workbench-modules"
import PageContent from "@/project-manager/web"
import { PluginPage } from "@/workbench/plugin-client"

export const metadata = { title: "项目管理 · Moon" }

export default async function Page() {
  await connection()
  const desktop = Boolean(await activePluginConfig())
  return (
    <PluginPage title="项目管理">
      <PageContent desktop={desktop} />
    </PluginPage>
  )
}
