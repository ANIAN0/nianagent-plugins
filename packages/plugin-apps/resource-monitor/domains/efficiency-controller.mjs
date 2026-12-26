import { monitorOperations } from "../contract.mjs"
import { createClipboardProvider, createLocalSnippetProvider } from "../efficiency.mjs"

export function createEfficiencyDomain({ host, getClipboardLimit }) {
  let library
  const snippetHandlers = Object.fromEntries(
    ["snippetList", "snippetSave", "snippetDelete"].map((name) => [
      name,
      async (input) => {
        library ??= createLocalSnippetProvider(host).catch(() => {
          library = undefined
          throw new Error(
            "常用文本库读取失败，请检查 efficiency-texts.json 后重试。原文件已保留。"
          )
        })
        return (await library)[name](input)
      },
    ])
  )
  const clipboard = createClipboardProvider(host, getClipboardLimit)
  const operations = Object.fromEntries(
    Object.entries({ ...snippetHandlers, ...clipboard.operations }).map(
      ([name, execute]) => [name, { ...monitorOperations[name], execute }]
    )
  )

  return {
    operations,
    captureClipboard: (text) => clipboard.capture(text),
    syncLimit: () => clipboard.syncLimit(),
  }
}
