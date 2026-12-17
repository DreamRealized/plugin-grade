import type { ReactNode } from 'react'
import { Gauge } from '@/components/scan/gauge'
import { AreaRow, Issues, ModelChips, ROWS, issueList, judgedCount, type RowState } from '@/components/scan/scan-panel'
import type { GradeArea, PublicReport } from '@/lib/types'

/** A saved or shared scan, drawn like the scan screen once it has finished. */
export function ReportCard({ report, uploadedAt, actions }: { report: PublicReport; uploadedAt?: string; actions?: ReactNode }) {
  const g = report.grade
  const m = report.meta
  const judged = judgedCount(report)
  const rows = ROWS.map((def) => {
    let st: RowState
    if (def.id === 'judge') st = { status: judged ? 'done' : 'idle', done: judged, total: judged, score: null }
    else {
      const s = g.areas[def.id as GradeArea]?.score ?? null
      st = { status: s != null ? 'done' : 'idle', done: 0, total: 0, score: s }
    }
    return { def, st }
  })
  const when = m.finished || m.started || uploadedAt
  return (
    <section className="pg-scanner relative overflow-hidden rounded-2xl text-white shadow-xl ring-1 ring-white/10">
      <div className="pg-grid pointer-events-none absolute inset-0" />
      <div className="relative grid gap-8 p-6 sm:p-8 lg:grid-cols-[18rem_minmax(0,1fr)]">
        <div className="flex flex-col items-center gap-4">
          <Gauge mode="done" percent={100} score={g.overall} band={g.band} />
          <div className="text-center">
            <div className="text-xs tracking-[0.2em] text-white/50 uppercase">Plugin health score</div>
            {g.low_confidence && <div className="mt-1 text-xs text-amber-300/90">Few sessions: a rough read</div>}
          </div>
          {actions && <div className="flex flex-wrap justify-center gap-2">{actions}</div>}
        </div>
        <div className="min-w-0 space-y-4">
          <div>
            <h1 className="text-xl font-semibold break-words">
              {m.target}
              {m.target_version && <span className="ml-2 text-sm font-normal text-white/50">v{m.target_version}</span>}
            </h1>
            <p className="text-xs text-white/50">
              {(m.models ?? []).join(', ')}
              {when && ` · ${new Date(when).toLocaleString()}`}
              {m.stopped && ' · stopped early'}
            </p>
          </div>
          <ul className="space-y-2">
            {rows.map(({ def, st }) => (
              <AreaRow key={def.id} def={def} st={st} grade={g} />
            ))}
          </ul>
          <ModelChips grade={g} />
          <Issues issues={issueList(g, report.listing?.findings)} />
          {report.advice && (
            <div className="rounded-xl bg-white/5 p-4 ring-1 ring-white/10">
              <div className="mb-2 text-sm font-medium">How to improve</div>
              <pre className="max-h-96 overflow-y-auto font-sans text-sm whitespace-pre-wrap text-white/80">{report.advice}</pre>
            </div>
          )}
        </div>
      </div>
    </section>
  )
}
