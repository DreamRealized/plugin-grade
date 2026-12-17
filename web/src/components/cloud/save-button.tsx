import { useEffect, useRef, useState } from 'react'
import { CloudUploadIcon, HistoryIcon, Link2Icon, Loader2Icon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { HOSTED, cloud, cloudHere, pendingSave, useCloudUser } from '@/lib/cloud'
import type { Report } from '@/lib/types'

const dark = 'border-white/20 bg-white/5 text-white hover:bg-white/10 hover:text-white'

async function copy(url: string) {
  try {
    await navigator.clipboard.writeText(url)
    toast.success('Share link copied', { description: url })
  } catch {
    toast.message('Share link', { description: url })
  }
}

/** Save this scan's scores to the cloud, then share it. Questions, test cases, transcripts and advice stay on this computer. */
export function SaveToCloud({ report }: { report: Report | null }) {
  const { user, loading } = useCloudUser()
  const [saved, setSaved] = useState<{ run: string; id: string } | null>(null)
  const [busy, setBusy] = useState<'save' | 'share' | null>(null)
  const auto = useRef(false)
  const pub = report?.public
  const run = report?.run
  const id = saved && saved.run === run ? saved.id : null

  const save = async () => {
    if (!pub || !run) return null
    setBusy('save')
    try {
      const r = await cloud.upload(pub)
      setSaved({ run, id: r.id })
      toast.success('Saved to the cloud', {
        description: 'Scores only. Your questions, test cases, transcripts and advice stayed on this computer.',
        action: { label: 'History', onClick: () => window.location.assign('/history') },
      })
      return r.id
    } catch (e) {
      console.error('cloud: save failed', e)
      toast.error('Could not save to the cloud', { description: e instanceof Error ? e.message : String(e) })
      return null
    } finally {
      setBusy(null)
    }
  }

  // Back from GitHub sign-in that started on this button: finish the save.
  useEffect(() => {
    if (auto.current || !user || !run || !pub) return
    if (pendingSave.take(run)) {
      auto.current = true
      void save()
    }
  }) // eslint-disable-line react-hooks/exhaustive-deps -- runs once the account and report are both known

  if (!pub || !run) return null
  if (!cloudHere)
    return (
      <Button size="lg" variant="outline" className={dark} onClick={() => toast.message('Cloud saving is on the hosted page', {
        description: `Run pgrade serve with --origin ${HOSTED} and open ${HOSTED}. Only scores are uploaded.`,
      })}>
        <CloudUploadIcon /> Save to cloud
      </Button>
    )
  if (loading) return <Button size="lg" variant="outline" className={dark} disabled><Loader2Icon className="animate-spin" /> Cloud</Button>
  if (!user)
    return (
      <Button size="lg" variant="outline" className={dark} onClick={() => {
        pendingSave.set(run)
        window.location.assign(cloud.signInUrl())
      }}>
        <CloudUploadIcon /> Sign in to save
      </Button>
    )
  if (!id)
    return (
      <Button size="lg" variant="outline" className={dark} disabled={!!busy} onClick={() => void save()}>
        {busy === 'save' ? <Loader2Icon className="animate-spin" /> : <CloudUploadIcon />} {busy === 'save' ? 'Saving…' : 'Save to cloud'}
      </Button>
    )
  return (
    <>
      <Button size="lg" variant="outline" className={dark} disabled={!!busy} onClick={async () => {
        setBusy('share')
        try {
          await copy((await cloud.share(id)).url)
        } catch (e) {
          console.error('cloud: share failed', e)
          toast.error('Could not make a share link', { description: e instanceof Error ? e.message : String(e) })
        } finally {
          setBusy(null)
        }
      }}>
        {busy === 'share' ? <Loader2Icon className="animate-spin" /> : <Link2Icon />} Share link
      </Button>
      <Button size="lg" variant="outline" className={dark} asChild>
        <a href="/history"><HistoryIcon /> History</a>
      </Button>
    </>
  )
}
