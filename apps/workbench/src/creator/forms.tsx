import type { ResourceResolveResult } from "@moon/workbench-shared/resource-ref.mjs"
import { localRequest, receive, confirmTransfer } from "@/workbench/handoff"
import { useIncoming } from "@/workbench/transfer-actions"
import { useEffect, useState, type ReactNode } from "react"
import { Copy, FolderOpen } from "lucide-react"
import { Button } from "@/ui/button"
import { DialogTitle } from "@/ui/dialog"
import { Input } from "@/ui/input"
import {
  child,
  leaf,
  lineage,
  parent,
  within,
  type Root,
  type Rule,
  type Tree,
} from "./model"
import { message, pickDirectory, request } from "./client"

const volatile = new Map<string, string>()
function remember(key: string, value: string | null) {
  if (value === null) volatile.delete(key)
  else volatile.set(key, value)
  try {
    if (value === null) sessionStorage.removeItem(key)
    else sessionStorage.setItem(key, value)
  } catch {}
}
function recall(key: string) {
  if (volatile.has(key)) return volatile.get(key)
  try {
    return sessionStorage.getItem(key)
  } catch {
    return null
  }
}
function Form({
  dirty = false,
  title,
  submit,
  children,
  run,
}: {
  dirty?: boolean
  title: string
  submit: string
  children: ReactNode
  run: () => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  useEffect(() => {
    if (!dirty && !busy) return
    const guard = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener("beforeunload", guard)
    return () => window.removeEventListener("beforeunload", guard)
  }, [dirty, busy])
  return (
    <form
      data-dirty={dirty}
      aria-busy={busy}
      className="creator-form"
      onSubmit={async (e) => {
        e.preventDefault()
        if (busy) return
        setBusy(true)
        setError("")
        try {
          await run()
        } catch (e) {
          setError(message(e))
        } finally {
          setBusy(false)
        }
      }}
    >
      <DialogTitle>{title}</DialogTitle>
      <fieldset className="creator-fields" disabled={busy}>
        {children}
      </fieldset>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <Button type="submit" disabled={busy} className="justify-self-end">
        {busy ? "处理中…" : submit}
      </Button>
    </form>
  )
}

export function SelectRoot({
  root,
  done,
}: {
  root: Root | null
  done: (root: Root) => void
}) {
  const [path, setPath] = useState(root?.path || "")
  const [hint, setHint] = useState("")
  return (
    <Form
      title="选择创作空间"
      submit="打开目录"
      run={async () => {
        done(
          await request<Root>("root", undefined, path.trim(), {
            previous: root?.rootId ?? "",
          })
        )
      }}
    >
      <div className="flex items-center gap-2">
        <Input
          required
          aria-label="创作根目录"
          value={path}
          onChange={(e) => setPath(e.target.value)}
          placeholder="本机创作根目录的绝对路径"
        />
        <Button
          type="button"
          variant="outline"
          onClick={async () => {
            try {
              const dir = await pickDirectory()
              if (dir) setPath(dir)
              setHint("")
            } catch (e) {
              setHint(message(e))
            }
          }}
        >
          <FolderOpen />
          浏览
        </Button>
      </div>
      <p className="text-muted-foreground">
        {hint || "直接使用本地文件。目录改名、移动和规范编辑会写入磁盘。"}
      </p>
      <p className="text-muted-foreground">
        若已共享 MCP 读取权限，获授权的 Agent
        可读取当前空间的本机路径、规范和文稿。切换后授权随空间生效。
      </p>
    </Form>
  )
}

export function Rules({
  tree,
  path,
  done,
}: {
  tree: Tree
  path: string
  done: () => void
}) {
  const [at, setAt] = useState(path)
  return (
    <RuleEditor
      key={at}
      tree={tree}
      path={path}
      at={at}
      setAt={setAt}
      done={done}
    />
  )
}

function RuleEditor({
  tree,
  path,
  at,
  setAt,
  done,
}: {
  tree: Tree
  path: string
  at: string
  setAt: (p: string) => void
  done: () => void
}) {
  const key = "creator:rules:" + JSON.stringify([tree.root.rootId, at])
  const [id] = useState(tree.identities[at])
  const [draft, setDraft] = useState<{ file: Rule; text: string }>()
  const [disk, setDisk] = useState<Rule>()
  const [error, setError] = useState("")
  const [attempt, setAttempt] = useState(0)
  const dirty = !!draft && draft.text !== draft.file.text
  function change(file: Rule, text: string) {
    remember(
      key,
      text === file.text
        ? null
        : JSON.stringify({ revision: file.revision, text })
    )
    setDraft({ file, text })
  }
  const rootId = tree.root.rootId
  useEffect(() => {
    let alive = true
    request<Rule>("rules", { rootId }, at)
      .then((file) => {
        if (!alive) return
        setError("")
        const raw = recall(key)
        const local = raw ? JSON.parse(raw) : null
        if (
          local &&
          local.revision !== file.revision &&
          local.text !== file.text
        )
          setDisk(file)
        else setDisk(undefined)
        setDraft({ file, text: local?.text ?? file.text })
      })
      .catch((e) => {
        if (alive) setError(message(e))
      })
    return () => {
      alive = false
    }
  }, [rootId, at, key, attempt])
  return (
    <Form
      dirty={dirty}
      title="AGENTS.md"
      submit="保存当前规范"
      run={async () => {
        if (!draft || !id) throw new Error("请重新选择有效目录。")
        if (disk) throw new Error("请先核对磁盘版本。")
        try {
          await request("rules", tree.root, at, {
            id,
            text: draft.text,
            revision: draft.file.revision,
          })
        } catch (e) {
          setAttempt((v) => v + 1)
          throw e
        }
        remember(key, null)
        done()
      }}
    >
      <div className="flex flex-wrap gap-1">
        {lineage(path).map((dir) => (
          <Button
            type="button"
            key={dir}
            title={dir}
            className="max-w-full"
            variant={dir === at ? "secondary" : "ghost"}
            onClick={() => {
              if (!dirty || window.confirm("保留草稿并切换规范？")) setAt(dir)
            }}
          >
            <span className="truncate">{leaf(dir) || tree.root.name}</span>
          </Button>
        ))}
      </div>
      {error && <p role="alert">{error}</p>}
      {disk && (
        <details open>
          <summary>磁盘版本已变化，请核对后再保存</summary>
          <textarea readOnly rows={6} aria-label="磁盘版本" value={disk.text} />
          <Button
            type="button"
            onClick={() => {
              change(disk, draft?.text ?? "")
              setDisk(undefined)
            }}
          >
            保留草稿并基于此版本编辑
          </Button>
        </details>
      )}
      {draft ? (
        <textarea
          aria-label="规范正文"
          rows={15}
          value={draft.text}
          placeholder="此层尚未设置规范，保存后创建 AGENTS.md"
          onChange={(e) => change(draft.file, e.target.value)}
        />
      ) : (
        !error && "正在读取…"
      )}
      <Button
        type="button"
        variant="ghost"
        onClick={() => {
          if (dirty && !window.confirm("放弃草稿，重新读取磁盘版本？")) return
          remember(key, null)
          setDraft(undefined)
          setDisk(undefined)
          setAttempt((v) => v + 1)
        }}
      >
        重新读取
      </Button>
    </Form>
  )
}

function Folders({
  tree,
  dir,
  set,
  skip,
}: {
  tree: Tree
  dir: string
  set: (p: string) => void
  skip?: string
}) {
  return (
    <select
      aria-label="目标目录"
      value={dir}
      onChange={(e) => set(e.target.value)}
    >
      {tree.folders
        .filter((p) => !skip || !within(p, skip))
        .map((p) => (
          <option key={p} value={p}>
            {p || tree.root.name}
          </option>
        ))}
    </select>
  )
}

export function Manage({
  tree,
  path,
  done,
}: {
  tree: Tree
  path: string
  done: (path: string) => void
}) {
  const [initial] = useState(tree)
  const post = initial.posts.some((p) => p.path === path)
  const [action, setAction] = useState(post ? "rename" : "create")
  const [name, setName] = useState(post ? leaf(path) : "")
  const [dir, setDir] = useState(parent(path))
  const labels: Record<string, string> = {
    create: "新建目录",
    rename: "重命名",
    move: "移动",
  }
  const target =
    action === "move"
      ? child(dir, leaf(path))
      : child(action === "create" ? path : parent(path), name.trim())
  return (
    <Form
      title="管理目录"
      submit={labels[action]}
      run={async () => {
        if (action !== "move" && (!name.trim() || /[\\/]/.test(name)))
          throw new Error("请输入单个目录名。")
        await request("folders", tree.root, path, {
          action,
          target,
          id: initial.identities[path],
          parentId: initial.identities[parent(target)],
          post,
        })
        done(post ? parent(target) : target)
      }}
    >
      <p>{path || tree.root.path}</p>
      <div className="flex flex-wrap gap-1">
        {Object.entries(labels)
          .filter(([key]) => (key === "create" ? !post : !!path))
          .map(([key, label]) => (
            <Button
              key={key}
              type="button"
              variant={key === action ? "secondary" : "ghost"}
              onClick={() => {
                setAction(key)
                setName(key === "create" ? "" : leaf(path))
              }}
            >
              {label}
            </Button>
          ))}
      </div>
      {action === "move" ? (
        <Folders tree={initial} dir={dir} set={setDir} skip={path} />
      ) : (
        <Input
          required
          aria-label="目录名"
          value={name}
          placeholder="账号或系列名称"
          onChange={(e) => setName(e.target.value)}
        />
      )}
      <p className="text-muted-foreground">
        {action === "create"
          ? "同时创建 AGENTS.md"
          : (action === "move" ? "移动后将采用新路径下的规范。" : "") +
            "目标目录 " +
            target}
      </p>
    </Form>
  )
}

export function Task({ tree, path }: { tree: Tree; path: string }) {
  const [initial] = useState(tree)
  const post = initial.posts.some((p) => p.path === path)
  const [dir, setDir] = useState(path)
  const keyFor = (p: string) =>
    "creator:task:" + JSON.stringify([tree.root.rootId, p])
  const [brief, setBrief] = useState(() => recall(keyFor(path)) ?? "")
  const [copied, setCopied] = useState(false)
  const incoming = useIncoming()
  const [pending, start] = useState(false)
  const [problem, report] = useState("")
  const [skills, setSkills] = useState<{ id: string; name: string }[]>([])
  const [skill, choose] = useState("")
  const [media, setMedia] = useState<ResourceResolveResult[]>([])
  const [receipt, setReceipt] = useState<Awaited<ReturnType<typeof receive>>>()
  async function addResource(mode: "pick" | "skills" | "receive") {
    start(true)
    report("")
    try {
      if (mode === "skills") {
        const data = await localRequest<{
          items: typeof skills
          warning: string
        }>("resources", { op: "skills" })
        setSkills(data.items)
        if (!data.items.some((row) => row.id === skill)) choose("")
        setCopied(false)
        report(data.warning || (!data.items.length ? "暂无技能" : ""))
        return
      }
      const transfer = mode === "receive" ? await receive("creator") : undefined
      if (transfer?.projectId && transfer.projectId !== tree.root.projectId)
        throw new Error("请先切换到目标项目。")
      const items = await localRequest<ResourceResolveResult[]>(
        "resources",
        transfer
          ? { op: "resolve", resources: transfer.resources }
          : { op: "pick", target: "creator" }
      )
      const bad = items.filter(
        (r) => !r.path || !["available", "moved"].includes(r.status)
      )
      if (bad.length)
        throw new Error(
          "素材不可用：" +
            bad.map((r) => r.ref.snapshot?.title || r.ref.id).join("、")
        )
      setMedia((prev) =>
        Array.from(
          new Map([...prev, ...items].map((r) => [r.ref.id, r])).values()
        )
      )
      if (transfer) setReceipt(transfer)
      setCopied(false)
    } catch (e) {
      report(message(e))
    } finally {
      start(false)
    }
  }
  const instruction = [
    "创作根目录 " + tree.root.path,
    ...(tree.root.projectId ? ["关联项目 ID " + tree.root.projectId] : []),
    (post ? "修改作品 " : "在此目录下新建独立作品 ") + (dir || "."),
    brief.trim(),
    ...(skill
      ? [
          "使用技能 " +
            skills.find((row) => row.id === skill)?.name +
            " (" +
            skill +
            ")",
        ]
      : []),
    ...media.map((r) => "只读参考素材 " + r.path),
    "在创作根目录内依次阅读下列规范，缺失可跳过。",
    ...lineage(dir).map((p) => child(p, "AGENTS.md")),
    "参考同系列作品及模板。先写 content.md，再制作静态 index.html，使用本篇 assets/ 下的相对路径。图文用 data-page 分页，检查溢出后在作品目录导出到 images/。长文可连续排版。不要覆盖无关文件。",
    "有创作工作台工具时，用 creator-workbench__read 的 list_catalog 确认目录，图文用 creator-workbench__run 的 export 导出。向对应入口传 {} 查目录，传 {operation, help:true} 查参数。",
    "当前 rootId 为 " +
      tree.root.rootId +
      "。若目录已切换请停止，未经明确同意不替换已有图片。",
    "没有创作工具时请直接读取本地规范。若已安装独立 CLI，可在作品目录运行 creator export index.html。",
  ].join("\n")
  return (
    <Form
      dirty={pending || (!copied && !!(brief || media.length || skill))}
      title="交给 Agent"
      submit={copied ? "已复制" : "复制任务说明"}
      run={async () => {
        if (pending) throw new Error("请等待资源读取完成。")
        if (media.length) {
          const current = await localRequest<ResourceResolveResult[]>(
            "resources",
            { op: "resolve", resources: media.map((r) => r.ref) }
          )
          if (
            current.some(
              (r, i) =>
                !r.path ||
                r.path !== media[i].path ||
                !["available", "moved"].includes(r.status)
            )
          )
            throw new Error("素材已变化，请重新选择。")
        }
        await request("validate", tree.root, dir, {
          id: initial.identities[dir],
          post,
        })
        try {
          await navigator.clipboard.writeText(instruction)
          setCopied(true)
        } catch {
          throw new Error("剪贴板不可用，请手动复制上方说明。")
        }
        if (receipt) {
          await confirmTransfer(receipt)
          setReceipt(undefined)
        }
      }}
    >
      {!post && (
        <Folders
          tree={initial}
          dir={dir}
          set={(p) => {
            setBrief(recall(keyFor(p)) ?? brief)
            remember(keyFor(p), recall(keyFor(p)) ?? brief)
            setDir(p)
            setCopied(false)
          }}
        />
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          disabled={pending}
          onClick={() => void addResource("pick")}
        >
          选择媒体
        </Button>
        <Button
          type="button"
          disabled={pending}
          onClick={() => void addResource("skills")}
        >
          读取技能
        </Button>
        {incoming && !receipt && (
          <Button
            type="button"
            disabled={pending}
            onClick={() => void addResource("receive")}
          >
            接收社媒素材
          </Button>
        )}
        {pending && <span role="status">正在读取…</span>}
      </div>
      {problem && <p role="alert">{problem}</p>}
      {skills.length > 0 && (
        <select
          aria-label="参考技能"
          value={skill}
          onChange={(e) => {
            choose(e.target.value)
            setCopied(false)
          }}
        >
          <option value="">不指定技能</option>
          {skills.map((row) => (
            <option key={row.id} value={row.id}>
              {row.name}
            </option>
          ))}
        </select>
      )}
      {media.map((row) => (
        <Button
          type="button"
          variant="outline"
          key={row.ref.id}
          disabled={pending}
          onClick={() => {
            setMedia((list) => list.filter((item) => item !== row))
            setReceipt(undefined)
            setCopied(false)
          }}
        >
          移除 {row.ref.snapshot?.title}
        </Button>
      ))}
      <textarea
        rows={3}
        required
        placeholder="这次想分享什么？"
        value={brief}
        onChange={(e) => {
          remember(keyFor(dir), e.target.value || null)
          setBrief(e.target.value)
          setCopied(false)
        }}
      />
      <div className="flex items-center gap-2 text-muted-foreground">
        <Copy size={15} />
        复制后粘贴到目标 Agent 会话
        {copied && (
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              remember(keyFor(dir), null)
              setBrief("")
              setCopied(false)
            }}
          >
            清除草稿
          </Button>
        )}
      </div>
      <textarea
        aria-label="任务说明"
        rows={8}
        readOnly
        value={instruction}
        onFocus={(e) => e.target.select()}
      />
    </Form>
  )
}
