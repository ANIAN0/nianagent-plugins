import { declareNamedTools, shutdownSession } from "@moon/plugin-app-kit/named-tools.mjs";
import { desktopControlOperations } from "./contract.mjs";
import { observeInputSchema, actInputSchema } from "./tool-result.mjs";

const tools = declareNamedTools("desktop", [
  {
    name: "desktop_observe",
    shareable: true,
    annotations: { readOnlyHint: true },
    description:
      '只读观察桌面窗口与无障碍树（snapshot / find / get / is / screenshot / list-apps / list-windows / list-surfaces / status / permissions / skills）。首次使用建议先调用 ["skills", "get", "desktop"] 与 ["skills", "get", "platform"] 了解引用与重试规范。',
    inputSchema: observeInputSchema,
    label: "桌面观察（只读）",
  },
  {
    name: "desktop_act",
    shareable: true,
    annotations: { readOnlyHint: false, destructiveHint: true },
    description:
      "对桌面应用执行受控交互（click / set-value / type / press / scroll / launch / focus-window / wait / batch 等）。受插件安全策略（只读模式、--headed 物理输入、剪贴板、应用启停）守卫。输入敏感文本时优先传 stdinText 并配合 --stdin。",
    inputSchema: actInputSchema,
    label: "桌面控制（交互）",
  },
]);

export const entry = "app-entry.mjs";
export const operations = {
  ...desktopControlOperations,
  ...tools.operations,
  endChatSession: shutdownSession,
};
export const piTools = tools.piTools;
