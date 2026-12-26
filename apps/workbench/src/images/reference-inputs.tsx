import { useState, useRef, type PointerEvent } from "react"
import { ArrowUp, ArrowDown, Crop, GripVertical, X } from "lucide-react"
import { Input } from "@/ui/input"
import { Button } from "@/ui/button"
import { Choose, Picture, Field } from "./controls"
import { Action, Tools, Modal } from "./gallery"
import { cropArea, kinds } from "./reference-model"
import { url, photoSections, type Photo } from "./model"

const clamp = (v: number) => Math.max(0, Math.min(1, v))
export function Region({
  p,
  save,
  close,
}: {
  p: Photo
  save: (v: Photo) => void
  close: () => void
}) {
  const [box, set] = useState(
    cropArea(p.crop) || { x: 0.15, y: 0.15, w: 0.7, h: 0.7 }
  )
  const [ratio, select] = useState("自由")
  const [size, measure] = useState([0, 0])
  const [name, title] = useState(p.region || p.role + "局部")
  const drag = useRef<{
    x: number
    y: number
    move: boolean
    left: number
    top: number
  } | null>(null)
  const coords = (e: PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    return {
      x: clamp((e.clientX - r.left) / r.width),
      y: clamp((e.clientY - r.top) / r.height),
    }
  }
  const aspect = (value: string) => {
    const [a, b] = value.split(":").map(Number)
    return ((a / b) * size[1]) / size[0]
  }
  function update(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current
    if (!d) return
    const { x, y } = coords(e)
    if (d.move) {
      set({
        ...box,
        x: Math.min(1 - box.w, clamp(d.left + x - d.x)),
        y: Math.min(1 - box.h, clamp(d.top + y - d.y)),
      })
      return
    }
    let w = Math.abs(x - d.x),
      h = Math.abs(y - d.y)
    if (ratio !== "自由") {
      const a = aspect(ratio)
      w = Math.min(w, h * a)
      h = w / a
    }
    if (w >= 0.005 && h >= 0.005)
      set({ x: x < d.x ? d.x - w : d.x, y: y < d.y ? d.y - h : d.y, w, h })
  }
  const crop = [box.x, box.y, box.w, box.h]
    .map((n) => Number(n.toFixed(7)))
    .join(",")
  return (
    <Modal title="局部参考" close={close}>
      <Tools>
        <Input
          className="max-w-56"
          aria-label="局部名称"
          value={name}
          onChange={(e) => title(e.target.value)}
        />
        <Choose
          label="裁剪比例"
          value={ratio}
          options={["自由", "1:1", "3:4", "4:5", "2:3", "16:9"]}
          change={(v) => {
            select(v)
            if (v !== "自由" && size[0]) {
              const a = aspect(v),
                w = Math.min(0.8, a * 0.8),
                h = w / a
              set({ x: (1 - w) / 2, y: (1 - h) / 2, w, h })
            }
          }}
        />
        <span className="ig-sub">拖动图片框选，拖动框内移动</span>
      </Tools>
      <div className="ir-crop-bg">
        <div
          className="ir-crop"
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId)
            drag.current = {
              ...coords(e),
              move: e.target !== e.currentTarget,
              left: box.x,
              top: box.y,
            }
          }}
          onPointerMove={update}
          onPointerUp={() => (drag.current = null)}
          onPointerCancel={() => (drag.current = null)}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            draggable={false}
            src={url(p.src)}
            alt={p.detail}
            onLoad={(e) =>
              measure([
                e.currentTarget.naturalWidth,
                e.currentTarget.naturalHeight,
              ])
            }
            onError={() => measure([-1, 0])}
          />
          {size[0] > 0 && (
            <div
              style={{
                left: box.x * 100 + "%",
                top: box.y * 100 + "%",
                width: box.w * 100 + "%",
                height: box.h * 100 + "%",
              }}
            />
          )}
        </div>
      </div>
      <Tools>
        <span className="mr-auto">
          {size[0] > 0
            ? Math.round(box.w * size[0]) +
              " × " +
              Math.round(box.h * size[1]) +
              " px"
            : size[0] < 0
              ? "原图不可用"
              : "读取原图…"}
        </span>
        <Action
          on={() => {
            select("自由")
            set({ x: 0, y: 0, w: 1, h: 1 })
          }}
        >
          重置
        </Action>
        <Action
          active
          disabled={size[0] <= 0 || !name.trim() || !cropArea(crop)}
          on={() => save({ ...p, crop, region: name.trim() })}
        >
          保存区域
        </Action>
      </Tools>
    </Modal>
  )
}
export function Inputs({
  photos,
  change,
  view,
  studio = false,
}: {
  photos: Photo[]
  change: (v: Photo[]) => void
  view?: (p: Photo) => void
  studio?: boolean
}) {
  const [region, edit] = useState(-1)
  const from = useRef(-1)
  function replace(i: number, p: Photo) {
    change(photos.map((v, j) => (j === i ? p : v)))
  }
  function move(i: number, j: number) {
    if (i < 0 || j < 0 || j >= photos.length) return
    const next = photos.slice()
    next.splice(j, 0, ...next.splice(i, 1))
    change(next)
  }
  return (
    <div className="ir-inputs">
      {photos.map((p, i) => {
        const patch = (v: Partial<Photo>) => replace(i, { ...p, ...v })
        const section = (p: Photo) =>
          p.role === "上一步成片"
            ? "上一步结果"
            : p.role === "原图" || p.use?.includes("身份")
              ? "人物身份"
              : ["姿势", "视角", "构图", "表情"].includes(p.role)
                ? "姿势与构图"
                : ["服装", "发型", "妆容", "配饰", "造型"].includes(p.role)
                  ? "服装与造型"
                  : "场景与风格"
        return (
          <div key={p.src + i} className="min-w-0">
            {studio && (i === 0 || section(p) !== section(photos[i - 1])) && (
              <div className="ir-section">{section(p)}</div>
            )}
            <div
              className="ir-input"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault()
                move(from.current, i)
                from.current = -1
              }}
            >
              <div className="ir-input-top">
                <button
                  type="button"
                  draggable
                  onDragStart={() => (from.current = i)}
                  onDragEnd={() => (from.current = -1)}
                  title="拖动排序"
                  className="cursor-grab"
                >
                  <GripVertical size={14} />
                </button>
                <button
                  type="button"
                  className="ir-thumb"
                  title={p.detail}
                  onClick={() => (view ? view(p) : edit(i))}
                >
                  <Picture photo={p} className="object-contain" />
                </button>
                <div className="grid min-w-0 flex-1 gap-1">
                  <span className="truncate text-xs" title={p.detail}>
                    {i + 1} · {p.region || p.detail}
                  </span>
                  <Choose
                    label={"用途 " + (i + 1)}
                    options={Array.from(
                      new Set([...kinds, ...photoSections, p.role])
                    )}
                    value={p.role}
                    change={(role) => patch({ role })}
                  />
                </div>
              </div>
              <Tools>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label="上移"
                  disabled={!i}
                  onClick={() => move(i, i - 1)}
                >
                  <ArrowUp />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label="下移"
                  disabled={i === photos.length - 1}
                  onClick={() => move(i, i + 1)}
                >
                  <ArrowDown />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  disabled={p.mediaType === "video"}
                  aria-label="局部裁剪"
                  title="局部裁剪"
                  onClick={() => edit(i)}
                >
                  <Crop />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label="移除输入"
                  disabled={!!p.required && studio}
                  onClick={() => change(photos.filter((_, j) => j !== i))}
                >
                  <X />
                </Button>
              </Tools>
              <details>
                <summary>
                  {[
                    p.disabled ? "未启用" : p.required ? "必选" : "选项",
                    p.strength,
                    p.phase,
                    p.crop ? "局部" : "",
                    p.memo,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </summary>
                <div className="ir-fields">
                  {(
                    [
                      ["memo", "参考描述"],
                      ["keep", "重点保留"],
                      ["ignore", "忽略内容"],
                      ["variable", "提示词变量"],
                      ["fitModel", "适用模型"],
                      ["detail", "文件描述"],
                    ] as const
                  ).map(([k, label]) => (
                    <Field key={k} title={label}>
                      <Input
                        value={p[k] || ""}
                        onChange={(e) => patch({ [k]: e.target.value })}
                      />
                    </Field>
                  ))}
                  <Field title="建议强度">
                    <Choose
                      label="建议强度"
                      value={p.strength || "默认"}
                      options={Array.from(
                        new Set([
                          "默认",
                          "低",
                          "中",
                          "高",
                          p.strength || "默认",
                        ])
                      )}
                      change={(v) => patch({ strength: v === "默认" ? "" : v })}
                    />
                  </Field>
                  <Field title="参与阶段">
                    <Choose
                      label="参与阶段"
                      value={p.phase || "全部阶段"}
                      options={[
                        "全部阶段",
                        "构图",
                        "造型",
                        "场景",
                        "融合",
                        "细节修复",
                      ]}
                      change={(v) =>
                        patch({ phase: v === "全部阶段" ? "" : v })
                      }
                    />
                  </Field>
                </div>
                <Tools>
                  <label>
                    <input
                      type="checkbox"
                      checked={!p.disabled}
                      disabled={!!p.required}
                      onChange={(e) =>
                        patch({ disabled: e.target.checked ? "" : "1" })
                      }
                    />{" "}
                    启用
                  </label>
                  <label>
                    <input
                      type="checkbox"
                      checked={!!p.required}
                      disabled={studio && !!p.promptOwner}
                      onChange={(e) =>
                        patch({
                          required: e.target.checked ? "1" : "",
                          disabled: "",
                        })
                      }
                    />{" "}
                    必选
                  </label>
                  {p.crop && (
                    <Action on={() => patch({ crop: "", region: "" })}>
                      使用原图
                    </Action>
                  )}
                </Tools>
              </details>
            </div>
          </div>
        )
      })}
      {region >= 0 && photos[region] && (
        <Region
          p={photos[region]}
          save={(v) => {
            replace(region, v)
            edit(-1)
          }}
          close={() => edit(-1)}
        />
      )}
    </div>
  )
}
