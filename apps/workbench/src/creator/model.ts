export type Root = {
  rootId: string
  path: string
  name: string
  identity?: string
  projectId?: string
}
export type CreatorProjectOption = {
  projectId: string
  name: string
  available: boolean
}
export type CreatorProjects = {
  available: boolean
  items: CreatorProjectOption[]
  error?: string
}
export type Post = {
  path: string
  md: boolean
  html: boolean
  images: string[]
  revision: string
  extra: string[]
  modified: number
  stale: boolean
}
export type Tree = {
  root: Root
  folders: string[]
  resources: string[]
  posts: Post[]
  identities: Record<string, string>
  issues: string[]
}
export type Rule = { text: string; revision: string }
export const child = (dir: string, name: string) =>
  dir ? dir + "/" + name : name
export const parent = (path: string) => path.split("/").slice(0, -1).join("/")
export const leaf = (path: string) => path.split("/").at(-1) || ""
export const within = (path: string, dir: string) =>
  !dir || path === dir || path.startsWith(dir + "/")
export const reserved = /^(assets|images|resources|templates)$/i

export const lineage = (path: string) => [
  "",
  ...(path
    ? path.split("/").map((_, i, a) => a.slice(0, i + 1).join("/"))
    : []),
]
