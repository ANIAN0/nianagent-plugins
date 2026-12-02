import { createElement, type ComponentProps, type ElementType } from "react";
import type { PluginWebSDK } from "@moon/plugin-sdk";

let current: PluginWebSDK | undefined;
export const bindSdk = (sdk: PluginWebSDK) => {
  current = sdk;
};
export function getSdk() {
  if (!current) throw new Error("插件界面尚未绑定 Moon SDK。");
  return current;
}
const component = (name: keyof PluginWebSDK["ui"]) => (props: ComponentProps<ElementType>) =>
  createElement(getSdk().ui[name], props);
export const Alert = component("Alert");
export const AlertDescription = component("AlertDescription");
export const AlertTitle = component("AlertTitle");
export const Button = component("Button");
export const Field = component("Field");
export const FieldLabel = component("FieldLabel");
export const Input = component("Input");
export const ReadOnlyPatch = component("ReadOnlyPatch");
export const Skeleton = component("Skeleton");
export const Tabs = component("Tabs");
export const TabsList = component("TabsList");
export const TabsTrigger = component("TabsTrigger");
export const callPlugin = <T>(
  _plugin: string,
  operation: string,
  input: object,
  sessionId?: string,
  signal?: AbortSignal,
) => getSdk().call<T>(operation, input, sessionId, signal);
export const notifyToast: PluginWebSDK["host"]["notify"] = (...args) =>
  getSdk().host.notify(...args);
export const pluginsChanged = () => getSdk().host.refresh();
