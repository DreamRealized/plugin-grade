import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { RunStatus } from '@/lib/types'
import { cn } from '@/lib/utils'

export type HudState = 'idle' | 'scanning' | 'done' | 'stopped' | 'error'

const STATE_LABEL: Record<HudState, string> = { idle: 'Armed', scanning: 'Scanning', done: 'Complete', stopped: 'Stopped', error: 'Fault' }
const STATE_DOT: Record<HudState, string> = {
  idle: 'bg-sky-400 shadow-[0_0_8px_2px_rgba(56,189,248,0.6)]',
  scanning: 'bg-orange-400 shadow-[0_0_10px_3px_rgba(255,120,60,0.8)] animate-pulse',
  done: 'bg-emerald-400 shadow-[0_0_8px_2px_rgba(52,211,153,0.7)]',
  stopped: 'bg-amber-400 shadow-[0_0_8px_2px_rgba(251,191,36,0.6)]',
  error: 'bg-red-500 shadow-[0_0_8px_2px_rgba(239,68,68,0.7)] animate-pulse',
}

function hexLine(seed: number, n = 64) {
  let x = seed * 2654435761
  let out = ''
  for (let i = 0; i < n; i++) {
    x = (x ^ (x << 13)) >>> 0
    x = (x ^ (x >>> 17)) >>> 0
    x = (x ^ (x << 5)) >>> 0
    out += i % 3 === 2 ? ' ' : '0123456789ABCDEF'[x & 15]
  }
  return out
}

/** Faint columns of hex drifting upward at the panel's edges; faster while scanning. */
function DataStreams({ fast }: { fast: boolean }) {
  const cols = useMemo(() => Array.from({ length: 6 }, (_, i) => Array.from({ length: 2 }, (_, j) => hexLine(i * 97 + j * 13 + 7, 90)).join(' ')), [])
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden font-mono text-[10px] leading-4 text-sky-200/[0.07] select-none" aria-hidden>
      {cols.map((c, i) => (
        <div key={i} className="pg-stream absolute top-0 w-3 break-all"
          style={{ [i < 3 ? 'left' : 'right']: `${6 + (i % 3) * 18}px`, ['--pg-stream-s' as string]: `${(fast ? 8 : 40) + i * (fast ? 2 : 7)}s` }}>
          {c}
          {c}
        </div>
      ))}
    </div>
  )
}

function Corner({ className }: { className: string }) {
  return <span aria-hidden className={cn('pointer-events-none absolute size-5 border-white/40', className)} />
}

/** The scanner's frame: corner brackets, scanlines, drifting hex, and a header with the scan's state. */
export function HudFrame({ state, title, meta, extra, children }: { state: HudState; title: string; meta?: ReactNode; extra?: ReactNode; children: ReactNode }) {
  return (
    <section className="pg-scanner relative overflow-hidden rounded-2xl text-white shadow-xl ring-1 ring-white/10">
      <div className="pg-grid pointer-events-none absolute inset-0" />
      <DataStreams fast={state === 'scanning'} />
      <div className="pg-scanlines pointer-events-none absolute inset-0 opacity-60" aria-hidden />
      <Corner className="top-3 left-3 border-t border-l" />
      <Corner className="top-3 right-3 border-t border-r" />
      <Corner className="bottom-3 left-3 border-b border-l" />
      <Corner className="right-3 bottom-3 border-r border-b" />
      <header className="relative flex items-center justify-between gap-3 border-b border-white/10 px-6 py-2.5 font-mono text-[11px] tracking-[0.18em] text-white/55 uppercase sm:px-8">
        <span className="pg-flicker truncate">
          <span className="text-orange-300">▍</span>plugin-grade <span className="text-white/30">//</span> {title}
        </span>
        <span className="flex shrink-0 items-center gap-3">
          {meta && <span className="hidden text-white/35 normal-case sm:inline">{meta}</span>}
          {extra}
          <span className="flex items-center gap-2">
            <span className={cn('size-2 rounded-full', STATE_DOT[state])} />
            {STATE_LABEL[state]}
          </span>
        </span>
      </header>
      <div className="relative">{children}</div>
    </section>
  )
}

const fmtTime = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`

/** Sessions, throughput, elapsed time, estimate, workers: one line of instrument readouts. */
export function Telemetry({ run, doneAll, totalAll }: { run: RunStatus; doneAll: number; totalAll: number }) {
  const [now, setNow] = useState(Date.now())
  const live = run.state === 'running'
  useEffect(() => {
    if (!live) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [live])
  const end = run.finished ? new Date(run.finished).getTime() : now
  const secs = Math.max(0, (end - new Date(run.started).getTime()) / 1000)
  const rate = secs > 0 ? (doneAll / secs) * 60 : 0
  const eta = rate > 0 && live ? ((totalAll - doneAll) / rate) * 60 : null
  const cells: [string, string][] = [
    ['Sessions', `${doneAll}/${totalAll}`],
    ['Rate', `${rate.toFixed(1)}/min`],
    ['Elapsed', fmtTime(secs)],
    ['ETA', eta == null ? '--:--' : fmtTime(eta)],
    ['Workers', String(live ? (run.active?.length ?? 0) : 0)],
  ]
  return (
    <dl className="grid grid-cols-3 gap-px overflow-hidden rounded-lg bg-white/10 font-mono ring-1 ring-white/10 sm:grid-cols-5">
      {cells.map(([k, v]) => (
        <div key={k} className="bg-[oklch(0.2_0.03_260/0.92)] px-3 py-2">
          <dt className="text-[9px] tracking-[0.22em] text-white/40 uppercase">{k}</dt>
          <dd className="text-sm text-white tabular-nums">{v}</dd>
        </div>
      ))}
    </dl>
  )
}

function tone(line: string) {
  if (/error|fail|timeout|missed|leak|not picked/i.test(line)) return 'text-red-300'
  if (/picked|pass|ok\b|done|finished|recommended/i.test(line)) return 'text-emerald-300'
  if (/judg/i.test(line)) return 'text-violet-300'
  if (/note|stop/i.test(line)) return 'text-amber-300'
  return 'text-white/70'
}

/** The last lines of the run's log as a terminal; new lines type themselves in. */
export function ScanLog({ run, rows = 7 }: { run: RunStatus; rows?: number }) {
  const first = Math.max(0, run.log.length - rows)
  const lines = run.log.slice(first)
  return (
    <div className="overflow-hidden rounded-lg bg-black/45 font-mono text-[11px] leading-5 ring-1 ring-white/10">
      <div className="flex items-center gap-1.5 border-b border-white/10 px-3 py-1.5 text-[9px] tracking-[0.22em] text-white/40 uppercase">
        <span className="size-1.5 rounded-full bg-red-400/70" />
        <span className="size-1.5 rounded-full bg-amber-300/70" />
        <span className="size-1.5 rounded-full bg-emerald-400/70" />
        <span className="ml-2">session log</span>
      </div>
      <ol className="min-h-[9.5rem] px-3 py-2" aria-label="Recent sessions">
        {lines.length === 0 && <li className="text-white/40">waiting for the first session…</li>}
        {lines.map((l, i) => {
          const n = first + i
          return (
            <li key={n} className="flex gap-3 whitespace-nowrap">
              <span className="shrink-0 text-white/25 tabular-nums">{String(n + 1).padStart(4, '0')}</span>
              <span className={cn('pg-type min-w-0 truncate', tone(l))}>{l}</span>
            </li>
          )
        })}
        {run.state === 'running' && (
          <li className="flex gap-3">
            <span className="text-white/25">{String(run.log.length + 1).padStart(4, '0')}</span>
            <span className="pg-blink inline-block h-4 w-2 translate-y-0.5 bg-orange-300" />
          </li>
        )}
      </ol>
    </div>
  )
}
