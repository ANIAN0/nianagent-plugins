import { getSdk } from "./sdk-bridge";
import { createContext, useContext } from "react";
import { callPlugin } from "./sdk-bridge";
import type { ConversationChatTool } from "@moon/plugin-sdk";

export type FileWorkbenchService = {
  call: <T>(
    operation: string,
    input: object,
    sessionId: string,
    signal?: AbortSignal,
  ) => Promise<T>;
  tools: (sessionId: string, signal: AbortSignal) => Promise<ConversationChatTool[]>;
  desktop?: {
    editorPath: (signal: AbortSignal) => Promise<string>;
    exportFile: (path: string, name: string) => Promise<string | null>;
    open: (path: string, program: string | null) => Promise<void>;
  };
};
export const fileWorkbenchService: FileWorkbenchService = {
  get desktop() {
    const desktop = getSdk().host.files?.desktop;
    if (!desktop) return undefined;
    return {
      editorPath: async (signal) =>
        JSON.parse((await getSdk().host.readConfiguration(signal))?.configuration || "{}")
          .editorPath || "",
      exportFile: desktop.exportFile,
      open: desktop.open,
    };
  },
  call: async <T>(operation: string, input: object, sessionId: string, signal?: AbortSignal) =>
    (await callPlugin<{ value: T }>("file-workbench", operation, input, sessionId, signal)).value,
  tools: (sessionId, signal) => getSdk().host.files!.tools(sessionId, signal),
};
export const FileWorkbenchServiceContext = createContext(fileWorkbenchService);
export const useFileWorkbenchService = () => useContext(FileWorkbenchServiceContext);
