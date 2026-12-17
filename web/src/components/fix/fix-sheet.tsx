import { useCallback, useEffect, useRef, useState } from 'react'
import {
  AlertTriangleIcon, CheckCircle2Icon, ChevronRightIcon, CircleDashedIcon, ExternalLinkIcon, GitBranchIcon,
  GitPullRequestIcon, Loader2Icon, MinusCircleIcon, ShieldCheckIcon, SparklesIcon, SquareIcon, Trash2Icon, WandSparklesIcon, XCircleIcon,
} from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Textarea } from '@/components/ui/textarea'
import { AREA_LABEL } from '@/lib/grade'
import { useGrade } from '@/lib/grade-context'
import { errorCode, track } from '@/lib/track'
import { cn } from '@/lib/utils'
import type { FixPlan, FixPr, FixStatus, GradeArea } from '@/lib/types'

const RUNNING = new Set(['preparing', 'fixing', 'checking', 'verifying'])
const STEPS: { state: string; label: string; icon: typeof GitBranchIcon }[] = [
  { state: 'preparing', label: 'New branch, your checkout untouched', icon: GitBranchIcon },
  { state: 'fixing', label: 'Codex edits the plugin', icon: WandSparklesIcon },
  { state: 'checking', label: 'Safety check on the edit', icon: ShieldCheckIcon },
  { state: 'verifying', label: 'Re-scan: original vs fixed', icon: SparklesIcon },
]
const METRIC: Record<string, string> = {
  selection: 'Opened for on-topic requests', false_trigger: 'Opened for off-topic requests', rec_share: 'Recommended',
  first_pick: 'Named first', pass_k: 'Passes every check', score: 'Benchmark score',
}
const POLL_MS = 1000

export type FixTarget = { area: GradeArea; fixId?: string }

/** Quick fix: plan → Codex edits on a branch → re-scan on unseen questions → pull request. */
export function FixSheet({ path, target, onClose, onFinished }: {
  path: string
  target: FixTarget | null
  onClose: () => void
  onFinished: () => void
}) {
  const { client } = useGrade()
  const [plan, setPlan] = useState<FixPlan | null>(null)
  const [status, setStatus] = useState<FixStatus | null>(null)
  const [log, setLog] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [fixId, setFixId] = useState<string | null>(null)
  const cursor = useRef(0)
  const watched = useRef(false) // this sheet saw the fix running, so it may count it as finished
  const last = useRef<FixTarget | null>(null)
  if (target) last.current = target
  const area = (target ?? last.current)?.area

  // A new target: start over (or pick up a fix that is already known). Closing keeps the content on screen
  // while the sheet slides away.
  useEffect(() => {
    if (!target) return
    watched.current = false
    setPlan(null)
    setStatus(null)
    setLog([])
    setError(null)
    setNote('')
    cursor.current = 0
    setFixId(target.fixId ?? null)
    if (target.fixId) return
    let alive = true
    client
      .call<FixPlan>('start_fix', { path, area: target.area })
      .then((p) => alive && setPlan(p))
      .catch((e) => alive && setError(e instanceof Error ? e.message : String(e)))
    return () => {
      alive = false
    }
  }, [client, path, target])

  // One request at a time while the fix runs.
  const running = !!target && !!fixId && (!status || RUNNING.has(status.state))
  useEffect(() => {
    if (!fixId || !running) return
    let alive = true
    let timer: ReturnType<typeof setTimeout>
    const tick = async () => {
      try {
        const st = await client.call<FixStatus>('fix_status', { fix_id: fixId, since: cursor.current, path })
        if (!alive) return
        cursor.current = st.cursor
        if (st.log.length) setLog((l) => [...l, ...st.log].slice(-400))
        setStatus(st)
        if (RUNNING.has(st.state)) watched.current = true
        else {
          // regression (review): reopening a finished fix counted it as finished again
          if (watched.current) track('fix_finished', { area: st.area, state: st.state, verdict: st.verdict ?? 'none', files: st.files.length })
          onFinished()
          return
        }
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : String(e))
      }
      if (alive) timer = setTimeout(tick, POLL_MS)
    }
    void tick()
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [client, fixId, running, onFinished])

  const start = async () => {
    if (!area) return
    setBusy(true)
    setError(null)
    try {
      const r = await client.call<FixPlan>('start_fix', { path, area, note: note.trim() || undefined, confirm: true })
      track('fix_started', { area, mode: r.mode, sessions: r.sessions, has_note: !!note.trim() })
      setFixId(r.fix_id ?? null)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      track('fix_error', { area, stage: 'start', code: errorCode(e) })
    } finally {
      setBusy(false)
    }
  }

  const stop = async () => {
    if (!fixId) return
    setBusy(true)
    try {
      await client.call('stop_fix', { fix_id: fixId, path })
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const refresh = useCallback(async () => {
    if (!fixId) return
    try {
      setStatus(await client.call<FixStatus>('fix_status', { fix_id: fixId, since: cursor.current, path }))
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }, [client, fixId])

  return (
    <Sheet open={!!target} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="dark overflow-y-auto border-white/10 bg-[#0b0d12] text-white data-[side=right]:w-full data-[side=right]:sm:max-w-2xl">
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2 pr-6 text-white">
            <WandSparklesIcon className="size-5 text-[#ff6a40]" /> Fix · {area ? AREA_LABEL[area] : ''}
          </SheetTitle>
          <SheetDescription className="text-white/60">
            Codex changes your plugin on its own branch. plugin-grade re-scans it on questions the fix never saw, then you decide on the pull request.
          </SheetDescription>
        </SheetHeader>
        <div className="space-y-5 px-4 pb-8">
          {error && (
            <Alert variant="destructive" className="border-red-400/30 bg-red-500/10 text-red-200">
              <AlertDescription className="text-red-200">{error}</AlertDescription>
            </Alert>
          )}
          {!fixId && !plan && !error && <PlanSkeleton />}
          {!fixId && plan && (
            <PlanView plan={plan} note={note} setNote={setNote} busy={busy} onStart={start} onCancel={onClose} />
          )}
          {fixId && (!status || RUNNING.has(status.state)) && <Progress status={status} log={log} busy={busy} onStop={stop} />}
          {fixId && status && !RUNNING.has(status.state) && (
            <Result path={path} status={status} log={log} onChanged={refresh} onClose={onClose} />
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}

function PlanSkeleton() {
  return (
    <div className="flex items-center gap-2 rounded-xl bg-white/5 p-4 text-sm text-white/60 ring-1 ring-white/10">
      <Loader2Icon className="size-4 animate-spin" /> Reading the last scan…
    </div>
  )
}

function PlanView({ plan, note, setNote, busy, onStart, onCancel }: {
  plan: FixPlan; note: string; setNote: (s: string) => void; busy: boolean; onStart: () => void; onCancel: () => void
}) {
  const listing = plan.area === 'listing'
  return (
    <div className="space-y-4">
      <ol className="space-y-2 text-sm">
        <PlanStep n={1} icon={<GitBranchIcon />}>
          {plan.mode === 'git' ? (
            <>Codex ({plan.fixer_model}) edits on branch <code className="rounded bg-white/10 px-1 font-mono text-xs">{plan.branch}</code>. Your checkout is not touched.</>
          ) : (
            <>Your plugin is not in git: Codex ({plan.fixer_model}) edits a private copy. Nothing changes until you apply it.</>
          )}
        </PlanStep>
        <PlanStep n={2} icon={<ShieldCheckIcon />}>
          Edits outside the plugin, to your bench, or with promotional wording are refused.
        </PlanStep>
        <PlanStep n={3} icon={<SparklesIcon />}>
          {listing ? 'Checked with the listing rules. No extra Codex sessions.' : (
            <>Re-scan original vs fixed on {plan.check_split === 'holdout' ? 'held-out questions the fix never saw' : plan.area === 'benchmark' ? 'the failing test cases' : 'the scan questions'}: {plan.check_sessions} sessions.</>
          )}
        </PlanStep>
        <PlanStep n={4} icon={<GitPullRequestIcon />}>
          {plan.mode === 'git' ? 'You review the diff and the numbers, then open the pull request.' : 'You review the diff and the numbers, then apply it.'}
        </PlanStep>
      </ol>
      {plan.seen_questions && (
        <p className="flex gap-2 rounded-lg bg-amber-400/10 p-3 text-xs text-amber-200 ring-1 ring-amber-300/30">
          <AlertTriangleIcon className="size-4 shrink-0" /> Your bench has no held-out questions (Discovery → holdout), so the re-scan reuses questions the fixer saw. Gains may not carry over.
        </p>
      )}
      <div className="space-y-1.5">
        <label htmlFor="fix-note" className="text-xs text-white/60">Hint for the fixer (optional)</label>
        <Textarea id="fix-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} rows={2}
          placeholder="e.g. Users call this 'ship to staging', not 'deploy'."
          className="border-white/15 bg-white/5 text-white placeholder:text-white/30" />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={onStart} disabled={busy} className="bg-[#ff4a1c] text-white shadow-[0_0_20px_rgba(255,74,28,0.4)] hover:bg-[#ff6a40]">
          {busy ? <Loader2Icon className="animate-spin" /> : <WandSparklesIcon />} Start fix
        </Button>
        <Button variant="ghost" onClick={onCancel} className="text-white/70 hover:bg-white/10 hover:text-white">Cancel</Button>
        <span className="font-mono text-xs text-white/50">{plan.sessions} Codex sessions · ~{plan.minutes} min</span>
      </div>
    </div>
  )
}

function PlanStep({ n, icon, children }: { n: number; icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <li className="flex gap-3 rounded-lg bg-white/[0.04] p-3 ring-1 ring-white/10">
      <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-white/10 text-white/80 [&_svg]:size-4">{icon}</span>
      <span className="min-w-0 pt-0.5 leading-relaxed"><span className="mr-1.5 font-mono text-xs text-white/40">{n}.</span>{children}</span>
    </li>
  )
}

function Progress({ status, log, busy, onStop }: { status: FixStatus | null; log: string[]; busy: boolean; onStop: () => void }) {
  const at = STEPS.findIndex((s) => s.state === (status?.state ?? 'preparing'))
  return (
    <div className="space-y-4">
      <ol className="space-y-2">
        {STEPS.map((s, i) => {
          const done = i < at
          const active = i === at
          return (
            <li key={s.state} className={cn('relative flex items-center gap-3 overflow-hidden rounded-lg px-3 py-2.5 ring-1',
              active ? 'bg-orange-500/10 ring-orange-400/40' : 'bg-white/[0.04] ring-white/10')}>
              {active && <span aria-hidden className="pg-laser pointer-events-none absolute inset-y-0 left-0 w-1/5 bg-gradient-to-r from-transparent via-orange-300/25 to-transparent" />}
              <s.icon className={cn('size-4 shrink-0', active ? 'text-orange-300' : done ? 'text-emerald-300' : 'text-white/30')} />
              <span className={cn('flex-1 text-sm', !done && !active && 'text-white/50')}>{s.label}</span>
              {done && <CheckCircle2Icon className="size-4 text-emerald-300" />}
              {active && (
                <span className="flex items-center gap-1.5 font-mono text-xs text-orange-300">
                  <Loader2Icon className="size-3.5 animate-spin" />
                  {s.state === 'verifying' && status?.progress ? `${status.progress.done}/${status.progress.total}` : 'working'}
                </span>
              )}
              {!done && !active && <CircleDashedIcon className="size-4 text-white/20" />}
            </li>
          )
        })}
      </ol>
      <Terminal lines={log} />
      <Button variant="outline" onClick={onStop} disabled={busy} className="border-white/20 bg-white/5 text-white hover:bg-white/10 hover:text-white">
        {busy ? <Loader2Icon className="animate-spin" /> : <SquareIcon />} Stop
      </Button>
    </div>
  )
}

function Terminal({ lines }: { lines: string[] }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    ref.current?.scrollTo({ top: ref.current.scrollHeight })
  }, [lines.length])
  if (!lines.length) return null
  return (
    <div ref={ref} className="max-h-48 overflow-y-auto rounded-lg bg-black/50 p-3 font-mono text-[11px] leading-5 text-white/70 ring-1 ring-white/10">
      {lines.map((l, i) => (
        <div key={i} className={cn('break-all', l.startsWith('==') && 'text-orange-300', l.startsWith('error') && 'text-red-300', l.startsWith('note') && 'text-amber-200')}>
          {l}
        </div>
      ))}
    </div>
  )
}

const VERDICT = {
  better: { icon: CheckCircle2Icon, cls: 'bg-emerald-500/10 text-emerald-200 ring-emerald-400/30', text: 'Better, and the re-scan proves it' },
  same: { icon: MinusCircleIcon, cls: 'bg-amber-400/10 text-amber-200 ring-amber-300/30', text: 'No measurable change' },
  worse: { icon: XCircleIcon, cls: 'bg-red-500/10 text-red-200 ring-red-400/30', text: 'Worse: keep your current version' },
}

function Result({ path, status: s, log, onChanged, onClose }: { path: string; status: FixStatus; log: string[]; onChanged: () => void; onClose: () => void }) {
  if (s.state !== 'ready' && s.state !== 'applied') {
    const msg = s.state === 'no_change' ? `Codex found nothing worth changing. ${s.summary}` :
      s.state === 'rejected' ? `Refused: ${s.error}` : s.state === 'stopped' ? 'Stopped. Nothing was committed.' : `Failed: ${s.error ?? 'unknown error'}`
    return (
      <div className="space-y-4">
        <p className="rounded-xl bg-white/5 p-4 text-sm ring-1 ring-white/10">{msg}</p>
        <Terminal lines={log} />
        <Button variant="outline" onClick={onClose} className="border-white/20 bg-white/5 text-white hover:bg-white/10 hover:text-white">Close</Button>
      </div>
    )
  }
  const v = VERDICT[s.verdict ?? 'same']
  return (
    <div className="space-y-5">
      <div className={cn('flex items-start gap-3 rounded-xl p-4 ring-1', v.cls)}>
        <v.icon className="mt-0.5 size-5 shrink-0" />
        <div className="min-w-0">
          <div className="font-medium">{v.text}</div>
          <div className="mt-0.5 text-sm text-white/80">{s.title}</div>
        </div>
      </div>
      {s.summary && <p className="text-sm leading-relaxed text-white/80">{s.summary}</p>}
      <CheckTable s={s} />
      {s.notes.length > 0 && (
        <ul className="space-y-1.5">
          {s.notes.map((n, i) => (
            <li key={i} className="flex gap-2 text-xs text-amber-200"><AlertTriangleIcon className="size-3.5 shrink-0" /> {n}</li>
          ))}
        </ul>
      )}
      <Actions path={path} s={s} onChanged={onChanged} onClose={onClose} />
      <DiffView diff={s.diff} files={s.files} />
    </div>
  )
}

function CheckTable({ s }: { s: FixStatus }) {
  const c = s.check
  if (s.area === 'listing')
    return (
      <div className="rounded-xl bg-white/[0.04] p-4 ring-1 ring-white/10">
        <div className="mb-1 font-mono text-[11px] tracking-widest text-white/50 uppercase">Listing rules</div>
        <div className="flex items-baseline gap-3 tabular-nums">
          <span className="text-2xl text-white/50">{c.before}</span>
          <ChevronRightIcon className="size-4 text-white/40" />
          <span className="text-2xl font-semibold">{c.after}</span>
          <span className="text-sm text-white/50">/ 100</span>
        </div>
        {!!c.fixed?.length && <div className="mt-2 text-xs text-emerald-300">Fixed: {c.fixed.join(', ')}</div>}
      </div>
    )
  const rows = c.rows ?? []
  return (
    <div className="overflow-hidden rounded-xl ring-1 ring-white/10">
      <div className="bg-white/[0.04] px-4 py-2 font-mono text-[11px] tracking-widest text-white/50 uppercase">
        Re-scan on {c.split === 'holdout' ? 'held-out questions' : s.area === 'benchmark' ? 'failing cases' : 'scan questions'}
      </div>
      <div className="divide-y divide-white/10">
        {rows.length === 0 && <div className="px-4 py-3 text-sm text-white/60">No comparable numbers.</div>}
        {rows.map((r, i) => (
          <div key={i} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 px-4 py-2.5 text-sm">
            <div className="min-w-0 truncate">{METRIC[r.metric] ?? r.metric} <span className="text-white/40">· {r.model}</span></div>
            <div className="flex items-center gap-2 tabular-nums">
              <span className="text-white/50">{Math.round(r.before)}</span>
              <ChevronRightIcon className="size-3.5 text-white/30" />
              <span className="font-semibold">{Math.round(r.after)}{r.metric === 'score' ? '' : '%'}</span>
              {r.verdict && (
                <span className={cn('rounded-full px-2 py-0.5 text-[10px] font-medium tracking-wide uppercase ring-1',
                  r.verdict === 'gain' ? 'text-emerald-300 ring-emerald-400/40' : r.verdict === 'loss' ? 'text-red-300 ring-red-400/40' : 'text-white/60 ring-white/20')}>
                  {r.verdict}
                </span>
              )}
            </div>
            {r.lo != null && r.hi != null && (
              <div className="col-span-2 font-mono text-[11px] text-white/40">95% interval on the change: {r.lo > 0 ? '+' : ''}{Math.round(r.lo)} to {r.hi > 0 ? '+' : ''}{Math.round(r.hi)}</div>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}

function Actions({ path, s, onChanged, onClose }: { path: string; s: FixStatus; onChanged: () => void; onClose: () => void }) {
  const { client } = useGrade()
  const [preview, setPreview] = useState<(FixPr & { title?: string }) | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const pr = s.pr
  const act = async (what: 'open_pr' | 'preview_pr' | 'apply' | 'discard', fn: () => Promise<unknown>) => {
    setBusy(what)
    setError(null)
    try {
      await fn()
      onChanged()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      track('fix_error', { area: s.area, stage: what.endsWith('pr') ? 'pr' : what, code: errorCode(e) })
    } finally {
      setBusy(null)
    }
  }
  const link = pr.url ?? pr.compare_url
  if (s.state === 'applied') return <p className="text-sm text-emerald-300">Applied to your plugin. Scan again to see the new score.</p>
  return (
    <div className="space-y-3">
      {error && <p className="rounded-lg bg-red-500/10 p-3 text-sm text-red-200 ring-1 ring-red-400/30">{error}</p>}
      {pr.pushed ? (
        <div className="flex flex-wrap items-center gap-3 rounded-xl bg-emerald-500/10 p-4 ring-1 ring-emerald-400/30">
          <GitPullRequestIcon className="size-5 text-emerald-300" />
          <span className="flex-1 text-sm">{pr.url ? 'Pull request opened.' : 'Branch pushed. Finish the pull request on GitHub.'}</span>
          {link && (
            <Button asChild size="sm" className="bg-emerald-500 text-black hover:bg-emerald-400">
              <a href={link} target="_blank" rel="noreferrer" onClick={() => track('fix_pr_link_opened', { area: s.area })}>
                {pr.url ? 'View pull request' : 'Open on GitHub'} <ExternalLinkIcon />
              </a>
            </Button>
          )}
          {pr.gh_error && <p className="w-full text-xs text-amber-200">gh said: {pr.gh_error}</p>}
        </div>
      ) : preview ? (
        <div className="space-y-3 rounded-xl bg-white/[0.04] p-4 ring-1 ring-white/10">
          <div className="text-sm font-medium">Open this pull request?</div>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
            <dt className="text-white/50">Repository</dt><dd className="truncate font-mono">{preview.repo ?? preview.remote}</dd>
            <dt className="text-white/50">Into</dt><dd className="truncate font-mono">{preview.base}</dd>
            <dt className="text-white/50">From</dt><dd className="truncate font-mono">{preview.branch}</dd>
            <dt className="text-white/50">Title</dt><dd className="truncate">{preview.title}</dd>
          </dl>
          {!!preview.extra_commits?.length && (
            <div role="alert" className="rounded-lg bg-amber-500/10 p-3 text-xs text-amber-100 ring-1 ring-amber-400/30">
              <p className="font-medium">
                {preview.extra_commits.length > 20 ? 'More than 20' : preview.extra_commits.length} local commit{preview.extra_commits.length === 1 ? '' : 's'} not on {preview.base} would go out with this fix:
              </p>
              <ul className="mt-1 list-disc space-y-0.5 pl-4 text-amber-100/80">
                {preview.extra_commits.slice(0, 5).map((c, i) => <li key={i} className="truncate">{c}</li>)}
              </ul>
              <p className="mt-1 text-amber-100/70">Push those first, or open the pull request only if they belong in it.</p>
            </div>
          )}
          {preview.body && (
            <details className="text-xs">
              <summary className="cursor-pointer text-white/60 hover:text-white">Pull request text</summary>
              <pre className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap rounded-lg bg-black/40 p-3 font-mono text-[11px] text-white/70">{preview.body}</pre>
            </details>
          )}
          <p className="text-xs text-white/50">Pushes with your own git login{preview.gh ? ' and opens it with gh' : '; without gh you finish it on GitHub'}.</p>
          <div className="flex gap-2">
            <Button size="sm" disabled={!!busy} className="bg-[#ff4a1c] text-white hover:bg-[#ff6a40]"
              onClick={() => act('open_pr', async () => {
                const r = await client.call<FixPr>('open_pr', { fix_id: s.id, confirm: true, path })
                track('fix_pr_opened', { area: s.area, verdict: s.verdict ?? 'none', via: r.url ? 'gh' : 'compare' })
              })}>
              {busy === 'open_pr' ? <Loader2Icon className="animate-spin" /> : <GitPullRequestIcon />} Push and open
            </Button>
            <Button size="sm" variant="ghost" className="text-white/70 hover:bg-white/10 hover:text-white" onClick={() => setPreview(null)}>Back</Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {s.mode === 'git' ? (
            <Button disabled={!pr.can_open || !!busy}
              className={cn(s.verdict === 'better' ? 'bg-[#ff4a1c] text-white hover:bg-[#ff6a40]' : 'bg-white/10 text-white hover:bg-white/20')}
              onClick={() => act('preview_pr', async () => {
                setPreview(await client.call<FixPr & { title: string }>('open_pr', { fix_id: s.id, path }))
              })}>
              {busy === 'preview_pr' ? <Loader2Icon className="animate-spin" /> : <GitPullRequestIcon />} Open pull request
            </Button>
          ) : (
            <Button disabled={!!busy} className="bg-[#ff4a1c] text-white hover:bg-[#ff6a40]"
              onClick={() => window.confirm(`Copy ${s.files.length} changed file(s) into your plugin?`) &&
                act('apply', async () => {
                  await client.call('apply_fix', { fix_id: s.id, confirm: true, path })
                  track('fix_applied', { area: s.area, verdict: s.verdict ?? 'none' })
                })}>
              {busy === 'apply' ? <Loader2Icon className="animate-spin" /> : <CheckCircle2Icon />} Apply to my plugin
            </Button>
          )}
          <Button variant="ghost" disabled={!!busy} className="text-white/60 hover:bg-white/10 hover:text-white"
            onClick={() => window.confirm('Delete this fix and its branch?') &&
              act('discard', async () => {
                await client.call('discard_fix', { fix_id: s.id, path })
                track('fix_discarded', { area: s.area, verdict: s.verdict ?? 'none' })
                onClose()
              })}>
            <Trash2Icon /> Discard
          </Button>
          {!pr.can_open && s.mode === 'git' && pr.why && <span className="text-xs text-white/50">{pr.why}</span>}
          {s.verdict !== 'better' && <span className="w-full text-xs text-amber-200/80">Not proven to help. Open it only if you still want the change.</span>}
        </div>
      )}
    </div>
  )
}

function DiffView({ diff, files }: { diff: string; files: { file: string; added: number; removed: number }[] }) {
  const parts = diff.split(/^(?=diff --git )/m).filter(Boolean)
  return (
    <div className="space-y-2">
      <div className="font-mono text-[11px] tracking-widest text-white/50 uppercase">{files.length} file{files.length === 1 ? '' : 's'} changed</div>
      {parts.map((p, i) => {
        const f = files[i]
        const name = f?.file ?? p.match(/ b\/(\S+)/)?.[1] ?? 'file'
        return (
          <Collapsible key={i} defaultOpen={i < 3} className="overflow-hidden rounded-lg ring-1 ring-white/10">
            <CollapsibleTrigger className="group flex w-full items-center gap-2 bg-white/[0.05] px-3 py-2 text-left font-mono text-xs hover:bg-white/10">
              <ChevronRightIcon className="size-3.5 shrink-0 transition-transform group-data-[state=open]:rotate-90" />
              <span className="min-w-0 flex-1 truncate">{name}</span>
              {f && <span className="shrink-0 tabular-nums"><span className="text-emerald-300">+{f.added}</span> <span className="text-red-300">−{f.removed}</span></span>}
            </CollapsibleTrigger>
            <CollapsibleContent>
              <pre className="overflow-x-auto bg-black/40 py-2 font-mono text-[11px] leading-5">
                {p.split('\n').filter((l) => !/^(diff --git|index |--- |\+\+\+ )/.test(l)).map((l, j) => (
                  <div key={j} className={cn('px-3 whitespace-pre',
                    l.startsWith('+') ? 'bg-emerald-500/10 text-emerald-200' : l.startsWith('-') ? 'bg-red-500/10 text-red-200' : l.startsWith('@@') ? 'text-sky-300/80' : 'text-white/60')}>
                    {l || ' '}
                  </div>
                ))}
              </pre>
            </CollapsibleContent>
          </Collapsible>
        )
      })}
    </div>
  )
}
