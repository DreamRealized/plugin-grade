/**
 * Every usage event the app may send, with the props each may carry. Shared by the page (track.ts) and the
 * server (events.ts): anything not listed here is dropped, so the daily counters stay small and cannot carry
 * free text (paths, questions, plugin names, code).
 */
/** A number from 0 to max, rounded to step (values outside are dropped, so a few events cannot skew a sum). */
export type Range = { readonly max: number; readonly step: number }
export type Spec = Range | 'bool' | readonly string[] | RegExp

export const AREAS = ['listing', 'discovery', 'recommend', 'benchmark'] as const
export const VERDICTS = ['better', 'same', 'worse', 'none'] as const
/** Errors are counted by kind, never by their text (it can name plugins and folders). */
export const ERROR_CODES = [
  'network', 'timeout', 'unauthorized', 'forbidden', 'not_found', 'conflict', 'too_large', 'rate_limited', 'server',
  'busy', 'no_scan', 'codex_missing', 'codex_login', 'bench_invalid', 'git', 'gh', 'stopped', 'other',
] as const
export type ErrorCode = (typeof ERROR_CODES)[number]

const upTo = (max: number, step = 1): Range => ({ max, step })
const bool: Spec = 'bool'
const area = AREAS
const verdict = VERDICTS
const code = ERROR_CODES
const scanAreas = /^(listing|geo|rec|bench)(\+(listing|geo|rec|bench)){0,3}$/

export const EVENTS = {
  page_view: { page: ['app', 'shared', 'history', 'admin', 'settings', 'other'] },
  client_error: { kind: ['Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'rejection', 'other'] },

  grader_connected: { returning: bool },
  grader_sign_in_started: {},
  grader_connect_error: { code },

  scan_now_clicked: {},
  scan_again_clicked: {},
  scan_started: { areas: scanAreas, sessions: upTo(10_000), models: upTo(50), cases: upTo(1000) },
  scan_finished: { sessions: upTo(10_000), total: upTo(10_000), minutes: upTo(1440, 0.1) },
  scan_stopped: { sessions: upTo(10_000), total: upTo(10_000), minutes: upTo(1440, 0.1) },
  scan_error: { stage: ['poll', 'estimate', 'start', 'run'], code, sessions: upTo(10_000), total: upTo(10_000), minutes: upTo(1440, 0.1) },
  scan_stop_clicked: {},
  scan_cancelled: {},

  fix_clicked: { area, resume: bool, score: upTo(100) },
  fix_started: { area, mode: ['git', 'copy'], sessions: upTo(10_000), has_note: bool },
  fix_finished: { area, state: ['ready', 'no_change', 'rejected', 'error', 'stopped'], verdict, files: upTo(1000) },
  fix_error: { area, stage: ['plan', 'start', 'poll', 'stop', 'pr', 'apply', 'discard'], code },
  fix_pr_opened: { area, verdict, via: ['gh', 'compare'] },
  fix_pr_link_opened: { area },
  fix_applied: { area, verdict },
  fix_discarded: { area, verdict },

  sign_in_clicked: { from: ['save', 'history'] },
  save_clicked: { hosted: bool },
  save_succeeded: { overall: upTo(100) },
  save_error: { status: upTo(599), code },
  share_created: { from: ['scan', 'history'] },
  share_error: { code },
  share_turned_off: {},
  saved_scan_deleted: {},
  history_error: { action: ['list', 'share', 'unshare', 'delete', 'load'], code },

  tour_started: { from: ['auto', 'help'] },
  tour_finished: { steps: upTo(20) },
  tour_closed: { step: upTo(20), steps: upTo(20) },

  usage_data_turned_on: {},
  usage_data_turned_off: { from: ['settings', 'notice'] },
} as const satisfies Record<string, Record<string, Spec>>

export type EventName = keyof typeof EVENTS

/** A prop value as the catalog allows it, or undefined to drop it. */
export function allowed(spec: Spec, v: unknown): string | number | boolean | undefined {
  if (typeof spec === 'object' && !(spec instanceof RegExp) && !Array.isArray(spec)) {
    const r = spec as Range
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > r.max) return undefined
    return Math.round(Math.round(v / r.step) * r.step * 100) / 100
  }
  if (spec === 'bool') return typeof v === 'boolean' ? v : undefined
  if (typeof v !== 'string' || v.length > 40) return undefined
  if (spec instanceof RegExp) return spec.test(v) ? v : undefined
  return spec.includes(v) ? v : undefined
}

/** The props of one event that the catalog allows; unknown names give null. */
export function cleanProps(name: string, raw: unknown): Record<string, string | number | boolean> | null {
  if (!Object.hasOwn(EVENTS, name)) return null
  const specs = EVENTS[name as EventName] as Record<string, Spec>
  const out: Record<string, string | number | boolean> = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [k, spec] of Object.entries(specs)) {
    const v = allowed(spec, (raw as Record<string, unknown>)[k])
    if (v !== undefined) out[k] = v
  }
  return out
}
