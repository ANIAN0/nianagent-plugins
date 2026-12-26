"use client"

// 白板编辑器：对标现代结构化画布体验
// - 四边双向端口 + 分组连线（ConnectionMode.Loose）+ smoothstep 方向箭头
// - Dagre 自动排版（「整理布局」一键整理，支持 Ctrl+Z 撤销）
// - 画布内浮动属性条（消除选中节点/连线时的画布高度跳动）
// - 视口中心新建节点、保留 JSON Canvas 扩展字段、保存前同步未失焦内联文本
import { useBackup } from "../use-editor-draft-guard"
import { Textarea as TextareaPrimitive } from "@ui-sdk/react/textarea"
import { Input as InputPrimitive } from "@ui-sdk/react/input"
import { Button as ButtonPrimitive } from "@ui-sdk/react/button"
import "@xyflow/react/dist/style.css"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  addEdge,
  Background,
  ConnectionMode,
  Controls,
  Handle,
  MiniMap,
  NodeResizer,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  type Connection,
  type Edge as FlowEdge,
  type Node as FlowNode,
  type NodeProps,
} from "@xyflow/react"
import {
  Maximize2,
  Minimize2,
  Plus,
  Redo2,
  Scan,
  SquareDashed,
  Trash2,
  Undo2,
  Workflow,
} from "lucide-react"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import {
  boardEditorLabels,
  boardFitOptions,
  useBoardViewport,
} from "../use-board-viewport"
import type { BoardCanvas } from "../v2-api"
import { CommentMarkdown } from "../comment-markdown"
import {
  autoLayoutFlowNodes,
  BOARD_COLOR_OPTIONS,
  buildEdgeMarkers,
  extractBoardExtra,
  normalizeCanvasSide,
  resolveCanvasColor,
  toCanvasExport,
} from "../board-layout"

const handleClass = "!size-2.5 !border-2 !border-card !bg-primary"

type EditableNodeData = {
  label?: string
  color?: string
  extra?: Record<string, unknown>
  editing?: boolean
  onDraftChange?: (id: string, value: string) => void
  onCommitLabel?: (id: string, value: string) => void
  onStopEdit?: () => void
  onResizeStart?: () => void
  onResizeEnd?: () => void
}

function FourSideEditableHandles() {
  return (
    <>
      <Handle
        id="top"
        type="source"
        position={Position.Top}
        className={handleClass}
      />
      <Handle
        id="right"
        type="source"
        position={Position.Right}
        className={handleClass}
      />
      <Handle
        id="bottom"
        type="source"
        position={Position.Bottom}
        className={handleClass}
      />
      <Handle
        id="left"
        type="source"
        position={Position.Left}
        className={handleClass}
      />
    </>
  )
}

function InlineTextarea({
  nodeId,
  initialValue,
  ariaLabel,
  onDraftChange,
  onCommit,
  onCancel,
}: {
  nodeId: string
  initialValue: string
  ariaLabel: string
  onDraftChange?: (id: string, value: string) => void
  onCommit: (value: string) => void
  onCancel: () => void
}) {
  const [draft, setDraft] = useState(initialValue)
  return (
    <TextareaPrimitive
      autoFocus
      aria-label={ariaLabel}
      className="nodrag nowheel h-full w-full resize-none bg-transparent text-xs leading-relaxed outline-none"
      value={draft}
      onChange={(event) => {
        const next = event.target.value
        setDraft(next)
        onDraftChange?.(nodeId, next)
      }}
      onBlur={() => onCommit(draft)}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.key === "Escape") {
          event.preventDefault()
          onCancel()
        }
        if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
          event.preventDefault()
          onCommit(draft)
        }
      }}
    />
  )
}

function InlineInput({
  nodeId,
  initialValue,
  ariaLabel,
  color,
  onDraftChange,
  onCommit,
  onCancel,
}: {
  nodeId: string
  initialValue: string
  ariaLabel: string
  color?: string
  onDraftChange?: (id: string, value: string) => void
  onCommit: (value: string) => void
  onCancel: () => void
}) {
  const [draft, setDraft] = useState(initialValue)
  return (
    <InputPrimitive
      autoFocus
      aria-label={ariaLabel}
      className="nodrag nowheel w-full bg-transparent px-3 pt-2 text-xs font-medium text-primary outline-none"
      style={color ? { color } : undefined}
      value={draft}
      onChange={(event) => {
        const next = event.target.value
        setDraft(next)
        onDraftChange?.(nodeId, next)
      }}
      onBlur={() => onCommit(draft)}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.key === "Escape") {
          event.preventDefault()
          onCancel()
        }
        if (event.key === "Enter") {
          event.preventDefault()
          onCommit(draft)
        }
      }}
    />
  )
}

function EditableTextNode({ id, data, selected }: NodeProps) {
  const {
    label,
    color,
    editing,
    onDraftChange,
    onCommitLabel,
    onStopEdit,
    onResizeStart,
    onResizeEnd,
  } = data as EditableNodeData
  const resolved = resolveCanvasColor(color)

  return (
    <>
      <NodeResizer
        isVisible={selected}
        minWidth={140}
        minHeight={64}
        lineClassName="!border-primary"
        handleClassName="!size-2.5 !rounded-xs !border-primary !bg-card"
        onResizeStart={() => onResizeStart?.()}
        onResizeEnd={() => onResizeEnd?.()}
      />
      <div
        className={`relative h-full w-full overflow-hidden rounded-lg border bg-card px-3 py-2 text-sm text-foreground shadow-sm ${
          selected ? "ring-2 ring-primary" : ""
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
        <FourSideEditableHandles />
        {editing ? (
          <InlineTextarea
            nodeId={id}
            initialValue={label ?? ""}
            ariaLabel="编辑卡片内容"
            onDraftChange={onDraftChange}
            onCommit={(value) => {
              onCommitLabel?.(id, value)
              onStopEdit?.()
            }}
            onCancel={() => onStopEdit?.()}
          />
        ) : (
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
              <p className="text-xs text-muted-foreground">双击输入内容…</p>
            )}
          </div>
        )}
      </div>
    </>
  )
}

function EditableGroupNode({ id, data, selected }: NodeProps) {
  const {
    label,
    color,
    editing,
    onDraftChange,
    onCommitLabel,
    onStopEdit,
    onResizeStart,
    onResizeEnd,
  } = data as EditableNodeData
  const resolved = resolveCanvasColor(color)

  return (
    <>
      <NodeResizer
        isVisible={selected}
        minWidth={180}
        minHeight={120}
        lineClassName="!border-primary"
        handleClassName="!size-2.5 !rounded-xs !border-primary !bg-card"
        onResizeStart={() => onResizeStart?.()}
        onResizeEnd={() => onResizeEnd?.()}
      />
      <div
        className={`relative h-full w-full rounded-xl border border-dashed border-primary/40 bg-primary/5 ${
          selected ? "ring-2 ring-primary" : ""
        }`}
        style={
          resolved
            ? {
                borderColor: `color-mix(in srgb, ${resolved} 60%, transparent)`,
                backgroundColor: `color-mix(in srgb, ${resolved} 8%, transparent)`,
              }
            : undefined
        }
      >
        <FourSideEditableHandles />
        {editing ? (
          <InlineInput
            nodeId={id}
            initialValue={label ?? ""}
            ariaLabel="编辑分组名称"
            color={resolved}
            onDraftChange={onDraftChange}
            onCommit={(value) => {
              onCommitLabel?.(id, value)
              onStopEdit?.()
            }}
            onCancel={() => onStopEdit?.()}
          />
        ) : (
          <p
            className="max-h-full overflow-hidden px-3 pt-2 text-xs font-medium break-words whitespace-pre-wrap text-primary"
            style={resolved ? { color: resolved } : undefined}
          >
            {label || "分组"}
          </p>
        )}
      </div>
    </>
  )
}

const nodeTypes = { text: EditableTextNode, group: EditableGroupNode }

const NODE_KNOWN_KEYS = [
  "id",
  "type",
  "x",
  "y",
  "width",
  "height",
  "text",
  "color",
] as const

const EDGE_KNOWN_KEYS = [
  "id",
  "from",
  "to",
  "label",
  "fromSide",
  "toSide",
  "fromEnd",
  "toEnd",
  "color",
] as const

function toFlowNodes(canvas: BoardCanvas): FlowNode[] {
  return canvas.nodes.map((node) => ({
    id: node.id,
    type: node.type === "group" ? "group" : "text",
    position: { x: node.x, y: node.y },
    width: node.width,
    height: node.height,
    style: {
      width: node.width,
      height: node.height,
      zIndex: node.type === "group" ? -1 : 0,
    },
    data: {
      label: node.text,
      color: node.color ?? "",
      extra: extractBoardExtra(node, NODE_KNOWN_KEYS),
    },
  }))
}

function toFlowEdges(canvas: BoardCanvas): FlowEdge[] {
  return canvas.edges.map((edge) => ({
    id: edge.id,
    type: "smoothstep",
    source: edge.from,
    target: edge.to,
    sourceHandle: normalizeCanvasSide(edge.fromSide),
    targetHandle: normalizeCanvasSide(edge.toSide),
    label: edge.label,
    data: {
      color: edge.color,
      fromEnd: edge.fromEnd,
      toEnd: edge.toEnd,
      extra: extractBoardExtra(edge, EDGE_KNOWN_KEYS),
    },
    ...buildEdgeMarkers(edge),
  }))
}

type HistorySnapshot = {
  nodes: FlowNode[]
  edges: FlowEdge[]
}

const stripNodeCallbacks = (nodes: FlowNode[]): FlowNode[] =>
  nodes.map((node) => {
    const data = node.data as EditableNodeData
    return {
      ...node,
      data: {
        label: data.label ?? "",
        color: data.color ?? "",
        ...(data.extra ? { extra: data.extra } : {}),
      },
    }
  })

const canvasSignature = (nodes: FlowNode[], edges: FlowEdge[]): string =>
  JSON.stringify({
    nodes: nodes.map((node) => {
      const data = node.data as EditableNodeData
      return {
        id: node.id,
        type: node.type ?? "",
        x: Math.round(node.position.x),
        y: Math.round(node.position.y),
        w: Math.round(
          node.measured?.width ??
            (typeof node.style?.width === "number"
              ? node.style.width
              : (node.width ?? 0))
        ),
        h: Math.round(
          node.measured?.height ??
            (typeof node.style?.height === "number"
              ? node.style.height
              : (node.height ?? 0))
        ),
        label: data.label ?? "",
        color: data.color ?? "",
      }
    }),
    edges: edges.map((edge) => ({
      id: edge.id,
      source: edge.source,
      target: edge.target,
      sourceHandle: edge.sourceHandle ?? "",
      targetHandle: edge.targetHandle ?? "",
      label: typeof edge.label === "string" ? edge.label : "",
    })),
  })

function BoardEditorInner({
  draftStorageKey,
  revision,
  initialCanvas,
  saving,
  deletedExternally,
  onDirtyChange,
  onSave,
  onCancel,
}: {
  draftStorageKey: string
  revision: string
  initialCanvas: BoardCanvas
  saving: boolean
  deletedExternally: boolean
  onDirtyChange?: (dirty: boolean) => void
  onSave: (canvas: BoardCanvas, summary: string) => Promise<void>
  onCancel: () => void
}) {
  const { flow, showMap } = useBoardViewport()
  const flowContainerRef = useRef<HTMLDivElement | null>(null)
  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNode>(
    toFlowNodes(initialCanvas)
  )
  const [edges, setEdges, onEdgesChange] = useEdgesState<FlowEdge>(
    toFlowEdges(initialCanvas)
  )
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null)
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null)
  const [editingNodeId, setEditingNodeId] = useState<string | null>(null)
  const [fullscreen, setFullscreen] = useState(false)
  const [summary, setSummary] = useState("")
  const [layoutDirection, setLayoutDirection] = useState<"LR" | "TB">("LR")

  // 撤销/重做历史栈（统一在“一次编辑完成且产生实际变化”时提交一条记录）
  const nodesRef = useRef(nodes)
  const edgesRef = useRef(edges)
  const [live, setLive] = useState<{ id: string; label: string } | null>(null)
  const liveDraftRef = useRef<{ id: string; label: string } | null>(null)

  useEffect(() => {
    nodesRef.current = nodes
    edgesRef.current = edges
  }, [nodes, edges])

  const historyRef = useRef<{
    past: HistorySnapshot[]
    future: HistorySnapshot[]
  }>({ past: [], future: [] })
  const pendingHistoryRef = useRef<{
    snapshot: HistorySnapshot
    signature: string
  } | null>(null)
  const [historyCounts, setHistoryCounts] = useState({ past: 0, future: 0 })

  const pushHistory = useCallback(
    (prevNodes: FlowNode[], prevEdges: FlowEdge[]) => {
      const nextPast = [
        ...historyRef.current.past.slice(-39),
        { nodes: stripNodeCallbacks(prevNodes), edges: prevEdges },
      ]
      historyRef.current = { past: nextPast, future: [] }
      setHistoryCounts({ past: nextPast.length, future: 0 })
    },
    []
  )

  const beginHistoryTransaction = useCallback(() => {
    if (pendingHistoryRef.current) return
    pendingHistoryRef.current = {
      snapshot: {
        nodes: stripNodeCallbacks(nodesRef.current),
        edges: edgesRef.current,
      },
      signature: canvasSignature(nodesRef.current, edgesRef.current),
    }
  }, [])

  const commitHistoryTransaction = useCallback(() => {
    const pending = pendingHistoryRef.current
    if (!pending) return
    pendingHistoryRef.current = null
    if (
      canvasSignature(nodesRef.current, edgesRef.current) !== pending.signature
    ) {
      pushHistory(pending.snapshot.nodes, pending.snapshot.edges)
    }
  }, [pushHistory])

  const undo = useCallback(() => {
    commitHistoryTransaction()
    const { past, future } = historyRef.current
    if (past.length === 0) return
    const previous = past[past.length - 1]
    const nextPast = past.slice(0, -1)
    const nextFuture = [
      { nodes: stripNodeCallbacks(nodesRef.current), edges: edgesRef.current },
      ...future.slice(0, 39),
    ]
    historyRef.current = { past: nextPast, future: nextFuture }
    liveDraftRef.current = null
    setLive(null)
    setNodes(previous.nodes)
    setEdges(previous.edges)
    setEditingNodeId(null)
    setHistoryCounts({ past: nextPast.length, future: nextFuture.length })
  }, [commitHistoryTransaction, setNodes, setEdges])

  const redo = useCallback(() => {
    commitHistoryTransaction()
    const { past, future } = historyRef.current
    if (future.length === 0) return
    const next = future[0]
    const nextPast = [
      ...past,
      { nodes: stripNodeCallbacks(nodesRef.current), edges: edgesRef.current },
    ]
    const nextFuture = future.slice(1)
    historyRef.current = { past: nextPast, future: nextFuture }
    liveDraftRef.current = null
    setLive(null)
    setNodes(next.nodes)
    setEdges(next.edges)
    setEditingNodeId(null)
    setHistoryCounts({ past: nextPast.length, future: nextFuture.length })
  }, [commitHistoryTransaction, setNodes, setEdges])

  const handleDraftChange = useCallback((nodeId: string, label: string) => {
    liveDraftRef.current = { id: nodeId, label }
    setLive(liveDraftRef.current)
  }, [])

  const commitNodeLabel = useCallback(
    (nodeId: string, label: string) => {
      if (liveDraftRef.current?.id === nodeId) {
        liveDraftRef.current = null
        setLive(null)
      }
      const target = nodesRef.current.find((node) => node.id === nodeId)
      const currentLabel = (target?.data as EditableNodeData)?.label ?? ""
      if (currentLabel === label) return
      pushHistory(nodesRef.current, edgesRef.current)
      setNodes((prev) =>
        prev.map((node) =>
          node.id === nodeId ? { ...node, data: { ...node.data, label } } : node
        )
      )
    },
    [pushHistory, setNodes]
  )

  const handleStopEdit = useCallback(() => {
    liveDraftRef.current = null
    setLive(null)
    setEditingNodeId(null)
  }, [])

  const renderedNodes = useMemo(
    () =>
      nodes.map((node) => ({
        ...node,
        data: {
          ...node.data,
          editing: node.id === editingNodeId,
          onDraftChange: handleDraftChange,
          onCommitLabel: commitNodeLabel,
          onStopEdit: handleStopEdit,
          onResizeStart: beginHistoryTransaction,
          onResizeEnd: commitHistoryTransaction,
        },
      })),
    [
      nodes,
      editingNodeId,
      handleDraftChange,
      commitNodeLabel,
      handleStopEdit,
      beginHistoryTransaction,
      commitHistoryTransaction,
    ]
  )

  const selectedNode = useMemo(
    () => nodes.find((node) => node.id === selectedNodeId) ?? null,
    [nodes, selectedNodeId]
  )
  const selectedEdge = useMemo(
    () => edges.find((edge) => edge.id === selectedEdgeId) ?? null,
    [edges, selectedEdgeId]
  )

  const onConnect = useCallback(
    (connection: Connection) => {
      if (!connection.source || !connection.target) return
      pushHistory(nodesRef.current, edgesRef.current)
      setEdges((eds) =>
        addEdge(
          {
            ...connection,
            id: `edge-${crypto.randomUUID().slice(0, 8)}`,
            type: "smoothstep",
            ...buildEdgeMarkers({}),
          },
          eds
        )
      )
    },
    [pushHistory, setEdges]
  )

  const addNode = (kind: "text" | "group") => {
    pushHistory(nodesRef.current, edgesRef.current)
    const id = `${kind}-${crypto.randomUUID().slice(0, 8)}`
    const width = kind === "group" ? 320 : 240
    const height = kind === "group" ? 220 : 120
    const offset = (nodesRef.current.length % 5) * 24 - 48

    // 优先在当前视口中心创建节点，避免画布平移后新节点出现在可视区外
    let position = { x: 120 + offset, y: 100 + offset }
    const rect = flowContainerRef.current?.getBoundingClientRect()
    if (rect && rect.width > 0 && rect.height > 0) {
      const center = flow.screenToFlowPosition({
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
      })
      position = {
        x: Math.round(center.x - width / 2 + offset),
        y: Math.round(center.y - height / 2 + offset),
      }
    }

    const next: FlowNode = {
      id,
      type: kind,
      position,
      width,
      height,
      style: {
        width,
        height,
        zIndex: kind === "group" ? -1 : 0,
      },
      data: { label: kind === "group" ? "新建分组" : "新卡片", color: "" },
    }
    setNodes((prev) => [...prev, next])
    setSelectedNodeId(id)
    setSelectedEdgeId(null)
    setEditingNodeId(id)
  }

  const applyAutoLayout = () => {
    if (nodesRef.current.length === 0) return
    pushHistory(nodesRef.current, edgesRef.current)
    const nextDirection = layoutDirection
    const arranged = autoLayoutFlowNodes(
      nodesRef.current,
      edgesRef.current,
      nextDirection
    )
    setNodes(arranged)
    setLayoutDirection(nextDirection === "LR" ? "TB" : "LR")
    requestAnimationFrame(() => {
      void flow.fitView({ duration: 240, padding: 0.16 })
    })
  }

  const updateSelectedNode = (patch: { label?: string; color?: string }) => {
    if (!selectedNodeId) return
    const target = nodesRef.current.find((node) => node.id === selectedNodeId)
    const current = (target?.data ?? {}) as EditableNodeData
    if (
      (patch.label === undefined || patch.label === (current.label ?? "")) &&
      (patch.color === undefined || patch.color === (current.color ?? ""))
    ) {
      return
    }
    pushHistory(nodesRef.current, edgesRef.current)
    setNodes((prev) =>
      prev.map((node) =>
        node.id === selectedNodeId
          ? { ...node, data: { ...node.data, ...patch } }
          : node
      )
    )
  }

  const updateSelectedEdgeLabel = (label: string) => {
    if (!selectedEdgeId) return
    beginHistoryTransaction()
    setEdges((prev) =>
      prev.map((edge) =>
        edge.id === selectedEdgeId
          ? { ...edge, label: label || undefined }
          : edge
      )
    )
  }

  const updateSelectedEdge = (patch: {
    color?: string
    fromEnd?: "none" | "arrow"
    toEnd?: "none" | "arrow"
  }) => {
    if (!selectedEdgeId) return
    pushHistory(nodesRef.current, edgesRef.current)
    setEdges((prev) =>
      prev.map((edge) => {
        if (edge.id !== selectedEdgeId) return edge
        const prevData = (edge.data ?? {}) as {
          color?: string
          fromEnd?: "none" | "arrow"
          toEnd?: "none" | "arrow"
          extra?: Record<string, unknown>
        }
        const nextData = {
          ...prevData,
          ...patch,
        }
        return {
          ...edge,
          data: nextData,
          ...buildEdgeMarkers(nextData),
        }
      })
    )
  }

  const deleteSelected = useCallback(() => {
    if (!selectedNodeId && !selectedEdgeId) return
    pushHistory(nodesRef.current, edgesRef.current)
    if (selectedNodeId) {
      setNodes((prev) => prev.filter((node) => node.id !== selectedNodeId))
      setEdges((prev) =>
        prev.filter(
          (edge) =>
            edge.source !== selectedNodeId && edge.target !== selectedNodeId
        )
      )
      setSelectedNodeId(null)
      if (editingNodeId === selectedNodeId) {
        liveDraftRef.current = null
        setLive(null)
        setEditingNodeId(null)
      }
    } else if (selectedEdgeId) {
      setEdges((prev) => prev.filter((edge) => edge.id !== selectedEdgeId))
      setSelectedEdgeId(null)
    }
  }, [
    selectedNodeId,
    selectedEdgeId,
    editingNodeId,
    pushHistory,
    setNodes,
    setEdges,
  ])

  const [restored, markRestored] = useState(false)
  const dirty =
    restored || historyCounts.past > 0 || summary.trim() !== "" || Boolean(live)
  const snapshot = useMemo(
    () =>
      toCanvasExport(
        live
          ? nodes.map((n) =>
              n.id === live.id
                ? { ...n, data: { ...n.data, label: live.label } }
                : n
            )
          : nodes,
        edges
      ),
    [nodes, edges, live]
  )
  const { candidate, choose, status } = useBackup(
    draftStorageKey,
    revision,
    dirty,
    snapshot,
    summary,
    deletedExternally
  )
  const handleSave = useCallback(() => {
    if (deletedExternally || candidate || saving || nodesRef.current.length === 0) return
    // 若用户正在就地编辑某个节点且未先失焦，将最新输入合并后再导出
    const pendingDraft = liveDraftRef.current
    const finalNodes = pendingDraft
      ? nodesRef.current.map((node) =>
          node.id === pendingDraft.id
            ? { ...node, data: { ...node.data, label: pendingDraft.label } }
            : node
        )
      : nodesRef.current
    if (pendingDraft) {
      setNodes(finalNodes)
      markRestored(true)
    }
    liveDraftRef.current = null
    setLive(null)
    setEditingNodeId(null)
    void onSave(toCanvasExport(finalNodes, edgesRef.current), summary.trim())
  }, [deletedExternally, saving, onSave, summary, candidate, setNodes])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault()
        handleSave()
        return
      }
      const target = event.target as HTMLElement | null
      const typing =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      if (event.key === "Escape" && fullscreen && !typing) {
        setFullscreen(false)
        return
      }
      if (typing) return
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
        event.preventDefault()
        if (event.shiftKey) redo()
        else undo()
        return
      }
      if (
        (event.key === "Delete" || event.key === "Backspace") &&
        !editingNodeId &&
        (selectedNodeId || selectedEdgeId)
      ) {
        const insideCanvas =
          target && flowContainerRef.current?.contains(target)
        if (insideCanvas || target === document.body) {
          event.preventDefault()
          deleteSelected()
        }
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [
    fullscreen,
    undo,
    redo,
    deleteSelected,
    handleSave,
    selectedNodeId,
    selectedEdgeId,
    editingNodeId,
  ])

  const canUndo = historyCounts.past > 0
  const canRedo = historyCounts.future > 0

  useEffect(() => {
    onDirtyChange?.(dirty)
  }, [dirty, onDirtyChange])

  useEffect(() => {
    return () => {
      onDirtyChange?.(false)
    }
  }, [onDirtyChange])

  if (candidate)
    return (
      <section className="min-h-0 overflow-auto p-4 text-sm">
        <p>
          发现未保存的白板 · {new Date(candidate.updatedAt).toLocaleString()}{" "}
          {candidate.revision !== revision && "工作稿已更新，请对照后合并。"}
        </p>
        <div className="flex gap-2">
          <ButtonPrimitive
            onClick={() => {
              pushHistory(nodes, edges)
              setNodes(toFlowNodes(candidate.content))
              setEdges(toFlowEdges(candidate.content))
              setSummary(candidate.summary)
              markRestored(true)
              choose(true)
            }}
          >
            恢复到编辑器
          </ButtonPrimitive>
          <ButtonPrimitive onClick={() => choose(false)}>
            丢弃草稿
          </ButtonPrimitive>
          <ButtonPrimitive onClick={onCancel}>返回阅读</ButtonPrimitive>
        </div>
        <div className="grid gap-2 md:grid-cols-2">
          {[candidate.content, initialCanvas].map((item, i) => (
            <pre className="break-all whitespace-pre-wrap" key={i}>
              {i ? "当前工作稿" : "本地草稿"}
              {JSON.stringify(item, null, 2)}
            </pre>
          ))}
        </div>
      </section>
    )
  return (
    <div
      className={
        fullscreen
          ? "fixed inset-0 z-40 flex flex-col bg-background"
          : "flex min-h-0 flex-1 flex-col bg-background"
      }
    >
      {deletedExternally && fullscreen && (
        <p role="alert" className="px-4 py-2 text-sm text-destructive">
          原笔记已被删除，无法继续保存。请在退出前复制白板内容。
        </p>
      )}
      {status && (
        <p role="status" className="px-4 text-xs">
          {status}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2 border-b bg-card px-4 py-2">
        <Button
          type="button"
          variant="outline"
          className="px-2 text-xs"
          disabled={saving}
          onClick={() => addNode("text")}
        >
          <Plus />
          添加卡片
        </Button>
        <Button
          type="button"
          variant="outline"
          className="px-2 text-xs"
          disabled={saving}
          onClick={() => addNode("group")}
        >
          <SquareDashed />
          添加分组
        </Button>
        <Button
          type="button"
          variant="outline"
          className="px-2 text-xs"
          disabled={saving || nodes.length === 0}
          title={`按连线与分组自动整理布局（下次方向：${layoutDirection === "LR" ? "从左到右" : "从上到下"}）`}
          onClick={applyAutoLayout}
        >
          <Workflow />
          整理布局
        </Button>
        <div className="flex items-center gap-0.5 border-l pl-2">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-8"
            aria-label="撤销"
            title="撤销 (Ctrl+Z)"
            disabled={saving || !canUndo}
            onClick={undo}
          >
            <Undo2 className="size-4" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-8"
            aria-label="重做"
            title="重做 (Ctrl+Shift+Z)"
            disabled={saving || !canRedo}
            onClick={redo}
          >
            <Redo2 className="size-4" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-8"
            aria-label="适应画布"
            title="适应画布"
            disabled={nodes.length === 0}
            onClick={() => void flow.fitView({ duration: 220, padding: 0.16 })}
          >
            <Scan className="size-4" />
          </Button>
        </div>

        <Input
          aria-label="修改说明"
          placeholder="修改说明（可选）…"
          className="h-8 min-w-32 flex-1 basis-32 text-xs sm:max-w-52"
          value={summary}
          disabled={saving}
          onChange={(event) => setSummary(event.target.value)}
        />

        <div className="ml-auto flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            className="px-2 text-xs"
            aria-label={fullscreen ? "退出全屏" : "全屏编辑"}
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
          <Button
            type="button"
            variant="ghost"
            className="px-2 text-xs"
            disabled={saving}
            onClick={onCancel}
          >
            {deletedExternally ? "放弃退出" : "取消"}
          </Button>
          {deletedExternally ? (
            <Button
              type="button"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(JSON.stringify(snapshot, null, 2))
                } catch {
                  window.alert("复制失败，请检查浏览器剪贴板权限。")
                }
              }}
            >
              复制白板 JSON
            </Button>
          ) : (
            <Button
              type="button"
              className="px-2 text-xs"
              disabled={saving || nodes.length === 0}
              onClick={handleSave}
            >
              {saving ? "保存中…" : "保存工作稿"}
            </Button>
          )}
        </div>
      </div>

      <div ref={flowContainerRef} className="relative min-h-0 flex-1">
        {/* 画布内浮动属性条：避免在工具栏下方增删整行引发画布跳动 */}
        {selectedNode && (
          <div
            role="toolbar"
            aria-label={selectedNode.type === "group" ? "分组属性" : "卡片属性"}
            className="absolute top-3 left-3 z-10 flex max-w-[calc(100%-24px)] flex-wrap items-center gap-2.5 rounded-lg border bg-popover/95 px-3 py-1.5 text-xs shadow-lg backdrop-blur-xs"
          >
            <span className="font-medium text-muted-foreground">
              {selectedNode.type === "group" ? "分组" : "卡片"}
            </span>
            <Input
              aria-label="节点文本"
              className="h-8 w-44 text-xs sm:w-56"
              value={String(
                (selectedNode.data as { label?: string }).label ?? ""
              )}
              onChange={(event) =>
                updateSelectedNode({ label: event.target.value })
              }
            />
            <div className="flex items-center gap-1.5">
              {BOARD_COLOR_OPTIONS.map((option) => {
                const active =
                  String(
                    (selectedNode.data as { color?: string }).color ?? ""
                  ) === option.value
                return (
                  <ButtonPrimitive
                    key={option.label}
                    type="button"
                    title={option.label}
                    aria-label={`颜色 ${option.label}`}
                    aria-pressed={active}
                    className={`size-5 rounded-full border transition-transform ${
                      option.value === ""
                        ? "border-muted-foreground/50 bg-card"
                        : "border-transparent"
                    } ${active ? "scale-110 ring-2 ring-primary ring-offset-1" : ""}`}
                    style={
                      option.value === ""
                        ? undefined
                        : { backgroundColor: option.hex }
                    }
                    onClick={() => updateSelectedNode({ color: option.value })}
                  />
                )
              })}
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-8 text-destructive hover:text-destructive"
              aria-label="删除选中对象"
              title="删除选中 (Delete)"
              disabled={saving}
              onClick={deleteSelected}
            >
              <Trash2 className="size-4" />
            </Button>
          </div>
        )}

        {selectedEdge && !selectedNode && (
          <div
            role="toolbar"
            aria-label="连线属性"
            className="absolute top-3 left-3 z-10 flex max-w-[calc(100%-24px)] flex-wrap items-center gap-2 rounded-lg border bg-popover/95 px-3 py-1.5 text-xs shadow-lg backdrop-blur-xs"
          >
            <span className="font-medium text-muted-foreground">连线</span>
            <Input
              aria-label="连线标签"
              placeholder="输入连线说明…"
              className="h-8 w-44 text-xs sm:w-52"
              value={
                typeof selectedEdge.label === "string" ? selectedEdge.label : ""
              }
              onFocus={beginHistoryTransaction}
              onChange={(event) => updateSelectedEdgeLabel(event.target.value)}
              onBlur={commitHistoryTransaction}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault()
                  commitHistoryTransaction()
                  event.currentTarget.blur()
                }
              }}
            />
            <div
              role="group"
              aria-label="连线箭头"
              className="flex items-center gap-0.5 rounded-md border bg-card p-0.5"
            >
              {(
                [
                  {
                    label: "→",
                    title: "单向箭头",
                    fromEnd: "none",
                    toEnd: "arrow",
                  },
                  {
                    label: "↔",
                    title: "双向箭头",
                    fromEnd: "arrow",
                    toEnd: "arrow",
                  },
                  {
                    label: "—",
                    title: "无箭头",
                    fromEnd: "none",
                    toEnd: "none",
                  },
                ] as const
              ).map((preset) => {
                const edgeData = (selectedEdge.data ?? {}) as {
                  fromEnd?: string
                  toEnd?: string
                }
                const curFrom = edgeData.fromEnd === "arrow" ? "arrow" : "none"
                const curTo = edgeData.toEnd === "none" ? "none" : "arrow"
                const active =
                  curFrom === preset.fromEnd && curTo === preset.toEnd
                return (
                  <Button
                    key={preset.title}
                    type="button"
                    variant={active ? "secondary" : "ghost"}
                    size="xs"
                    title={preset.title}
                    aria-label={preset.title}
                    aria-pressed={active}
                    onClick={() =>
                      updateSelectedEdge({
                        fromEnd: preset.fromEnd,
                        toEnd: preset.toEnd,
                      })
                    }
                  >
                    {preset.label}
                  </Button>
                )
              })}
            </div>
            <div className="flex items-center gap-1.5">
              {BOARD_COLOR_OPTIONS.map((option) => {
                const active =
                  String(
                    (selectedEdge.data as { color?: string } | undefined)
                      ?.color ?? ""
                  ) === option.value
                return (
                  <ButtonPrimitive
                    key={option.label}
                    type="button"
                    title={option.label}
                    aria-label={`连线颜色 ${option.label}`}
                    aria-pressed={active}
                    className={`size-4.5 rounded-full border transition-transform ${
                      option.value === ""
                        ? "border-muted-foreground/50 bg-card"
                        : "border-transparent"
                    } ${active ? "scale-110 ring-2 ring-primary ring-offset-1" : ""}`}
                    style={
                      option.value === ""
                        ? undefined
                        : { backgroundColor: option.hex }
                    }
                    onClick={() => updateSelectedEdge({ color: option.value })}
                  />
                )
              })}
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-8 text-destructive hover:text-destructive"
              aria-label="删除选中连线"
              title="删除选中 (Delete)"
              disabled={saving}
              onClick={deleteSelected}
            >
              <Trash2 className="size-4" />
            </Button>
          </div>
        )}

        <ReactFlow
          ariaLabelConfig={boardEditorLabels}
          nodes={renderedNodes}
          edges={edges}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          onNodeDragStart={beginHistoryTransaction}
          onNodeDragStop={commitHistoryTransaction}
          nodeTypes={nodeTypes}
          connectionMode={ConnectionMode.Loose}
          minZoom={0.1}
          maxZoom={4}
          zoomOnScroll={true}
          zoomOnPinch={true}
          zoomOnDoubleClick={false}
          fitView
          fitViewOptions={boardFitOptions}
          proOptions={{ hideAttribution: true }}
          onNodeClick={(_, node) => {
            setSelectedNodeId(node.id)
            setSelectedEdgeId(null)
          }}
          onNodeDoubleClick={(_, node) => {
            setSelectedNodeId(node.id)
            setSelectedEdgeId(null)
            setEditingNodeId(node.id)
          }}
          onEdgeClick={(_, edge) => {
            setSelectedEdgeId(edge.id)
            setSelectedNodeId(null)
            setEditingNodeId(null)
          }}
          onPaneClick={() => {
            setSelectedNodeId(null)
            setSelectedEdgeId(null)
            setEditingNodeId(null)
          }}
        >
          <Background gap={20} size={1} color="var(--border)" />
          <Controls showInteractive={false} />
          {showMap && (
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
      </div>
    </div>
  )
}

export function BoardEditor(props: {
  draftStorageKey: string
  revision: string
  initialCanvas: BoardCanvas
  saving: boolean
  deletedExternally: boolean
  onDirtyChange?: (dirty: boolean) => void
  onSave: (canvas: BoardCanvas, summary: string) => Promise<void>
  onCancel: () => void
}) {
  return (
    <ReactFlowProvider>
      <BoardEditorInner {...props} />
    </ReactFlowProvider>
  )
}
