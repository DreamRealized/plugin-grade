import { useCallback, useEffect, useState } from 'react'
import { ArrowLeftIcon, ExternalLinkIcon, Link2Icon, Link2OffIcon, Loader2Icon, LogOutIcon, PackageIcon, Trash2Icon } from 'lucide-react'
import { toast } from 'sonner'
import { ReportCard } from '@/components/cloud/report-card'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { HOSTED, cloud, cloudHere, useCloudUser, type CloudRun } from '@/lib/cloud'
import { BAND } from '@/lib/grade'
import type { PublicReport } from '@/lib/types'
import { cn } from '@/lib/utils'
import { errorCode, track } from '@/lib/track'

export function Frame({ children, right }: { children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div className="min-h-svh bg-background">
      <header className="sticky top-0 z-10 border-b bg-background/95 backdrop-blur">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-3 px-4 py-3">
          <a href="/" className="flex items-center gap-2 font-semibold">
            <PackageIcon className="size-5" /> Plugin Grade
          </a>
          {right}
        </div>
      </header>
      <main className="mx-auto max-w-5xl space-y-6 p-4 pb-24 md:p-8">{children}</main>
    </div>
  )
}

export function Account() {
  const { user, signOut } = useCloudUser()
  if (!user) return null
  return (
    <div className="flex items-center gap-2 text-sm">
      {user.avatar && <img src={user.avatar} alt="" className="size-6 rounded-full" />}
      <span className="max-w-40 truncate">{user.login}</span>
      <Button variant="ghost" size="sm" onClick={() => signOut().catch((e: unknown) => toast.error('Could not sign out', { description: String(e) }))}>
        <LogOutIcon /> Sign out
      </Button>
    </div>
  )
}

const fmt = (iso: string) => (iso ? new Date(iso).toLocaleString() : '')

/** /history: every scan this GitHub account saved. */
const SIGNIN_NOTE: Record<string, string> = {
  cancelled: 'GitHub sign-in was cancelled. Nothing was saved.',
  expired: 'That sign-in link was already used or ran out. Sign in again.',
  failed: 'GitHub sign-in did not work just now. Try again in a minute.',
}

export function HistoryPage() {
  const { user, loading, error: meError } = useCloudUser()
  const [runs, setRuns] = useState<CloudRun[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const open = new URLSearchParams(window.location.search).get('run')

  const load = useCallback(() => {
    setError(null)
    cloud.list().then((r) => setRuns(r.runs), (e: unknown) => setError(e instanceof Error ? e.message : String(e)))
  }, [])
  useEffect(() => {
    if (user && !open) load()
  }, [user, open, load])

  if (!cloudHere)
    return (
      <Frame>
        <Alert><AlertDescription>Saved reports live on the hosted page: <a className="underline" href={`${HOSTED}/history`}>{HOSTED}/history</a></AlertDescription></Alert>
      </Frame>
    )
  if (loading) return <Frame><Skeleton className="h-64" /></Frame>
  if (meError) return <Frame><Alert variant="destructive"><AlertDescription>{meError}</AlertDescription></Alert></Frame>
  if (!user)
    return (
      <Frame>
        <div className="mx-auto flex max-w-md flex-col items-center gap-4 py-24 text-center">
          <h1 className="text-2xl font-semibold">Your saved scans</h1>
          {SIGNIN_NOTE[new URLSearchParams(window.location.search).get('signin') ?? ''] && (
            <Alert><AlertDescription>{SIGNIN_NOTE[new URLSearchParams(window.location.search).get('signin') ?? '']}</AlertDescription></Alert>
          )}
          <p className="text-sm text-muted-foreground">Sign in with GitHub to see scans you saved. Plugin Grade reads only your public profile.</p>
          <Button size="lg" asChild>
            <a href={cloud.signInUrl()}><GitHubMark /> Sign in with GitHub</a>
          </Button>
        </div>
      </Frame>
    )
  if (open) return <Frame right={<Account />}><SavedRun id={open} /></Frame>

  const act = async (id: string, what: 'share' | 'unshare' | 'delete') => {
    if (what === 'delete' && !window.confirm('Delete this saved scan? Its share link stops working. This cannot be undone.')) return
    setBusy(id)
    try {
      if (what === 'share') {
        const { url } = await cloud.share(id)
        await navigator.clipboard.writeText(url).then(() => toast.success('Share link copied', { description: url }), () => toast.message('Share link', { description: url }))
      } else if (what === 'unshare') {
        await cloud.unshare(id)
        toast.success('Share link turned off')
      } else {
        await cloud.remove(id)
        toast.success('Deleted')
      }
      track(what === 'share' ? 'share_created' : what === 'unshare' ? 'share_turned_off' : 'saved_scan_deleted', { from: 'history' })
      load()
    } catch (e) {
      console.error('cloud:', what, e)
      track('history_error', { action: what, code: errorCode(e) })
      toast.error(`Could not ${what}`, { description: e instanceof Error ? e.message : String(e) })
    } finally {
      setBusy(null)
    }
  }

  return (
    <Frame right={<Account />}>
      <div>
        <h1 className="text-2xl font-semibold">Saved scans</h1>
        <p className="text-sm text-muted-foreground">Scores you saved from Plugin Grade. Your questions, test cases, transcripts and advice never leave your computer.</p>
      </div>
      {error && <Alert variant="destructive"><AlertDescription>{error} <button className="underline" onClick={load}>Try again</button></AlertDescription></Alert>}
      {!runs && !error && <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-16" />)}</div>}
      {runs && runs.length === 0 && (
        <div className="rounded-xl border border-dashed p-10 text-center text-sm text-muted-foreground">
          Nothing saved yet. Scan a plugin, then press <span className="font-medium text-foreground">Save to cloud</span>.
        </div>
      )}
      {runs && runs.length > 0 && (
        <ul className="divide-y rounded-xl border">
          {runs.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-3 p-4">
              <span className={cn('flex size-12 shrink-0 items-center justify-center rounded-full text-lg font-semibold tabular-nums ring-2', r.band ? BAND[r.band].ringClass : 'ring-muted')}>
                {r.overall ?? '–'}
              </span>
              <a href={`/history?run=${r.id}`} className="min-w-0 flex-1 hover:underline">
                <div className="truncate font-medium">{r.target} {r.version && <span className="text-xs font-normal text-muted-foreground">v{r.version}</span>}</div>
                <div className="truncate text-xs text-muted-foreground">{r.models.join(', ')} · {fmt(r.started || r.uploaded_at)}</div>
              </a>
              <div className="flex gap-1">
                {busy === r.id && <Loader2Icon className="size-4 animate-spin self-center" />}
                <Button variant="ghost" size="sm" disabled={busy === r.id} onClick={() => void act(r.id, 'share')}>
                  <Link2Icon /> {r.share ? 'Copy link' : 'Share'}
                </Button>
                {r.share && (
                  <Button variant="ghost" size="sm" disabled={busy === r.id} onClick={() => void act(r.id, 'unshare')} aria-label="Turn off share link">
                    <Link2OffIcon />
                  </Button>
                )}
                <Button variant="ghost" size="sm" disabled={busy === r.id} onClick={() => void act(r.id, 'delete')} aria-label="Delete">
                  <Trash2Icon />
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Frame>
  )
}

function SavedRun({ id }: { id: string }) {
  const [data, setData] = useState<{ report: PublicReport; uploaded_at: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    cloud.get(id).then(setData, (e: unknown) => setError(e instanceof Error ? e.message : String(e)))
  }, [id])
  return (
    <>
      <a href="/history" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeftIcon className="size-4" /> All saved scans</a>
      {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
      {!data && !error && <Skeleton className="h-96" />}
      {data && <ReportCard report={data.report} uploadedAt={data.uploaded_at} />}
    </>
  )
}

/** /s/<token>: a scan someone shared. No sign-in. */
export function SharedPage({ token }: { token: string }) {
  const [data, setData] = useState<{ report: PublicReport; uploaded_at: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    cloud.shared(token).then(setData, (e: unknown) => setError(e instanceof Error ? e.message : String(e)))
  }, [token])
  useEffect(() => {
    if (data) document.title = `${data.report.meta.target}: ${data.report.grade.overall ?? '–'}/100 · Plugin Grade`
  }, [data])
  return (
    <Frame right={<Button variant="outline" size="sm" asChild><a href="https://github.com/DreamRealized/plugin-grade"><ExternalLinkIcon /> Grade your plugin</a></Button>}>
      {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
      {!data && !error && <Skeleton className="h-96" />}
      {data && (
        <>
          <ReportCard report={data.report} uploadedAt={data.uploaded_at} />
          <p className="text-center text-xs text-muted-foreground">
            Self-reported: the person who shared this ran Plugin Grade on their own computer and uploaded the result; Plugin Grade has not re-run it.
            Each area is 0–100; the overall score weights Discovery 35, Benchmark 40, Recommendations 15, Listing 10.
          </p>
        </>
      )}
    </Frame>
  )
}

/** GitHub's mark (lucide dropped brand icons). */
function GitHubMark() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" fill="currentColor">
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
    </svg>
  )
}
