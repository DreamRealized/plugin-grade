import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Switch } from '@/components/ui/switch'
import { Label } from '@/components/ui/label'
import { browserOptedOut, setUsageOn, track, turnOff, usageNoticeDue, usageNoticeSeen, usageOn } from '@/lib/track'

const WHAT = 'Anonymous usage data: which buttons are used, how scans and fixes end, and what kind of error happened. Never your plugin code, plugin names, questions, test cases, file paths or error text.'

/** The switch in Settings. */
export function UsageDataSwitch() {
  const [on, setOn] = useState(usageOn)
  const blocked = browserOptedOut()
  return (
    <div className="flex items-start gap-3">
      <Switch id="usage-data" checked={on} disabled={blocked} onCheckedChange={(v) => {
        // regression (review): the "turned off" event was queued and then wiped before it was sent
        if (v) {
          setUsageOn(true)
          track('usage_data_turned_on')
        } else turnOff('settings')
        setOn(v)
      }} />
      <div className="space-y-1">
        <Label htmlFor="usage-data">Send anonymous usage data</Label>
        <p className="text-sm text-muted-foreground">
          {blocked ? 'Off: your browser asks sites not to track (Do Not Track / Global Privacy Control).' : WHAT}
        </p>
      </div>
    </div>
  )
}

/** One-time notice, the first time the app opens with usage data on. */
export function UsageNotice() {
  useEffect(() => {
    if (!usageNoticeDue()) return
    usageNoticeSeen()
    toast.message('plugin-grade sends anonymous usage data', {
      description: WHAT,
      duration: 12_000,
      action: { label: 'Turn off', onClick: () => {
        turnOff('notice')
        toast.success('Usage data is off')
      } },
    })
  }, [])
  return null
}
