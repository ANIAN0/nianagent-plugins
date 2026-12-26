import type { V2Block } from "./v2-api"

/** 块级差异行：同/改（成对）/仅左/仅右；成对来自 LCS 空档两侧按序配对（确定性展示，不猜测语义）。 */
export type CompareRow = {
  status: "same" | "changed" | "left-only" | "right-only"
  left?: V2Block
  right?: V2Block
}

export function blockDiff(left: V2Block[], right: V2Block[]): CompareRow[] {
  const rows: CompareRow[] = []
  const same = (a: V2Block, b: V2Block) =>
    a.type === b.type && a.text === b.text && a.html === b.html
  // 超大文档按位置比较，限制主线程的时间与内存开销。
  if ((left.length + 1) * (right.length + 1) > 1000000) {
    for (let i = 0; i < Math.max(left.length, right.length); i++) {
      const a = left[i]
      const b = right[i]
      if (!a) rows.push({ status: "right-only", right: b })
      else if (!b) rows.push({ status: "left-only", left: a })
      else rows.push({ status: same(a, b) ? "same" : "changed", left: a, right: b })
    }
    return rows
  }
  const lcs: number[][] = Array.from({ length: left.length + 1 }, () =>
    new Array(right.length + 1).fill(0)
  )
  for (let i = left.length - 1; i >= 0; i--)
    for (let j = right.length - 1; j >= 0; j--)
      lcs[i][j] = same(left[i], right[j])
        ? lcs[i + 1][j + 1] + 1
        : Math.max(lcs[i + 1][j], lcs[i][j + 1])
  let i = 0
  let j = 0
  while (i < left.length || j < right.length) {
    if (i < left.length && j < right.length && same(left[i], right[j])) {
      rows.push({ status: "same", left: left[i], right: right[j] })
      i++
      j++
      continue
    }
    const deleteRun: V2Block[] = []
    const insertRun: V2Block[] = []
    while (i < left.length || j < right.length) {
      if (i < left.length && j < right.length && same(left[i], right[j])) break
      if (j >= right.length || (i < left.length && lcs[i + 1][j] >= lcs[i][j + 1]))
        deleteRun.push(left[i++])
      else insertRun.push(right[j++])
    }
    const paired = Math.min(deleteRun.length, insertRun.length)
    for (let k = 0; k < paired; k++)
      rows.push({ status: "changed", left: deleteRun[k], right: insertRun[k] })
    for (let k = paired; k < deleteRun.length; k++)
      rows.push({ status: "left-only", left: deleteRun[k] })
    for (let k = paired; k < insertRun.length; k++)
      rows.push({ status: "right-only", right: insertRun[k] })
  }
  return rows
}

export type InlineDiffSegment = {
  type: "same" | "del" | "add"
  text: string
}

const tokenizeText = (input: string): string[] => {
  // 按空白、标点、英文单词或单字切分，兼顾中英文混排可读性
  const tokens = input.match(/\s+|[A-Za-z0-9_]+|./gu)
  return tokens ?? []
}

/** 块内行内差异：用于 changed 段落下方展示细粒度增删，不修改冻结块 DOM 投影。 */
export function inlineTextDiff(
  leftText: string,
  rightText: string
): InlineDiffSegment[] {
  const a = tokenizeText(leftText)
  const b = tokenizeText(rightText)
  if ((a.length + 1) * (b.length + 1) > 40000) {
    // 过长文本降级为整段替换，避免卡顿主线程
    const out: InlineDiffSegment[] = []
    if (leftText) out.push({ type: "del", text: leftText })
    if (rightText) out.push({ type: "add", text: rightText })
    return out
  }
  const m = a.length
  const n = b.length
  const dp: number[][] = Array.from({ length: m + 1 }, () =>
    new Array(n + 1).fill(0)
  )
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] =
        a[i] === b[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1])
    }
  }
  const raw: InlineDiffSegment[] = []
  let i = 0
  let j = 0
  while (i < m || j < n) {
    if (i < m && j < n && a[i] === b[j]) {
      raw.push({ type: "same", text: a[i] })
      i++
      j++
    } else if (j < n && (i === m || dp[i][j + 1] >= dp[i + 1][j])) {
      raw.push({ type: "add", text: b[j] })
      j++
    } else {
      raw.push({ type: "del", text: a[i] })
      i++
    }
  }
  const merged: InlineDiffSegment[] = []
  for (const seg of raw) {
    const prev = merged[merged.length - 1]
    if (prev && prev.type === seg.type) prev.text += seg.text
    else merged.push({ ...seg })
  }
  return merged
}
