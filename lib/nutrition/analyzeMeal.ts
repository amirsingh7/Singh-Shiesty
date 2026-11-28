import Anthropic from '@anthropic-ai/sdk'
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod'
// zod/v4 for the SDK's zod helpers — see app/api/ai/review-pr/route.ts.
import { z } from 'zod/v4'
import { groundFood } from './foodData'
import {
  macrosFor,
  sumMacros,
  type AnalyzeRequest,
  type Macros,
  type MealAnalysis,
  type MealItem,
  type MealQuestion,
} from './types'

/**
 * Meal-photo analysis for Fuel's Macros tab. Instead of asking a vision model
 * for "how many calories is this", it runs four steps:
 *
 *   1. Decompose — Claude breaks the photo into ingredients, cooking methods
 *      and gram estimates (using plate / utensil / hand scale cues), and lists
 *      hidden calories (oil, butter, dressing, sauce, cheese) as their own
 *      low-confidence items.
 *   2. Ground — every ingredient's macros per 100 g come from USDA FoodData
 *      Central or Open Food Facts (lib/nutrition/foodData.ts); totals are
 *      computed here from grams, never by the model.
 *   3. Clarify — when an item is under 0.75 confidence or hidden calories
 *      were found, up to 2 tap-to-answer questions come back, each option
 *      carrying a pre-grounded effect so the card recomputes instantly.
 *   4. Context first — an optional note / voice transcript / nutrition-label
 *      photo outranks anything the model infers from the meal photo.
 *
 * Server-only. The HTTP entry point (with the owner auth gate) is
 * app/api/analyze/route.ts.
 */

const CONFIDENCE_FLOOR = 0.75
const MAX_QUESTIONS = 2
const MAX_IMAGE_B64 = 6_000_000 // ~4.5 MB decoded; the tile downsizes well below this
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] as const
type ImageType = (typeof IMAGE_TYPES)[number]

const MacrosSchema = z.object({
  cal: z.number(),
  p: z.number(),
  c: z.number(),
  f: z.number(),
})

const ItemSchema = z.object({
  id: z.string().describe('short unique slug, e.g. "chicken", "rice", "cooking-oil"'),
  name: z.string().describe('plain food name, e.g. "Chicken breast"'),
  dbQuery: z.string().describe('food-database search phrase including preparation, e.g. "chicken breast grilled without sauce"'),
  packaged: z.boolean().describe('true for a branded / packaged product (soda can, protein bar, chips bag)'),
  preparation: z.string().describe('fried, grilled, baked, sautéed, raw, boiled…'),
  grams: z.number().describe('estimated edible weight in grams as served'),
  confidence: z.number().describe('0–1 confidence in BOTH the identity and the portion'),
  hidden: z.boolean().describe('true for hidden calories: cooking oil, butter, dressing, sauce, cheese, sugar in drinks'),
  reasoning: z.string().describe('one short sentence: which visual cue set the portion'),
  estimatePer100g: MacrosSchema.describe('your best per-100 g guess, used ONLY if no database matches'),
})

const OptionSchema = z.object({
  id: z.string(),
  label: z.string().describe('2–4 word chip label, e.g. "Olive oil", "Butter", "None", "Diet"'),
  itemId: z.string().describe('id of the item this answer changes'),
  grams: z.number().nullable().describe('new grams for that item; 0 removes it; null = unchanged'),
  swapName: z.string().nullable().describe('replacement food name if this answer changes WHAT the item is; else null'),
  swapQuery: z.string().nullable().describe('database search phrase for the replacement; else null'),
  swapPackaged: z.boolean(),
  swapEstimatePer100g: MacrosSchema.nullable(),
})

const QuestionSchema = z.object({
  id: z.string(),
  question: z.string().describe('short question, e.g. "Was the chicken cooked in oil or butter?"'),
  options: z.array(OptionSchema).describe('2–4 options'),
})

const DecompositionSchema = z.object({
  mealName: z.string().describe('2–5 word name for the meal log'),
  items: z.array(ItemSchema),
  questions: z.array(QuestionSchema).describe('0–2 clarifying questions about the least certain / hidden-calorie items'),
  label: z
    .object({
      itemId: z.string().describe('which item the nutrition label belongs to'),
      servingGrams: z.number(),
      cal: z.number(),
      p: z.number(),
      c: z.number(),
      f: z.number(),
    })
    .nullable()
    .describe('values read from the nutrition-label photo, PER SERVING; null if no label photo'),
})
type Decomposition = z.infer<typeof DecompositionSchema>

const SYSTEM_PROMPT = `You are the ingredient-decomposition stage of a meal-tracking pipeline. You never output calorie totals — a later stage looks every ingredient up in USDA FoodData Central and computes totals from your gram estimates. Your job is to identify and weigh, accurately.

For the meal photo:
- List each visible component separately (protein, starch, vegetables, toppings, drinks), with its cooking method.
- Estimate the edible grams of each as served. Anchor portions to scale cues in the frame: a standard dinner plate is ~26 cm across, a fork ~19 cm, an adult palm ~8–9 cm wide, a soda can 355 ml. Say which cue you used in "reasoning".
- List likely hidden calories as their own items with hidden=true and a low confidence (≤0.5): cooking oil or butter for anything fried / sautéed / roasted / glossy, dressings, sauces, cheese, sugar or syrup in drinks. Estimate a typical amount (e.g. 1 tbsp oil ≈ 13.5 g) rather than leaving it out.
- confidence reflects both what the food is and how much there is. Be honest — under 0.75 when the portion is hidden, stacked, in an opaque container, or the food is ambiguous (regular vs diet soda, whole vs skim milk).
- dbQuery is a concise USDA-style search phrase ("rice white cooked", "salmon baked", "olive oil", "soft drink cola diet"). For packaged products set packaged=true and include the brand.

Clarifying questions (0–2): ask only about the items that most change the total — the lowest-confidence item or a hidden-calorie item. Each option must state its concrete effect on ONE item: a new gram weight (0 to remove it), and/or a swap to a different food with its own dbQuery. Example: "What was it cooked in?" → "Olive oil" (swap to olive oil, 13.5 g), "Butter" (swap to butter, 14 g), "Nothing / air-fried" (grams 0).

User-provided context ALWAYS outranks what you infer from the photo. If the note or transcript states a weight, a cooking fat, a brand, or a quantity, use it exactly, set that item's confidence to 0.95+, and do not ask about it. If a nutrition-label photo is attached, read its per-serving values into "label" and attach it to the matching item.`

function isImageType(t: string): t is ImageType {
  return (IMAGE_TYPES as readonly string[]).includes(t)
}

function parseImage(v: unknown): { data: string; mediaType: ImageType } | null {
  if (!v || typeof v !== 'object') return null
  const { data, mediaType } = v as Record<string, unknown>
  if (typeof data !== 'string' || typeof mediaType !== 'string') return null
  if (!isImageType(mediaType) || !data || data.length > MAX_IMAGE_B64) return null
  return { data: data.replace(/^data:[^,]*,/, ''), mediaType }
}

const clamp = (n: number, lo: number, hi: number) => (Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : lo)
const round1 = (n: number) => Math.round(n * 10) / 10
const roundMacros = (m: Macros): Macros => ({ cal: Math.round(m.cal), p: round1(m.p), c: round1(m.c), f: round1(m.f) })

/** Step 2 + 3: ground every ingredient (and every swap a chip could make), then gate the questions. */
async function ground(d: Decomposition): Promise<MealAnalysis> {
  // unique, stable item ids — options reference them
  const seen = new Set<string>()
  const rawItems = d.items.map((it, i) => {
    let id = (it.id || `item-${i}`).trim()
    if (seen.has(id)) id = `${id}-${i}`
    seen.add(id)
    return { ...it, id }
  })

  const label = d.label && d.label.servingGrams > 0 ? d.label : null
  const [groundedItems, groundedSwaps] = await Promise.all([
    Promise.all(rawItems.map((it) => groundFood(it.dbQuery || it.name, it.packaged, it.estimatePer100g))),
    Promise.all(
      d.questions.flatMap((q) =>
        q.options.map((o) =>
          o.swapName && o.swapQuery
            ? groundFood(o.swapQuery, o.swapPackaged, o.swapEstimatePer100g || { cal: 0, p: 0, c: 0, f: 0 })
            : Promise.resolve(null),
        ),
      ),
    ),
  ])

  const items: MealItem[] = rawItems.map((it, i) => {
    const g = groundedItems[i]
    const fromLabel = label && label.itemId === it.id
    return {
      id: it.id,
      name: it.name,
      preparation: it.preparation,
      grams: Math.round(clamp(it.grams, 0, 3000)),
      confidence: Math.round(clamp(it.confidence, 0, 1) * 100) / 100,
      hidden: it.hidden,
      reasoning: it.reasoning,
      per100g: fromLabel
        ? roundMacros({
            cal: (label.cal / label.servingGrams) * 100,
            p: (label.p / label.servingGrams) * 100,
            c: (label.c / label.servingGrams) * 100,
            f: (label.f / label.servingGrams) * 100,
          })
        : g.per100g,
      source: fromLabel ? 'label' : g.source,
      sourceName: fromLabel ? 'your nutrition label' : g.sourceName,
    }
  })

  const ids = new Set(items.map((it) => it.id))
  const needsClarifying = items.some((it) => it.confidence < CONFIDENCE_FLOOR || it.hidden)
  let swapIdx = 0
  const questions: MealQuestion[] = []
  for (const q of d.questions) {
    const options = q.options.map((o) => {
      const swap = groundedSwaps[swapIdx++]
      return {
        id: o.id,
        label: o.label,
        effect: {
          itemId: o.itemId,
          ...(o.grams !== null ? { grams: Math.round(clamp(o.grams, 0, 3000)) } : {}),
          ...(swap && o.swapName ? { swap: { name: o.swapName, ...swap } } : {}),
        },
      }
    })
    const valid = options.filter((o) => ids.has(o.effect.itemId))
    if (valid.length >= 2) questions.push({ id: q.id, question: q.question, options: valid.slice(0, 4) })
  }

  const totals = roundMacros(sumMacros(items.map((it) => macrosFor(it.grams, it.per100g))))
  return {
    mealName: d.mealName || 'Meal',
    items,
    questions: needsClarifying ? questions.slice(0, MAX_QUESTIONS) : [],
    totals,
  }
}

export type AnalyzeResult = { ok: true; analysis: MealAnalysis } | { ok: false; status: number; error: string }

const fail = (status: number, error: string): AnalyzeResult => ({ ok: false, status, error })

/** Steps 1–4 for one request body. Never throws. */
export async function analyzeMeal(body: Partial<AnalyzeRequest>, apiKey: string): Promise<AnalyzeResult> {
  const image = parseImage(body.image)
  if (!image) return fail(400, 'A meal photo (jpeg, png, webp or gif) is required.')
  const labelImage = body.labelImage ? parseImage(body.labelImage) : null
  const note = typeof body.note === 'string' ? body.note.trim().slice(0, 1000) : ''
  const transcript = typeof body.transcript === 'string' ? body.transcript.trim().slice(0, 2000) : ''

  const content: Anthropic.Beta.BetaContentBlockParam[] = [
    { type: 'text', text: 'Meal photo:' },
    { type: 'image', source: { type: 'base64', media_type: image.mediaType, data: image.data } },
  ]
  if (labelImage) {
    content.push(
      { type: 'text', text: 'Nutrition label photo (its numbers outrank any visual estimate):' },
      { type: 'image', source: { type: 'base64', media_type: labelImage.mediaType, data: labelImage.data } },
    )
  }
  const context = [
    note && `User's note: """${note}"""`,
    transcript && `User's voice transcript: """${transcript}"""`,
  ].filter(Boolean)
  content.push({
    type: 'text',
    text: context.length
      ? `${context.join('\n')}\n\nDecompose this meal. Where the user's words state a fact, use it over the photo.`
      : 'Decompose this meal. The user added no note.',
  })

  const client = new Anthropic({ apiKey, timeout: 45_000, maxRetries: 0 })
  let decomposition: Decomposition
  try {
    const response = await client.beta.messages.parse({
      model: 'claude-opus-5-5',
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: SYSTEM_PROMPT,
      output_config: { effort: 'medium', format: betaZodOutputFormat(DecompositionSchema) },
      messages: [{ role: 'user', content }],
    })
    if (response.stop_reason === 'refusal') {
      return fail(422, "Couldn't analyze that photo — try another angle or log it manually.")
    }
    if (!response.parsed_output || !response.parsed_output.items.length) {
      return fail(422, "Couldn't find any food in that photo.")
    }
    decomposition = response.parsed_output
  } catch (err) {
    if (err instanceof Anthropic.RateLimitError) {
      return fail(429, 'Too many analyses right now — try again in a minute.')
    }
    if (err instanceof Anthropic.APIConnectionTimeoutError) {
      return fail(504, 'Analysis took too long — try again.')
    }
    if (err instanceof Anthropic.APIError) {
      return fail(502, `Analysis failed (${err.status ?? 'network'}).`)
    }
    return fail(502, 'Analysis failed.')
  }

  return { ok: true, analysis: await ground(decomposition) }
}
