export const operations = {
  chooseDirectory: {
    title: "选择创作目录",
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
            cancelled: {
              type: "boolean",
            },
            path: {
              type: "string",
            },
          },
          required: ["cancelled", "path"],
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
            cancelled: {
              type: "boolean",
            },
            path: {
              type: "string",
            },
          },
          required: ["cancelled", "path"],
          additionalProperties: false,
        },
      },
      required: ["value"],
      additionalProperties: false,
    },
    effect: "根据用户操作打开本机目录选择器，不登记项目。",
    module: "创作工作台",
    remote: false,
    example: {},
    condition: "从 Moon 打开创作工作台。",
    errors: "目录选择器不可用。",
  },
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
    module: "创作工作台",
    remote: false,
    effect: "读取端口与运行状态。",
    example: {},
    condition: "创作工作台插件已启用。",
    errors: "服务未运行或存储故障。",
  },
}
