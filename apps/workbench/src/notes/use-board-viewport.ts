import { useEffect, useRef } from "react"
import { type AriaLabelConfig, useReactFlow, useStore } from "@xyflow/react"

export const boardFitOptions = { padding: 0.16, maxZoom: 1.25 }

// 当前 React Flow 在键盘可用时读取 keyboardDisabled，两个入口保持一致。
function nodeInstructions(text: string) {
  return {
    "node.a11yDescription.default": text,
    "node.a11yDescription.keyboardDisabled": text,
  }
}

export const boardReaderLabels = {
  "controls.ariaLabel": "画布视图",
  "controls.zoomIn.ariaLabel": "放大画布",
  "controls.zoomOut.ariaLabel": "缩小画布",
  "controls.fitView.ariaLabel": "适应画布",
  "minimap.ariaLabel": "画布缩略图",
  ...nodeInstructions("按回车或空格选中节点，按 Esc 取消选择。"),
  "edge.a11yDescription.default": "按回车或空格选中连线，按 Esc 取消选择。",
} satisfies Partial<AriaLabelConfig>

const directions: Record<string, string> = {
  up: "上",
  down: "下",
  left: "左",
  right: "右",
}

export const boardEditorLabels = {
  ...boardReaderLabels,
  "handle.ariaLabel": "连接点",
  ...nodeInstructions("按回车或空格选中节点，用方向键移动，按 Esc 取消选择。"),
  "node.a11yDescription.ariaLiveMessage": ({ direction, x, y }) =>
    `从坐标（${x}，${y}）向${directions[direction]}移动节点。`,
} satisfies Partial<AriaLabelConfig>

// React Flow 的 fitView 只处理挂载，切换侧栏和全屏时需要重新适配。
export function useBoardViewport() {
  const flow = useReactFlow()
  const width = useStore((state) => state.width)
  const height = useStore((state) => state.height)
  const previous = useRef({ width, height })
  useEffect(() => {
    if (!width || !height) return
    const last = previous.current
    if (last.width === width && last.height === height) return
    if (!last.width || !last.height) {
      previous.current = { width, height }
      return
    }
    const frame = requestAnimationFrame(() => {
      previous.current = { width, height }
      void flow.fitView(boardFitOptions)
    })
    return () => cancelAnimationFrame(frame)
  }, [flow, width, height])
  return { flow, showMap: width >= 640 && height >= 480 }
}
