/**
 * Shared shapes for the meal-photo pipeline (app/api/analyze). The route
 * returns a MealAnalysis; Fuel's confirmation card recomputes every total
 * client-side from grams × per100g, so a tapped clarification chip or an
 * edited gram weight updates the numbers instantly with no second API call.
 */

/** Macros per 100 g of an ingredient, as served. */
export interface Macros {
  cal: number
  p: number
  c: number
  f: number
}

/**
 * Where an ingredient's per-100g macros came from, most to least trusted:
 * label  — read off the nutrition-label photo the user attached
 * usda   — USDA FoodData Central
 * off    — Open Food Facts (packaged / branded foods)
 * estimate — the vision model's own guess, used only when every lookup failed;
 *            the card labels it "unverified"
 */
export type MacroSource = 'label' | 'usda' | 'off' | 'estimate'

export interface MealItem {
  id: string
  name: string
  /** fried, grilled, raw, sautéed… */
  preparation: string
  grams: number
  /** 0–1, the vision model's confidence in this item's identity + portion */
  confidence: number
  /** cooking oil, butter, dressing, sauce, cheese — things a photo can't fully show */
  hidden: boolean
  reasoning: string
  per100g: Macros
  source: MacroSource
  /** the matched database entry's description, for "why this number" */
  sourceName: string
}

/** What tapping one clarification chip does to the meal. */
export interface OptionEffect {
  itemId: string
  /** new gram weight for that item; 0 removes it */
  grams?: number
  /** replace that item's food (e.g. oil → butter, regular → diet soda) */
  swap?: { name: string; per100g: Macros; source: MacroSource; sourceName: string }
}

export interface MealQuestion {
  id: string
  question: string
  options: { id: string; label: string; effect: OptionEffect }[]
}

export interface MealAnalysis {
  mealName: string
  items: MealItem[]
  /** at most 2, only when a low-confidence or hidden-calorie item exists */
  questions: MealQuestion[]
  /** totals with no clarification answered — the card recomputes as chips are tapped */
  totals: Macros
}

/** POST /api/analyze body. Images are base64 (no data: prefix). */
export interface AnalyzeRequest {
  image: { data: string; mediaType: string }
  /** optional nutrition-label photo — its numbers outrank any visual guess */
  labelImage?: { data: string; mediaType: string }
  /** optional typed note ("cooked in 1 tbsp olive oil, rice is 1 cup") */
  note?: string
  /** optional voice transcript — treated the same as the note */
  transcript?: string
}

export function macrosFor(grams: number, per100g: Macros): Macros {
  const k = grams / 100
  return { cal: per100g.cal * k, p: per100g.p * k, c: per100g.c * k, f: per100g.f * k }
}

export function sumMacros(list: Macros[]): Macros {
  return list.reduce((a, m) => ({ cal: a.cal + m.cal, p: a.p + m.p, c: a.c + m.c, f: a.f + m.f }), { cal: 0, p: 0, c: 0, f: 0 })
}
