import { handle } from "@/server/images/service"
export const runtime = "nodejs"
export async function POST(
  request: Request,
  ctx: { params: Promise<{ operation: string }> }
) {
  return handle(request, (await ctx.params).operation)
}
