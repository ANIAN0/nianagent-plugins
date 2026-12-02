import { activate as activateApplication } from "./host.mjs";

export async function activate(host) {
  const application = await activateApplication(host);
  return {
    ...application,
    operations: {
      ...application.operations,
      captureTarget: {
        execute({ sessionId }, context) {
          return { value: application.captureTarget(context, sessionId) };
        },
      },
      tool_open_file: {
        async execute(input, context, signal) {
          const result = await application.requestOpen(input, context, signal);
          return {
            content: [
              {
                type: "text",
                text: result.requested
                  ? `已请求当前客户端预览：${result.path}`
                  : `当前客户端未在前台查看本会话，未发送打开请求：${result.path}`,
              },
            ],
          };
        },
      },
      tool_send_file_link: {
        async execute(input, context, signal) {
          const target = await application.documents.info(input, context, signal);
          signal?.throwIfAborted();
          return {
            content: [{ type: "text", text: `文件链接：${target.requested}` }],
            details: {
              moonDelivery: {
                kind: "file-link",
                version: 1,
                summary: `文件：${target.name} · ${target.requested}`,
                payload: JSON.stringify({ path: target.requested, name: target.name }),
              },
            },
          };
        },
      },
    },
  };
}
