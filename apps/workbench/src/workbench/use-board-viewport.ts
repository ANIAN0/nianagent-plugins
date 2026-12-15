import { useEffect, useRef } from "react"
import { useReactFlow, useStore } from "@xyflow/react"

export const boardFitOptions = { padding: 0.16, maxZoom: 1.25 }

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
