/**
 * Anonymous product events: which buttons are used, what fails, how scans and fixes turn out.
 *
 * What an event can hold is narrow on purpose: a name, an anonymous random id per browser and per tab,
 * and props whose values are numbers, booleans or short enum-like words. Free text (paths, questions,
 * code, names) cannot pass the filter. Error events may carry a message with paths, emails and tokens
 * replaced. Nothing here identifies a person.
 */
export type Event = {
  name: string
  ts: number
  aid: string
  sid: string
  surface: 'hosted' | 'local'
  v: string
  props: Record<string, string | number | boolean>
  message?: string
}

/** One day of counters, the admin page's data. users: keyed hashes of anonymous ids. */
export type Daily = {
  date: string
  counts: Record<string, number>
  dims: Record<string, Record<string, number>>
  sums: Record<string, Record<string, number>>
  users: string[]
}

export const MAX_EVENTS = 50
export const MAX_EVENTS_BODY = 32_000
const NAME = /^[a-z][a-z0-9_]{1,40}$/
const ANON = /^[A-Za-z0-9_-]{16,40}$/
const KEY = /^[a-z][a-z0-9_]{0,30}$/
const WORD = /^[A-Za-z0-9_.:,+-]{1,40}$/
const MAX_PROPS = 12
const MAX_USERS = 20_000

export function redact(s: unknown): string {
  return String(s ?? '')
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '<email>')
    .replace(/\b(gh[pousr]_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9_-]{16,}|eyJ[\w-]{10,}\.[\w-]+\.[\w-]+|[A-Fa-f0-9]{32,}|[A-Za-z0-9_-]{40,})\b/g, '<token>')
    .replace(/(?:[A-Za-z]:)?(?:~|\.{1,2})?(?:[\\/][^\s\\/:'"]+){2,}[\\/]?/g, '<path>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200)
}

function props(raw: unknown): Event['props'] {
  const out: Event['props'] = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (Object.keys(out).length >= MAX_PROPS || !KEY.test(k)) continue
    if (typeof v === 'boolean') out[k] = v
    else if (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 1e9) out[k] = Math.round(v * 100) / 100
    else if (typeof v === 'string' && WORD.test(v)) out[k] = v
  }
  return out
}

/** The events of one POST that pass the filter, at most MAX_EVENTS. Anything else is dropped silently. */
export function cleanBatch(body: unknown): Event[] {
  if (!body || typeof body !== 'object') return []
  const b = body as { v?: unknown; surface?: unknown; events?: unknown }
  if (!Array.isArray(b.events)) return []
  const v = typeof b.v === 'string' && WORD.test(b.v) ? b.v : 'unknown'
  const surface = b.surface === 'local' ? 'local' : 'hosted'
  const out: Event[] = []
  for (const e of b.events.slice(0, MAX_EVENTS)) {
    if (!e || typeof e !== 'object') continue
    const x = e as Record<string, unknown>
    if (typeof x.name !== 'string' || !NAME.test(x.name)) continue
    if (typeof x.aid !== 'string' || !ANON.test(x.aid) || typeof x.sid !== 'string' || !ANON.test(x.sid)) continue
    const ts = typeof x.ts === 'number' && Number.isFinite(x.ts) ? Math.round(x.ts) : 0
    const ev: Event = { name: x.name, ts, aid: x.aid, sid: x.sid, surface, v, props: props(x.props) }
    if (x.name.endsWith('_error') && x.message != null) ev.message = redact(x.message)
    out.push(ev)
  }
  return out
}

export const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10)

/** Add a batch to a day's counters. hashUser turns an anonymous id into a keyed hash before it is stored. */
export function tally(day: Daily, events: Event[], hashUser: (aid: string) => string): Daily {
  const users = new Set(day.users)
  for (const e of events) {
    day.counts[e.name] = (day.counts[e.name] ?? 0) + 1
    const dims = (day.dims[e.name] ??= {})
    const sums = (day.sums[e.name] ??= {})
    dims[`surface=${e.surface}`] = (dims[`surface=${e.surface}`] ?? 0) + 1
    for (const [k, v] of Object.entries(e.props)) {
      if (typeof v === 'number') sums[k] = Math.round(((sums[k] ?? 0) + v) * 100) / 100
      else dims[`${k}=${v}`] = (dims[`${k}=${v}`] ?? 0) + 1
    }
    if (e.message) {
      const key = `message=${e.message.slice(0, 80)}`
      dims[key] = (dims[key] ?? 0) + 1
    }
    if (users.size < MAX_USERS) users.add(hashUser(e.aid))
  }
  day.users = [...users]
  return day
}
