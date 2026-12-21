import { business } from "./business.mjs"
import { declareNamedTools, shutdownSession } from "@moon/plugin-app-kit/named-tools.mjs";
import { desktopControlOperations } from "./contract.mjs";
import {
  observeInputSchema,
  actInputSchema,
  OBSERVE_COMMANDS,
  ACT_COMMANDS,
} from "./tool-result.mjs";

export const desktopTools = [
  {
    name: "desktop_observe",
    summaryCommands: [...OBSERVE_COMMANDS],
    shareable: true,
    annotations: { readOnlyHint: true },
    description:
      '只读观察桌面窗口与无障碍树（snapshot / find / get / is / screenshot / list-apps / list-windows / list-surfaces / status / permissions / skills）。可读取通知、窗口文本和屏幕敏感内容。界面变化、引用失效或写操作返回后重新观察，核对实际结果。首次使用建议先调用 ["skills", "get", "desktop"] 与 ["skills", "get", "platform"] 了解引用与重试规范。',
    inputSchema: observeInputSchema,
    label: "桌面观察（只读）",
  },
  {
    name: "desktop_act",
    disabledWhenReadOnly: true,
    summaryCommands: [...ACT_COMMANDS],
    shareable: true,
    annotations: { readOnlyHint: false, destructiveHint: true },
    description:
      "先用 desktop_observe 定位当前窗口与元素，界面变化后重新观察。对桌面应用执行受控交互（click / set-value / type / press / scroll / launch / focus-window / wait / batch 等）。受插件安全策略（只读模式、--headed 物理输入、剪贴板、应用启停）守卫。优先使用当前控件引用或明确窗口 ID。1.4.1 支持 Windows 无头 type 和窗口内 mouse-click --window-id 配合 --window-xy。敏感文本单独用 --stdin 和 stdinText，勿放入 batch 或命令行。输入可能未完整送达。批量非事务，逐项核对。提交、删除、发送等操作后重新观察确认，超时、部分成功或未验证时禁止直接重放。",
    inputSchema: actInputSchema,
    label: "桌面控制（交互）",
  },
];
const tools = declareNamedTools("desktop", desktopTools);
for (const operation of Object.values(tools.operations)) operation.timeoutMs = 120000;

export const entry = "app-entry.mjs";
export const operations = {
  ...desktopControlOperations,
  ...tools.operations,
  endChatSession: shutdownSession,
  ...business.operations,
};
export const piTools = [...tools.piTools, ...business.piTools];
