// Keep filesystem targets out of href. Only explicit activation in notes can open them.
/** @param {string} href */
export function localLinkAttributes(href) {
  const file = /^file:\/\/(?:localhost)?(\/[^/\\].*|\/)$/i.exec(href)
  let path = file ? file[1] : href
  if (!file && !/^[a-z]:[\\/]/i.test(path)) return null
  try {
    path = decodeURIComponent(path)
  } catch {
    return null
  }
  if (file && /^\/[a-z]:[\\/]/i.test(path)) path = path.slice(1)
  if (/[\x00-\x1f\x7f]/.test(path) || /^[\\/]{2}/.test(path)) return null
  const escaped = path
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
  return 'href="#" data-local-path="' + escaped + '" title="' + escaped + '"'
}
