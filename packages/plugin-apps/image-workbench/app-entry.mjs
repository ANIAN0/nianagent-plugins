import { business } from "./business.mjs"
import { operations } from "./contract.mjs"

export async function activate(host) {
  const service = host.workbench(operations)
  host.scope.onDispose(() => service.close())
  const application = {
    operations: { status: service.baseOperations.status },
    status: service.statusText,
    quiesce: () => service.quiesce(),
    resume: () => service.resume(),
    close: () => service.close(),
  }
  // The UI status operation issues a browser login link. Only probe readiness here.
  return business.bind(application, service)
}
