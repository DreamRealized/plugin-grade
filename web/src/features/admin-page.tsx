import { useEffect, useMemo, useState } from 'react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { BAND } from '@/lib/grade'
import { cloud, useCloudUser, type AdminStats } from '@/lib/cloud'
import { Account, Frame } from './cloud-pages'

/** The events worth a tile, in funnel order. */
const FUNNEL: [string, string][] = [
  ['page_view', 'Page views'],
  ['grader_connected', 'Connected a grader'],
  ['scan_started', 'Scans started'],
  ['scan_finished', 'Scans finished'],
  ['scan_again_clicked', 'Scan again clicks'],
  ['save_clicked', 'Save to cloud clicks'],
  ['save_succeeded', 'Saves'],
  ['share_created', 'Share links'],
  ['fix_clicked', 'Quick fix clicks'],
  ['fix_started', 'Fixes started'],
  ['fix_pr_opened', 'Fix PRs opened'],
]

/** /admin: usage counts and the plugin ranking. Admins only (ADMIN_GITHUB_IDS on the server). */
export function AdminPage() {
  const { user, loading } = useCloudUser()
  const [days, setDays] = useState(14)
  const [stats, setStats] = useState<AdminStats | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (!user) return
    setError(null)
    cloud.stats(days).then(setStats, (e: unknown) => setError(e instanceof Error ? e.message : String(e)))
  }, [user, days])

  const total = useMemo(() => {
    const t: Record<string, number> = {}
    const errs: Record<string, number> = {}
    for (const d of stats?.days ?? []) {
      for (const [k, n] of Object.entries(d.counts)) t[k] = (t[k] ?? 0) + n
      for (const [name, dims] of Object.entries(d.dims))
        if (name.endsWith('_error'))
          for (const [k, n] of Object.entries(dims)) if (k.startsWith('message=')) errs[`${name}: ${k.slice(8)}`] = (errs[`${name}: ${k.slice(8)}`] ?? 0) + n
    }
    return { t, errs: Object.entries(errs).sort((a, b) => b[1] - a[1]).slice(0, 15) }
  }, [stats])

  if (loading) return <Frame><Skeleton className="h-64" /></Frame>
  if (!user)
    return (
      <Frame>
        <div className="py-24 text-center">
          <Button asChild><a href={cloud.signInUrl()}>Sign in with GitHub</a></Button>
        </div>
      </Frame>
    )
  const peak = Math.max(1, ...(stats?.days ?? []).map((d) => d.users))
  return (
    <Frame right={<Account />}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Usage</h1>
          <p className="text-sm text-muted-foreground">Anonymous events from people who left usage data on, and plugins from saved scans.</p>
        </div>
        <div className="flex gap-1">
          {[7, 14, 30, 60].map((n) => (
            <Button key={n} size="sm" variant={n === days ? 'default' : 'outline'} onClick={() => setDays(n)}>{n} days</Button>
          ))}
        </div>
      </div>
      {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
      {!stats && !error && <Skeleton className="h-64" />}
      {stats && (
        <>
          <section className="space-y-2">
            <h2 className="font-medium">Daily people</h2>
            <div className="flex h-28 items-end gap-1 rounded-lg border p-3" role="img" aria-label="Anonymous people per day">
              {stats.days.map((d) => (
                <div key={d.date} className="group relative flex-1">
                  <div className="rounded-t bg-orange-500/80" style={{ height: `${Math.max(2, (88 * d.users) / peak)}px` }} />
                  <span className="pointer-events-none absolute -top-6 left-1/2 hidden -translate-x-1/2 rounded bg-foreground px-1.5 py-0.5 text-[10px] whitespace-nowrap text-background group-hover:block">
                    {d.date.slice(5)}: {d.users}
                  </span>
                </div>
              ))}
            </div>
          </section>
          <section className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {FUNNEL.map(([k, label]) => (
              <div key={k} className="rounded-lg border p-3">
                <div className="text-xs text-muted-foreground">{label}</div>
                <div className="text-2xl font-semibold tabular-nums">{total.t[k] ?? 0}</div>
              </div>
            ))}
          </section>
          <section className="space-y-2">
            <h2 className="font-medium">Plugin ranking</h2>
            <p className="text-xs text-muted-foreground">From saved scans. Scores are the savers' own runs; plugin-grade did not re-run them.</p>
            {stats.plugins.length === 0 ? (
              <p className="text-sm text-muted-foreground">No saved scans yet.</p>
            ) : (
              <div className="overflow-x-auto rounded-lg border">
                <Table>
                  <TableHeader>
                    <TableRow><TableHead>#</TableHead><TableHead>Plugin</TableHead><TableHead className="text-right">Best</TableHead><TableHead className="text-right">Latest</TableHead><TableHead className="text-right">Scans</TableHead><TableHead className="text-right">People</TableHead><TableHead>Updated</TableHead></TableRow>
                  </TableHeader>
                  <TableBody>
                    {stats.plugins.map((p, i) => (
                      <TableRow key={p.target}>
                        <TableCell className="tabular-nums">{i + 1}</TableCell>
                        <TableCell className="font-medium">{p.target}</TableCell>
                        <TableCell className="text-right tabular-nums">{p.best ?? '—'}</TableCell>
                        <TableCell className="text-right tabular-nums">{p.latest ?? '—'}{p.band && <span className="ml-1 text-xs text-muted-foreground">{BAND[p.band]?.label ?? p.band}</span>}</TableCell>
                        <TableCell className="text-right tabular-nums">{p.scans}</TableCell>
                        <TableCell className="text-right tabular-nums">{p.savers}</TableCell>
                        <TableCell className="text-xs text-muted-foreground">{p.updated.slice(0, 10)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </section>
          <section className="space-y-2">
            <h2 className="font-medium">Top errors</h2>
            {total.errs.length === 0 ? <p className="text-sm text-muted-foreground">None.</p> : (
              <ul className="divide-y rounded-lg border text-sm">
                {total.errs.map(([m, n]) => (
                  <li key={m} className="flex gap-3 px-3 py-2"><span className="w-10 shrink-0 text-right tabular-nums">{n}</span><span className="min-w-0 break-words font-mono text-xs">{m}</span></li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </Frame>
  )
}
