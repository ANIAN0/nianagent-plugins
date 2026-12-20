// Portable links omit the desktop process binding. localUrl preserves it during in-app navigation.
export function sessionPath(id: string) {
  return "/sessions/" + encodeURIComponent(id)
}
