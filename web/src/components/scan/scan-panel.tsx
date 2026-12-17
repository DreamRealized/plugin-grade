import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AlertTriangleIcon, CheckIcon, CircleHelpIcon, CompassIcon, FileTextIcon, GavelIcon, Loader2Icon, MegaphoneIcon, RadarIcon, SquareIcon, TrophyIcon, WandSparklesIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { AREA_LABEL, BAND, METRIC_LABEL, bandOf } from '@/lib/grade'
import { useGrade } from '@/lib/grade-context'
import { cn } from '@/lib/utils'
import type { Grade, GradeArea, PluginInfo, Report, RunStatus } from '@/lib/types'
import { Gauge } from './gauge'
import { HudFrame, ScanLog, Telemetry, type HudState } from './hud'
import { track } from '@/lib/track'
import { FixSheet, type FixTarget } from '@/components/fix/fix-sheet'
import { startTour, tourDone } from '@/components/tour/scan-tour'

type RowId = GradeArea | 'judge'
export type RowDef = { id: RowId; label: string; what: string; kinds: string[]; icon: ReactNode }

export const ROWS: RowDef[] = [
  { id: 'listing', label: AREA_LABEL.listing, what: 'Names, descriptions and keywords Codex reads first', kinds: [], icon: <FileTextIcon /> },
  { id: 'discovery', label: AREA_LABEL.discovery, what: 'Does Codex open it for the right requests, and only those', kinds: ['select', 'offtopic'], icon: <CompassIcon /> },
  { id: 'recommend', label: AREA_LABEL.recommend, what: 'Do models name it when asked for a tool', kinds: ['recommend'], icon: <MegaphoneIcon /> },
  { id: 'benchmark', label: AREA_LABEL.benchmark, what: 'Your test cases, with and without the plugin', kinds: ['bench'], icon: <TrophyIcon /> },
  { id: 'judge', label: 'Rubric judging', what: 'A blind judge panel scores each answer on your rubric', kinds: ['judge'], icon: <GavelIcon /> },
]

const KIND_LABEL: Record<string, string> = { select: 'Discovery', offtopic: 'Off-topic check', recommend: 'Recommendation', bench: 'Benchmark' }

export type RowState = { status: 'done' | 'active' | 'queued' | 'skipped' | 'idle'; done: number; total: number; score: number | null }

function rowState(row: RowDef, run: RunStatus | null, scanning: boolean, grade: Grade | undefined, info: PluginInfo | null, judged: number): RowState {
  const last = row.id === 'judge' ? null : (grade?.areas[row.id as GradeArea]?.score ?? null)
  // regression: a finished scan showed its judging as "Not scanned"; judging has no score of its own
  if (row.id === 'judge' && !scanning) return { status: judged ? 'done' : 'idle', done: judged, total: judged, score: null }
  if (row.id === 'listing') {
    const s = info?.listing.score ?? last
    return { status: s != null ? 'done' : 'idle', done: 1, total: 1, score: s }
  }
  if (!scanning || !run?.areas) return { status: last != null ? 'done' : 'idle', done: 0, total: 0, score: last }
  const done = row.kinds.reduce((n, k) => n + (run.areas?.[k]?.done ?? 0), 0)
  const total = row.kinds.reduce((n, k) => n + (run.areas?.[k]?.total ?? 0), 0)
  if (!total) {
    // judging only starts after every benchmark session finishes
    if (row.id === 'judge' && (run.areas.bench?.total ?? 0) > 0) return { status: 'queued', done: 0, total: 0, score: null }
    return { status: 'skipped', done: 0, total: 0, score: last }
  }
  if (done >= total) return { status: 'done', done, total, score: null }
  const active = row.id === 'judge' ? done < total : (run.active ?? []).some((a) => row.kinds.includes(a.kind))
  return { status: active || done > 0 ? 'active' : 'queued', done, total, score: null }
}

/** The health-check screen: one button scans every area, live progress per area, then one score out of 100. */
const FIXABLE = new Set<string>(['listing', 'discovery', 'recommend', 'benchmark'])
const FIX_BELOW = 95

export function ScanPanel({ path, info, report, canScan, onScan, actions }: {
  path: string
  info: PluginInfo | null
  report: Report | null
  canScan: boolean
  onScan: () => void
  actions?: ReactNode
}) {
  const { run, stopRun, client } = useGrade()
  const [stopping, setStopping] = useState(false)
  const [fixTarget, setFixTarget] = useState<FixTarget | null>(null)
  const [fixes, setFixes] = useState<FixListItem[]>([])
  const [fixesTick, setFixesTick] = useState(0)
  useEffect(() => {
    let alive = true
    client.call<{ fixes: FixListItem[] }>('list_fixes', { path })
      .then((r) => alive && setFixes(r.fixes))
      .catch((e: unknown) => console.error('list_fixes failed', e)) // the rows just show Quick fix
    return () => {
      alive = false
    }
  }, [client, path, fixesTick, report?.run])
  const mine = run && run.path === path ? run : null
  const scanning = mine?.state === 'running'
  useEffect(() => {
    if (!scanning) setStopping(false)
  }, [scanning])
  const grade = report?.summary.grade
  // The finished scan animates its score once; later visits show it still.
  const justFinished = !!mine && !scanning && report?.run === mine.run
  const mode = scanning ? 'scanning' : justFinished ? 'done' : 'idle'

  // Judging starts after the benchmark; until its own total is known, count one judging step per benchmark
  // session so the dial does not stall near 100% while answers are judged.
  const judgeTotal = mine?.areas?.judge?.total ?? (scanning ? (mine?.areas?.bench?.total ?? 0) : 0)
  const totalAll = mine ? mine.total + judgeTotal : 0
  const doneAll = mine ? mine.done + (mine.areas?.judge?.done ?? 0) : 0
  // regression: judging's total only appears once judging starts, which pulled the dial back from 100%
  const raw = totalAll ? (100 * doneAll) / totalAll : 0
  const peak = useRef<{ run: string | null; pct: number }>({ run: null, pct: 0 })
  if (peak.current.run !== (mine?.run ?? null)) peak.current = { run: mine?.run ?? null, pct: 0 }
  peak.current.pct = Math.max(peak.current.pct, raw)
  const percent = scanning ? peak.current.pct : raw
  const overall = grade?.overall ?? (info && !grade ? info.listing.score : null)
  const band = grade?.band ?? bandOf(overall)

  const judged = report ? judgedCount(report.summary) : 0
  const rows = ROWS.map((r) => ({ def: r, st: rowState(r, mine, scanning, grade, info, judged) }))
  const issues = useMemo(() => issueList(grade, info?.listing.findings), [grade, info])

  // The guided tour opens once by itself, after the first finished scan has settled on screen.
  const showTour = !!grade && !scanning && !fixTarget
  useEffect(() => {
    if (!showTour || tourDone()) return
    const t = setTimeout(() => startTour('auto'), 1600)
    return () => clearTimeout(t)
  }, [showTour])

  const hud: HudState = scanning ? 'scanning' : mine?.state === 'error' ? 'error' : mine?.state === 'stopped' ? 'stopped' : grade ? 'done' : 'idle'
  return (
    <HudFrame state={hud} title="health scan" meta={info ? `${info.plugin.name} v${info.plugin.version}` : undefined}
      extra={grade && !scanning ? (
        <button type="button" onClick={() => startTour('help')}
          className="flex items-center gap-1 rounded px-1.5 py-0.5 tracking-[0.18em] text-white/60 uppercase ring-1 ring-white/15 hover:bg-white/10 hover:text-white">
          <CircleHelpIcon className="size-3.5" /> Guide
        </button>
      ) : undefined}>
      <div className="grid gap-8 p-6 sm:p-8 lg:grid-cols-[18rem_minmax(0,1fr)]">
        <div className="flex flex-col items-center gap-4">
          <div data-tour="score" className="flex flex-col items-center gap-4">
          <Gauge mode={mode} percent={percent} score={overall ?? null} band={band} sessions={doneAll} />
          <div className="text-center">
            <div className="font-mono text-[11px] tracking-[0.3em] text-white/50 uppercase">Plugin health score</div>
            {grade?.low_confidence && !scanning && <div className="mt-1 text-xs text-amber-300/90">Few sessions: a rough read</div>}
            {!grade && !scanning && overall != null && <div className="mt-1 text-xs text-white/50">Listing only. Scan for the full score.</div>}
          </div>
          </div>
          <div className="flex flex-wrap justify-center gap-2">
            {scanning ? (
              <Button size="lg" variant="outline" className="border-white/20 bg-white/5 text-white hover:bg-white/10 hover:text-white" disabled={stopping}
                onClick={async () => {
                  setStopping(true)
                  if (!(await stopRun())) setStopping(false)
                }}>
                {stopping ? <Loader2Icon className="animate-spin" /> : <SquareIcon />}
                {stopping ? 'Stopping…' : 'Stop scan'}
              </Button>
            ) : (
              <Button size="lg" data-tour="scan" className="bg-[#ff4a1c] px-8 text-white shadow-[0_0_24px_rgba(255,74,28,0.45)] hover:bg-[#ff6a40]" disabled={!canScan || !!(run && run.state === 'running')} onClick={() => {
                track(grade ? 'scan_again_clicked' : 'scan_now_clicked')
                onScan()
              }}>
                <RadarIcon /> {grade ? 'Scan again' : 'Scan now'}
              </Button>
            )}
            {!scanning && actions && <span data-tour="save" className="flex flex-wrap justify-center gap-2">{actions}</span>}
          </div>
          {!canScan && !scanning && <p className="max-w-60 text-center text-xs text-white/50">Add discovery questions or test cases first, then scan.</p>}
          {run?.state === 'running' && !mine && <p className="max-w-60 text-center text-xs text-white/50">Another plugin is being scanned.</p>}
        </div>

        <div className="min-w-0 space-y-4">
          <Ticker run={mine} scanning={scanning} />
          {mine && <Telemetry run={mine} doneAll={doneAll} totalAll={totalAll} />}
          <ul className="space-y-2" data-tour="areas">
            {rows.map(({ def, st }, i) => (
              <AreaRow key={def.id} def={def} st={st} grade={grade} index={i}
                fix={scanning || !grade ? undefined : rowFix(def.id, st, fixes, (t) => {
                  track('fix_clicked', { area: t.area, resume: !!t.fixId, score: st.score ?? undefined })
                  setFixTarget(t)
                })} />
            ))}
          </ul>
          {scanning && mine && <ScanLog run={mine} />}
          {!scanning && grade && <ModelChips grade={grade} />}
          {!scanning && <Issues issues={issues} />}
        </div>
      </div>
      <FixSheet path={path} target={fixTarget} onClose={() => {
        setFixTarget(null)
        setFixesTick((n) => n + 1)
      }} onFinished={() => setFixesTick((n) => n + 1)} />
      <div className="sr-only" aria-live="polite">
        {scanning ? `Scanning ${Math.floor(percent)} percent` : mode === 'done' && overall != null ? `Scan finished. Score ${overall}` : ''}
      </div>
    </HudFrame>
  )
}

export type RowFix = { label: string; running: boolean; onClick: () => void }

export function AreaRow({ def, st, grade, index = 0, fix }: { def: RowDef; st: RowState; grade: Grade | undefined; index?: number; fix?: RowFix }) {
  const pct = st.total ? (100 * st.done) / st.total : st.status === 'done' ? 100 : 0
  const b = bandOf(st.score)
  const lift = def.id === 'benchmark' ? grade?.areas.benchmark?.lift : undefined
  // A row that just finished flashes once.
  const prev = useRef(st.status)
  const [flash, setFlash] = useState(0)
  useEffect(() => {
    if (st.status === 'done' && (prev.current === 'active' || prev.current === 'queued')) setFlash((n) => n + 1)
    prev.current = st.status
  }, [st.status])
  return (
    <li key={flash} style={{ animationDelay: flash ? undefined : `${index * 70}ms` }}
      className={cn('relative overflow-hidden rounded-xl px-4 py-3 ring-1 transition-colors', flash ? 'pg-flash' : 'pg-in',
        st.status === 'active' ? 'bg-orange-500/10 ring-orange-400/40' : 'bg-white/[0.04] ring-white/10')}>
      {st.status === 'active' && (
        <span aria-hidden className="pg-laser pointer-events-none absolute inset-y-0 left-0 w-1/5 bg-gradient-to-r from-transparent via-orange-300/25 to-transparent" />
      )}
      <div className="relative flex items-center gap-3">
        <span className={cn('flex size-9 shrink-0 items-center justify-center rounded-lg [&_svg]:size-4',
          st.status === 'active' ? 'bg-orange-500/20 text-orange-300' : st.status === 'done' ? 'bg-white/10 text-white' : 'bg-white/5 text-white/40')}>
          {def.icon}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <span className={cn('truncate font-medium', st.status === 'skipped' || st.status === 'idle' ? 'text-white/50' : '')}>{def.label}</span>
            {lift != null && st.status === 'done' && st.score != null && (
              <span className="shrink-0 text-xs text-white/50">lift {lift >= 0 ? '+' : ''}{lift}</span>
            )}
          </div>
          <div className="truncate text-xs text-white/50">{def.what}</div>
        </div>
        {st.status === 'active' && (
          <span aria-hidden className="pg-eq flex h-4 shrink-0 items-end gap-[3px] text-orange-300">
            {[0, 1, 2, 3, 4].map((i) => <i key={i} style={{ height: '100%', animationDelay: `${i * 0.13}s` }} />)}
          </span>
        )}
        <span className="shrink-0"><RowStatus st={st} band={b} /></span>
        {fix && (
          <button type="button" onClick={fix.onClick} aria-label={`${fix.label}: ${def.label}`} data-tour="fix"
            title="Codex improves this area on a new branch and checks it. Nothing is pushed until you say so."
            className={cn('pg-fixbtn inline-flex shrink-0 items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold ring-1 transition-colors focus-visible:outline-2 focus-visible:outline-orange-300',
              fix.running ? 'bg-orange-500/15 text-orange-200 ring-orange-400/40'
                : fix.label === 'Fix' ? 'bg-[#ff4a1c] text-white ring-[#ff4a1c] hover:bg-[#ff6a40]'
                  : 'bg-white/5 text-white/85 ring-white/20 hover:bg-orange-500/15 hover:text-orange-100 hover:ring-orange-400/50')}>
            {fix.running ? <Loader2Icon className="size-3.5 animate-spin" /> : <WandSparklesIcon className="size-3.5" />}
            {fix.label}
          </button>
        )}
      </div>
      {(st.status === 'active' || st.status === 'queued') && (
        <div className="relative mt-3 h-1.5 overflow-hidden rounded-full bg-white/10">
          <div className={cn('h-full rounded-full bg-gradient-to-r from-orange-500 to-amber-300 transition-[width] duration-500 shadow-[0_0_10px_rgba(255,120,60,0.7)]', st.status === 'active' && 'pg-stripes')}
            style={{ width: `${pct}%`, backgroundColor: undefined }} />
          {st.status === 'active' && <div className="pg-shimmer absolute inset-y-0 left-0 w-1/4 bg-gradient-to-r from-transparent via-white/40 to-transparent" />}
        </div>
      )}
    </li>
  )
}

type FixListItem = { id: string; area: GradeArea; state: string; verdict: string | null; pr: string | null }

/** The row's fix button: resume a fix in flight or waiting for review, else offer one when the score has room. */
function rowFix(id: string, st: RowState, fixes: FixListItem[], open: (t: FixTarget) => void): RowFix | undefined {
  if (!FIXABLE.has(id)) return undefined
  const area = id as GradeArea
  const last = fixes.find((f) => f.area === area)
  if (last && ['preparing', 'fixing', 'checking', 'verifying'].includes(last.state)) return { label: 'Fixing', running: true, onClick: () => open({ area, fixId: last.id }) }
  if (last && last.state === 'ready') return { label: last.pr ? 'PR opened' : 'Review fix', running: false, onClick: () => open({ area, fixId: last.id }) }
  if (st.status !== 'done' || st.score == null || st.score >= FIX_BELOW) return undefined
  return { label: 'Fix', running: false, onClick: () => open({ area }) }
}

function RowStatus({ st, band }: { st: RowState; band: ReturnType<typeof bandOf> }) {
  if (st.status === 'active')
    return (
      <span className="flex items-center gap-1.5 text-xs text-orange-300 tabular-nums">
        <Loader2Icon className="size-3.5 animate-spin" /> {st.done}/{st.total}
      </span>
    )
  if (st.status === 'queued') return <span className="text-xs text-white/50">Waiting</span>
  if (st.status === 'skipped') return <span className="text-xs text-white/40">{st.score != null ? `Last: ${Math.round(st.score)}` : 'Not in this scan'}</span>
  if (st.status === 'idle') return <span className="text-xs text-white/40">Not scanned</span>
  if (st.score == null)
    return (
      <span className="flex items-center gap-1 text-xs text-emerald-300">
        <CheckIcon className="size-3.5" /> Done
      </span>
    )
  return (
    <span className={cn('rounded-full px-2.5 py-0.5 text-sm font-semibold tabular-nums ring-1', band ? BAND[band].chip : 'ring-white/20')}>
      {Math.round(st.score)}
    </span>
  )
}

/** One line naming the session being run right now, rotating through those in flight. */
function Ticker({ run, scanning }: { run: RunStatus | null; scanning: boolean }) {
  const [i, setI] = useState(0)
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!scanning) return
    const t = setInterval(() => {
      setI((n) => n + 1)
      setNow(Date.now())
    }, 1500)
    return () => clearInterval(t)
  }, [scanning])
  if (!run) return <p className="font-mono text-xs text-white/40">Each area runs real Codex sessions on your login, in a sealed copy of your setup.</p>
  const active = run.active ?? []
  const a = active.length ? active[i % active.length] : null
  const judging = run.areas?.judge && run.areas.judge.done < run.areas.judge.total
  const end = run.finished ? new Date(run.finished).getTime() : now
  const secs = Math.max(0, Math.round((end - new Date(run.started).getTime()) / 1000))
  return (
    <div className="flex items-center justify-between gap-3 rounded-lg bg-black/30 px-3 py-2 font-mono text-xs ring-1 ring-white/10">
      <span className="min-w-0 truncate text-white/80">
        {scanning ? (
          a ? (
            <>
              <span className="text-orange-300">›</span> {a.model} · {KIND_LABEL[a.kind] ?? a.kind}
              {a.arm === 'without' ? ' (no plugin)' : ''} · <span className="text-white/60">{a.text}</span>
            </>
          ) : judging ? (
            <>
              <span className="text-orange-300">›</span> Judging answers against your rubric…
            </>
          ) : (
            <>
              <span className="text-orange-300">›</span> Preparing sealed Codex sessions…
            </>
          )
        ) : run.state === 'done' ? (
          'Scan complete'
        ) : run.state === 'stopped' ? (
          `Stopped${run.stop_reason ? `: ${run.stop_reason}` : ''}. What finished is scored.`
        ) : (
          `Scan failed: ${run.error ?? 'unknown error'}`
        )}
      </span>
      <span className="shrink-0 text-white/50 tabular-nums">
        {run.done}/{run.total} · {Math.floor(secs / 60)}:{String(secs % 60).padStart(2, '0')}
      </span>
    </div>
  )
}

export function issueList(grade: Grade | undefined, findings: { why: string; fix: string }[] | undefined) {
  const out: { text: string; detail: string }[] = []
  for (const i of grade?.issues ?? []) out.push({ text: METRIC_LABEL[i.metric] ?? i.metric, detail: i.model })
  for (const f of findings ?? []) out.push({ text: f.why, detail: `Fix: ${f.fix}` })
  return out
}

export function ModelChips({ grade }: { grade: Grade }) {
  if (Object.keys(grade.by_model).length < 2) return null
  return (
    <div className="flex flex-wrap gap-2 text-xs">
      {Object.entries(grade.by_model).map(([m, v]) => {
        const b = bandOf(v)
        return (
          <span key={m} className={cn('rounded-full px-2.5 py-1 ring-1', b ? BAND[b].chip : 'ring-white/20')}>
            {m} <span className="font-semibold tabular-nums">{v}</span>
          </span>
        )
      })}
    </div>
  )
}

export function Issues({ issues }: { issues: { text: string; detail: string }[] }) {
  if (!issues.length) return null
  return (
    <div className="rounded-xl bg-white/5 p-4 ring-1 ring-white/10" data-tour="issues">
      <div className="mb-2 flex items-center gap-2 text-sm font-medium"><AlertTriangleIcon className="size-4 text-amber-300" /> Fix these first <span className="font-mono text-[10px] text-white/40">{issues.length} found</span></div>
      <ul className="space-y-2">
        {issues.slice(0, 5).map((i, n) => (
          <li key={n} className="pg-in flex gap-2 text-sm" style={{ animationDelay: `${300 + n * 110}ms` }}>
            <span className="mt-0.5 shrink-0 self-start rounded bg-amber-400/15 px-1.5 font-mono text-[10px] leading-4 tracking-wider text-amber-300 ring-1 ring-amber-300/30">WARN</span>
            <span>
              {i.text} <span className="text-white/50">· {i.detail}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** Answers the judge panel scored. With one judge there is no agreement line count, so count rubric scores. */
export function judgedCount(s: { judges?: { lines?: number }; cases?: Record<string, Record<string, { rubric: number | null; n: number }>> }) {
  if (s.judges?.lines) return s.judges.lines
  let n = 0
  for (const byArm of Object.values(s.cases ?? {})) for (const c of Object.values(byArm)) if (c.rubric != null) n += c.n || 1
  return n
}
