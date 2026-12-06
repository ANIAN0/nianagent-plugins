export async function activate(host) {
  try {
    await host.setTranslationEnabled(true)
  } catch (error) {
    try {
      await host.setTranslationEnabled(false)
    } catch {
      // Preserve the original activation error.
    }
    throw error
  }
  const releaseKeepAlive = host.keepAlive?.()
  return {
    status: () => "划词翻译已启用，快捷键可在 Moon 设置中调整",
    close: async () => {
      releaseKeepAlive?.()
      await host.setTranslationEnabled(false)
    },
  }
}
