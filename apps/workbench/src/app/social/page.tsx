import { SocialWorkbench } from "@/social/social-workbench"
import { PluginPage } from "@/workbench/plugin-client"

export const metadata = { title: "社交媒体管理 · Moon" }

export default function SocialPage() {
  return (
    <PluginPage title="社交媒体管理">
      <SocialWorkbench />
    </PluginPage>
  )
}
