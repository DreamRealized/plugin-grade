/**
 * Every usage event the app may send, with the props each may carry. Shared by the page (track.ts) and the
 * server (events.ts): anything not listed here is dropped, so the daily counters stay small and cannot carry
 * free text (paths, questions, plugin names, code).
 */
export type Spec = 'num' | 'bool' | readonly string[] | RegExp

export const AREAS = ['listing', 'discovery', 'recommend', 'benchmark'] as const
export const VERDICTS = ['better', 'same', 'worse', 'none'] as const
/** Errors are counted by kind, never by their text (it can name plugins and folders). */
export const ERROR_CODES = [
  'network', 'timeout', 'unauthorized', 'forbidden', 'not_found', 'conflict', 'too_large', 'rate_limited', 'server',
  'busy', 'no_scan', 'codex_missing', 'codex_login', 'bench_invalid', 'git', 'gh', 'stopped', 'other',
] as const
export type ErrorCode = (typeof ERROR_CODES)[number]

const num: Spec = 'num'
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
  scan_started: { areas: scanAreas, sessions: num, models: num, cases: num },
  scan_finished: { sessions: num, total: num, minutes: num },
  scan_stopped: { sessions: num, total: num, minutes: num },
  scan_error: { stage: ['poll', 'estimate', 'start', 'run'], code, sessions: num, total: num, minutes: num },
  scan_stop_clicked: {},
  scan_cancelled: {},

  fix_clicked: { area, resume: bool, score: num },
  fix_started: { area, mode: ['git', 'copy'], sessions: num, has_note: bool },
  fix_finished: { area, state: ['ready', 'no_change', 'rejected', 'error', 'stopped'], verdict, files: num },
  fix_error: { area, stage: ['plan', 'start', 'poll', 'stop', 'pr', 'apply', 'discard'], code },
  fix_pr_opened: { area, verdict, via: ['gh', 'compare'] },
  fix_pr_link_opened: { area },
  fix_applied: { area, verdict },
  fix_discarded: { area, verdict },

  sign_in_clicked: { from: ['save', 'history'] },
  save_clicked: { hosted: bool },
  save_succeeded: { overall: num },
  save_error: { status: num, code },
  share_created: { from: ['scan', 'history'] },
  share_error: { code },
  share_turned_off: {},
  saved_scan_deleted: {},
  history_error: { action: ['list', 'share', 'unshare', 'delete', 'load'], code },

  tour_started: { from: ['auto', 'help'] },
  tour_finished: { steps: num },
  tour_closed: { step: num, steps: num },

  usage_data_turned_on: {},
  usage_data_turned_off: { from: ['settings', 'notice'] },
} as const satisfies Record<string, Record<string, Spec>>

export type EventName = keyof typeof EVENTS

/** A prop value as the catalog allows it, or undefined to drop it. */
export function allowed(spec: Spec, v: unknown): string | number | boolean | undefined {
  if (spec === 'num') return typeof v === 'number' && Number.isFinite(v) ? Math.round(Math.min(1e6, Math.max(-1e6, v)) * 100) / 100 : undefined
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
