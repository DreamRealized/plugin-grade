/**
 * The cloud stores only what score.public_summary() produces: numbers, short labels and the listing findings.
 * Every field has an exact shape and a size cap, so the store holds scores and nothing else: no prompts,
 * transcripts, paths, advice or free text beyond short labels and the fixed listing messages.
 */
export const MAX_BODY = 256 * 1024

const LABEL = /^[A-Za-z0-9 ._:@/|+()-]{1,120}$/ // model names, case ids, "model|arm"
const AREAS = ['listing', 'discovery', 'recommend', 'benchmark'] as const
const BANDS = ['excellent', 'good', 'fair', 'poor']
const KINDS = ['select', 'offtopic', 'on-topic', 'recommend']
const RUN_AREAS = ['geo', 'rec', 'bench']
const VERDICTS = ['gain', 'loss', 'tie']
const METRIC_KEYS = new Set(['pct', 'lo', 'hi', 'k', 'n', 'mean', 'half', 'sd', 'verdict', 'cases'])
const RATE_OR_MEAN = ['selection', 'first_pick', 'false_trigger', 'rec_share', 'score', 'score_without', 'lift', 'pass_k']
const MODEL_NUMBERS = ['errors', 'runs', 'rec_position', 'tokens', 'seconds']
const MAX_MODELS = 10

type Json = null | boolean | number | string | Json[] | { [k: string]: Json }
export type Valid = { ok: true; report: Record<string, Json> } | { ok: false; error: string }

class Bad extends Error {}
function fail(msg: string): never {
  throw new Bad(msg)
}

/** Length in characters as Python counts them (code points), so a cap set in score.py lines up. */
const chars = (s: string) => [...s].length

function obj(v: unknown, at: string, maxKeys = 50): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) fail(`${at} must be an object`)
  const o = v as Record<string, unknown>
  if (Object.keys(o).length > maxKeys) fail(`${at} has too many keys`)
  return o
}
function only(o: Record<string, unknown>, keys: readonly string[], at: string) {
  for (const k of Object.keys(o)) if (!keys.includes(k)) fail(`unknown field ${at}.${k}`)
}
function num(v: unknown, at: string, lo = -1e6, hi = 1e12): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) fail(`${at} must be a number from ${lo} to ${hi}`)
  return v
}
const numOrNull = (v: unknown, at: string, lo?: number, hi?: number) => (v === null || v === undefined ? null : num(v, at, lo, hi))
function str(v: unknown, at: string, max: number, optional = false): void {
  if ((v === undefined || v === null) && optional) return
  if (typeof v !== 'string' || chars(v) > max) fail(`${at} must be text up to ${max} characters`)
}
function label(v: unknown, at: string) {
  if (typeof v !== 'string' || !LABEL.test(v)) fail(`${at} must be a short label`)
}
function labels(v: unknown, at: string, max: number) {
  if (v === undefined) return
  if (!Array.isArray(v) || v.length > max) fail(`${at} must be a list of up to ${max}`)
  v.forEach((x, i) => label(x, `${at}[${i}]`))
}
function oneOf(v: unknown, allowed: readonly string[], at: string) {
  if (typeof v !== 'string' || !allowed.includes(v)) fail(`${at} must be one of ${allowed.join(', ')}`)
}
function labelKeys(v: unknown, at: string, max: number) {
  const o = obj(v ?? {}, at, max)
  for (const k of Object.keys(o)) if (!LABEL.test(k)) fail(`${at} keys must be short labels`)
  return o
}

function meta(v: unknown) {
  const m = obj(v, 'meta')
  only(m, ['run_id', 'target', 'target_version', 'target_hash', 'models', 'judges', 'jobs', 'rivals', 'started', 'finished', 'stopped', 'options'], 'meta')
  label(m.run_id, 'meta.run_id')
  str(m.target, 'meta.target', 100)
  if (!m.target) fail('meta.target is required')
  for (const k of ['target_version', 'target_hash', 'started', 'finished']) str(m[k], `meta.${k}`, 100, true)
  labels(m.models, 'meta.models', MAX_MODELS)
  labels(m.judges, 'meta.judges', MAX_MODELS)
  if (m.rivals !== undefined) {
    if (!Array.isArray(m.rivals) || m.rivals.length > MAX_MODELS) fail('meta.rivals must be a list of up to 10')
    m.rivals.forEach((r, i) => str(r, `meta.rivals[${i}]`, 100))
  }
  if (m.jobs !== undefined) num(m.jobs, 'meta.jobs', 0, 100000)
  if (m.stopped !== undefined && typeof m.stopped !== 'boolean') fail('meta.stopped must be true or false')
  if (m.options !== undefined) {
    const o = obj(m.options, 'meta.options')
    only(o, ['only', 'split', 'tag'], 'meta.options')
    if (o.only !== undefined) {
      if (!Array.isArray(o.only) || o.only.length > RUN_AREAS.length) fail('meta.options.only must list areas')
      o.only.forEach((a, i) => oneOf(a, RUN_AREAS, `meta.options.only[${i}]`))
    }
    if (o.split !== undefined) oneOf(o.split, ['all', 'train', 'holdout'], 'meta.options.split')
    str(o.tag, 'meta.options.tag', 40, true)
  }
}

function grade(v: unknown) {
  const g = obj(v, 'grade')
  only(g, ['overall', 'band', 'areas', 'by_model', 'issues', 'low_confidence', 'weights'], 'grade')
  numOrNull(g.overall, 'grade.overall', 0, 100)
  if (g.band !== null) oneOf(g.band, BANDS, 'grade.band')
  const areas = obj(g.areas, 'grade.areas', AREAS.length)
  for (const [k, a] of Object.entries(areas)) {
    oneOf(k, AREAS, 'grade.areas key')
    const ao = obj(a, `grade.areas.${k}`)
    only(ao, ['score', 'n', 'static', 'by_model', 'lift'], `grade.areas.${k}`)
    num(ao.score, `grade.areas.${k}.score`, 0, 100)
    numOrNull(ao.n, `grade.areas.${k}.n`, 0)
    if (ao.static !== undefined && typeof ao.static !== 'boolean') fail(`grade.areas.${k}.static must be true or false`)
    numOrNull(ao.lift, `grade.areas.${k}.lift`, -100, 100)
    for (const [m, s] of Object.entries(labelKeys(ao.by_model, `grade.areas.${k}.by_model`, MAX_MODELS))) num(s, `grade.areas.${k}.by_model.${m}`, 0, 100)
  }
  for (const [m, s] of Object.entries(labelKeys(g.by_model, 'grade.by_model', MAX_MODELS))) num(s, `grade.by_model.${m}`, 0, 100)
  if (!Array.isArray(g.issues) || g.issues.length > 60) fail('grade.issues must be a list of up to 60')
  g.issues.forEach((i, n) => {
    const io = obj(i, `grade.issues[${n}]`)
    only(io, ['area', 'model', 'metric'], `grade.issues[${n}]`)
    label(io.area, `grade.issues[${n}].area`)
    label(io.model, `grade.issues[${n}].model`)
    label(io.metric, `grade.issues[${n}].metric`)
  })
  if (typeof g.low_confidence !== 'boolean') fail('grade.low_confidence must be true or false')
  const w = obj(g.weights, 'grade.weights', AREAS.length)
  for (const [k, x] of Object.entries(w)) {
    oneOf(k, AREAS, 'grade.weights key')
    num(x, `grade.weights.${k}`, 0, 100)
  }
}

function metric(v: unknown, at: string) {
  const o = obj(v, at, METRIC_KEYS.size)
  for (const [k, x] of Object.entries(o)) {
    if (!METRIC_KEYS.has(k)) fail(`unknown field ${at}.${k}`)
    if (k === 'verdict') oneOf(x, VERDICTS, `${at}.verdict`)
    else numOrNull(x, `${at}.${k}`)
  }
}

function models(v: unknown) {
  for (const [m, r] of Object.entries(labelKeys(v, 'models', MAX_MODELS))) {
    const o = obj(r, `models.${m}`)
    only(o, [...MODEL_NUMBERS, ...RATE_OR_MEAN, 'failed', 'flags'], `models.${m}`)
    for (const k of MODEL_NUMBERS) numOrNull(o[k], `models.${m}.${k}`)
    for (const k of RATE_OR_MEAN) if (o[k] !== undefined && o[k] !== null) metric(o[k], `models.${m}.${k}`)
    if (o.failed !== undefined) {
      const f = obj(o.failed, `models.${m}.failed`, 2)
      only(f, ['with', 'without'], `models.${m}.failed`)
      for (const [k, x] of Object.entries(f)) num(x, `models.${m}.failed.${k}`, 0)
    }
    labels(o.flags, `models.${m}.flags`, 10)
  }
}

function cases(v: unknown) {
  for (const [c, arms] of Object.entries(labelKeys(v, 'cases', 50))) {
    for (const [a, cell] of Object.entries(labelKeys(arms, `cases.${c}`, 2 * MAX_MODELS))) {
      const o = obj(cell, `cases.${c}.${a}`)
      only(o, ['score', 'checks', 'rubric', 'n'], `cases.${c}.${a}`)
      for (const k of ['score', 'checks', 'rubric', 'n']) numOrNull(o[k], `cases.${c}.${a}.${k}`, 0)
    }
  }
}

function questions(v: unknown) {
  for (const [kind, byModel] of Object.entries(obj(v ?? {}, 'questions', KINDS.length))) {
    if (!KINDS.includes(kind)) fail('questions must be counts by kind, not question text')
    for (const [m, c] of Object.entries(labelKeys(byModel, `questions.${kind}`, MAX_MODELS))) {
      const co = obj(c, `questions.${kind}.${m}`)
      only(co, ['k', 'n'], `questions.${kind}.${m}`)
      num(co.k, 'k', 0)
      num(co.n, 'n', 0)
    }
  }
}

function listing(v: unknown) {
  if (v === null || v === undefined) return
  const l = obj(v, 'listing')
  only(l, ['score', 'checks', 'findings'], 'listing')
  numOrNull(l.score, 'listing.score', 0, 100)
  numOrNull(l.checks, 'listing.checks', 0, 1000)
  if (!Array.isArray(l.findings) || l.findings.length > 40) fail('listing.findings must be a list of up to 40')
  l.findings.forEach((f, i) => {
    const fo = obj(f, `listing.findings[${i}]`)
    only(fo, ['id', 'field', 'why', 'fix'], `listing.findings[${i}]`)
    str(fo.id, `listing.findings[${i}].id`, 60, true)
    str(fo.field, `listing.findings[${i}].field`, 100, true)
    str(fo.why, `listing.findings[${i}].why`, 500)
    str(fo.fix, `listing.findings[${i}].fix`, 500, true)
  })
}

export function validateReport(body: unknown): Valid {
  try {
    const r = obj(body, 'report')
    only(r, ['version', 'meta', 'grade', 'models', 'cases', 'questions', 'errors', 'judges', 'listing', 'advice'], 'report')
    if (r.version !== 1) fail('version must be 1')
    // regression: advice quotes evidence (questions, replies, paths) and carries diffs; it stays on the computer
    if (r.advice !== undefined && r.advice !== null) fail('advice is not uploaded')
    meta(r.meta)
    grade(r.grade)
    models(r.models ?? {})
    cases(r.cases ?? {})
    questions(r.questions)
    for (const [m, n] of Object.entries(labelKeys(r.errors, 'errors', MAX_MODELS))) num(n, `errors.${m}`, 0)
    const j = obj(r.judges ?? {}, 'judges')
    only(j, ['lines', 'mean_spread', 'exact_agree_pct'], 'judges')
    for (const [k, x] of Object.entries(j)) numOrNull(x, `judges.${k}`)
    listing(r.listing)
    return { ok: true, report: r as Record<string, Json> }
  } catch (e) {
    if (e instanceof Bad) return { ok: false, error: e.message }
    throw e
  }
}
