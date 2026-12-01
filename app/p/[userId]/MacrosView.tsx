'use client'

import { useState } from 'react'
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

interface MonthGroup {
  key: string   // "November 2026"
  days: MacroDay[]
}

function r0(n: number) {
  return Math.round(n).toString()
}

function r1(n: number) {
  return Number.isInteger(n) ? n.toString() : n.toFixed(1)
}

function monthLabel(date: string) {
  const [y, m] = date.split('-').map(Number)
  return new Date(y, (m || 1) - 1, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
}

function dayOfWeekLabel(date: string) {
  const [y, m, d] = date.split('-').map(Number)
  return new Date(y, (m || 1) - 1, d || 1)
    .toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric', year: 'numeric' })
    .toUpperCase()
}

export default function MacrosView({ days }: { days: MacroDay[] }) {
  const sorted = [...days].sort((a, b) => b.date.localeCompare(a.date))

  // Group by month
  const groups: MonthGroup[] = []
  for (const day of sorted) {
    const key = monthLabel(day.date)
    const last = groups[groups.length - 1]
    if (last && last.key === key) {
      last.days.push(day)
    } else {
      groups.push({ key, days: [day] })
    }
  }

  // Two most recent months open by default
  const [openMonths, setOpenMonths] = useState<Set<string>>(
    new Set(groups.slice(0, 2).map((g) => g.key)),
  )

  function toggle(key: string) {
    setOpenMonths((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  if (!days.length) {
    return <p className={c('empty')}>No meals logged yet.</p>
  }

  return (
    <div>
      {groups.map((group) => {
        const open = openMonths.has(group.key)
        const dayCount = group.days.length
        return (
          <div key={group.key} style={{ borderBottom: '1px solid var(--border)' }}>
            {/* Month accordion header */}
            <button
              type="button"
              onClick={() => toggle(group.key)}
              style={{
                width: '100%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                background: 'none',
                border: 'none',
                cursor: 'pointer',
                padding: '16px 0',
                textAlign: 'left',
              }}
            >
              <span style={{ fontSize: 18, fontWeight: 700, color: 'var(--fg)' }}>{group.key}</span>
              <span style={{ fontSize: 13, color: 'var(--muted)', display: 'flex', alignItems: 'center', gap: 6 }}>
                {dayCount} day{dayCount === 1 ? '' : 's'}
                <span style={{ fontSize: 10 }}>{open ? '▼' : '▶'}</span>
              </span>
            </button>

            {open && (
              <div style={{ paddingBottom: 8 }}>
                {group.days.map((day) => (
                  <div key={day.date}>
                    {/* Day header */}
                    <div className={c('mealLogHead')}>
                      <span className={c('mealLogDate')}>{dayOfWeekLabel(day.date)}</span>
                      <span className={c('mealLogDayTotals')}>
                        {r0(day.totals.cal)} kcal &middot; {r0(day.totals.p)}g P &middot; {r0(day.totals.c)}g C &middot; {r0(day.totals.f)}g F
                      </span>
                    </div>

                    {/* Meal rows */}
                    {day.meals.map((meal) => (
                      <div key={meal.id} className={c('mealLogRow')}>
                        <div>
                          <div className={c('mealLogName')}>{meal.name}</div>
                          {meal.serving && <div className={c('mealLogServing')}>{meal.serving}</div>}
                          {meal.time && <div className={c('mealLogServing')}>{meal.time}</div>}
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
            )}
          </div>
        )
      })}
    </div>
  )
}
