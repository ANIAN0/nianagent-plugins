import { readFile } from "node:fs/promises"
import { join } from "node:path"

export const topics = {
  overview: "操作原则",
  api: "本机 API 与分页",
  library: "图库与素材身份",
  review: "审片与连拍比较",
  develop: "摄影后期参考",
  import: "导入与重复请求",
  organize: "整理与保留用户编辑",
  archive: "历史照片归档",
  troubleshooting: "故障与恢复",
}

export async function guide({ topic = "overview" }) {
  if (!Object.hasOwn(topics, topic))
    throw new Error("未知主题，请用 eagle_help({}) 查看目录")
  const text = await readFile(
    join(import.meta.dirname, "guides", topic + ".md"),
    "utf8"
  ).catch(() => {
    throw new Error("指引文件缺失，请重新安装 Eagle 插件")
  })
  return {
    result: { topic, text, ...(topic === "overview" ? { topics } : {}) },
  }
}
