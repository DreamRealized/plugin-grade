import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { cleanBatch, redact, tally, type Daily } from './events.js'

const ev = (name: string, props: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  ({ name, props, ts: 1_800_000_000_000, aid: 'a'.repeat(22), sid: 'b'.repeat(22), ...extra })

describe('events', () => {
  it('keeps known-shaped events and short enum-like values only', () => {
    const out = cleanBatch({ v: '0.2.0', surface: 'hosted', events: [ev('scan_started', { areas: 'geo,rec', sessions: 12, ok: true })] })
    assert.equal(out.length, 1)
    assert.deepEqual(out[0].props, { areas: 'geo,rec', sessions: 12, ok: true })
    assert.equal(out[0].surface, 'hosted')
  })

  // regression: event props must never carry a file path, a question or code from the user's plugin
  it('drops free text, paths and nested objects from props', () => {
    const out = cleanBatch({ events: [ev('fix_started', {
      path: '/Users/dev/plugins/widgets', question: 'how do I deploy my app to staging', nested: { a: 1 }, area: 'discovery', big: 1e12,
    })] })
    assert.deepEqual(out[0].props, { area: 'discovery' })
  })

  it('rejects bad names, ids and oversized batches', () => {
    assert.equal(cleanBatch({ events: [ev('Bad Name!')] }).length, 0)
    assert.equal(cleanBatch({ events: [ev('ok_name', {}, { aid: 'x' })] }).length, 0)
    assert.equal(cleanBatch({ events: Array.from({ length: 80 }, () => ev('page_view')) }).length, 50)
    assert.equal(cleanBatch('nope').length, 0)
  })

  it('error messages are redacted and clipped', () => {
    const m = redact('ENOENT: /Users/dev/secret/plugin/SKILL.md for dev@example.com token ghp_abcdefghijklmnopqrstuvwxyz0123456789 ' + 'x'.repeat(400))
    assert.doesNotMatch(m, /Users|example\.com|ghp_/)
    assert.match(m, /<path>/)
    assert.ok(m.length <= 200)
    const out = cleanBatch({ events: [ev('client_error', { kind: 'TypeError' }, { message: 'at /home/x/y.ts' })] })
    assert.equal(out[0].message, 'at <path>')
  })

  it('tally counts events, splits by props and counts each anonymous user once a day', () => {
    let d: Daily = { date: '2027-01-15', counts: {}, dims: {}, sums: {}, users: [] }
    const batch = cleanBatch({ events: [ev('scan_started', { areas: 'geo', sessions: 10 }), ev('scan_started', { areas: 'bench', sessions: 4 })] })
    d = tally(d, batch, (aid) => `h:${aid}`)
    d = tally(d, batch, (aid) => `h:${aid}`)
    assert.equal(d.counts.scan_started, 4)
    assert.equal(d.dims.scan_started['areas=geo'], 2)
    assert.equal(d.sums.scan_started.sessions, 28)
    assert.deepEqual(d.users, ['h:' + 'a'.repeat(22)])
  })
})
