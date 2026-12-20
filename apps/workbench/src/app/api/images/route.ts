import { handle } from "@/server/images/service"
export const runtime = "nodejs"
export const GET = (request: Request) => handle(request)
export const POST = GET
export const PATCH = GET
export const DELETE = GET
