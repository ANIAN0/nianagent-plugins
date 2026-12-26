import type { PluginWebModule, PluginWebSDK } from "@moon/plugin-sdk"
import { createCharacterPage } from "./character-page"
import { createSettingsPage } from "./settings-page"
import { createSnippetPage } from "./snippet-page"
import "./scope.css"

export default function createPlugin(sdk: PluginWebSDK): PluginWebModule {
  const SettingsPage = createSettingsPage(sdk)
  const CharacterPage = createCharacterPage(sdk)
  const SnippetPage = createSnippetPage(sdk)

  return {
    apiVersion: 1,
    id: sdk.pluginId,
    pages: [
      { id: "pet-settings", component: SettingsPage },
      { id: "pet-characters", component: CharacterPage },
      { id: "pet-snippets", component: SnippetPage },
    ],
  }
}
