export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { trackWorkbenchRequests } = await import("./server/workbench-requests")
    trackWorkbenchRequests()
  }
}
