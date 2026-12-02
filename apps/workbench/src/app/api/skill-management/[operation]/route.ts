import { management } from "@/server/skill-management/management.mjs"

export const dynamic = "force-dynamic"

export async function POST(
  request: Request,
  context: { params: Promise<{ operation: string }> }
) {
  const { operation } = await context.params
  const input = await request.json().catch(() => null)
  try {
    return Response.json(
      await management.execute(operation, input, request.signal)
    )
  } catch (error) {
    const issue = error as Error & { status?: number; code?: string }
    const status =
      issue.status ??
      (issue.code === "ENOENT"
        ? 404
        : issue.code === "EACCES"
          ? 403
          : error instanceof TypeError || issue.name === "TimeoutError"
            ? 503
            : issue.code
              ? 500
              : 409)
    return Response.json(
      { error: issue.message, code: issue.code || "SKILL_OPERATION_FAILED" },
      { status }
    )
  }
}
