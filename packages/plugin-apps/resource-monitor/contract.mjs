import { efficiencyOperations } from "./efficiency.mjs"

const integer = {
  type: "integer",
  minimum: -1,
  maximum: Number.MAX_SAFE_INTEGER,
}
const sample = {
  type: "object",
  properties: { fps: integer, heap: integer, resources: integer },
  required: ["fps", "heap", "resources"],
  additionalProperties: false,
}

const output = {
  type: "object",
  properties: { value: { type: "boolean" } },
  required: ["value"],
  additionalProperties: false,
}
const enumeration = (...values) => ({ type: "string", enum: values })
const boundedNumber = (minimum, maximum, type = "number") => ({ type, minimum, maximum })
const toggle = { type: "boolean" }
const characterId = { type: "string", maxLength: 64, pattern: "^[a-z0-9][a-z0-9-]{0,63}$" }
const characterCatalog = {
  type: "object", additionalProperties: false, required: ["packs", "issues"],
  properties: {
    packs: { type: "array", items: { type: "object", additionalProperties: true } },
    issues: { type: "array", items: { type: "object", additionalProperties: true } },
  },
}
const characterAsset = {
  type: "object", additionalProperties: false, required: ["url"],
  properties: { url: { type: "string", maxLength: 2_800_000 } },
}
const object = (properties, required = Object.keys(properties)) =>
  ({ type: "object", properties, required, additionalProperties: false })
const string = (maxLength) => ({ type: "string", maxLength })
const writtenPack = object({ pack: { type: "object", additionalProperties: true }, warning: string(200) }, ["pack"])
function characterWrite(title, input, example) {
  return {
    title, input, example, output: writtenPack, documentationOutput: writtenPack,
    module: "桌面浮窗", remote: false, readOnly: false,
    condition: "桌面浮窗插件已启用。",
    effect: "仅写入自定义角色目录，正在使用的该角色会热更新。",
    errors: "角色只读、参数或素材无效、容量不足或原生入口未连接。",
  }
}

const overlayPatch = {
  type: "object",
  additionalProperties: false,
  properties: {
    entryMode: enumeration("button", "pet"),
    activeCharacterId: characterId,
    position: {
      type: "object",
      additionalProperties: false,
      properties: {
        monitorId: { type: "string", maxLength: 128 },
        anchorX: boundedNumber(-2147483648, 2147483647, "integer"),
        anchorY: boundedNumber(-2147483648, 2147483647, "integer"),
        dockSide: enumeration("left", "right"),
        dockMode: enumeration("edge", "free"),
      },
    },
    size: enumeration("sm", "md", "lg"),
    opacity: boundedNumber(0.2, 1),
    edgePeek: toggle,
    roamEnabled: toggle,
    avoidFullscreen: toggle,
    powerSave: enumeration("auto", "on", "off"),
    dnd: toggle,
    muteBubbles: toggle,
    muteSounds: toggle,
    typingBubble: toggle,
    clipboardSource: enumeration("system", "local"),
    clipboardLimit: boundedNumber(10, 100, "integer"),
  },
}
const preferences = {
  type: "object",
  required: ["schemaVersion", "overlay", "characters"],
  additionalProperties: false,
  properties: {
    schemaVersion: { type: "integer", enum: [1] },
    overlay: overlayPatch,
    characters: { type: "object", additionalProperties: true },
  },
}
export const monitorOperations = {
  ...efficiencyOperations,
  characterList: {
    title: "读取角色目录",
    input: { type: "object", properties: {}, additionalProperties: false },
    output: characterCatalog, documentationOutput: characterCatalog,
    module: "资源监视器", remote: false, readOnly: true, effect: "重新检查角色清单和素材。",
    example: {}, condition: "桌面浮窗插件已启用。", errors: "不可用角色作为目录诊断返回。",
  },
  characterMedia: {
    title: "读取页面预览素材",
    input: {
      type: "object", additionalProperties: false, required: ["id", "path"],
      properties: { id: characterId, path: { type: "string", maxLength: 180 } },
    },
    output: characterAsset, documentationOutput: characterAsset,
    module: "资源监视器", remote: false, readOnly: true, effect: "只读当前角色目录中已登记的素材。",
    example: { id: "shima-rin-chibi", path: "preview.webp" },
    condition: "角色包已经过检查。", errors: "角色包或素材不存在、路径未登记或素材已损坏。",
  },
  characterSave: characterWrite("新建、复制或编辑角色", object({
    id: characterId,
    name: string(80),
    copyFrom: characterId,
    mode: enumeration("create", "edit"),
    naturalSize: object({
      width: boundedNumber(32, 1536, "integer"),
      height: boundedNumber(32, 1536, "integer"),
    }),
    stylePrompt: string(4000),
    prompts: { type: "object", additionalProperties: string(2000) },
  }, ["id", "name"]), { id: "my-character", name: "自定义角色" }),
  characterUploadAsset: characterWrite("上传角色基准图、动作或音效", object({
    id: characterId,
    kind: enumeration("reference", "action", "sound"),
    actionId: characterId,
    referenceIndex: boundedNumber(0, 7, "integer"),
    extension: enumeration("png", "webp", "wav"),
    data: string(2_796_204),
  }, ["id", "kind", "extension", "data"]),
  { id: "my-character", kind: "reference", extension: "png", data: "" }),
  characterApply: {
    title: "应用角色到桌面浮窗",
    input: { type: "object", additionalProperties: false, required: ["id"], properties: { id: characterId } },
    output: preferences, documentationOutput: preferences,
    module: "资源监视器", remote: false, effect: "验证待机素材后保存角色并启用桌宠态。",
    example: { id: "moon-rover" }, condition: "原生桌面浮窗已连接。",
    errors: "角色缺失、待机解码失败、原生入口断开或偏好保存失败。",
  },
  frontend: {
    title: "更新浮窗中的主窗口性能",
    input: sample,
    output,
    documentationOutput: output,
    module: "资源监视器",
    remote: false,
    effect: "仅向当前浮窗写入本次采样。",
    example: { fps: 60, heap: 10485760, resources: 42 },
    condition:
      "Windows 桌面插件已启用。fps 为帧率，heap 为 JS 堆字节数，resources 为资源时间条目数；-1 表示不可用。",
    errors: "样本无效、代次过期、插件停用或浮窗退出。",
  },
  prefsGet: {
    title: "读取桌面浮窗偏好",
    input: { type: "object", properties: {}, additionalProperties: false },
    output: preferences,
    documentationOutput: preferences,
    module: "资源监视器",
    remote: false,
    readOnly: true,
    effect: "只读。",
    example: {},
    condition: "桌面浮窗插件已启用。",
    errors: "插件停用或偏好文件格式无效。",
  },
  prefsPatch: {
    title: "更新桌面浮窗偏好",
    input: overlayPatch,
    output: preferences,
    documentationOutput: preferences,
    module: "资源监视器",
    remote: false,
    effect: "保存偏好并向浮窗进程和界面广播。",
    example: { entryMode: "button" },
    condition: "桌面浮窗插件已启用。",
    errors: "参数无效、插件停用或偏好无法保存。",
  },
  prefsMigrate: {
    title: "迁移旧版桌宠偏好",
    input: overlayPatch,
    output: preferences,
    documentationOutput: preferences,
    module: "资源监视器",
    remote: false,
    effect: "仅在浮窗尚无持久化偏好时迁移。",
    example: { size: "lg", position: { dockSide: "left" } },
    condition: "桌面浮窗插件已启用。",
    errors: "参数无效、插件停用或偏好无法保存。",
  },
}
export const characterTools = [
  {
    name: "moon_ext__resource-monitor__character_save",
    label: "桌面浮窗 · 保存角色",
    operation: "characterSave",
    description: "新建、复制或编辑自定义桌宠。可通过 prompts 按动作 ID 写入提示词，使用 mode=edit 编辑已有角色。",
    resource: "record",
    effect: "write",
  },
  {
    name: "moon_ext__resource-monitor__character_upload_asset",
    label: "桌面浮窗 · 上传角色素材",
    operation: "characterUploadAsset",
    description: "上传已生成的角色素材。新角色先用 character_save 保存角色，再上传素材。data 为文件原始字节的 Base64；动作图像需符合角色画布和帧数。",
    resource: "record",
    effect: "write",
  },
]
export const monitorModule = {
  source: "packages/plugin-apps/resource-monitor/host.mjs",
  storage: "overlay-prefs.json",
  responsibility: "管理桌面浮窗，接收主窗口的按需性能采样。",
}
