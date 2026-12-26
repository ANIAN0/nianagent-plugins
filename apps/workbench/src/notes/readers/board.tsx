"use client"

// 白板阅读器：React Flow 只读渲染 JSON Canvas 1.0 子集
// - 支持四边双向端口、分组连线、smoothstep 方向箭头与评论计数角标
// - 左上角对象操作条避让 Controls/MiniMap，全屏时保留编辑入口
// - 全屏点击「添加评论」自动退出全屏以显露讨论面板，定位时选中并高亮目标
import "@xyflow/react/dist/style.css"
import { useEffect, useMemo, useState } from "react"
import {
  Background,
  ConnectionMode,
  Controls,
  Handle,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  type Edge as FlowEdge,
  type Node as FlowNode,
  type NodeProps,
} from "@xyflow/react"
import { Maximize2, MessageSquare, Minimize2, Pencil, X } from "lucide-react"
import { Button } from "@/ui/button"
import type { ReaderProps } from "../reader-registry"
import {
  boardFitOptions,
  boardReaderLabels,
  useBoardViewport,
} from "../use-board-viewport"
import type { BoardCanvas } from "../v2-api"
import { MarkdownResourceContext } from "@/workbench/markdown-html"
import { CommentMarkdown, useNoteResources } from "../comment-markdown"
import {
  buildEdgeMarkers,
  normalizeCanvasSide,
  resolveCanvasColor,
} from "../board-layout"

const hiddenHandleClass =
  "!size-1.5 !border-0 !bg-transparent !opacity-0 !pointer-events-none"

type CommentStat = { open: number; total: number }

function FourSideHandles() {
  return (
    <>
      <Handle
        id="top"
        type="source"
        position={Position.Top}
        className={hiddenHandleClass}
      />
      <Handle
        id="right"
        type="source"
        position={Position.Right}
        className={hiddenHandleClass}
      />
      <Handle
        id="bottom"
        type="source"
        position={Position.Bottom}
        className={hiddenHandleClass}
      />
      <Handle
        id="left"
        type="source"
        position={Position.Left}
        className={hiddenHandleClass}
      />
    </>
  )
}

function CommentBadge({ stat }: { stat?: CommentStat }) {
  if (!stat || stat.total === 0) return null
  const hasOpen = stat.open > 0
  return (
    <span
      title={
        hasOpen
          ? `${stat.open} 条待解决评论（共 ${stat.total} 条）`
          : `${stat.total} 条已解决评论`
      }
      className={`pointer-events-none inline-flex h-5 min-w-5 items-center gap-0.5 rounded-full px-1.5 text-[10px] font-medium shadow-xs ${
        hasOpen
          ? "bg-amber-500 text-white"
          : "border bg-card text-muted-foreground"
      }`}
    >
      <MessageSquare className="size-2.5" />
      {stat.total}
    </span>
  )
}

function TextNode({ data, selected }: NodeProps) {
  const { label, color, commentStat, pulse } = data as {
    label?: string
    color?: string
    commentStat?: CommentStat
    pulse?: boolean
  }
  const resolved = resolveCanvasColor(color)
  const hasComments = Boolean(commentStat && commentStat.total > 0)
  return (
    <div
      className={`relative h-full w-full overflow-hidden rounded-lg border bg-card px-3 py-2 text-sm text-foreground shadow-sm transition-shadow ${
        pulse
          ? "ring-2 ring-amber-500 ring-offset-2 ring-offset-background"
          : selected
            ? "ring-2 ring-primary"
            : hasComments
              ? "ring-1 ring-amber-500/70"
              : ""
      }`}
      style={
        resolved
          ? {
              borderColor: resolved,
              backgroundColor: `color-mix(in srgb, ${resolved} 10%, var(--card))`,
            }
          : undefined
      }
    >
      <FourSideHandles />
      {hasComments && (
        <div className="absolute top-1.5 right-1.5 z-10">
          <CommentBadge stat={commentStat} />
        </div>
      )}
      <div
        className={`h-full ${
          selected ? "nowheel overflow-y-auto pr-1" : "overflow-hidden"
        }`}
      >
        {label ? (
          <CommentMarkdown
            content={label}
            className="text-xs leading-relaxed"
          />
        ) : (
          <p className="text-xs text-muted-foreground">（空节点）</p>
        )}
      </div>
    </div>
  )
}

function GroupNode({ data, selected }: NodeProps) {
  const { label, color, commentStat, pulse } = data as {
    label?: string
    color?: string
    commentStat?: CommentStat
    pulse?: boolean
  }
  const resolved = resolveCanvasColor(color)
  const hasComments = Boolean(commentStat && commentStat.total > 0)
  return (
    <div
      className={`relative h-full w-full rounded-xl border border-dashed border-primary/35 bg-primary/5 transition-shadow ${
        pulse
          ? "ring-2 ring-amber-500 ring-offset-2 ring-offset-background"
          : selected
            ? "ring-2 ring-primary"
            : hasComments
              ? "ring-1 ring-amber-500/70"
              : ""
      }`}
      style={
        resolved
          ? {
              borderColor: `color-mix(in srgb, ${resolved} 55%, transparent)`,
              backgroundColor: `color-mix(in srgb, ${resolved} 8%, transparent)`,
            }
          : undefined
      }
    >
      <FourSideHandles />
      {hasComments && (
        <div className="absolute top-2 right-2 z-10">
          <CommentBadge stat={commentStat} />
        </div>
      )}
      {label && (
        <p
          className="max-h-full overflow-hidden px-3 pt-2 pr-12 text-xs font-medium break-words whitespace-pre-wrap text-primary"
          style={resolved ? { color: resolved } : undefined}
        >
          {label}
        </p>
      )}
    </div>
  )
}

const nodeTypes = { text: TextNode, group: GroupNode }

type SelectedBoardObject = {
  objectId: string
  objectType: "node" | "edge" | "group"
  title: string
  commentCount: number
}

function BoardFlow({
  canvas,
  commentStats,
  onSelectObject,
  focusRequest,
  onReport,
  canvasVersionId,
  compact,
}: {
  canvas: BoardCanvas
  commentStats: Map<string, CommentStat>
  onSelectObject: (selected: SelectedBoardObject | null) => void
  focusRequest?: ReaderProps["focusRequest"]
  onReport?: (
    requestId: string,
    outcome: "delivered" | "failed",
    message?: string
  ) => void
  canvasVersionId: string
  compact?: boolean
}) {
  const { flow, showMap } = useBoardViewport()
  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNode>([])
  const [edges, setEdges, onEdgesChange] = useEdgesState<FlowEdge>([])
  const [pulsedId, setPulsedId] = useState<string | null>(null)

  useEffect(() => {
    setNodes((current) =>
      canvas.nodes.map((node) => {
        const prev = current.find((item) => item.id === node.id)
        return {
          id: node.id,
          type: node.type === "group" ? "group" : "text",
          position: { x: node.x, y: node.y },
          selected: prev?.selected ?? false,
          style: {
            width: node.width,
            height: node.height,
            border: "none",
            padding: 0,
            background: "transparent",
            zIndex: node.type === "group" ? -1 : 0,
          },
          data: {
            label: node.text,
            color: node.color,
            commentStat: commentStats.get(node.id),
            pulse: pulsedId === node.id,
          },
          measured: prev?.measured,
        }
      })
    )
    setEdges((current) =>
      canvas.edges.map((edge) => {
        const prev = current.find((item) => item.id === edge.id)
        const stat = commentStats.get(edge.id)
        const highlighted = Boolean(
          (stat && stat.total > 0) || pulsedId === edge.id
        )
        return {
          id: edge.id,
          type: "smoothstep",
          source: edge.from,
          target: edge.to,
          sourceHandle: normalizeCanvasSide(edge.fromSide),
          targetHandle: normalizeCanvasSide(edge.toSide),
          selected: prev?.selected ?? false,
          animated: pulsedId === edge.id,
          label: edge.label,
          ...buildEdgeMarkers(edge, highlighted),
        }
      })
    )
  }, [canvas, commentStats, pulsedId, setNodes, setEdges])

  useEffect(() => {
    if (!pulsedId) return
    const timer = window.setTimeout(() => setPulsedId(null), 1800)
    return () => window.clearTimeout(timer)
  }, [pulsedId])

  useEffect(() => {
    if (
      !focusRequest ||
      focusRequest.status !== "pending" ||
      focusRequest.versionId !== canvasVersionId
    )
      return
    if (!focusRequest.target.objectId) return
    const objectId = focusRequest.target.objectId
    const node = canvas.nodes.find((item) => item.id === objectId)
    const edge = canvas.edges.find((item) => item.id === objectId)
    if (node) {
      flow.setCenter(node.x + node.width / 2, node.y + node.height / 2, {
        zoom: 1.1,
        duration: 300,
      })
      setNodes((current) =>
        current.map((item) => ({ ...item, selected: item.id === node.id }))
      )
      setEdges((current) =>
        current.map((item) => ({ ...item, selected: false }))
      )
      const frame = requestAnimationFrame(() => setPulsedId(node.id))
      onReport?.(focusRequest.requestId, "delivered")
      return () => cancelAnimationFrame(frame)
    }
    if (edge) {
      const source = canvas.nodes.find((item) => item.id === edge.from)
      const target = canvas.nodes.find((item) => item.id === edge.to)
      if (source && target) {
        flow.setCenter(
          (source.x + target.x + source.width / 2 + target.width / 2) / 2,
          (source.y + target.y + source.height / 2 + target.height / 2) / 2,
          { zoom: 1.1, duration: 300 }
        )
      }
      setNodes((current) =>
        current.map((item) => ({ ...item, selected: false }))
      )
      setEdges((current) =>
        current.map((item) => ({ ...item, selected: item.id === edge.id }))
      )
      const frame = requestAnimationFrame(() => setPulsedId(edge.id))
      onReport?.(focusRequest.requestId, "delivered")
      return () => cancelAnimationFrame(frame)
    }
    onReport?.(
      focusRequest.requestId,
      "failed",
      "定位对象在该版本画布中不存在，无法定位。"
    )
  }, [
    focusRequest,
    canvas,
    canvasVersionId,
    flow,
    onReport,
    setNodes,
    setEdges,
  ])

  return (
    <ReactFlow
      ariaLabelConfig={boardReaderLabels}
      nodes={nodes}
      edges={edges}
      onNodesChange={onNodesChange}
      onEdgesChange={onEdgesChange}
      nodeTypes={nodeTypes}
      connectionMode={ConnectionMode.Loose}
      nodesDraggable={false}
      nodesConnectable={false}
      deleteKeyCode={null}
      elementsSelectable={true}
      minZoom={0.1}
      maxZoom={4}
      zoomOnScroll={true}
      zoomOnPinch={true}
      zoomOnDoubleClick={false}
      panOnDrag={true}
      fitView
      fitViewOptions={boardFitOptions}
      proOptions={{ hideAttribution: true }}
      onNodeClick={(_, node) => {
        const target = canvas.nodes.find((item) => item.id === node.id)
        const objectType = target?.type === "group" ? "group" : "node"
        onSelectObject({
          objectId: node.id,
          objectType,
          title: boardAnchorTitle(node.id, objectType, target?.text ?? ""),
          commentCount: commentStats.get(node.id)?.total ?? 0,
        })
      }}
      onEdgeClick={(_, edge) => {
        const target = canvas.edges.find((item) => item.id === edge.id)
        onSelectObject({
          objectId: edge.id,
          objectType: "edge",
          title: boardAnchorTitle(edge.id, "edge", target?.label ?? ""),
          commentCount: commentStats.get(edge.id)?.total ?? 0,
        })
      }}
      onPaneClick={() => onSelectObject(null)}
    >
      <Background gap={20} size={1} color="var(--border)" />
      <Controls showInteractive={false} />
      {!compact && showMap && (
        <MiniMap
          pannable
          zoomable
          nodeColor={(node) =>
            resolveCanvasColor((node.data as { color?: string })?.color) ||
            "var(--muted-foreground)"
          }
          style={{
            backgroundColor: "var(--card)",
            border: "1px solid var(--border)",
          }}
        />
      )}
    </ReactFlow>
  )
}

export function BoardReader({
  version,
  threads,
  onTargetSelect,
  focusRequest,
  onReport,
  onEdit,
  compact,
}: ReaderProps) {
  const resources = useNoteResources(version.versionId, version.revision)
  const canvas: BoardCanvas = version.canvas ?? { nodes: [], edges: [] }
  const [fullscreen, setFullscreen] = useState(false)
  const [selected, setSelected] = useState<SelectedBoardObject | null>(null)

  const commentStats = useMemo(() => {
    const map = new Map<string, CommentStat>()
    for (const thread of threads) {
      const anchor = thread.anchor
      if (anchor.kind === "board" && "objectId" in anchor) {
        const prev = map.get(anchor.objectId) ?? { open: 0, total: 0 }
        map.set(anchor.objectId, {
          open: prev.open + (thread.status === "open" ? 1 : 0),
          total: prev.total + 1,
        })
      }
    }
    return map
  }, [threads])

  useEffect(() => {
    if (!fullscreen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setFullscreen(false)
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [fullscreen])

  return (
    <div
      className={
        fullscreen
          ? "fixed inset-0 z-40 flex flex-col bg-background"
          : "relative h-full min-h-0 min-w-0 flex-1 bg-background"
      }
    >
      <MarkdownResourceContext.Provider value={resources}>
        <ReactFlowProvider>
          <BoardFlow
            canvas={canvas}
            commentStats={commentStats}
            onSelectObject={setSelected}
            focusRequest={focusRequest}
            onReport={onReport}
            canvasVersionId={version.versionId}
            compact={compact}
          />
        </ReactFlowProvider>
      </MarkdownResourceContext.Provider>

      {selected && onTargetSelect && (
        <div
          role="toolbar"
          aria-label="白板对象操作"
          className="absolute top-14 left-3 z-10 flex max-w-[min(420px,calc(100%-24px))] items-center gap-2 rounded-lg border bg-popover/95 px-2.5 py-1.5 shadow-lg backdrop-blur-xs sm:top-3 sm:max-w-[min(420px,calc(100%-192px))]"
        >
          <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
            {selected.title}
          </span>
          {selected.commentCount > 0 && (
            <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
              {selected.commentCount} 条评论
            </span>
          )}
          <Button
            type="button"
            size="sm"
            className="h-7 shrink-0 px-2.5 text-xs"
            onClick={() => {
              if (fullscreen) setFullscreen(false)
              onTargetSelect({
                kind: "board",
                objectId: selected.objectId,
                objectType: selected.objectType,
              })
              setSelected(null)
            }}
          >
            <MessageSquare className="size-3.5" />
            添加评论
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="取消选中"
            onClick={() => setSelected(null)}
          >
            <X className="size-3.5" />
          </Button>
        </div>
      )}

      <div className="absolute top-3 right-3 z-10 flex items-center gap-1.5">
        {fullscreen && onEdit && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="bg-card/90 shadow-xs backdrop-blur-xs"
            onClick={() => {
              if (fullscreen) setFullscreen(false)
              onEdit()
            }}
          >
            <Pencil data-icon="inline-start" />
            编辑
          </Button>
        )}
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="bg-card/90 shadow-xs backdrop-blur-xs"
          aria-label={fullscreen ? "退出全屏" : "全屏查看白板"}
          onClick={() => setFullscreen((value) => !value)}
        >
          {fullscreen ? (
            <>
              <Minimize2 data-icon="inline-start" />
              退出全屏
            </>
          ) : (
            <>
              <Maximize2 data-icon="inline-start" />
              全屏
            </>
          )}
        </Button>
      </div>
    </div>
  )
}

/** board 定位引文展示（讨论面板/比较侧）。 */
export const boardAnchorTitle = (
  objectId: string,
  objectType: string,
  quote: string
) =>
  `${objectType === "edge" ? "连线" : objectType === "group" ? "分组" : "节点"} ${quote || objectId.slice(0, 8)}`
