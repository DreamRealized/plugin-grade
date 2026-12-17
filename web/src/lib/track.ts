/**
 * Anonymous usage events: which buttons are used, how scans and fixes end, what errors show up.
 *
 * - Ids are random and anonymous: one per browser (localStorage), one per tab.
 * - Props are numbers, booleans or short words only. Never paths, questions, plugin code or names.
 * - Error messages have paths, emails and tokens replaced before they leave the page (and again on the server).
 * - Off when the browser sends Do Not Track / Global Privacy Control, or when the user turns it off in the app.
 */
import { HOSTED, cloudHere } from './cloud'

const ENDPOINT = `${cloudHere ? '' : HOSTED}/api/events`
const OFF_KEY = 'pg_usage_off'
const AID_KEY = 'pg_aid'
const SEEN_KEY = 'pg_usage_notice'
const FLUSH_MS = 5000
const MAX_QUEUE = 50
export const APP_VERSION = '0.3.0'

type Props = Record<string, string | number | boolean | undefined | null>
type Ev = { name: string; ts: number; aid: string; sid: string; props: Record<string, string | number | boolean>; message?: string }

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

const WORD = /^[A-Za-z0-9_.:,+-]{1,40}$/

export function redact(s: unknown): string {
  return String(s ?? '')
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '<email>')
    .replace(/\b(gh[pousr]_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9_-]{16,}|eyJ[\w-]{10,}\.[\w-]+\.[\w-]+|[A-Fa-f0-9]{32,}|[A-Za-z0-9_-]{40,})\b/g, '<token>')
    .replace(/(?:[A-Za-z]:)?(?:~|\.{1,2})?(?:[\\/][^\s\\/:'"]+){2,}[\\/]?/g, '<path>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200)
}

export function track(name: string, props: Props = {}, message?: unknown) {
  if (!usageOn()) return
  const clean: Ev['props'] = {}
  for (const [k, v] of Object.entries(props)) {
    if (typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) clean[k] = v
    else if (typeof v === 'string' && WORD.test(v)) clean[k] = v
  }
  const ev: Ev = { name, ts: Date.now(), aid, sid, props: clean }
  if (message !== undefined && name.endsWith('_error')) ev.message = redact(message instanceof Error ? message.message : message)
  queue.push(ev)
  if (queue.length >= MAX_QUEUE) flush()
  else if (!timer) timer = setTimeout(flush, FLUSH_MS)
}

export function flush() {
  if (timer) clearTimeout(timer)
  timer = null
  if (!queue.length) return
  const body = JSON.stringify({ v: APP_VERSION, surface: cloudHere ? 'hosted' : 'local', events: queue.splice(0, MAX_QUEUE) })
  // text/plain keeps it a simple request: no CORS preflight from the local app
  const blob = new Blob([body], { type: 'text/plain' })
  if (!navigator.sendBeacon?.(ENDPOINT, blob)) {
    void fetch(ENDPOINT, { method: 'POST', body, headers: { 'content-type': 'text/plain' }, keepalive: true, credentials: 'omit' }).catch(() => undefined)
  }
}

let started = false
/** Page views, unhandled errors, and a flush when the tab is hidden. Call once at start. */
export function startTracking() {
  if (started) return
  started = true
  const page = () => {
    const p = window.location.pathname
    track('page_view', { page: p.startsWith('/s/') ? 'shared' : p === '/' ? 'app' : p.slice(1, 30).replace(/[^a-z0-9_-]/gi, '_') })
  }
  page()
  window.addEventListener('popstate', page)
  window.addEventListener('error', (e) => track('client_error', { kind: e.error?.name ?? 'Error' }, e.message))
  window.addEventListener('unhandledrejection', (e) =>
    track('client_error', { kind: e.reason instanceof Error ? e.reason.name : 'rejection' }, e.reason instanceof Error ? e.reason.message : String(e.reason)))
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && flush())
  window.addEventListener('pagehide', flush)
}
