import PageContent from "@/board/web";
import { PluginPage } from "@/workbench/plugin-client";

export const metadata = { title: "Board 消息板 · Moon" };

export default function Page() {
  return (
    <PluginPage title="Board 消息板">
      <PageContent />
    </PluginPage>
  );
}
