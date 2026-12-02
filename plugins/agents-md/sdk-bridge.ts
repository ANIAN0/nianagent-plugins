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
export const AlertDialog = component("AlertDialog");
export const AlertDialogAction = component("AlertDialogAction");
export const AlertDialogCancel = component("AlertDialogCancel");
export const AlertDialogContent = component("AlertDialogContent");
export const AlertDialogDescription = component("AlertDialogDescription");
export const AlertDialogFooter = component("AlertDialogFooter");
export const AlertDialogHeader = component("AlertDialogHeader");
export const AlertDialogTitle = component("AlertDialogTitle");
export const AlertTitle = component("AlertTitle");
export const Button = component("Button");
export const ButtonPrimitive = component("ButtonPrimitive");
export const Checkbox = component("Checkbox");
export const Dialog = component("Dialog");
export const DialogContent = component("DialogContent");
export const DialogFooter = component("DialogFooter");
export const DialogHeader = component("DialogHeader");
export const DialogTitle = component("DialogTitle");
export const DropdownMenu = component("DropdownMenu");
export const DropdownMenuContent = component("DropdownMenuContent");
export const DropdownMenuItem = component("DropdownMenuItem");
export const DropdownMenuSeparator = component("DropdownMenuSeparator");
export const DropdownMenuTrigger = component("DropdownMenuTrigger");
export const Empty = component("Empty");
export const EmptyContent = component("EmptyContent");
export const EmptyHeader = component("EmptyHeader");
export const EmptyTitle = component("EmptyTitle");
export const Input = component("Input");
export const MarkdownEditor = component("MarkdownEditor");
export const ReadOnlyPatch = component("ReadOnlyPatch");
export const Select = component("Select");
export const SelectContent = component("SelectContent");
export const SelectItem = component("SelectItem");
export const SelectTrigger = component("SelectTrigger");
export const SelectValue = component("SelectValue");
export const Skeleton = component("Skeleton");
export const Table = component("Table");
export const TableBody = component("TableBody");
export const TableCell = component("TableCell");
export const TableCellText = component("TableCellText");
export const TableHead = component("TableHead");
export const TableHeader = component("TableHeader");
export const TableRow = component("TableRow");
export const Tabs = component("Tabs");
export const TabsContent = component("TabsContent");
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
export const profileLocalStorage: PluginWebSDK["host"]["storage"] = {
  getItem: (key) => getSdk().host.storage.getItem(key),
  setItem: (key, value) => getSdk().host.storage.setItem(key, value),
};
