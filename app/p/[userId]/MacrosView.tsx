import { dateLabel } from '@/lib/tiles/profileDerive'
import styles from '../../profile/profile.module.css'

function c(name: keyof typeof styles): string {
  return styles[name]
}

export interface MealEntry {
  id: string
  name: string
  serving?: string
  cal: number
  p: number
  c: number
  f: number
  time?: string
}

export interface MacroDay {
  date: string
  meals: MealEntry[]
  totals: { cal: number; p: number; c: number; f: number }
}

/** Stat cards at the top: average daily values across all logged days */
interface DayStat {
  label: string
  avg: number
  unit: string
  color: string
  points: { date: string; v: number }[]
}

const CHART_W = 240
const CHART_H = 64
const PAD = 6

function sparkline(points: { v: number }[]): string {
  if (points.length < 2) return ''
  const vs = points.map((p) => p.v)
  const min = Math.min(...vs)
  const max = Math.max(...vs)
  const span = max - min || 1
  const stepX = (CHART_W - PAD * 2) / (points.length - 1)
  return points
    .map((p, i) => {
      const x = PAD + i * stepX
      const y = PAD + (1 - (p.v - min) / span) * (CHART_H - PAD * 2)
      return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`
    })
    .join(' ')
}

function lastDot(points: { v: number }[]): { x: number; y: number } | null {
  if (!points.length) return null
  const vs = points.map((p) => p.v)
  const min = Math.min(...vs)
  const max = Math.max(...vs)
  const span = max - min || 1
  const stepX = points.length > 1 ? (CHART_W - PAD * 2) / (points.length - 1) : 0
  const i = points.length - 1
  const x = PAD + i * stepX
  const y = PAD + (1 - (points[i].v - min) / span) * (CHART_H - PAD * 2)
  return { x, y }
}

function r0(n: number): string {
  return Math.round(n).toString()
}

function r1(n: number): string {
  return n.toFixed(1)
}

export default function MacrosView({ days }: { days: MacroDay[] }) {
  if (!days.length) {
    return <p className={c('empty')}>No macros logged yet.</p>
  }

  const sorted = [...days].sort((a, b) => a.date.localeCompare(b.date))

  const stats: DayStat[] = [
    {
      label: 'Calories',
      avg: sorted.reduce((s, d) => s + d.totals.cal, 0) / sorted.length,
      unit: 'kcal',
      color: 'var(--mint)',
      points: sorted.map((d) => ({ date: d.date, v: d.totals.cal })),
    },
    {
      label: 'Protein',
      avg: sorted.reduce((s, d) => s + d.totals.p, 0) / sorted.length,
      unit: 'g',
      color: '#7c9ef5',
      points: sorted.map((d) => ({ date: d.date, v: d.totals.p })),
    },
    {
      label: 'Carbs',
      avg: sorted.reduce((s, d) => s + d.totals.c, 0) / sorted.length,
      unit: 'g',
      color: '#f5b87c',
      points: sorted.map((d) => ({ date: d.date, v: d.totals.c })),
    },
    {
      label: 'Fat',
      avg: sorted.reduce((s, d) => s + d.totals.f, 0) / sorted.length,
      unit: 'g',
      color: '#c97cf5',
      points: sorted.map((d) => ({ date: d.date, v: d.totals.f })),
    },
  ]

  const descending = [...sorted].reverse()

  return (
    <>
      {/* Stat cards */}
      <div className={c('dashGrid')}>
        {stats.map((s) => {
          const path = sparkline(s.points)
          const dot = lastDot(s.points)
          const latest = s.points[s.points.length - 1]
          return (
            <div key={s.label} className={c('prCard')}>
              <div className={c('prName')}>{s.label}</div>
              <div className={c('prVal')}>
                {r0(s.avg)} <span style={{ fontSize: 14 }}>{s.unit} avg</span>
              </div>
              <div className={c('prSub')}>
                latest: {r0(latest.v)} {s.unit} · {s.points.length} day{s.points.length === 1 ? '' : 's'} logged
              </div>
              {path && (
                <svg viewBox={`0 0 ${CHART_W} ${CHART_H}`} className={c('dashChart')} preserveAspectRatio="none">
                  <path d={path} fill="none" stroke={s.color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                  {dot && <circle cx={dot.x} cy={dot.y} r="3" fill={s.color} />}
                </svg>
              )}
            </div>
          )
        })}
      </div>

      {/* Full log by day */}
      <div className={c('section')}>
        <div className={c('sectionHead')}>All logged days</div>
        <div className={c('achList')}>
          {descending.map((day) => (
            <div key={day.date} style={{ paddingTop: 14, paddingBottom: 14, borderTop: '1px solid var(--border)' }}>
              {/* Day header */}
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'baseline',
                  marginBottom: 8,
                }}
              >
                <span style={{ fontWeight: 600, fontSize: 13.5 }}>{dateLabel(day.date)}</span>
                <span className={c('achDate')}>
                  {r0(day.totals.cal)} kcal · {r0(day.totals.p)}g P · {r0(day.totals.c)}g C · {r0(day.totals.f)}g F
                </span>
              </div>

              {/* Meal rows */}
              {day.meals.map((meal) => (
                <div
                  key={meal.id}
                  className={c('achRow')}
                  style={{ fontSize: 12.5, paddingTop: 7, paddingBottom: 7, borderTopColor: 'var(--border)' }}
                >
                  <span>
                    <span style={{ color: 'var(--fg)' }}>{meal.name}</span>
                    {meal.serving ? <span className={c('prSub')}> · {meal.serving}</span> : null}
                    {meal.time ? <span className={c('prSub')}> · {meal.time}</span> : null}
                  </span>
                  <span className={c('achDate')}>
                    {r0(meal.cal)} kcal · {r1(meal.p)}g P · {r1(meal.c)}g C · {r1(meal.f)}g F
                  </span>
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </>
  )
}
