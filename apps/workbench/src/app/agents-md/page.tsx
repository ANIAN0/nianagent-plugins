import PageContent from "@/agents-md/web";
import { PluginPage } from "@/workbench/plugin-client";

export const metadata = { title: "AGENTS.md · Moon" };

export default function Page() {
  return (
    <PluginPage title="AGENTS.md">
      <PageContent />
    </PluginPage>
  );
}
