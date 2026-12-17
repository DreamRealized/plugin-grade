import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { describe, it } from 'node:test'
import { cleanBatch, countPeople, emptyDaily, mergeShards, tally, type Daily } from './events.js'

const ev = (name: string, props: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  ({ name, props, ts: 1_800_000_000_000, aid: 'a'.repeat(22), sid: 'b'.repeat(22), ...extra })
const hash = (aid: string) => createHash('sha256').update(aid).digest()

describe('events', () => {
  it('keeps catalog events with their listed props', () => {
    const out = cleanBatch({ v: '0.3.0', surface: 'hosted', events: [ev('scan_started', { areas: 'geo+rec', sessions: 12, models: 2 })] })
    assert.equal(out.length, 1)
    assert.deepEqual(out[0].props, { areas: 'geo+rec', sessions: 12, models: 2 })
    assert.equal(out[0].surface, 'hosted')
    assert.equal(out[0].v, '0.3.0')
  })

  // regression: event props must never carry a file path, a question or code from the user's plugin
  it('drops free text, unlisted props, unlisted values and nested objects', () => {
    const out = cleanBatch({ events: [ev('fix_started', {
      path: '/Users/dev/plugins/widgets', question: 'how do I deploy', nested: { a: 1 }, area: 'discovery', mode: 'my-plugin', sessions: 1e12,
    })] })
    assert.deepEqual(out[0].props, { area: 'discovery' })
  })

  // regression (review 2): any number in ±1e6 passed, so a few events could skew a sum
  it('keeps numbers only inside the range set for each prop', () => {
    const out = cleanBatch({ events: [
      ev('fix_clicked', { area: 'listing', resume: false, score: 67 }),
      ev('fix_clicked', { area: 'listing', resume: false, score: -5 }),
      ev('fix_clicked', { area: 'listing', resume: false, score: 101 }),
      ev('tour_closed', { step: 3.7, steps: 7 }),
    ] })
    assert.deepEqual(out.map((e) => e.props), [
      { area: 'listing', resume: false, score: 67 },
      { area: 'listing', resume: false },
      { area: 'listing', resume: false },
      { step: 4, steps: 7 },
    ])
  })

  // regression (review): free-form names, keys and values let anyone grow the daily document without limit
  it('drops events that are not in the catalog and versions that are not versions', () => {
    assert.equal(cleanBatch({ events: [ev('made_up_event'), ev('Bad Name!'), ev('__proto__'), ev('toString')] }).length, 0)
    assert.equal(cleanBatch({ events: [ev('page_view', {}, { aid: 'x' })] }).length, 0)
    assert.equal(cleanBatch({ events: Array.from({ length: 80 }, () => ev('page_view')) }).length, 50)
    assert.equal(cleanBatch({ v: 'my-plugin-name', events: [ev('page_view')] })[0].v, 'unknown')
    assert.equal(cleanBatch('nope').length, 0)
  })

  // regression (review): error text could name the user's plugin; errors are counted by code only
  it('errors carry a code, never their text', () => {
    const out = cleanBatch({ events: [ev('scan_error', { stage: 'start', code: 'busy', message: 'installing acme-x failed' }, { message: 'at /home/x/y.ts' })] })
    assert.deepEqual(out[0].props, { stage: 'start', code: 'busy' })
    assert.doesNotMatch(JSON.stringify(out), /acme|home/)
    assert.deepEqual(cleanBatch({ events: [ev('save_error', { code: "competitor 'acme-x': not found" })] })[0].props, {})
  })

  it('tally counts events, splits by props and counts each anonymous person once', () => {
    let d: Daily = emptyDaily('2027-01-15')
    const batch = cleanBatch({ v: '0.3.0', events: [ev('scan_started', { areas: 'geo', sessions: 10 }), ev('scan_started', { areas: 'bench', sessions: 4 })] })
    d = tally(d, batch, hash)
    d = tally(d, batch, hash)
    assert.equal(d.counts.scan_started, 4)
    assert.equal(d.dims.scan_started['areas=geo'], 2)
    assert.equal(d.sums.scan_started.sessions, 28)
    assert.equal(countPeople([d.people]), 1)
  })

  // regression (review): random ids filled an unbounded list of people
  it('the people count has a fixed size and stays close for many people', () => {
    let d = emptyDaily('2027-01-15')
    for (let i = 0; i < 50; i++) {
      d = tally(d, Array.from({ length: 50 }, (_, j) => ({ name: 'page_view', aid: `id-${i}-${j}-padding`, surface: 'hosted' as const, v: '0.3.0', props: {} })), hash)
    }
    const n = countPeople([d.people])
    assert.ok(Math.abs(n - 2500) / 2500 < 0.08, `estimate ${n}`)
    assert.ok(JSON.stringify(d).length < 3000, `size ${JSON.stringify(d).length}`)
  })

  it('merging shards sums counters and counts a person seen in two shards once', () => {
    const one = cleanBatch({ events: [ev('save_clicked', { hosted: true })] })
    const a = tally(emptyDaily('2027-01-15'), one, hash)
    const b = tally(emptyDaily('2027-01-15'), one, hash)
    const m = mergeShards('2027-01-15', [a, b])
    assert.equal(m.counts.save_clicked, 2)
    assert.equal(m.dims.save_clicked['hosted=true'], 2)
    assert.equal(m.users, 1)
  })
})
