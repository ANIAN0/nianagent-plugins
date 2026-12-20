export const taskOperations = {
  openPage: {
    title: "打开受控网页",
    scope: "global",
    remote: false,
    actionOnly: true,
    action: {
      major: 1,
      title: "打开受控网页",
      resource: "browser",
      effect: "launch",
      unattended: true,
      preflight: "environment",
    },
    input: {
      type: "object",
      properties: {
        url: {
          type: "string",
          title: "网页地址",
          minLength: 1,
          fixed: true,
        },
      },
      required: ["url"],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: {
        page: {
          type: "string",
          title: "页面引用",
          minLength: 1,
        },
      },
      required: ["page"],
      additionalProperties: false,
    },
    timeoutMs: 90000,
  },
  fillField: {
    title: "填写网页输入框",
    scope: "global",
    remote: false,
    actionOnly: true,
    action: {
      major: 1,
      title: "填写网页输入框",
      resource: "browser",
      effect: "write",
      unattended: true,
      preflight: "environment",
    },
    input: {
      type: "object",
      properties: {
        page: {
          type: "string",
          title: "页面引用",
          fromOperation: "openPage",
          minLength: 1,
        },
        label: {
          type: "string",
          title: "标签、占位文字或名称",
          minLength: 1,
          fixed: true,
        },
        text: {
          type: "string",
          title: "填写内容",
          minLength: 1,
        },
      },
      required: ["page", "label", "text"],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: {
        filled: {
          type: "boolean",
        },
      },
      required: ["filled"],
      additionalProperties: false,
    },
    timeoutMs: 90000,
  },
};
