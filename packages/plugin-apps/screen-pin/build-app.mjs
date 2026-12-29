import {resourceRefSchema,resourcePurposeSchema,resourceResolutionSchema} from "../../workbench-shared/src/resource-schema.mjs"
import { execFileSync } from "node:child_process"
import { mkdirSync, readdirSync } from "node:fs"
import { join } from "node:path"

export const entry = "host.mjs"
export const operations = {
  resourceResolve: {
    title:"读取截图引用",
    readOnly:true,
    remote:false,
    input:{type:"object",properties:{ref:resourceRefSchema,purpose:resourcePurposeSchema},required:["ref","purpose"],additionalProperties:false},
    output: resourceResolutionSchema,
  },
  triggerCapture: {
    title: "触发截图或贴图动作",
    input: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["capture", "pin", "toggle"] },
      },
      required: [],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: {
        accepted: { type: "boolean" },
        action: { type: "string" },
      },
      required: ["accepted", "action"],
      additionalProperties: false,
    },
    readOnly: false,
    module: "截图贴图",
    remote: false,
    effect: "唤醒原生截图或贴图界面，收到受理回执后返回。",
    example: { action: "capture" },
    condition: "Windows 桌面环境且截图贴图插件已启用。",
    errors: "插件停用、启动失败、界面忙碌或操作未确认。",
  },
}
export const piTools = undefined
export const assets = ["screen-pin.exe"]

export function prepareAssets() {
  if (process.platform !== "win32") throw new Error("截图贴图需要在 Windows 上构建。")
  const source = import.meta.dirname
  const fx = join(process.env.SystemRoot || "C:\\Windows", "Microsoft.NET", "Framework64", "v4.0.30319")
  const files = readdirSync(source).filter(name => name.endsWith(".cs")).sort()
  const output = join(source, "../../../.dev/screen-pin-native")
  mkdirSync(output, { recursive: true })
  const exe = join(output, assets[0])
  const refs = [
    join(fx, "System.dll"),
    join(fx, "System.Windows.Forms.dll"),
    join(fx, "System.Drawing.dll"),
    join(fx, "System.Xml.dll"),
    join(fx, "System.Core.dll"),
    join(fx, "System.IO.Compression.dll"),
    join(fx, "System.Runtime.Serialization.dll"),
    join(fx, "WPF", "UIAutomationClient.dll"),
    join(fx, "WPF", "UIAutomationTypes.dll"),
    join(fx, "WPF", "WindowsBase.dll"),
  ]
  const args = [
    "/nologo",
    "/optimize+",
    "/target:winexe",
    `/out:${exe}`,
    ...refs.map((ref) => `/reference:${ref}`),
    ...files,
  ]

  execFileSync(join(fx, "csc.exe"), args, { cwd: source, windowsHide: true, stdio: "inherit" })
  return { [assets[0]]: exe }
}
