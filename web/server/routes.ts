import { createHash, createHmac, randomBytes } from 'node:crypto'
import { Conflict, type Store } from './store.js'
import { cookie, readCookie, sign, verify } from './session.js'
import { MAX_BODY, validateReport } from './validate.js'
import { cleanBatch, dayOf, emptyDaily, mergeShards, MAX_EVENTS_BODY, SHARDS, tally, type Daily, type Event } from './events.js'

export type GitHubUser = { id: number; login: string; name: string | null; avatar_url: string }

export type Deps = {
  store: Store
  /** HMAC key for cookies; at least 32 characters */
  secret: string
  /** public origin of the site, e.g. https://plugin-grade.vercel.app */
  site: string
  github: { clientId: string; clientSecret: string }
  /** exchanges an OAuth code for the signed-in GitHub user */
  fetchGitHubUser: (code: string, redirectUri: string) => Promise<GitHubUser>
  now: () => number
  /** signed-in uids (gh_<id>) that may read usage stats */
  admins?: string[]
}

type User = { uid: string; login: string; name: string; avatar: string; exp: number }
type Entry = { id: string; target: string; version: string; overall: number | null; band: string | null; models: string[]; started: string; uploaded_at: string; share: string | null }
/** The user's index decides what exists: a run or share link not listed here is invisible and dead. */
type Trash = { id: string; share: string | null }
/** trash: runs already unlisted whose documents may still need deleting (a delete that failed half-way). */
type Index = { runs: Entry[]; uploads?: number[]; trash?: Trash[] }
type Saved = { report: Record<string, unknown>; uploaded_at: string }

const SESSION = 'pg_session'
const OAUTH = 'pg_oauth'
const SESSION_DAYS = 30
const MAX_RUNS = 500
const UPLOADS_PER_HOUR = 30
const ID = /^[a-f0-9]{20}$/
const TOKEN = /^[A-Za-z0-9_-]{24}$/

const json = (body: unknown, status = 200, headers: HeadersInit = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } })
const err = (status: number, error: string) => json({ error }, status)
const empty = (status = 204, headers: HeadersInit = {}) => new Response(null, { status, headers: { 'cache-control': 'no-store', ...headers } })

class Limited extends Error {}
class NotFound extends Error {}

/** Only paths on this site: "/x", never "//host" or "/\host". */
function safeNext(next: string | null) {
  return next && next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/\\') && next.length < 300 ? next : '/history'
}

const LOCAL_ORIGIN = /^http:\/\/(127\.0\.0\.1|localhost)(:\d{1,5})?$/
const dailyPath = (day: string, shard: number) => `events/daily/${day}/${shard}.json`
const MAX_PLUGINS = 5000
const MAX_SAVERS = 2000
const LEADERBOARD = 'leaderboard/plugins.json'
/** Per plugin, per saver (a keyed hash of the uid): their saved scans' best and latest score. Recomputed from the
 * saver's own index on every save and delete, so deleting a scan also takes it out of the ranking. */
type Mark = { best: number | null; latest: number | null; band: string | null; scans: number; models: string[]; updated: string }
type Board = { plugins: Record<string, Record<string, Mark>> }
const indexPath = (uid: string) => `users/${uid}/index.json`
const runPath = (uid: string, id: string) => `users/${uid}/runs/${id}.json`
const sharePath = (token: string) => `shares/${token}.json`
const clip = (s: unknown, n: number) => String(s ?? '').slice(0, n)
const trashPaths = (uid: string, t: Trash[]) => t.flatMap((x) => [...(x.share ? [sharePath(x.share)] : []), runPath(uid, x.id)])

/** Delete what the index already unlisted, then forget it. A failure leaves it in trash for the next try. */
async function emptyTrash(store: Store, uid: string, trash: Trash[]) {
  if (!trash.length) return
  await store.del(trashPaths(uid, trash))
  const done = new Set(trash.map((t) => t.id))
  await updateIndex(store, uid, (idx) => ({ ...idx, trash: (idx.trash ?? []).filter((t) => !done.has(t.id)) }))
}

/** Read-modify-write of any document, retried with jitter when another request changed it in between. */
async function updateDoc<T>(store: Store, path: string, empty: () => T, fn: (doc: T) => T): Promise<T> {
  for (let attempt = 0; attempt < 10; attempt++) {
    const cur = await store.getJSON<T>(path)
    const next = fn(structuredClone(cur?.value ?? empty()))
    try {
      await store.putJSON(path, next, cur?.etag ?? '')
      return next
    } catch (e) {
      if (!(e instanceof Conflict)) throw e
      await new Promise((r) => setTimeout(r, Math.random() * 25 * (attempt + 1)))
    }
  }
  throw new Conflict(path)
}

async function recordEvents(d: Deps, events: Event[]) {
  const day = dayOf(d.now())
  const hash = (aid: string) => createHmac('sha256', d.secret).update(`aid\0${aid}`).digest()
  // regression (review): one document per day took every write; a random shard spreads them out
  const shard = Math.floor(Math.random() * SHARDS)
  await updateDoc<Daily>(d.store, dailyPath(day, shard), () => emptyDaily(day), (doc) => tally(doc, events, hash))
}

/** Event posts per client address per minute, per server instance: a brake on scripted floods, not an account. */
const EVENT_POSTS_PER_MINUTE = 30
const eventPosts = new Map<string, number[]>()
function eventLimited(req: Request, now: number) {
  const ip = (req.headers.get('x-real-ip') ?? req.headers.get('x-forwarded-for')?.split(',')[0] ?? 'unknown').trim().slice(0, 64)
  const recent = (eventPosts.get(ip) ?? []).filter((t) => t > now - 60_000)
  // regression (review 2): rejected posts grew the list, and passing 10,000 addresses reset everyone's limit
  if (recent.length >= EVENT_POSTS_PER_MINUTE) return true
  eventPosts.delete(ip) // re-insert at the end: the map's order is least recently seen first
  eventPosts.set(ip, [...recent, now])
  while (eventPosts.size > 10_000) eventPosts.delete(eventPosts.keys().next().value as string)
  return false
}

/** How many addresses the event limit is tracking (tests). */
export function eventPostsTracked() {
  return eventPosts.size
}

/** Saved scans feed a plugin ranking. Recompute this user's marks for some plugins from what they have saved now. */
async function rank(d: Deps, uid: string, targets: string[]) {
  // regression (review): ranking from the caller's older copy of the index could write a stale mark
  const runs = (await d.store.getJSON<Index>(indexPath(uid)))?.value.runs ?? []
  for (const target of [...new Set(targets)]) await rankOne(d, uid, target, runs)
}

async function rankOne(d: Deps, uid: string, target: string, runs: Entry[]) {
  const saver = createHmac('sha256', d.secret).update(`uid\0${uid}`).digest('hex').slice(0, 16)
  const mine = runs.filter((r) => r.target === target).sort((a, b) => b.uploaded_at.localeCompare(a.uploaded_at))
  await updateDoc<Board>(d.store, LEADERBOARD, () => ({ plugins: {} }), (b) => {
    // regression (review): the ranking grew without limit; new plugins and savers stop at a cap
    if (mine.length && !b.plugins[target] && Object.keys(b.plugins).length >= MAX_PLUGINS) return b
    const p = { ...(b.plugins[target] ?? {}) }
    if (!mine.length) delete p[saver]
    else if (!p[saver] && Object.keys(p).length >= MAX_SAVERS) return b
    else {
      const scores = mine.map((r) => r.overall).filter((x): x is number => x != null)
      p[saver] = {
        best: scores.length ? Math.max(...scores) : null, latest: mine[0].overall, band: mine[0].band, scans: mine.length,
        models: [...new Set(mine.flatMap((r) => r.models))].slice(0, 20), updated: mine[0].uploaded_at,
      }
    }
    if (Object.keys(p).length) b.plugins[target] = p
    else delete b.plugins[target]
    return b
  })
}

function ranking(b: Board) {
  return Object.entries(b.plugins)
    .map(([target, by]) => {
      const marks = Object.values(by)
      const bests = marks.map((m) => m.best).filter((x): x is number => x != null)
      const latest = marks.reduce((a, m) => (m.updated > a.updated ? m : a), marks[0])
      return { target, best: bests.length ? Math.max(...bests) : null, latest: latest.latest, band: latest.band, scans: marks.reduce((n, m) => n + m.scans, 0),
        savers: marks.length, models: [...new Set(marks.flatMap((m) => m.models))].slice(0, 20), updated: latest.updated }
    })
    .sort((a, b) => (b.best ?? -1) - (a.best ?? -1) || b.scans - a.scans)
}

/** Read-modify-write of a user's index, retried with jitter when another request changed it in between. */
async function updateIndex(store: Store, uid: string, fn: (idx: Index) => Index): Promise<Index> {
  for (let attempt = 0; attempt < 10; attempt++) {
    const cur = await store.getJSON<Index>(indexPath(uid))
    const next = fn(structuredClone(cur?.value ?? { runs: [] }))
    try {
      await store.putJSON(indexPath(uid), next, cur?.etag ?? '')
      return next
    } catch (e) {
      if (!(e instanceof Conflict)) throw e
      await new Promise((r) => setTimeout(r, Math.random() * 20 * (attempt + 1)))
    }
  }
  throw new Conflict(indexPath(uid))
}

async function listed(store: Store, uid: string, id: string): Promise<Entry | undefined> {
  return (await store.getJSON<Index>(indexPath(uid)))?.value.runs.find((r) => r.id === id)
}

/** GitHub refused the sign-in code because it was already used or ran out (a reload of the callback page). */
export class SignInExpired extends Error {}

export async function handle(req: Request, d: Deps): Promise<Response> {
  try {
    return await route(req, d)
  } catch (e) {
    if (e instanceof URIError || e instanceof NotFound) return err(404, 'not found')
    if (e instanceof Limited) return err(429, `At most ${UPLOADS_PER_HOUR} saves an hour. Try again later.`)
    if (e instanceof Conflict) return err(409, 'This changed at the same time somewhere else. Try again.')
    console.error('cloud api error', new URL(req.url).pathname, e)
    return err(500, 'Something went wrong on our side. Try again.')
  }
}

async function route(req: Request, d: Deps): Promise<Response> {
  const url = new URL(req.url)
  // Vercel sends every /api/* request to one function and passes the original path in __route.
  const path = (url.searchParams.get('__route') ?? url.pathname.replace(/^\/api\/?/, '')).replace(/\/+$/, '')
  const parts = path.split('/').map((p) => decodeURIComponent(p))
  const nowSec = Math.floor(d.now() / 1000)
  const user = verify<User>(readCookie(req.headers.get('cookie'), SESSION), d.secret, nowSec)
  const method = req.method.toUpperCase()

  // ------------------------------------------------------------------ anonymous usage events
  // Also posted by the local app (pgrade serve on 127.0.0.1), so this route answers CORS for local origins.
  if (path === 'events') {
    const origin = req.headers.get('origin')
    const allowed = !!origin && (origin === d.site || LOCAL_ORIGIN.test(origin))
    const cors: Record<string, string> = allowed
      ? { 'access-control-allow-origin': origin, 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '86400', vary: 'origin' }
      : {}
    if (method === 'OPTIONS') return empty(204, cors)
    if (method !== 'POST') return err(405, 'use POST')
    if (!allowed) return err(403, 'events come from plugin-grade pages only')
    if (eventLimited(req, d.now())) return empty(204, cors) // dropped quietly: the page never retries
    const text = await req.text()
    if (text.length > MAX_EVENTS_BODY) return err(413, 'too many events')
    let body: unknown
    try {
      body = JSON.parse(text)
    } catch {
      return err(400, 'not JSON')
    }
    const events = cleanBatch(body)
    if (events.length) await recordEvents(d, events)
    return empty(204, cors)
  }

  // Writes must come from this site's own pages (SameSite=Lax already keeps the cookie off other sites' POSTs).
  if (method !== 'GET' && method !== 'HEAD' && req.headers.get('origin') !== d.site) return err(403, 'requests must come from this site')

  // ------------------------------------------------------------------ sign-in with GitHub
  if (path === 'auth/github' && method === 'GET') {
    const state = randomBytes(18).toString('base64url')
    const next = safeNext(url.searchParams.get('next'))
    const gh = new URL('https://github.com/login/oauth/authorize')
    gh.searchParams.set('client_id', d.github.clientId)
    gh.searchParams.set('redirect_uri', `${d.site}/api/auth/callback`)
    gh.searchParams.set('state', state)
    gh.searchParams.set('allow_signup', 'true')
    // no scope: only the public profile (id, login, name, avatar)
    return empty(302, { location: gh.toString(), 'set-cookie': cookie(OAUTH, sign({ state, next, exp: nowSec + 600 }, d.secret), 600, '/api/auth') })
  }
  if (path === 'auth/callback' && method === 'GET') {
    if (url.searchParams.get('error')) return empty(302, { location: `${d.site}/history?signin=cancelled` })
    const saved = verify<{ state: string; next: string; exp: number }>(readCookie(req.headers.get('cookie'), OAUTH), d.secret, nowSec)
    const code = url.searchParams.get('code')
    // regression: a reload of this page (its code already spent, its state cookie gone) showed a raw server error.
    // Signed in already: carry on. Otherwise: back to sign-in with a note.
    const again = () => empty(302, { location: user ? `${d.site}/history` : `${d.site}/history?signin=expired`, 'cache-control': 'no-store' })
    if (!saved || !code || url.searchParams.get('state') !== saved.state) return again()
    let gh: GitHubUser
    try {
      gh = await d.fetchGitHubUser(code, `${d.site}/api/auth/callback`)
    } catch (e) {
      if (e instanceof SignInExpired) return again()
      console.error('cloud api error /api/auth/callback', e)
      return empty(302, { location: `${d.site}/history?signin=failed`, 'cache-control': 'no-store' })
    }
    const session: User = { uid: `gh_${gh.id}`, login: gh.login, name: gh.name ?? gh.login, avatar: gh.avatar_url, exp: nowSec + SESSION_DAYS * 86400 }
    const headers = new Headers({ location: `${d.site}${safeNext(saved.next)}`, 'cache-control': 'no-store' })
    headers.append('set-cookie', cookie(SESSION, sign(session, d.secret), SESSION_DAYS * 86400))
    headers.append('set-cookie', cookie(OAUTH, '', 0, '/api/auth'))
    return new Response(null, { status: 302, headers })
  }
  if (path === 'auth/logout' && method === 'POST') return empty(204, { 'set-cookie': cookie(SESSION, '', 0) })

  // ------------------------------------------------------------------ public share links
  if (parts[0] === 'shared' && parts.length === 2 && method === 'GET') {
    const token = parts[1]
    if (!TOKEN.test(token)) return err(404, 'not found')
    const s = await d.store.getJSON<{ uid: string; id: string }>(sharePath(token))
    const entry = s && (await listed(d.store, s.value.uid, s.value.id))
    const run = entry && entry.share === token && (await d.store.getJSON<Saved>(runPath(s.value.uid, s.value.id)))
    if (!run) return err(404, 'This link was turned off or never existed.')
    return json({ report: run.value.report, uploaded_at: run.value.uploaded_at })
  }

  // ------------------------------------------------------------------ signed-in only below
  if (path === 'me' && method === 'GET') {
    if (!user) return err(401, 'not signed in')
    return json({ uid: user.uid, login: user.login, name: user.name, avatar: user.avatar, admin: !!d.admins?.includes(user.uid) })
  }
  if (path === 'admin/stats' && method === 'GET') {
    if (!user) return err(401, 'Sign in with GitHub first.')
    if (!d.admins?.includes(user.uid)) return err(403, 'Admins only.')
    const n = Math.min(60, Math.max(1, Number(url.searchParams.get('days')) || 14))
    const dates = Array.from({ length: n }, (_, i) => dayOf(d.now() - (n - 1 - i) * 86_400_000))
    const days = await Promise.all(dates.map(async (day) => {
      const shards = await Promise.all(Array.from({ length: SHARDS }, (_, s) => d.store.getJSON<Daily>(dailyPath(day, s))))
      return mergeShards(day, shards.flatMap((x) => (x ? [x.value] : [])))
    }))
    return json({ days, plugins: ranking((await d.store.getJSON<Board>(LEADERBOARD))?.value ?? { plugins: {} }) })
  }
  if (parts[0] !== 'runs') return err(404, 'not found')
  if (!user) return err(401, 'Sign in with GitHub first.')
  const uid = user.uid

  if (parts.length === 1) {
    if (method === 'GET') return json({ runs: (await d.store.getJSON<Index>(indexPath(uid)))?.value.runs ?? [] })
    if (method !== 'POST') return err(405, 'use GET or POST')
    return upload(req, d, uid)
  }

  const id = parts[1]
  if (!ID.test(id)) return err(404, 'not found')

  if (parts.length === 2) {
    if (method === 'GET') {
      const entry = await listed(d.store, uid, id)
      const run = entry && (await d.store.getJSON<Saved>(runPath(uid, id)))
      if (!run) return err(404, 'not found')
      return json({ id, report: run.value.report, uploaded_at: run.value.uploaded_at, share: entry.share })
    }
    if (method !== 'DELETE') return err(405, 'use GET or DELETE')
    // Unlist first: from then on the run and its share link are dead even if a delete below fails; it stays in
    // trash so a retry (or the next delete) removes the documents.
    let trash: Trash[] = []
    let target: string | null = null
    await updateIndex(d.store, uid, (idx) => {
      const gone = idx.runs.find((r) => r.id === id)
      target = gone?.target ?? target
      const earlier = (idx.trash ?? []).find((t) => t.id === id) // a delete of this run that failed half-way
      const mine = gone ? { id, share: gone.share ?? earlier?.share ?? null } : earlier
      trash = [...(idx.trash ?? []).filter((t) => t.id !== id), ...(mine ? [mine] : [])].slice(-100)
      return { ...idx, runs: idx.runs.filter((r) => r.id !== id), trash }
    })
    const known = trash.some((t) => t.id === id) || (await d.store.getJSON<Saved>(runPath(uid, id))) !== null
    if (!known) return err(404, 'not found')
    if (!trash.some((t) => t.id === id)) trash = [...trash, { id, share: null }]
    await emptyTrash(d.store, uid, trash)
    if (target) await rank(d, uid, [target]).catch((e: unknown) => console.error('cloud: could not update the plugin ranking', target, e))
    return empty()
  }

  if (parts.length === 3 && parts[2] === 'share') {
    if (method === 'POST') {
      const fresh = randomBytes(18).toString('base64url')
      let token = ''
      await updateIndex(d.store, uid, (idx) => {
        const e = idx.runs.find((r) => r.id === id)
        if (!e) throw new NotFound()
        token = e.share ?? fresh
        return { ...idx, runs: idx.runs.map((r) => (r.id === id ? { ...r, share: token } : r)) }
      })
      // Written every time, so sharing again also repairs a link whose document went missing.
      await d.store.putJSON(sharePath(token), { uid, id })
      return json({ token, url: `${d.site}/s/${token}` })
    }
    if (method === 'DELETE') {
      let old: string | null = null
      await updateIndex(d.store, uid, (idx) => {
        const e = idx.runs.find((r) => r.id === id)
        if (!e) throw new NotFound()
        old = e.share
        return { ...idx, runs: idx.runs.map((r) => (r.id === id ? { ...r, share: null } : r)) }
      })
      if (old) await d.store.del([sharePath(old)])
      return empty()
    }
    return err(405, 'use POST or DELETE')
  }
  return err(404, 'not found')
}

async function upload(req: Request, d: Deps, uid: string): Promise<Response> {
  if (!(req.headers.get('content-type') ?? '').startsWith('application/json')) return err(415, 'send JSON')
  if (Number(req.headers.get('content-length') ?? 0) > MAX_BODY) return err(413, 'report is too big')
  const text = await req.text()
  if (text.length > MAX_BODY) return err(413, 'report is too big')
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    return err(400, 'not JSON')
  }
  const v = validateReport(body)
  if (!v.ok) return err(400, v.error)
  const meta = v.report.meta as Record<string, unknown>
  const grade = v.report.grade as { overall: number | null; band: string | null }
  const id = createHash('sha256').update(`${uid}\0${meta.target}\0${meta.run_id}`).digest('hex').slice(0, 20)
  const now = d.now()
  const uploaded_at = new Date(now).toISOString()
  const entry: Omit<Entry, 'share'> = {
    id, target: clip(meta.target, 100), version: clip(meta.target_version, 50), overall: grade.overall, band: grade.band,
    models: Array.isArray(meta.models) ? meta.models.slice(0, 10).map((m) => clip(m, 120)) : [], started: clip(meta.started, 40), uploaded_at,
  }

  // List it first, so a run is never stored without being listed (and so counted, capped and deletable).
  let trash: Trash[] = []
  let evicted: string[] = []
  await updateIndex(d.store, uid, (idx) => {
    const uploads = (idx.uploads ?? []).filter((t) => t > now - 3_600_000)
    if (uploads.length >= UPLOADS_PER_HOUR) throw new Limited()
    const prev = idx.runs.find((r) => r.id === id)
    const all = [{ ...entry, share: prev?.share ?? null }, ...idx.runs.filter((r) => r.id !== id)]
    trash = [...(idx.trash ?? []).filter((t) => t.id !== id), ...all.slice(MAX_RUNS).map((r) => ({ id: r.id, share: r.share }))].slice(-100)
    evicted = all.slice(MAX_RUNS).map((r) => r.target) // regression (review): scans dropped past the cap kept their rank
    return { runs: all.slice(0, MAX_RUNS), uploads: [...uploads, now], trash }
  })
  try {
    await d.store.putJSON(runPath(uid, id), { report: v.report, uploaded_at } satisfies Saved)
  } catch (e) {
    await updateIndex(d.store, uid, (idx) => ({ ...idx, runs: idx.runs.filter((r) => r.id !== id || r.uploaded_at !== uploaded_at) })).catch((e2: unknown) =>
      console.error('cloud: could not unlist a run whose upload failed', uid, id, e2))
    throw e
  }
  await emptyTrash(d.store, uid, trash).catch((e: unknown) => console.error('cloud: could not delete unlisted runs (kept in trash)', uid, e))
  await rank(d, uid, [entry.target, ...evicted]).catch((e: unknown) => console.error('cloud: could not update the plugin ranking', entry.target, e))
  return json({ id }, 201)
}
