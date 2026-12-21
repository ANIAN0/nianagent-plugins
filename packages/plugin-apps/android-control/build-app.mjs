import { business } from "./business.mjs"
import { declareNamedTools } from "@moon/plugin-app-kit/named-tools.mjs";
import { androidControlOperations } from "./contract.mjs";
import { observeInputSchema, actInputSchema } from "./tool-result.mjs";

const tools = declareNamedTools("android", [
  {
    name: "android_observe",
    description:
      "只读观察安卓设备：列出设备(list-devices)、读取设备与前台应用信息(device-info)、屏幕截图(screenshot)、解析可交互无障碍控件树(ui-tree，返回 @e1/@e2 引用与坐标)及应用列表(list-apps)。",
    inputSchema: observeInputSchema,
    annotations: { readOnlyHint: true },
    label: "安卓观察（只读）",
  },
  {
    name: "android_act",
    disabledWhenReadOnly: true,
    description:
      "先用 android_observe 的 ui-tree 获取当前控件引用，页面变化后重新观察。通过 scrcpy 控制通道或 ADB 操作安卓设备，发送后重新观察以确认结果，不确定时切勿重复执行：点击(tap，支持 @eN 引用或坐标)、长按(long-press)、滑动(swipe)、滚动(scroll)、输入中文/文本(input-text)、按键(key)、亮/息屏(wake/sleep)、通知栏、启停应用、剪贴板、文件传输以及拉起原生投屏窗口(open-mirror)供人工接管。",
    inputSchema: actInputSchema,
    annotations: { readOnlyHint: false },
    label: "安卓控制（交互）",
  },
]);

export const entry = "app-entry.mjs";
export const operations = {
  ...androidControlOperations,
  ...tools.operations,
  ...business.operations,
};
operations.tool_android_act.timeoutMs = 210000;
operations.tool_android_observe.timeoutMs = 90000;
operations["enable-tcpip"].timeoutMs = 90000;
export const piTools = [...tools.piTools, ...business.piTools];
