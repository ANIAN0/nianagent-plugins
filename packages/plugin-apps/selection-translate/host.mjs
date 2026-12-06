export async function activate() {
  return {
    status: () => "划词翻译已启用，快捷键可在 Moon 设置中调整",
    async close() {},
  }
}
