import { handoff, readLocalBody, localError } from "@/server/handoff"
export async function POST(request: Request) {
  try {
    return Response.json(await handoff(await readLocalBody(request)), {
      headers: { "Cache-Control": "no-store" },
    })
  } catch (error) {
    return localError(error)
  }
}
