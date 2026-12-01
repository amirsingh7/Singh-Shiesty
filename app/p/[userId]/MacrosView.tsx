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

function r0(n: number) {
  return Math.round(n).toString()
}

function r1(n: number) {
  return Number.isInteger(n) ? n.toString() : n.toFixed(1)
}

export default function MacrosView({ days }: { days: MacroDay[] }) {
  if (!days.length) {
    return <p className={c('empty')}>No meals logged yet.</p>
  }

  const descending = [...days].sort((a, b) => b.date.localeCompare(a.date))

  return (
    <div>
      {descending.map((day) => (
        <div key={day.date}>
          {/* Date header — same style as Velocity's log-head */}
          <div className={c('mealLogHead')}>
            <span className={c('mealLogDate')}>{dateLabel(day.date)}</span>
            <span className={c('mealLogDayTotals')}>
              {r0(day.totals.cal)} kcal &middot; {r0(day.totals.p)}g P &middot; {r0(day.totals.c)}g C &middot; {r0(day.totals.f)}g F
            </span>
          </div>

          {/* Meal rows */}
          {day.meals.map((meal) => (
            <div key={meal.id} className={c('mealLogRow')}>
              <div>
                <div className={c('mealLogName')}>
                  {meal.name}
                  {meal.time ? <span className={c('mealLogServing')}> &middot; {meal.time}</span> : null}
                </div>
                {meal.serving && <div className={c('mealLogServing')}>{meal.serving}</div>}
              </div>
              <div className={c('mealLogMacros')}>
                <b>{r0(meal.cal)} kcal</b>
                <br />
                {r1(meal.p)}g P &middot; {r1(meal.c)}g C &middot; {r1(meal.f)}g F
              </div>
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}
