import type { Band, GradeArea } from './types'

export const BAND: Record<Band, { label: string; ring: string; text: string; chip: string; ringClass: string }> = {
  excellent: { label: 'Excellent', ring: '#22c55e', text: 'text-emerald-400', chip: 'bg-emerald-500/15 text-emerald-300 ring-emerald-400/30', ringClass: 'ring-emerald-500 text-emerald-600 dark:text-emerald-400' },
  good: { label: 'Good', ring: '#84cc16', text: 'text-lime-300', chip: 'bg-lime-500/15 text-lime-200 ring-lime-400/30', ringClass: 'ring-lime-500 text-lime-700 dark:text-lime-300' },
  fair: { label: 'Needs work', ring: '#f59e0b', text: 'text-amber-300', chip: 'bg-amber-500/15 text-amber-200 ring-amber-400/30', ringClass: 'ring-amber-500 text-amber-600 dark:text-amber-300' },
  poor: { label: 'Poor', ring: '#ef4444', text: 'text-red-400', chip: 'bg-red-500/15 text-red-300 ring-red-400/30', ringClass: 'ring-red-500 text-red-600 dark:text-red-400' },
}

/** Same thresholds as score.py's GRADE_BANDS. */
export function bandOf(score: number | null | undefined): Band | null {
  if (score == null) return null
  const s = Math.round(score)
  return s >= 90 ? 'excellent' : s >= 75 ? 'good' : s >= 50 ? 'fair' : 'poor'
}

export const AREA_LABEL: Record<GradeArea, string> = {
  listing: 'Listing',
  discovery: 'Discovery',
  recommend: 'Recommendations',
  benchmark: 'Benchmark',
}

export const METRIC_LABEL: Record<string, string> = {
  selection: 'Codex rarely opens it for on-topic requests',
  false_trigger: 'Codex opens it for unrelated requests',
  rec_share: 'Models seldom recommend it',
  score: 'Benchmark results fall below the pass line',
  lift: 'It barely improves results over not having it',
  pass_k: 'Too few cases pass every check',
}
