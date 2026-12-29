import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { blank, type Item } from "./model"
type Row = {
  id: string
  draft: Item
  rev?: string
  time: number
  refs?: string[]
  files: Record<string, Blob>
}
function db() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const r = indexedDB.open("moon-image-drafts", 2)
    r.onupgradeneeded = () => {
      if (!r.result.objectStoreNames.contains("drafts"))
        r.result.createObjectStore("drafts", { keyPath: "id" })
      r.result.createObjectStore("pictures")
    }
    r.onsuccess = () => resolve(r.result)
    r.onerror = () => reject(r.error)
  })
}
async function access<T>(apply: (store: IDBObjectStore) => IDBRequest<T>) {
  const conn = await db()
  return new Promise<T>((resolve, reject) => {
    const tx = conn.transaction("drafts", "readwrite"),
      request = apply(tx.objectStore("drafts"))
    tx.oncomplete = () => {
      conn.close()
      resolve(request.result)
    }
    tx.onabort = () => {
      conn.close()
      reject(tx.error)
    }
  })
}
async function pictures(row: Row) {
  if (!row.refs?.length) return row
  const conn = await db()
  try {
    const store = conn.transaction("pictures").objectStore("pictures")
    const pairs = await Promise.all(
      row.refs.map(
        (src) =>
          new Promise<[string, Blob]>((resolve, reject) => {
            const get = store.get([row.id, src])
            get.onsuccess = () =>
              get.result
                ? resolve([src, get.result])
                : reject(Error("草稿图片不可用"))
            get.onerror = () => reject(get.error)
          })
      )
    )
    return { ...row, files: Object.fromEntries(pairs) }
  } finally {
    conn.close()
  }
}
const restored = (r: Row) => {
  const urls = new Map<string, string>()
  function hydrate(p: Item["photos"][number]) {
    if (!r.files[p.src]) return p
    if (!urls.has(p.src)) urls.set(p.src, URL.createObjectURL(r.files[p.src]))
    return { ...p, src: urls.get(p.src)! }
  }
  return {
    ...r.draft,
    photos: r.draft.photos.map(hydrate),
    outputs: r.draft.outputs.map(hydrate),
  }
}
async function put(row: Row, expected: string | undefined, empty: boolean) {
  const conn = await db()
  try {
    return await new Promise<boolean>((resolve, reject) => {
      const tx = conn.transaction(["drafts", "pictures"], "readwrite"),
        store = tx.objectStore("drafts"),
        get = store.get(row.id)
      let conflict = false
      get.onsuccess = () => {
        const previous = get.result as Row | undefined
        conflict = (previous?.rev ?? previous?.time?.toString()) !== expected
        if (conflict) row.id = crypto.randomUUID()
        const images = tx.objectStore("pictures")
        const refs = Object.keys(row.files)
        const old = new Set(conflict ? [] : previous?.refs || [])
        for (const src of old)
          if (!refs.includes(src)) images.delete([row.id, src])
        for (const src of refs)
          if (!old.has(src)) images.put(row.files[src], [row.id, src])
        if (empty && !conflict) store.delete(row.id)
        else store.put({ ...row, refs, files: {} })
      }
      tx.oncomplete = () => resolve(conflict)
      tx.onabort = () => reject(tx.error)
    })
  } finally {
    conn.close()
  }
}
const clean = () => blank("recipe")
export function useDrafts() {
  const [draft, set] = useState(clean),
    [key, id] = useState(""),
    [rows, list] = useState<Row[]>([]),
    [message, tell] = useState("正在恢复草稿"),
    [ready, enable] = useState(false)
  const rev = useRef(new Map<string, string>()),
    blobs = useRef(new Map<string, Promise<Blob>>()),
    dirty = useRef(false),
    active = useRef("")
  useLayoutEffect(() => { active.current = key }, [key])
  useEffect(() => {
    const guard = (e: BeforeUnloadEvent) => {
      if (dirty.current) {
        e.preventDefault()
        e.returnValue = true
      }
    }
    window.addEventListener("beforeunload", guard)
    return () => window.removeEventListener("beforeunload", guard)
  }, [])
  const [initialDraft] = useState(draft)
  const queue = useRef(Promise.resolve()),
    last = useRef<Item | null>(null)
  useEffect(() => {
    let alive = true
    access<Row[]>((s) => s.getAll())
      .then(async (a) => {
        if (!alive) return
        a = a.filter((r) => !r.id.startsWith("edit:"))
        a.sort((x, y) => y.time - x.time)
        list(a)
        for (const row of a)
          rev.current.set(row.id, row.rev ?? String(row.time))
        const row = a.find((r) => r.id === sessionStorage.getItem("iw-current"))
        if (row) {
          const d = restored(await pictures(row))
          if (!alive) return
          last.current = d
          set(d)
          id(row.id)
        } else {
          last.current = initialDraft
          id(crypto.randomUUID())
        }
        tell(row ? "草稿已恢复" : "")
      })
      .catch(() => {
        if (alive) {
          id(crypto.randomUUID())
          tell("本机草稿不可用，请保存为方案")
        }
      })
      .finally(() => {
        if (alive) enable(true)
      })
    return () => {
      alive = false
    }
  }, [initialDraft])
  useEffect(() => {
    if (!key || !ready || last.current === draft) return
    last.current = draft
    dirty.current = true
    tell("保存草稿中…")
    const needed = new Set(
      [...draft.photos, ...draft.outputs]
        .map((p) => p.src)
        .filter((x) => x.startsWith("blob:"))
    )
    for (const src of blobs.current.keys())
      if (!needed.has(src)) blobs.current.delete(src)
    const files = Promise.all(
      [...needed].map(async (src) => {
        if (!blobs.current.has(src))
          blobs.current.set(
            src,
            fetch(src).then((r) => r.blob())
          )
        return [src, await blobs.current.get(src)!] as const
      })
    )
    void files.catch(() => {})
    const flush = () => {
      queue.current = queue.current
        .then(async () => {
          const row: Row = {
            id: key,
            draft,
            time: Date.now(),
            rev: crypto.randomUUID(),
            files: Object.fromEntries(await files),
          }
          const empty = JSON.stringify(draft) === JSON.stringify(clean())
          const conflict = await put(row, rev.current.get(key), empty)
          if (empty && !conflict) rev.current.delete(key)
          else rev.current.set(row.id, row.rev!)
          list((a) => [
            ...(empty && !conflict ? [] : [row]),
            ...a.filter((r) => r.id !== row.id),
          ])
          if (active.current !== key) return
          if (conflict) id(row.id)
          sessionStorage.setItem("iw-current", row.id)
          if (last.current === draft) {
            dirty.current = false
            tell(
              conflict
                ? "其他窗口已修改，已另存独立草稿"
                : empty
                  ? ""
                  : "已自动保存"
            )
          }
        })
        .catch(() => {
          blobs.current.clear()
          tell("保存失败，请另存为方案")
        })
    }
    let pending = true
    const timer = setTimeout(() => {
      pending = false
      flush()
    }, 300)
    return () => {
      clearTimeout(timer)
      if (pending && active.current !== key) flush()
    }
  }, [key, draft, ready])
  function fresh(d = clean()) {
    id(crypto.randomUUID())
    set(d)
    tell("")
  }
  async function select(next: string) {
    if (dirty.current) {
      tell("请等待当前草稿保存完成")
      return
    }
    const row = rows.find((x) => x.id === next)
    if (!row) return
    const full = await pictures(row).catch(() => null)
    if (!full) {
      tell("草稿图片不可用，请重新选择")
      return
    }
    if (dirty.current || active.current !== key) return
    const d = restored(full)
    last.current = d
    id(next)
    set(d)
    tell("草稿已恢复")
    sessionStorage.setItem("iw-current", next)
  }
  return {
    draft,
    set,
    fresh,
    ready,
    key,
    select,
    message,
    rows: rows.map((x) => ({
      id: x.id,
      name:
        x.draft.name ||
        x.draft.fields.promptName ||
        x.draft.fields.characterName ||
        "未命名草稿",
    })),
  }
}
export type Drafts = ReturnType<typeof useDrafts>

// Editor recovery is tab-local. A normal close discards its recovery copy.
export function useEditorRecovery(
  initial: Item,
  item: Item,
  set: (i: Item) => void
) {
  const [base] = useState(item)
  const [key] = useState(() => {
    if (typeof window === "undefined") return ""
    try {
      const tab = sessionStorage.getItem("iw-editor-tab") || crypto.randomUUID()
      sessionStorage.setItem("iw-editor-tab", tab)
      return (
        "edit:" +
        [
          tab,
          initial.kind,
          initial.id || initial.fields.type || "new",
          initial.rev,
        ].join(":")
      )
    } catch {
      return ""
    }
  })
  const files = useRef(new Map<string, Promise<Blob>>())
  const current = useRef(item)
  useLayoutEffect(() => { current.current = item }, [item])
  const queue = useRef(Promise.resolve())
  useEffect(() => {
    if (!key) return
    let live = true
    access<Row | undefined>((s) => s.get(key))
      .then((row) => {
        if (live && row && current.current === base) {
          if (window.confirm("发现此记录未保存的编辑，恢复草稿？"))
            set(restored(row))
          else void access((s) => s.delete(key)).catch(() => {})
        }
      })
      .catch(() => {})
    return () => {
      live = false
      if (current.current !== base)
        void queue.current
          .then(() => access((s) => s.delete(key)))
          .catch(() => {})
    }
  }, [key, base, set])
  useEffect(() => {
    if (!key || item === base) return
    function guard(e: BeforeUnloadEvent) {
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener("beforeunload", guard)
    const needed = [
      ...new Set(
        [...item.photos, ...item.outputs]
          .map((p) => p.src)
          .filter((x) => x.startsWith("blob:"))
      ),
    ]
    const pending = Promise.all(
      needed.map(async (src) => {
        if (!files.current.has(src))
          files.current.set(
            src,
            fetch(src).then((r) => r.blob())
          )
        return [src, await files.current.get(src)!] as const
      })
    )
    void pending.catch(() => {})
    const timer = setTimeout(() => {
      queue.current = queue.current
        .then(async () => {
          const row: Row = {
            id: key,
            draft: item,
            time: Date.now(),
            files: Object.fromEntries(await pending),
          }
          await access((s) => s.put(row))
        })
        .catch(() => {
          window.dispatchEvent(new Event("iw-draft-error"))
        })
    }, 250)
    return () => {
      clearTimeout(timer)
      window.removeEventListener("beforeunload", guard)
    }
  }, [item, key, base])
}
