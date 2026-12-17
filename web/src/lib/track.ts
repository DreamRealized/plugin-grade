/**
 * Anonymous usage events: which buttons are used, how scans and fixes end, what errors show up.
 *
 * - Ids are random and anonymous: one per browser (localStorage), one per tab.
 * - Names and props come from shared/event-catalog.ts (numbers, booleans or listed words). Never paths, questions,
 *   plugin code or names. Errors are sent as a code (errorCode), never as their text.
 * - Off when the browser sends Do Not Track / Global Privacy Control, or when the user turns it off in the app.
 */
import { CloudError, HOSTED, cloudHere } from './cloud'
import { cleanProps, type ErrorCode, type EventName } from '../../shared/event-catalog'

const ENDPOINT = `${cloudHere ? '' : HOSTED}/api/events`
const OFF_KEY = 'pg_usage_off'
const AID_KEY = 'pg_aid'
const SEEN_KEY = 'pg_usage_notice'
const FLUSH_MS = 5000
const MAX_QUEUE = 50
export const APP_VERSION = '0.3.0'

type Props = Record<string, string | number | boolean | undefined | null>
type Ev = { name: EventName; ts: number; aid: string; sid: string; props: Record<string, string | number | boolean> }

const rid = () => {
  const b = new Uint8Array(16)
  crypto.getRandomValues(b)
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function store(key: string, value?: string): string | null {
  try {
    if (value !== undefined) localStorage.setItem(key, value)
    return localStorage.getItem(key)
  } catch {
    return null // private mode: events still go out with a per-tab id
  }
}

const sid = rid()
let aid = store(AID_KEY) ?? store(AID_KEY, rid()) ?? sid
let queue: Ev[] = []
let timer: ReturnType<typeof setTimeout> | null = null

export function browserOptedOut() {
  const n = navigator as Navigator & { globalPrivacyControl?: boolean }
  return n.doNotTrack === '1' || n.globalPrivacyControl === true
}
export function usageOn() {
  return !browserOptedOut() && store(OFF_KEY) !== '1'
}
export function setUsageOn(on: boolean) {
  if (on) {
    try {
      localStorage.removeItem(OFF_KEY)
    } catch {
      /* nothing stored */
    }
  } else {
    flush() // what was already recorded goes out, then nothing more (the "turned off" event included)
    store(OFF_KEY, '1')
    queue = []
    try {
      localStorage.removeItem(AID_KEY) // a fresh anonymous id if it is turned on again
    } catch {
      /* nothing stored */
    }
    aid = sid
  }
}
/** Shows the one-time notice? */
export function usageNoticeDue() {
  return usageOn() && store(SEEN_KEY) !== '1'
}
export function usageNoticeSeen() {
  store(SEEN_KEY, '1')
}

/** What kind of error this is, for counting. Its text never leaves the page: it can name plugins and folders. */
export function errorCode(e: unknown): ErrorCode {
  if (e instanceof CloudError) {
    const byStatus: Record<number, ErrorCode> = { 401: 'unauthorized', 403: 'forbidden', 404: 'not_found', 409: 'conflict', 413: 'too_large', 429: 'rate_limited' }
    return byStatus[e.status] ?? (e.status >= 500 ? 'server' : e.status === 0 ? 'network' : 'other')
  }
  const m = (e instanceof Error ? e.message : String(e ?? '')).toLowerCase()
  if (e instanceof TypeError && /fetch|network|load failed/.test(m)) return 'network'
  const rules: [RegExp, ErrorCode][] = [
    [/timed? ?out|timeout/, 'timeout'],
    [/already running|is running|wait for it/, 'busy'],
    [/no scans? yet|needs? a scan|run a scan|no run/, 'no_scan'],
    [/codex (cli )?(was )?not found|no codex|install codex/, 'codex_missing'],
    [/log ?in|sign in to codex|auth\.json|token (expired|refresh)/, 'codex_login'],
    [/bench\.toml|bench:|in the bench/, 'bench_invalid'],
    [/\bgh\b|pull request/, 'gh'],
    [/\bgit\b|branch|commit/, 'git'],
    [/stopped/, 'stopped'],
    [/failed to fetch|network|connection|econn/, 'network'],
    [/unauthori[sz]ed|\b401\b/, 'unauthorized'],
  ]
  return rules.find(([r]) => r.test(m))?.[1] ?? 'other'
}

/** Record one event. Props outside the catalog are dropped here and again on the server. */
export function track(name: EventName, props: Props = {}) {
  if (!usageOn()) return
  const clean = cleanProps(name, props)
  if (!clean) return
  queue.push({ name, ts: Date.now(), aid, sid, props: clean })
  if (queue.length >= MAX_QUEUE) flush()
  else if (!timer) timer = setTimeout(flush, FLUSH_MS)
}

export function flush() {
  if (timer) clearTimeout(timer)
  timer = null
  if (!queue.length) return
  // regression (review): another tab turned usage data off; its queued events must not go out
  if (store(OFF_KEY) === '1') {
    queue = []
    return
  }
  const body = JSON.stringify({ v: APP_VERSION, surface: cloudHere ? 'hosted' : 'local', events: queue.splice(0, MAX_QUEUE) })
  // text/plain keeps it a simple request: no CORS preflight from the local app
  const blob = new Blob([body], { type: 'text/plain' })
  if (!navigator.sendBeacon?.(ENDPOINT, blob)) {
    void fetch(ENDPOINT, { method: 'POST', body, headers: { 'content-type': 'text/plain' }, keepalive: true, credentials: 'omit' }).catch(() => undefined)
  }
}

/** Turn usage data off. The record that it was turned off is the last event sent (flushed before the switch). */
export function turnOff(from: 'settings' | 'notice') {
  if (usageOn()) queue.push({ name: 'usage_data_turned_off', ts: Date.now(), aid, sid, props: { from } })
  setUsageOn(false)
}

let started = false
/** Page views, unhandled errors, and a flush when the tab is hidden. Call once at start. */
export function startTracking() {
  if (started) return
  started = true
  const page = () => {
    const p = window.location.pathname
    const page = p.startsWith('/s/') ? 'shared' : p === '/' ? 'app' : p.slice(1).split('/')[0]
    track('page_view', { page: ['history', 'admin', 'settings'].includes(page) ? page : page === 'shared' || page === 'app' ? page : 'other' })
  }
  page()
  window.addEventListener('popstate', page)
  const kind = (x: unknown) => (x instanceof Error ? x.name : 'rejection')
  window.addEventListener('error', (e) => track('client_error', { kind: e.error instanceof Error ? e.error.name : 'Error' }))
  window.addEventListener('unhandledrejection', (e) => track('client_error', { kind: kind(e.reason) }))
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && flush())
  window.addEventListener('pagehide', flush)
}
