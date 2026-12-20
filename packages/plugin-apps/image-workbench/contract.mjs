export const operations = {
  status: {
    title: "读取工作台运行状态",
    input: {
      type: "object",
      properties: {},
      required: [],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: {
        value: {
          type: "object",
          properties: {
            running: {
              type: "boolean",
              description: "工作台是否运行",
            },
            url: {
              type: "string",
              description: "仅 loopback 的工作台地址",
            },
            port: {
              type: "integer",
              description: "配置端口",
              minimum: 1024,
              maximum: 65535,
            },
            revision: {
              type: "integer",
              description: "配置版本",
              minimum: 0,
            },
            issue: {
              type: "string",
              description: "监听错误",
            },
            logIssue: {
              type: "string",
              description: "日志写入故障",
            },
          },
          required: ["running", "url", "port", "revision", "issue", "logIssue"],
          additionalProperties: false,
        },
      },
      required: ["value"],
      additionalProperties: false,
    },
    documentationOutput: {
      type: "object",
      properties: {
        value: {
          type: "object",
          properties: {
            running: {
              type: "boolean",
              description: "工作台是否运行",
            },
            url: {
              type: "string",
              description: "仅 loopback 的工作台地址",
            },
            port: {
              type: "integer",
              description: "配置端口",
              minimum: 1024,
              maximum: 65535,
            },
            revision: {
              type: "integer",
              description: "配置版本",
              minimum: 0,
            },
            issue: {
              type: "string",
              description: "监听错误",
            },
            logIssue: {
              type: "string",
              description: "日志写入故障",
            },
          },
          required: ["running", "url", "port", "revision", "issue", "logIssue"],
          additionalProperties: false,
        },
      },
      required: ["value"],
      additionalProperties: false,
    },
    module: "Moon 影像工作台",
    remote: false,
    effect: "读取端口与运行状态。",
    example: {},
    condition: "影像工作台插件已启用。",
    errors: "服务未运行或存储故障。",
  },
}
