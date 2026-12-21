import { declareOperationTools } from "@moon/plugin-app-kit/named-tools.mjs"
import { monitorOperations } from "./contract.mjs"

export const agentTools = declareOperationTools("record", [
  {
    name: "moon_ext__resource-monitor__character_save",
    sharedName: "character_save",
    target: "characterSave",
    label: monitorOperations.characterSave.title,
    description:
      "新建、复制或编辑自定义桌宠。可通过 prompts 按动作 ID 写入提示词，使用 mode=edit 编辑已有角色。",
    inputSchema: monitorOperations.characterSave.input,
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "moon_ext__resource-monitor__character_upload_asset",
    sharedName: "character_upload_asset",
    target: "characterUploadAsset",
    label: monitorOperations.characterUploadAsset.title,
    description:
      "上传已生成的角色素材。新角色先用 character_save 保存角色，再上传素材。data 为文件原始字节的 Base64；动作图像需符合角色画布和帧数。",
    inputSchema: monitorOperations.characterUploadAsset.input,
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
])
