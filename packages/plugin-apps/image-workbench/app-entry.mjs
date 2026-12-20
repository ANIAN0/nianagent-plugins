import { operations } from "./contract.mjs"

export async function activate(host) {
  const service = host.workbench(operations)
  host.scope.onDispose(() => service.close())
  return {
    operations: { status: service.baseOperations.status },
    status: service.statusText,
    quiesce: () => service.quiesce(),
    resume: () => service.resume(),
    close: () => service.close(),
  }
}
