// Older releases wrote paired comments. Read them only to migrate existing files.
const markerLine = /^<!-- agents-md:(begin|end) id="([^"\r\n]+)" -->\r?$/gm
export const compositionConflict =
  "项目中的历史片段已被修改或无法唯一定位，请手工合并后重新预览。"

function legacyBlocks(source) {
  const blocks = []
  let open
  for (const match of source.matchAll(markerLine)) {
    const [, kind, id] = match
    if (kind === "begin" && !open) {
      open = {
        id,
        start: match.index,
        bodyStart: match.index + match[0].length,
      }
    } else if (kind === "end" && open?.id === id) {
      blocks.push({
        id,
        start: open.start,
        end: match.index + match[0].trimEnd().length,
        body: source
          .slice(open.bodyStart, match.index)
          .replace(/^\n|\r?\n$/g, ""),
      })
      open = undefined
    } else {
      throw new Error(compositionConflict)
    }
  }
  if (open) throw new Error(compositionConflict)
  return blocks
}

export function composeTemplatePreview(snippets, snippetIds) {
  const byId = new Map((snippets || []).map((item) => [item.id, item]))
  const parts = []
  for (const id of snippetIds || []) {
    const snippet = byId.get(id)
    if (!snippet) continue
    const body = String(snippet.content ?? "")
      .replace(/\r\n/g, "\n")
      .trim()
    if (body) parts.push(body)
  }
  return parts.length ? `${parts.join("\n\n")}\n` : ""
}

function uniqueRange(source, text) {
  if (!text) return
  let found
  let offset = 0
  while (offset <= source.length) {
    const start = source.indexOf(text, offset)
    if (start < 0) break
    const end = start + text.length
    if (
      (start === 0 || source[start - 1] === "\n") &&
      (end === source.length || source[end] === "\r" || source[end] === "\n")
    ) {
      if (found) return
      found = { start, end }
    }
    offset = start + 1
  }
  return found
}

function locateSegments(source, saved, snippets, eol) {
  let drifted = false
  const rawLegacy = legacyBlocks(source)
  const locations = []
  const marked = new Set()
  for (const block of rawLegacy) {
    const previous = saved.find((s) => s.id === block.id)
    const baseline =
      previous?.text ?? snippets.find((s) => s.id === block.id)?.content
    if (
      marked.has(block.id) ||
      baseline === undefined ||
      block.body !== baseline.trim().replace(/\r?\n/g, eol)
    ) {
      drifted = true
      continue
    }
    marked.add(block.id)
    locations.push(block)
  }
  for (const segment of saved) {
    if (marked.has(segment.id) || !segment.text) continue
    const range = uniqueRange(source, segment.text.replace(/\r?\n/g, eol))
    if (!range) {
      drifted = true
      continue
    }
    locations.push({ id: segment.id, ...range })
  }
  locations.sort((a, b) => a.start - b.start)
  const nonOverlapping = []
  for (const loc of locations) {
    const prev = nonOverlapping[nonOverlapping.length - 1]
    if (prev && loc.start < prev.end) {
      drifted = true
      continue
    }
    nonOverlapping.push(loc)
  }
  return { locations: nonOverlapping, drifted }
}

export function composeProject(current, previous, snippets, ids, resolution) {
  const source = String(current ?? "")
  const eol = source.includes("\r\n") ? "\r\n" : "\n"
  const saved = previous?.segments ?? []
  const selected = (ids || []).map((id) => {
    const snippet = snippets.find((item) => item.id === id)
    const prior = saved.find((item) => item.id === id)
    if (!snippet && !prior) throw new Error("所选片段已删除，请重新选择。")
    const text = String(snippet ? snippet.content : prior.text)
      .trim()
      .replace(/\r?\n/g, eol)
    return { id, name: snippet?.name ?? prior.name, text }
  })

  if (resolution !== undefined) {
    let content = String(resolution)
    for (const block of legacyBlocks(content).reverse()) {
      content =
        content.slice(0, block.start) + block.body + content.slice(block.end)
    }
    const normalized = content.replace(/\r\n/g, "\n")
    const ranges = []
    const segments = []
    for (const segment of selected) {
      const range = uniqueRange(normalized, segment.text.replace(/\r?\n/g, "\n"))
      if (
        !range ||
        ranges.some((r) => r.start < range.end && r.end > range.start)
      )
        continue
      segments.push(segment)
      ranges.push(range)
    }
    return { content, segments }
  }

  const { locations, drifted } = locateSegments(source, saved, snippets, eol)
  const adopted = selected.filter(
    (segment) =>
      !saved.some((old) => old.id === segment.id) &&
      segment.text &&
      uniqueRange(source, segment.text)
  )
  let cursor = 0
  let content = ""
  const existingIds = new Set(locations.map((loc) => loc.id))
  const selectedIds = new Set(selected.map((s) => s.id))
  const insertedIds = new Set()
  let next = 0

  for (const location of locations) {
    content += source.slice(cursor, location.start)
    cursor = location.end
    if (selectedIds.has(location.id)) {
      const group = []
      while (next < selected.length) {
        const segment = selected[next++]
        if (insertedIds.has(segment.id)) continue
        if (segment.text) group.push(segment.text)
        insertedIds.add(segment.id)
        if (existingIds.has(segment.id)) break
      }
      content += group.join(eol + eol)
    } else if (source.startsWith(eol + eol, cursor)) {
      cursor += 2 * eol.length
    } else if (cursor + eol.length === source.length && source.endsWith(eol)) {
      // The final line ending belongs to the removed segment. Keeping it
      // would insert a blank line before each replacement template.
      cursor += eol.length
    }
  }
  content += source.slice(cursor)

  const extra = selected
    .filter(
      (s) => !insertedIds.has(s.id) && s.text && !uniqueRange(content, s.text)
    )
    .map((s) => s.text)
  if (extra.length) {
    if (content && !content.endsWith(eol)) content += eol
    if (content && !content.endsWith(eol + eol)) content += eol
    content += extra.join(eol + eol) + eol
  }
  if (!content.trim()) content = ""

  return {
    content,
    segments: selected,
    drifted:
      drifted || locateSegments(content, selected, snippets, eol).drifted,
    adopted: adopted.length > 0,
  }
}

export function evaluateProjectBinding(current, binding, snippets, templates) {
  if (!binding) {
    return {
      status: "unbound",
      templateId: "",
      templateName: "",
      snippetIds: [],
      expectedContent: null,
    }
  }
  const template = binding.templateId
    ? (templates || []).find((t) => t.id === binding.templateId)
    : undefined
  const targetSnippetIds = template
    ? template.snippetIds.filter((id) => snippets.some((s) => s.id === id))
    : (binding.segments || [])
        .map((s) => s.id)
        .filter((id) => snippets.some((s) => s.id === id))
  const templateId = template ? template.id : ""
  const templateName = template ? template.name : ""

  const normalizedCurrent = String(current ?? "").replace(/\r\n/g, "\n")
  let composed
  try {
    composed = composeProject(
      normalizedCurrent,
      binding,
      snippets,
      targetSnippetIds
    )
  } catch {
    return {
      status: "drifted",
      templateId,
      templateName,
      snippetIds: targetSnippetIds,
      expectedContent: null,
    }
  }

  if (!composed.drifted && normalizedCurrent === composed.content) {
    return {
      status: "synced",
      templateId,
      templateName,
      snippetIds: targetSnippetIds,
      expectedContent: composed.content,
    }
  }

  if (composed.drifted) {
    return {
      status: "drifted",
      templateId,
      templateName,
      snippetIds: targetSnippetIds,
      expectedContent: composed.content,
    }
  }

  return {
    status: "outdated",
    templateId,
    templateName,
    snippetIds: targetSnippetIds,
    expectedContent: composed.content,
  }
}
