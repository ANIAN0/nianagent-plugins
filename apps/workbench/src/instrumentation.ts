export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { trackWorkbenchRequests } = await import("./server/workbench-requests")
    trackWorkbenchRequests()
    if (process.env.NODE_ENV === "development") {
      const id = process.env.MOON_MANAGED_DEV_ID
      if (id && id === process.env.MOON_WORKBENCH_DEV_ID) {
        // Moon removes the managed registration on disconnect or failed startup.
        const { registerDevelopment } = await import("./server/development-registration.mjs")
        await registerDevelopment(id, process.env.MOON_WORKBENCH_LINK_TOKEN)
      }
    }
  }
}
