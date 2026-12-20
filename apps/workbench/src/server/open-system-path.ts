import { spawn } from "node:child_process"

// Caller validates the target. Never interpolate user paths into a shell.
export async function openSystemPath(target: string) {
  const command =
    process.platform === "win32"
      ? "explorer.exe"
      : process.platform === "darwin"
        ? "open"
        : "xdg-open"
  const child = spawn(command, [target], { detached: true, stdio: "ignore" })
  await new Promise<void>((resolve, reject) => {
    child.once("error", reject)
    child.once("spawn", resolve)
  })
  child.unref()
}
