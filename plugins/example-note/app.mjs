export function activate(host) {
  return {
    operations: {
      record: {
        execute({ text }, _context, signal) {
          signal.throwIfAborted()
          const data = { title: host.configuration.prefix, text }
          const summary = `${data.title}：${data.text}`
          return {
            content: [{ type: "text", text: summary }],
            details: {
              moonDelivery: {
                kind: "note",
                version: 1,
                payload: JSON.stringify(data),
                summary,
              },
            },
          }
        },
      },
      bookmark: {
        async execute({ text }, _context, signal) {
          signal.throwIfAborted()
          await host.storage.writeJson("bookmark.json", { text })
          return { saved: true }
        },
      },
    },
    close() {},
  }
}
