import { supabaseServer } from '@/lib/auth/supabaseServer'
import { analyzeMeal } from '@/lib/nutrition/analyzeMeal'
import type { AnalyzeRequest } from '@/lib/nutrition/types'

/**
 * POST /api/analyze — meal-photo analysis for Fuel's Macros tab. The pipeline
 * (vision decomposition → USDA / Open Food Facts grounding → clarifying
 * questions, with the user's note / label photo taking priority) lives in
 * lib/nutrition/analyzeMeal.ts.
 *
 * Like app/api/ai/review-pr, this is a scoped exception to the "no AI keys in
 * the app" house rule, and owner-authenticated only: a visitor on a public
 * profile can never trigger a paid call.
 */

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function POST(req: Request): Promise<Response> {
  const apiKey = process.env.ANTHROPIC_API_KEY
  if (!apiKey) {
    return Response.json({ error: 'Meal analysis needs an Anthropic API key configured on this deployment.' }, { status: 503 })
  }

  const sb = await supabaseServer()
  if (!sb) return Response.json({ error: 'supabase_not_configured' }, { status: 503 })
  const {
    data: { user },
  } = await sb.auth.getUser()
  if (!user) return Response.json({ error: 'Sign in to analyze meals.' }, { status: 401 })

  let body: Partial<AnalyzeRequest>
  try {
    body = await req.json()
  } catch {
    return Response.json({ error: 'Body must be JSON.' }, { status: 400 })
  }

  const result = await analyzeMeal(body, apiKey)
  return result.ok ? Response.json(result.analysis) : Response.json({ error: result.error }, { status: result.status })
}
