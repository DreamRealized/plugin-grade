/**
 * Anonymous product events: which buttons are used, what fails, how scans and fixes turn out.
 *
 * What an event can hold is fixed by shared/event-catalog.ts: a listed name, an anonymous random id per browser,
 * and listed props whose values are numbers, booleans or listed words. Errors are counted by a code, never by
 * their text. Nothing here identifies a person, and the stored counters have a bounded size.
 */
import { cleanProps } from '../shared/event-catalog.js'

export type Event = {
  name: string
  aid: string
  surface: 'hosted' | 'local'
  v: string
  props: Record<string, string | number | boolean>
}

/** One shard of one day of counters. people: a HyperLogLog of keyed hashes of anonymous ids (fixed size). */
export type Daily = {
  date: string
  counts: Record<string, number>
  dims: Record<string, Record<string, number>>
  sums: Record<string, Record<string, number>>
  people: string
}

export const MAX_EVENTS = 50
export const MAX_EVENTS_BODY = 32_000
export const SHARDS = 4
const ANON = /^[A-Za-z0-9_-]{16,40}$/
const VERSION = /^\d{1,3}\.\d{1,3}\.\d{1,3}$/
const REGISTERS = 1024 // HyperLogLog with p = 10: about 3% error, 1 kB per shard

/** The events of one POST that pass the catalog, at most MAX_EVENTS. Anything else is dropped silently. */
export function cleanBatch(body: unknown): Event[] {
  if (!body || typeof body !== 'object') return []
  const b = body as { v?: unknown; surface?: unknown; events?: unknown }
  if (!Array.isArray(b.events)) return []
  const v = typeof b.v === 'string' && VERSION.test(b.v) ? b.v : 'unknown'
  const surface = b.surface === 'local' ? 'local' : 'hosted'
  const out: Event[] = []
  for (const e of b.events.slice(0, MAX_EVENTS)) {
    if (!e || typeof e !== 'object') continue
    const x = e as Record<string, unknown>
    if (typeof x.name !== 'string' || typeof x.aid !== 'string' || !ANON.test(x.aid)) continue
    const props = cleanProps(x.name, x.props)
    if (props) out.push({ name: x.name, aid: x.aid, surface, v, props })
  }
  return out
}

export const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10)
export const emptyDaily = (date: string): Daily => ({ date, counts: {}, dims: {}, sums: {}, people: '' })

function registers(s: string) {
  const r = new Uint8Array(REGISTERS)
  if (s) r.set(Uint8Array.from(Buffer.from(s, 'base64')).subarray(0, REGISTERS))
  return r
}

/** Add one hashed id (at least 6 bytes of a keyed hash) to a HyperLogLog. */
function addPerson(r: Uint8Array, hash: Buffer) {
  const idx = ((hash[0] << 8) | hash[1]) & (REGISTERS - 1)
  const rest = hash.readUInt32BE(2)
  const rank = rest === 0 ? 33 : Math.clz32(rest) + 1
  if (rank > r[idx]) r[idx] = rank
}

/** The estimated number of different people in one or more HyperLogLogs. */
export function countPeople(shards: string[]): number {
  const r = new Uint8Array(REGISTERS)
  for (const s of shards) {
    const x = registers(s)
    for (let i = 0; i < REGISTERS; i++) if (x[i] > r[i]) r[i] = x[i]
  }
  let sum = 0
  let zeros = 0
  for (const v of r) {
    sum += 2 ** -v
    if (v === 0) zeros++
  }
  const m = REGISTERS
  if (zeros === m) return 0
  const e = ((0.7213 / (1 + 1.079 / m)) * m * m) / sum
  return Math.round(e <= 2.5 * m && zeros > 0 ? m * Math.log(m / zeros) : e)
}

/** Add a batch to a shard's counters. hashUser turns an anonymous id into a keyed hash before it is used. */
export function tally(day: Daily, events: Event[], hashUser: (aid: string) => Buffer): Daily {
  const r = registers(day.people)
  for (const e of events) {
    day.counts[e.name] = (day.counts[e.name] ?? 0) + 1
    const dims = (day.dims[e.name] ??= {})
    const sums = (day.sums[e.name] ??= {})
    for (const k of [`surface=${e.surface}`, `v=${e.v}`]) dims[k] = (dims[k] ?? 0) + 1
    for (const [k, v] of Object.entries(e.props)) {
      if (typeof v === 'number') sums[k] = Math.round(((sums[k] ?? 0) + v) * 100) / 100
      else dims[`${k}=${v}`] = (dims[`${k}=${v}`] ?? 0) + 1
    }
    addPerson(r, hashUser(e.aid))
  }
  // versions are the one open-ended label: keep the 20 most common per event
  for (const dims of Object.values(day.dims)) {
    const vs = Object.entries(dims).filter(([k]) => k.startsWith('v=')).sort((a, b) => b[1] - a[1])
    for (const [k] of vs.slice(20)) delete dims[k]
  }
  day.people = Buffer.from(r).toString('base64')
  return day
}

/** One day from its shards: counters summed, people counted once. */
export function mergeShards(date: string, shards: Daily[]): Omit<Daily, 'people'> & { users: number } {
  const out = { date, counts: {} as Daily['counts'], dims: {} as Daily['dims'], sums: {} as Daily['sums'], users: 0 }
  for (const s of shards) {
    for (const [k, n] of Object.entries(s.counts)) out.counts[k] = (out.counts[k] ?? 0) + n
    for (const key of ['dims', 'sums'] as const) {
      for (const [name, m] of Object.entries(s[key])) {
        const t = (out[key][name] ??= {})
        for (const [k, n] of Object.entries(m)) t[k] = Math.round(((t[k] ?? 0) + n) * 100) / 100
      }
    }
  }
  out.users = countPeople(shards.map((s) => s.people))
  return out
}
