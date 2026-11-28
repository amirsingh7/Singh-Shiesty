import type { Macros, MacroSource } from './types'

/**
 * Database grounding for the meal pipeline — the numbers come from food
 * databases, never from the model's memory. Server-only (holds the USDA key).
 *
 * Lookup order per ingredient:
 *   1. USDA FoodData Central (whole / cooked / restaurant-style foods)
 *   2. Open Food Facts (packaged + branded items; tried FIRST when the model
 *      flags an item as packaged, since USDA's generic entries miss brands)
 *   3. the caller's fallback estimate, labeled 'estimate' so the card can mark
 *      it unverified
 *
 * Every database candidate is scored against the query (raw vs cooked, dry
 * vs prepared) and must pass a plausibility check against the model's own
 * per-100g estimate — the estimate is a sanity bound, never the number. That
 * is what stops "white rice" grounding to dry rice (386 cal/100g vs ~130).
 *
 * USDA_API_KEY is each user's OWN free key (fdc.nal.usda.gov/api-key-signup)
 * — never a shared one. Without it we fall back to USDA's public DEMO_KEY,
 * which works but is heavily rate-limited (~30 requests/hour per IP).
 */

export interface Grounded {
  per100g: Macros
  source: MacroSource
  sourceName: string
}

const FETCH_TIMEOUT_MS = 6000
const cache = new Map<string, Grounded | null>()

// USDA nutrient ids: energy (kcal), protein, fat, carbohydrate. Foundation
// foods sometimes carry only the Atwater energy ids (2047/2048) instead of 1008.
const ENERGY_IDS = [1008, 2047, 2048]
const PROTEIN_ID = 1003
const FAT_ID = 1004
const CARB_ID = 1005

interface UsdaNutrient {
  nutrientId?: number
  unitName?: string
  value?: number
}
interface UsdaFood {
  description?: string
  dataType?: string
  foodNutrients?: UsdaNutrient[]
}

function round1(n: number): number {
  return Math.round(n * 10) / 10
}

const COOKED_WORDS = ['cooked', 'grilled', 'roasted', 'baked', 'fried', 'boiled', 'steamed', 'sauteed', 'sautéed', 'broiled', 'braised', 'poached', 'stewed', 'scrambled']
const DRY_WORDS = ['dry', 'uncooked', 'dehydrated', 'powder', 'instant', 'mix', 'flour', 'concentrate', 'freeze-dried']
// dry-heat methods are interchangeable in the databases ("baked, broiled, or roasted")
const DRY_HEAT = ['roasted', 'baked', 'broiled', 'grilled', 'rotisserie']
// a description word that changes the food when the query didn't ask for it
const STOP_WORDS = ['with', 'without', 'and', 'or', 'in', 'of', 'the', 'a', 'on']
const MODIFIER_WORDS = ['pickled', 'canned', 'frozen', 'green', 'breaded', 'battered', 'sweetened', 'candied', 'dried', 'fried', 'creamed', 'stewed']

const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean)

/** Higher is better; -Infinity rejects the candidate outright. */
function scoreCandidate(query: string, description: string, m: Macros, estimate: Macros): number {
  const q = words(query)
  const qSet = new Set(q.map((w) => w.replace(/s$/, '')))
  const d = words(description)
  const dSet = new Set(d.map((w) => w.replace(/s$/, '')))
  const cookedQuery = q.some((w) => COOKED_WORDS.includes(w))
  // "from raw" describes how a cooked FNDDS food was prepared, not a raw food
  const raw = (dSet.has('raw') && !/\bfrom raw\b/i.test(description)) || dSet.has('unprepared')
  if (cookedQuery && raw) return -Infinity
  if (DRY_WORDS.some((w) => dSet.has(w) && !qSet.has(w))) return -Infinity
  if (!plausible(m, estimate)) return -Infinity
  // the food itself must match — a shared cooking word alone ("steamed") is
  // how "broccoli steamed" would otherwise land on steamed oysters
  const foodWords = [...qSet].filter((w) => !COOKED_WORDS.includes(w) && !STOP_WORDS.includes(w))
  if (foodWords.length && !foodWords.some((w) => dSet.has(w))) return -Infinity

  const recall = [...qSet].filter((w) => dSet.has(w)).length / Math.max(1, qSet.size)
  const precision = [...dSet].filter((w) => qSet.has(w)).length / Math.max(1, dSet.size)
  let score = recall + precision * 0.5
  if (cookedQuery) {
    const qMethods = q.filter((w) => COOKED_WORDS.includes(w))
    if (d.some((w) => COOKED_WORDS.includes(w))) score += 0.3
    const sameMethod = qMethods.some((w) => dSet.has(w) || (DRY_HEAT.includes(w) && d.some((x) => DRY_HEAT.includes(x))))
    if (sameMethod) score += 0.2
  }
  for (const w of MODIFIER_WORDS) if (dSet.has(w) && !qSet.has(w)) score -= 0.4
  // among plausible candidates, prefer the one closest to the expected density
  if (estimate.cal >= 60 && m.cal > 0) score -= 0.5 * Math.abs(Math.log(m.cal / estimate.cal))
  return score
}

/**
 * Within ~2x of the model's estimate (or within 60 cal/100g for very light
 * foods like greens, where ratios swing wildly). An estimate of 0 can't bound
 * anything, so it passes.
 */
function plausible(m: Macros, est: Macros): boolean {
  if (!(est.cal > 0)) return true
  if (est.cal < 60) return Math.abs(m.cal - est.cal) <= 60
  const ratio = m.cal / est.cal
  return ratio >= 0.45 && ratio <= 2.2
}

function usdaMacros(food: UsdaFood): Macros | null {
  const ns = food.foodNutrients || []
  const val = (id: number) => {
    const n = ns.find((x) => x.nutrientId === id)
    return typeof n?.value === 'number' ? n.value : undefined
  }
  let cal: number | undefined
  for (const id of ENERGY_IDS) {
    const n = ns.find((x) => x.nutrientId === id && (x.unitName || '').toUpperCase() === 'KCAL')
    if (typeof n?.value === 'number') {
      cal = n.value
      break
    }
  }
  const p = val(PROTEIN_ID)
  const f = val(FAT_ID)
  const c = val(CARB_ID)
  if (cal === undefined || p === undefined || f === undefined || c === undefined) return null
  return { cal: round1(Math.max(0, cal)), p: round1(Math.max(0, p)), c: round1(Math.max(0, c)), f: round1(Math.max(0, f)) }
}

/** Up to 3 tries: USDA's search intermittently answers with an nginx 400 page that succeeds on resend. */
async function fetchJson(url: string, headers?: Record<string, string>): Promise<unknown> {
  let lastErr: unknown
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 250 * attempt))
    try {
      const r = await fetch(url, { headers, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), cache: 'no-store' })
      if (r.status === 429) throw new Error('HTTP 429') // rate-limited: retrying won't help
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      return await r.json()
    } catch (err) {
      lastErr = err
      if (err instanceof Error && err.message === 'HTTP 429') break
    }
  }
  throw lastErr
}

async function searchUsda(query: string, scoreQuery: string, estimate: Macros): Promise<Grounded | null> {
  const key = process.env.USDA_API_KEY || 'DEMO_KEY'
  // Survey (FNDDS) describes foods as eaten ("grilled, skin not eaten"), which
  // matches what a photo shows; Foundation / SR Legacy cover raw ingredients.
  const url =
    'https://api.nal.usda.gov/fdc/v1/foods/search?pageSize=12' +
    '&dataType=' + encodeURIComponent('Survey (FNDDS),Foundation,SR Legacy') +
    '&query=' + encodeURIComponent(query) +
    '&api_key=' + encodeURIComponent(key)
  const j = (await fetchJson(url)) as { foods?: UsdaFood[] }
  let best: { score: number; g: Grounded } | null = null
  for (const food of j.foods || []) {
    const m = usdaMacros(food)
    if (!m) continue
    const score = scoreCandidate(scoreQuery, food.description || '', m, estimate)
    if (score === -Infinity) continue
    if (!best || score > best.score) {
      best = { score, g: { per100g: m, source: 'usda', sourceName: `${food.description} (USDA ${food.dataType})` } }
    }
  }
  return best ? best.g : null
}

/**
 * The full query first; if USDA errors (some phrasings return HTTP 400) or
 * nothing plausible matches, once more with the cooking method dropped
 * ("onions roasted" → "onions") — the estimate check still guards the result.
 */
export async function lookupUsda(query: string, estimate: Macros): Promise<Grounded | null> {
  try {
    const g = await searchUsda(query, query, estimate)
    if (g) return g
  } catch {
    // fall through to the simpler query
  }
  const simpler = words(query).filter((w) => !COOKED_WORDS.includes(w)).join(' ')
  if (!simpler || simpler === words(query).join(' ')) return null
  // still scored against the full query, so "broccoli steamed" can't land on raw broccoli
  return searchUsda(simpler, query, estimate)
}

interface OffHit {
  product_name?: string
  brands?: string[] | string
  nutriments?: Record<string, number | undefined>
}

export async function lookupOpenFoodFacts(query: string, estimate: Macros): Promise<Grounded | null> {
  const url = 'https://search.openfoodfacts.org/search?page_size=10&q=' + encodeURIComponent(query)
  const j = (await fetchJson(url, { 'User-Agent': 'PRPortfolio/1.0 (meal analysis)' })) as { hits?: OffHit[] }
  let best: { score: number; g: Grounded } | null = null
  for (const hit of j.hits || []) {
    const n = hit.nutriments || {}
    const vals = [n['energy-kcal_100g'], n['proteins_100g'], n['carbohydrates_100g'], n['fat_100g']]
    if (vals.some((v) => typeof v !== 'number' || !Number.isFinite(v) || v < 0)) continue
    const [cal, p, c, f] = vals as number[]
    const brand = Array.isArray(hit.brands) ? hit.brands[0] : hit.brands
    const label = [hit.product_name, brand ? String(brand).replace(/^xx:/, '') : ''].filter(Boolean).join(' — ')
    const score = scoreCandidate(query, label, { cal, p, c, f }, estimate)
    if (score === -Infinity) continue
    if (!best || score > best.score) {
      best = {
        score,
        g: { per100g: { cal: round1(cal), p: round1(p), c: round1(c), f: round1(f) }, source: 'off', sourceName: `${label || query} (Open Food Facts)` },
      }
    }
  }
  return best ? best.g : null
}

/**
 * Ground one ingredient. Never throws — a failed or slow database just moves
 * on to the next source, ending at the labeled estimate.
 */
export async function groundFood(query: string, packaged: boolean, estimate: Macros): Promise<Grounded> {
  const cacheKey = `${packaged ? 'pkg' : 'gen'}:${query.toLowerCase().trim()}`
  const hit = cache.get(cacheKey)
  if (hit) return hit

  const order = packaged ? [lookupOpenFoodFacts, lookupUsda] : [lookupUsda, lookupOpenFoodFacts]
  for (const lookup of order) {
    try {
      const g = await lookup(query, estimate)
      if (g) {
        cache.set(cacheKey, g)
        return g
      }
    } catch {
      // timeout / rate limit / outage — try the next source
    }
  }
  return {
    per100g: {
      cal: round1(Math.max(0, estimate.cal)),
      p: round1(Math.max(0, estimate.p)),
      c: round1(Math.max(0, estimate.c)),
      f: round1(Math.max(0, estimate.f)),
    },
    source: 'estimate',
    sourceName: 'no database match — model estimate, unverified',
  }
}
