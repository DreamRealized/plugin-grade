import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'
import { eventPostsTracked, handle, SignInExpired, type Deps } from './routes.js'
import { mergeShards, type Daily } from './events.js'
import { MemoryStore, type Store } from './store.js'
import { sign } from './session.js'

const SITE = 'https://plugin-grade.example'
const SECRET = 'test-secret-0123456789abcdef0123456789'

function report(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    meta: { run_id: '2026-12-16T10-00-00-a', target: 'widgets', target_version: '1.0.0', target_hash: 'abc', models: ['m'], judges: [],
      jobs: 4, rivals: [], started: '2026-12-16T10:00:00', finished: '2026-12-16T10:05:00', stopped: false,
      options: { only: ['geo'], split: 'all', tag: '' } },
    grade: { overall: 78, band: 'good', areas: { listing: { score: 73, n: 12, static: true }, discovery: { score: 65, n: 24, by_model: { m: 65 } } },
      by_model: { m: 78 }, issues: [{ area: 'discovery', model: 'm', metric: 'selection' }], low_confidence: true,
      weights: { listing: 10, discovery: 35, recommend: 15, benchmark: 40 } },
    models: { m: { errors: 0, runs: 4, selection: { pct: 75, lo: 30, hi: 95, k: 3, n: 4 }, flags: ['selection'], tokens: 1000, seconds: 3 } },
    cases: {},
    questions: { select: { m: { k: 3, n: 4 } } },
    errors: {},
    judges: {},
    listing: { score: 73, checks: 12, findings: [{ id: 'cat', field: 'interface.category', why: 'Missing category.', fix: 'Set one.' }] },
    advice: null,
    ...overrides,
  }
}

function deps(over: Partial<Deps> = {}): Deps {
  return {
    store: new MemoryStore(),
    secret: SECRET,
    site: SITE,
    github: { clientId: 'cid', clientSecret: 'csecret' },
    fetchGitHubUser: async (code) => {
      if (code !== 'good-code') throw new Error('bad code')
      return { id: 42, login: 'octo', name: 'Octo Cat', avatar_url: 'https://avatars.githubusercontent.com/u/42' }
    },
    now: () => 1_800_000_000_000,
    ...over,
  }
}

function cookieFor(uid = 'gh_42', d = deps()) {
  return `pg_session=${sign({ uid, login: 'octo', name: 'Octo Cat', avatar: '', exp: d.now() / 1000 + 3600 }, SECRET)}`
}

function req(method: string, path: string, opts: { body?: unknown; cookie?: string; origin?: string | null; type?: string } = {}) {
  const headers = new Headers()
  if (opts.cookie) headers.set('cookie', opts.cookie)
  if (opts.origin !== null) headers.set('origin', opts.origin ?? SITE)
  if (opts.body !== undefined) headers.set('content-type', opts.type ?? 'application/json')
  return new Request(`${SITE}/api/${path}`, { method, headers, body: opts.body === undefined ? undefined : typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body) })
}

describe('sign-in', () => {
  it('starts GitHub OAuth with a state cookie and only a same-site next path', async () => {
    const r = await handle(req('GET', 'auth/github?next=%2Fhistory'), deps())
    assert.equal(r.status, 302)
    const loc = new URL(r.headers.get('location')!)
    assert.equal(loc.origin + loc.pathname, 'https://github.com/login/oauth/authorize')
    assert.equal(loc.searchParams.get('client_id'), 'cid')
    assert.equal(loc.searchParams.get('redirect_uri'), `${SITE}/api/auth/callback`)
    assert.equal(loc.searchParams.get('scope'), null) // public profile only
    const set = r.headers.get('set-cookie')!
    assert.match(set, /pg_oauth=/)
    assert.match(set, /HttpOnly/)

    for (const evil of ['https%3A%2F%2Fevil.example%2F', '%2F%2Fevil.example', '%2F%5Cevil.example']) {
      const d = deps()
      const start = await handle(req('GET', `auth/github?next=${evil}`), d)
      const state = new URL(start.headers.get('location')!).searchParams.get('state')!
      const back = await handle(req('GET', `auth/callback?code=good-code&state=${state}`, { cookie: start.headers.get('set-cookie')!.split(';')[0] }), d)
      assert.equal(back.headers.get('location'), `${SITE}/history`, evil)
    }
  })

  it('callback sets a session and returns to next; a wrong state is refused', async () => {
    const d = deps()
    const start = await handle(req('GET', 'auth/github?next=%2Fhistory'), d)
    const state = new URL(start.headers.get('location')!).searchParams.get('state')!
    const oauthCookie = start.headers.get('set-cookie')!.split(';')[0]

    const bad = await handle(req('GET', `auth/callback?code=good-code&state=other`, { cookie: oauthCookie }), d)
    assert.equal(bad.status, 302)
    assert.equal(bad.headers.get('location'), `${SITE}/history?signin=expired`)
    assert.ok(!bad.headers.getSetCookie().some((c) => c.startsWith('pg_session=') && !c.startsWith('pg_session=;')))

    const ok = await handle(req('GET', `auth/callback?code=good-code&state=${state}`, { cookie: oauthCookie }), d)
    assert.equal(ok.status, 302)
    assert.equal(ok.headers.get('location'), `${SITE}/history`)
    const cookies = ok.headers.getSetCookie()
    const session = cookies.find((c) => c.startsWith('pg_session='))!
    assert.match(session, /HttpOnly/)
    assert.match(session, /Secure/)
    assert.match(session, /SameSite=Lax/)

    const me = await handle(req('GET', 'me', { cookie: session.split(';')[0] }), d)
    assert.equal(me.status, 200)
    assert.deepEqual(await me.json(), { uid: 'gh_42', login: 'octo', name: 'Octo Cat', avatar: 'https://avatars.githubusercontent.com/u/42', admin: false })
  })

  it('me is 401 without a valid session; a forged or expired cookie does not count', async () => {
    const d = deps()
    assert.equal((await handle(req('GET', 'me'), d)).status, 401)
    assert.equal((await handle(req('GET', 'me', { cookie: 'pg_session=abc.def' }), d)).status, 401)
    const expired = `pg_session=${sign({ uid: 'gh_42', login: 'o', name: '', avatar: '', exp: d.now() / 1000 - 1 }, SECRET)}`
    assert.equal((await handle(req('GET', 'me', { cookie: expired }), d)).status, 401)
    const otherKey = `pg_session=${sign({ uid: 'gh_42', login: 'o', name: '', avatar: '', exp: d.now() / 1000 + 60 }, 'another-secret-0123456789abcdef01')}`
    assert.equal((await handle(req('GET', 'me', { cookie: otherKey }), d)).status, 401)
  })

  it('logout clears the cookie', async () => {
    const r = await handle(req('POST', 'auth/logout', { cookie: cookieFor() }), deps())
    assert.equal(r.status, 204)
    assert.match(r.headers.get('set-cookie')!, /pg_session=;.*Max-Age=0/)
  })
})

describe('runs', () => {
  let d: Deps
  let cookie: string
  beforeEach(() => {
    d = deps()
    cookie = cookieFor('gh_42', d)
  })

  it('upload, list, read, delete', async () => {
    const up = await handle(req('POST', 'runs', { cookie, body: report() }), d)
    assert.equal(up.status, 201)
    const { id } = (await up.json()) as { id: string }
    assert.match(id, /^[a-f0-9]{20}$/)

    const list = (await (await handle(req('GET', 'runs', { cookie }), d)).json()) as { runs: Record<string, unknown>[] }
    assert.equal(list.runs.length, 1)
    assert.equal(list.runs[0].target, 'widgets')
    assert.equal(list.runs[0].overall, 78)

    const one = await handle(req('GET', `runs/${id}`, { cookie }), d)
    assert.equal(one.status, 200)
    assert.equal(((await one.json()) as { report: { meta: { target: string } } }).report.meta.target, 'widgets')

    assert.equal((await handle(req('DELETE', `runs/${id}`, { cookie }), d)).status, 204)
    assert.equal((await handle(req('GET', `runs/${id}`, { cookie }), d)).status, 404)
    const after = (await (await handle(req('GET', 'runs', { cookie }), d)).json()) as { runs: unknown[] }
    assert.equal(after.runs.length, 0)
  })

  it('uploading the same run twice replaces it', async () => {
    await handle(req('POST', 'runs', { cookie, body: report() }), d)
    await handle(req('POST', 'runs', { cookie, body: report({ errors: { m: 1 } }) }), d)
    const list = (await (await handle(req('GET', 'runs', { cookie }), d)).json()) as { runs: unknown[] }
    assert.equal(list.runs.length, 1)
  })

  it("one user cannot read or delete another's run", async () => {
    const { id } = (await (await handle(req('POST', 'runs', { cookie, body: report() }), d)).json()) as { id: string }
    const other = cookieFor('gh_7', d)
    assert.equal((await handle(req('GET', `runs/${id}`, { cookie: other }), d)).status, 404)
    assert.equal((await handle(req('DELETE', `runs/${id}`, { cookie: other }), d)).status, 404)
    assert.equal((await handle(req('GET', `runs/${id}`, { cookie }), d)).status, 200)
  })

  it('needs a session', async () => {
    assert.equal((await handle(req('POST', 'runs', { body: report() }), d)).status, 401)
    assert.equal((await handle(req('GET', 'runs'), d)).status, 401)
  })

  it('refuses writes from another origin or without JSON', async () => {
    assert.equal((await handle(req('POST', 'runs', { cookie, body: report(), origin: 'https://evil.example' }), d)).status, 403)
    assert.equal((await handle(req('POST', 'runs', { cookie, body: report(), origin: null }), d)).status, 403)
    assert.equal((await handle(req('POST', 'runs', { cookie, body: JSON.stringify(report()), type: 'text/plain' }), d)).status, 415)
  })

  it('refuses reports with prompts, unknown fields, or that are too big', async () => {
    const withText = report({ questions: { 'deploy my secret app': { kind: 'select' } } })
    assert.equal((await handle(req('POST', 'runs', { cookie, body: withText }), d)).status, 400)
    assert.equal((await handle(req('POST', 'runs', { cookie, body: report({ traces: [] }) }), d)).status, 400)
    assert.equal((await handle(req('POST', 'runs', { cookie, body: report({ version: 2 }) }), d)).status, 400)
    const huge = report({ listing: { score: 1, checks: 1, findings: [], pad: 'x'.repeat(300_000) } })
    assert.equal((await handle(req('POST', 'runs', { cookie, body: huge }), d)).status, 413)
    const badScore = report({ grade: { ...report().grade, overall: 140 } })
    assert.equal((await handle(req('POST', 'runs', { cookie, body: badScore }), d)).status, 400)
  })

  it('bad ids are 404, never a path outside the user folder', async () => {
    assert.equal((await handle(req('GET', 'runs/..%2F..%2Fshares%2Fx', { cookie }), d)).status, 404)
    assert.equal((await handle(req('GET', 'runs/ABC', { cookie }), d)).status, 404)
  })
})

describe('sharing', () => {
  it('share link opens without signing in; revoking or deleting the run ends it', async () => {
    const d = deps()
    const cookie = cookieFor('gh_42', d)
    const { id } = (await (await handle(req('POST', 'runs', { cookie, body: report() }), d)).json()) as { id: string }
    const sh = await handle(req('POST', `runs/${id}/share`, { cookie }), d)
    assert.equal(sh.status, 200)
    const { token, url } = (await sh.json()) as { token: string; url: string }
    assert.equal(url, `${SITE}/s/${token}`)
    assert.ok(token.length >= 20)

    const pub = await handle(req('GET', `shared/${token}`, { origin: null }), d)
    assert.equal(pub.status, 200)
    const body = (await pub.json()) as { report: { meta: { target: string } }; owner?: unknown }
    assert.equal(body.report.meta.target, 'widgets')
    assert.equal(body.owner, undefined) // a share link does not name the person who shared it

    // sharing again returns the same link
    const again = (await (await handle(req('POST', `runs/${id}/share`, { cookie }), d)).json()) as { token: string }
    assert.equal(again.token, token)

    assert.equal((await handle(req('DELETE', `runs/${id}/share`, { cookie }), d)).status, 204)
    assert.equal((await handle(req('GET', `shared/${token}`), d)).status, 404)

    const t2 = ((await (await handle(req('POST', `runs/${id}/share`, { cookie }), d)).json()) as { token: string }).token
    assert.notEqual(t2, token)
    await handle(req('DELETE', `runs/${id}`, { cookie }), d)
    assert.equal((await handle(req('GET', `shared/${t2}`), d)).status, 404)
  })

  it('cannot share somebody else’s run', async () => {
    const d = deps()
    const { id } = (await (await handle(req('POST', 'runs', { cookie: cookieFor('gh_42', d), body: report() }), d)).json()) as { id: string }
    assert.equal((await handle(req('POST', `runs/${id}/share`, { cookie: cookieFor('gh_7', d) }), d)).status, 404)
  })

  it('unknown routes are 404 and wrong methods 405', async () => {
    const d = deps()
    assert.equal((await handle(req('GET', 'nope'), d)).status, 404)
    assert.equal((await handle(req('PUT', 'runs', { cookie: cookieFor('gh_42', d), body: {} }), d)).status, 405)
  })
})

/** A store whose calls take a random few milliseconds, so concurrent requests interleave. */
class SlowStore extends MemoryStore {
  failDel = false
  private wait = () => new Promise((r) => setTimeout(r, Math.random() * 4))
  async getJSON<T>(path: string) {
    await this.wait()
    return super.getJSON<T>(path)
  }
  async putJSON(path: string, value: unknown, ifMatch?: string) {
    await this.wait()
    return super.putJSON(path, value, ifMatch)
  }
  async del(paths: string[]) {
    await this.wait()
    if (this.failDel) throw new Error('blob delete failed')
    return super.del(paths)
  }
}

describe('review fixes', () => {
  it('refuses advice, free text in meta.options, and too many models', async () => {
    const d = deps()
    const cookie = cookieFor('gh_42', d)
    const bad = [
      report({ advice: 'see /Users/me/x' }),
      report({ meta: { ...report().meta, options: { only: ['geo'], split: 'all', tag: '', note: 'x'.repeat(150) } } }),
      report({ meta: { ...report().meta, options: { only: Array(150).fill('prompt text '.repeat(15)), split: 'all', tag: '' } } }),
      report({ meta: { ...report().meta, models: Array.from({ length: 11 }, (_, i) => `m${i}`) } }),
      report({ meta: { ...report().meta, rivals: ['r'.repeat(101)] } }),
      report({ models: { m: { ...report().models.m, notes: 'free text' } } }),
      report({ listing: { score: 73, checks: 12, findings: [{ id: 'cat', field: 'x', why: 'w'.repeat(501), fix: '' }] } }),
    ]
    for (const [i, b] of bad.entries()) assert.equal((await handle(req('POST', 'runs', { cookie, body: b }), d)).status, 400, `case ${i}`)
  })

  it('limits uploads per account per hour', async () => {
    let t = 1_800_000_000_000
    const d = deps({ now: () => t })
    const cookie = cookieFor('gh_42', d)
    for (let i = 0; i < 30; i++) {
      const r = await handle(req('POST', 'runs', { cookie, body: report({ meta: { ...report().meta, run_id: `r${i}` } }) }), d)
      assert.equal(r.status, 201, `upload ${i}`)
    }
    assert.equal((await handle(req('POST', 'runs', { cookie, body: report({ meta: { ...report().meta, run_id: 'r30' } }) }), d)).status, 429)
    t += 3_601_000
    assert.equal((await handle(req('POST', 'runs', { cookie: cookieFor('gh_42', d), body: report({ meta: { ...report().meta, run_id: 'r31' } }) }), d)).status, 201)
  })

  it('refuses a body whose content-length is too big before reading it', async () => {
    const d = deps()
    const r = new Request(`${SITE}/api/runs`, { method: 'POST', headers: { cookie: cookieFor('gh_42', d), origin: SITE, 'content-type': 'application/json', 'content-length': String(10_000_000) }, body: '{}' })
    assert.equal((await handle(r, d)).status, 413)
  })

  it('concurrent uploads leave no run that the list does not show', async () => {
    // regression: the run was written before the index, so a lost index race left invisible, undeletable runs
    const store = new SlowStore()
    const d = deps({ store })
    const cookie = cookieFor('gh_42', d)
    const res = await Promise.all(Array.from({ length: 20 }, (_, i) =>
      handle(req('POST', 'runs', { cookie, body: report({ meta: { ...report().meta, run_id: `p${i}` } }) }), d)))
    for (const r of res) assert.ok([201, 409, 503].includes(r.status), `status ${r.status}`)
    const listed = new Set(((await (await handle(req('GET', 'runs', { cookie }), d)).json()) as { runs: { id: string }[] }).runs.map((r) => r.id))
    const docs = store.paths().filter((p) => p.startsWith('users/gh_42/runs/')).map((p) => p.slice('users/gh_42/runs/'.length, -5))
    for (const id of docs) assert.ok(listed.has(id), `run ${id} is stored but not listed`)
    assert.equal(listed.size, res.filter((r) => r.status === 201).length)
  })

  it('a delete that fails half-way still turns the share link off, and can be retried', async () => {
    const store = new SlowStore()
    const d = deps({ store })
    const cookie = cookieFor('gh_42', d)
    const { id } = (await (await handle(req('POST', 'runs', { cookie, body: report() }), d)).json()) as { id: string }
    const { token } = (await (await handle(req('POST', `runs/${id}/share`, { cookie }), d)).json()) as { token: string }
    store.failDel = true
    assert.equal((await handle(req('DELETE', `runs/${id}`, { cookie }), d)).status, 500)
    assert.equal((await handle(req('GET', `shared/${token}`), d)).status, 404)
    store.failDel = false
    assert.equal((await handle(req('DELETE', `runs/${id}`, { cookie }), d)).status, 204)
    assert.equal((await handle(req('GET', 'runs', { cookie }), d)).status, 200)
    assert.equal(((await (await handle(req('GET', 'runs', { cookie }), d)).json()) as { runs: unknown[] }).runs.length, 0)
    assert.deepEqual(store.paths().filter((p) => p !== 'users/gh_42/index.json' && !p.startsWith('users/gh_42/rate') && p !== 'leaderboard/plugins.json'), [])
  })

  it('a listed run whose document is gone can still be deleted', async () => {
    const store = new MemoryStore()
    const d = deps({ store })
    const cookie = cookieFor('gh_42', d)
    const { id } = (await (await handle(req('POST', 'runs', { cookie, body: report() }), d)).json()) as { id: string }
    await store.del([`users/gh_42/runs/${id}.json`])
    assert.equal((await handle(req('DELETE', `runs/${id}`, { cookie }), d)).status, 204)
    assert.equal(((await (await handle(req('GET', 'runs', { cookie }), d)).json()) as { runs: unknown[] }).runs.length, 0)
  })

  it('sharing again restores a missing share document', async () => {
    const store: Store & { paths(): string[]; del(p: string[]): Promise<void> } = new MemoryStore()
    const d = deps({ store })
    const cookie = cookieFor('gh_42', d)
    const { id } = (await (await handle(req('POST', 'runs', { cookie, body: report() }), d)).json()) as { id: string }
    const { token } = (await (await handle(req('POST', `runs/${id}/share`, { cookie }), d)).json()) as { token: string }
    await store.del([`shares/${token}.json`])
    assert.equal((await handle(req('GET', `shared/${token}`), d)).status, 404)
    const again = (await (await handle(req('POST', `runs/${id}/share`, { cookie }), d)).json()) as { token: string }
    assert.equal((await handle(req('GET', `shared/${again.token}`), d)).status, 200)
  })

  it('a malformed path is a 404, not a crash', async () => {
    const r = await handle(new Request(`${SITE}/api/cloud?__route=runs/%25`, { headers: { cookie: cookieFor() } }), deps())
    assert.equal(r.status, 404)
  })

  // regression: refreshing the page GitHub sent back to (or opening it again) showed a raw
  // "Something went wrong on our side" error instead of taking the person back to sign in.
  it('reloading the callback after signing in goes back to the site, still signed in', async () => {
    const d = deps()
    const r = await handle(req('GET', 'auth/callback?code=good-code&state=used', { cookie: cookieFor() }), d)
    assert.equal(r.status, 302)
    assert.equal(r.headers.get('location'), `${SITE}/history`)
  })

  it('reloading the callback when not signed in asks to sign in again', async () => {
    const r = await handle(req('GET', 'auth/callback?code=good-code&state=used'), deps())
    assert.equal(r.status, 302)
    assert.equal(r.headers.get('location'), `${SITE}/history?signin=expired`)
  })

  it('a used or expired GitHub code asks to sign in again and sets no session', async () => {
    const d = deps({ fetchGitHubUser: async () => { throw new SignInExpired('The code passed is incorrect or expired.') } })
    const start = await handle(req('GET', 'auth/github?next=%2Fhistory'), d)
    const state = new URL(start.headers.get('location')!).searchParams.get('state')!
    const r = await handle(req('GET', `auth/callback?code=old&state=${state}`, { cookie: start.headers.get('set-cookie')!.split(';')[0] }), d)
    assert.equal(r.status, 302)
    assert.equal(r.headers.get('location'), `${SITE}/history?signin=expired`)
    assert.ok(!r.headers.getSetCookie().some((c) => /^pg_session=[^;]/.test(c)))
  })

  it('any other GitHub failure goes back to the site with a retry message', async () => {
    const d = deps({ fetchGitHubUser: async () => { throw new Error('GitHub sign-in failed: incorrect_client_credentials') } })
    const start = await handle(req('GET', 'auth/github?next=%2Fhistory'), d)
    const state = new URL(start.headers.get('location')!).searchParams.get('state')!
    const r = await handle(req('GET', `auth/callback?code=x&state=${state}`, { cookie: start.headers.get('set-cookie')!.split(';')[0] }), d)
    assert.equal(r.status, 302)
    assert.equal(r.headers.get('location'), `${SITE}/history?signin=failed`)
  })

  it('a cancelled GitHub sign-in goes back to the site', async () => {
    const r = await handle(req('GET', 'auth/callback?error=access_denied&state=x'), deps())
    assert.equal(r.status, 302)
    assert.equal(r.headers.get('location'), `${SITE}/history?signin=cancelled`)
  })
})

describe('usage events', () => {
  const batch = { v: '0.3.0', surface: 'local', events: [{ name: 'scan_started', ts: 1, aid: 'a'.repeat(22), sid: 'b'.repeat(22), props: { areas: 'geo', path: '/Users/x' } }] }
  let ip = 0
  const post = (origin: string | null, body: unknown = batch, from = `10.0.0.${++ip}`) => {
    const headers = new Headers({ 'content-type': 'text/plain', 'x-real-ip': from })
    if (origin) headers.set('origin', origin)
    return new Request(`${SITE}/api/events`, { method: 'POST', headers, body: JSON.stringify(body) })
  }

  it('accepts events from the site and from the local app, with CORS for the local app', async () => {
    const d = deps()
    const r = await handle(post('http://127.0.0.1:8765'), d)
    assert.equal(r.status, 204)
    assert.equal(r.headers.get('access-control-allow-origin'), 'http://127.0.0.1:8765')
    assert.equal((await handle(post(SITE), d)).status, 204)
    const paths = (d.store as MemoryStore).paths().filter((p) => p.startsWith('events/'))
    // regression: only daily counter shards are kept, no raw events
    assert.ok(paths.length >= 1 && paths.every((p) => /^events\/daily\/\d{4}-\d{2}-\d{2}\/[0-3]\.json$/.test(p)), paths.join(','))
    const docs = await Promise.all(paths.map(async (p) => (await d.store.getJSON<Daily>(p))!.value))
    const day = mergeShards(docs[0].date, docs)
    assert.equal(day.counts.scan_started, 2)
    assert.equal(day.users, 1)
    assert.equal(day.dims.scan_started['surface=local'], 2)
    // regression: a prop carrying a path must not be stored, and ids are not stored as given
    const raw = JSON.stringify(docs)
    assert.doesNotMatch(raw, /Users|aaaaaaaa/)
  })

  // regression (review): nothing slowed a script that posted events in a loop
  it('drops event posts past the per-minute limit for one address', async () => {
    const d = deps()
    const counted = async () => {
      const paths = (d.store as MemoryStore).paths().filter((p) => p.startsWith('events/'))
      return mergeShards('x', await Promise.all(paths.map(async (p) => (await d.store.getJSON<Daily>(p))!.value))).counts.scan_started ?? 0
    }
    for (let i = 0; i < 30; i++) assert.equal((await handle(post(SITE, batch, '10.9.9.9'), d)).status, 204)
    assert.equal(await counted(), 30)
    assert.equal((await handle(post(SITE, batch, '10.9.9.9'), d)).status, 204) // quietly dropped
    assert.equal(await counted(), 30)
    await handle(post(SITE, batch, '10.9.9.10'), d) // another address still counts
    assert.equal(await counted(), 31)
  })

  // regression (review 2): rejected posts still added to the list (a steady flood stayed blocked forever and
  // cost more each time), and passing 10,000 addresses reset every limit at once
  it('a blocked address is let in again a minute later, and the address list stays bounded', async () => {
    let t = 1_800_000_000_000
    const d = deps({ now: () => t })
    const counted = async () => {
      const paths = (d.store as MemoryStore).paths().filter((p) => p.startsWith('events/'))
      return mergeShards('x', await Promise.all(paths.map(async (p) => (await d.store.getJSON<Daily>(p))!.value))).counts.scan_started ?? 0
    }
    for (let i = 0; i < 30; i++) await handle(post(SITE, batch, '10.7.7.7'), d)
    t += 30_000
    for (let i = 0; i < 100; i++) await handle(post(SITE, batch, '10.7.7.7'), d) // all dropped
    assert.equal(await counted(), 30)
    t += 31_000
    await handle(post(SITE, batch, '10.7.7.7'), d)
    assert.equal(await counted(), 31)
    for (let i = 0; i < 12_000; i++) await handle(new Request(`${SITE}/api/events`, { method: 'POST', body: '{}',
      headers: { origin: SITE, 'content-type': 'text/plain', 'x-real-ip': `10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}` } }), d)
    assert.ok(eventPostsTracked() <= 10_000)
  })

  it('refuses other origins and answers the preflight', async () => {
    const d = deps()
    assert.equal((await handle(post('https://evil.example'), d)).status, 403)
    assert.equal((await handle(post(null), d)).status, 403)
    const pre = await handle(new Request(`${SITE}/api/events`, { method: 'OPTIONS', headers: { origin: 'http://localhost:5173' } }), d)
    assert.equal(pre.status, 204)
    assert.equal(pre.headers.get('access-control-allow-origin'), 'http://localhost:5173')
  })

  it('stats are for admins only and rank saved plugins without naming who saved them', async () => {
    const d = deps({ admins: ['gh_42'] })
    await handle(post(SITE), d)
    const save = await handle(req('POST', 'runs', { body: report(), cookie: cookieFor('gh_42', d) }), d)
    assert.equal(save.status, 201)
    assert.equal((await handle(req('GET', 'admin/stats', { cookie: cookieFor('gh_7', d) }), d)).status, 403)
    assert.equal((await handle(req('GET', 'admin/stats'), d)).status, 401)
    const r = await handle(req('GET', 'admin/stats?days=3', { cookie: cookieFor('gh_42', d) }), d)
    assert.equal(r.status, 200)
    const body = (await r.json()) as { days: { counts: Record<string, number>; users: number }[]; plugins: { target: string; best: number; savers: number; scans: number }[] }
    assert.equal(body.days.length, 3)
    assert.equal(body.days.at(-1)!.counts.scan_started, 1)
    assert.equal(body.days.at(-1)!.users, 1)
    assert.deepEqual(body.plugins.map((p) => [p.target, p.best, p.savers, p.scans]), [['widgets', 78, 1, 1]])
    const me = (await (await handle(req('GET', 'me', { cookie: cookieFor('gh_42', d) }), d)).json()) as { admin: boolean }
    assert.equal(me.admin, true)
    // Deleting the saved scan takes it out of the ranking.
    const id = ((await save.json()) as { id: string }).id
    assert.equal((await handle(req('DELETE', `runs/${id}`, { cookie: cookieFor('gh_42', d) }), d)).status, 204)
    const after = (await (await handle(req('GET', 'admin/stats', { cookie: cookieFor('gh_42', d) }), d)).json()) as { plugins: unknown[] }
    assert.deepEqual(after.plugins, [])
  })
})
