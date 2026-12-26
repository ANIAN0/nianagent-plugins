import {
  Compass,
  FolderTree,
  History,
  Layers,
  NotebookPen,
  Package,
  Settings,
} from "lucide-react"

export type SkillRow = {
  id: string
  name: string
  slug: string
  version?: number
  history?: string
  description?: string
  origin?: string
  revision?: string
  subdir?: string
  source: string
}

export type SkillPrefs = {
  revision: number
  tags: Record<string, string[]>
  presets: Record<string, string[]>
}

export type SkillActivity = {
  resumable?: boolean
  id: string
  time: string
  action: string
  entry: string
  target: string
  outcome: string
  reason: string
}

export type MarketRow = {
  name: string
  source: string
  url: string
}

export type SkillCatalog = {
  globalDirectory: string
  authored: SkillRow[]
  external: SkillRow[]
  authoredError: string
  externalError: string
}

export type SkillInstall = {
  projectId: string
  name: string
  error: string
  items: {
    name: string
    libraryId: string
    path: string
    resolved: string
    state: string
    location: string
  }[]
}

export type ImportPreview = {
  issues: string[]
  previewId: string
  candidates: {
    key: string
    slug: string
    subdir: string
    name: string
    description: string
  }[]
}

export const THEME_KEY = "moon-notes-theme"

export const navigationGroups = [
  {
    label: "Skill 库",
    items: [
      { id: "authored", title: "自建 Skill", icon: NotebookPen },
      { id: "external", title: "外部 Skill", icon: Package },
    ],
  },
  {
    label: "Skill 管理",
    items: [
      { id: "import", title: "发现与导入", icon: Compass },
      { id: "positions", title: "项目安装情况", icon: FolderTree },
      { id: "distribute", title: "分发与预设", icon: Layers },
    ],
  },
  {
    label: "工作台",
    items: [
      { id: "activity", title: "活动记录", icon: History },
      { id: "settings", title: "库设置", icon: Settings },
    ],
  },
]

export const sections = navigationGroups.flatMap((group) => group.items)

export const ACTION_LABELS: Record<string, string> = {
  import: "外部入库",
  update: "外部更新",
  link: "创建链接",
  unlink: "解除链接",
  publish: "更新共享源",
  source: "收入外部库",
  delete: "删除条目",
  export: "导出条目",
  takeover: "迁移为链接",
}

export const BROKEN_STATES = new Set([
  "broken",
  "missing",
  "missingManifest",
  "unreadable",
])

export function matchesFilterQuery(
  row: SkillRow,
  tags: string[],
  searchTerm: string
) {
  if (!searchTerm) return true
  return [row.name, row.slug, row.description, row.origin, row.subdir, ...tags]
    .join(" ")
    .toLowerCase()
    .includes(searchTerm)
}
