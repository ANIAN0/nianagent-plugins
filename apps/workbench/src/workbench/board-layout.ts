import dagre from "@dagrejs/dagre"
import {
  MarkerType,
  type Edge as FlowEdge,
  type Node as FlowNode,
} from "@xyflow/react"
import type { BoardCanvas, BoardEdge, BoardNode } from "./v2-api"

export const CANVAS_PRESET_COLORS: Record<string, string> = {
  "1": "#ef4444",
  "2": "#f97316",
  "3": "#eab308",
  "4": "#22c55e",
  "5": "#06b6d4",
  "6": "#a855f7",
}

export const BOARD_COLOR_OPTIONS: {
  value: string
  label: string
  hex: string
}[] = [
  { value: "", label: "默认", hex: "transparent" },
  { value: "1", label: "红", hex: "#ef4444" },
  { value: "2", label: "橙", hex: "#f97316" },
  { value: "3", label: "黄", hex: "#eab308" },
  { value: "4", label: "绿", hex: "#22c55e" },
  { value: "5", label: "青", hex: "#06b6d4" },
  { value: "6", label: "紫", hex: "#a855f7" },
]

export function resolveCanvasColor(color?: string): string | undefined {
  if (!color) return undefined
  if (CANVAS_PRESET_COLORS[color]) return CANVAS_PRESET_COLORS[color]
  if (/^#[0-9a-f]{3,8}$/i.test(color)) return color
  return undefined
}

const VALID_SIDES = new Set(["top", "right", "bottom", "left"])

export function normalizeCanvasSide(side?: unknown): string | undefined {
  return typeof side === "string" && VALID_SIDES.has(side) ? side : undefined
}

export function buildEdgeMarkers(
  edge: Pick<BoardEdge, "fromEnd" | "toEnd" | "color">,
  highlighted?: boolean
): Pick<FlowEdge, "markerStart" | "markerEnd" | "style"> {
  const resolvedColor = highlighted
    ? "var(--status-warning)"
    : (resolveCanvasColor(edge.color) ?? "var(--muted-foreground)")
  return {
    style: highlighted
      ? { stroke: "var(--status-warning)", strokeWidth: 2 }
      : {
          stroke: resolveCanvasColor(edge.color) ?? "var(--muted-foreground)",
          strokeWidth: 1.5,
        },
    markerStart:
      edge.fromEnd === "arrow"
        ? {
            type: MarkerType.ArrowClosed,
            width: 15,
            height: 15,
            color: resolvedColor,
          }
        : undefined,
    markerEnd:
      edge.toEnd === "none"
        ? undefined
        : {
            type: MarkerType.ArrowClosed,
            width: 15,
            height: 15,
            color: resolvedColor,
          },
  }
}

export function nodeDimensions(node: FlowNode): {
  width: number
  height: number
} {
  const width = Number(
    node.measured?.width ?? node.width ?? node.style?.width ?? 240
  )
  const height = Number(
    node.measured?.height ?? node.height ?? node.style?.height ?? 120
  )
  return {
    width: Number.isFinite(width) && width > 0 ? width : 240,
    height: Number.isFinite(height) && height > 0 ? height : 120,
  }
}

/** 根据边连线与分组包含关系计算无重叠层级布局（LR=从左到右，TB=从上到下）。 */
export function autoLayoutFlowNodes(
  nodes: FlowNode[],
  edges: FlowEdge[],
  direction: "LR" | "TB" = "LR"
): FlowNode[] {
  if (nodes.length === 0) return nodes

  const graph = new dagre.graphlib.Graph({ compound: true })
  graph.setDefaultEdgeLabel(() => ({}))
  graph.setGraph({
    rankdir: direction,
    nodesep: 44,
    ranksep: 72,
    edgesep: 24,
    marginx: 32,
    marginy: 32,
  })

  const groups = nodes.filter((node) => node.type === "group")
  const parentById = new Map<string, string>()

  // 根据当前几何包含关系推导节点所属的最小面积分组
  for (const node of nodes) {
    const { width, height } = nodeDimensions(node)
    const cx = node.position.x + width / 2
    const cy = node.position.y + height / 2
    let bestGroup: { id: string; area: number } | null = null
    for (const group of groups) {
      if (group.id === node.id) continue
      const gDim = nodeDimensions(group)
      const inside =
        cx >= group.position.x &&
        cx <= group.position.x + gDim.width &&
        cy >= group.position.y &&
        cy <= group.position.y + gDim.height
      if (!inside) continue
      const area = gDim.width * gDim.height
      if (!bestGroup || area < bestGroup.area) {
        bestGroup = { id: group.id, area }
      }
    }
    if (bestGroup) {
      parentById.set(node.id, bestGroup.id)
    }
  }

  for (const node of nodes) {
    const { width, height } = nodeDimensions(node)
    graph.setNode(node.id, { width, height })
  }

  for (const [childId, groupId] of parentById.entries()) {
    graph.setParent(childId, groupId)
  }

  const nodeIdSet = new Set(nodes.map((node) => node.id))
  for (const edge of edges) {
    if (
      nodeIdSet.has(edge.source) &&
      nodeIdSet.has(edge.target) &&
      edge.source !== edge.target
    ) {
      graph.setEdge(edge.source, edge.target)
    }
  }

  dagre.layout(graph)

  // 计算每组新的外框边界，确保分组有足够的顶部标题留白与内边距
  const layouted = nodes.map((node) => {
    const pos = graph.node(node.id)
    if (!pos) return node
    const prevDim = nodeDimensions(node)
    const width = Math.round(pos.width ?? prevDim.width)
    const height = Math.round(pos.height ?? prevDim.height)
    const x = Math.round(pos.x - width / 2)
    const y = Math.round(pos.y - height / 2)
    return {
      ...node,
      position: { x, y },
      width: node.type === "group" ? Math.max(width, 220) : prevDim.width,
      height: node.type === "group" ? Math.max(height, 140) : prevDim.height,
      style: {
        ...node.style,
        width: node.type === "group" ? Math.max(width, 220) : prevDim.width,
        height: node.type === "group" ? Math.max(height, 140) : prevDim.height,
      },
    }
  })

  return layouted
}

export function extractBoardExtra(
  record: Record<string, unknown>,
  knownKeys: readonly string[]
): Record<string, unknown> | undefined {
  const known = new Set(knownKeys)
  const extra: Record<string, unknown> = {}
  let hasExtra = false
  for (const [key, value] of Object.entries(record)) {
    if (!known.has(key) && value !== undefined) {
      extra[key] = value
      hasExtra = true
    }
  }
  return hasExtra ? extra : undefined
}

export function toCanvasExport(
  nodes: FlowNode[],
  edges: FlowEdge[]
): BoardCanvas {
  const nextNodes: BoardNode[] = nodes.map((node) => {
    const dim = nodeDimensions(node)
    const data = (node.data ?? {}) as {
      label?: string
      color?: string
      extra?: Record<string, unknown>
    }
    return {
      ...(data.extra ?? {}),
      id: node.id,
      type: node.type === "group" ? "group" : "text",
      x: Math.round(node.position.x),
      y: Math.round(node.position.y),
      width: Math.round(dim.width),
      height: Math.round(dim.height),
      text: String(data.label ?? ""),
      color: String(data.color ?? "") || undefined,
    }
  })
  const nextEdges: BoardEdge[] = edges.map((edge) => {
    const data = (edge.data ?? {}) as {
      color?: string
      fromEnd?: string
      toEnd?: string
      extra?: Record<string, unknown>
    }
    const fromSide = normalizeCanvasSide(edge.sourceHandle)
    const toSide = normalizeCanvasSide(edge.targetHandle)
    return {
      ...(data.extra ?? {}),
      id: edge.id,
      from: edge.source,
      to: edge.target,
      ...(fromSide ? { fromSide } : {}),
      ...(toSide ? { toSide } : {}),
      ...(data.fromEnd ? { fromEnd: data.fromEnd } : {}),
      ...(data.toEnd ? { toEnd: data.toEnd } : {}),
      ...(data.color ? { color: data.color } : {}),
      label: typeof edge.label === "string" ? edge.label : undefined,
    }
  })
  return { nodes: nextNodes, edges: nextEdges }
}
