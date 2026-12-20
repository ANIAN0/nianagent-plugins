// The host supplies the plugin identity. No URL or native command is accepted.
export function emitWorkbenchNotice(
  host,
  { pageId, target, revision, message = "", restored = false, resolved = false },
) {
  if (
    !/^[\w-]{1,64}$/.test(pageId) ||
    !/^[\w.-]{1,128}$/.test(target) ||
    !Number.isSafeInteger(revision) ||
    revision < 1
  )
    return false;
  const text = String(message)
    .replace(/[\u0000-\u001f]/g, " ")
    .trim()
    .slice(0, 180);
  if (!text && !resolved) return false;
  host.emit("workbench.notice", { pageId, target, revision, message: text, restored, resolved });
  return true;
}
