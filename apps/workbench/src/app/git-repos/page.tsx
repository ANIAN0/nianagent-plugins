import PageContent from "@/git-repos/web";
import { PluginPage } from "@/workbench/plugin-client";

export const metadata = { title: "Git 仓库 · Moon" };

export default function Page() {
  return (
    <PluginPage title="Git 仓库" edgeScroll>
      <PageContent />
    </PluginPage>
  );
}
