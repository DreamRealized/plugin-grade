import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Switch } from '@/components/ui/switch'
import { Label } from '@/components/ui/label'
import { browserOptedOut, setUsageOn, track, usageNoticeDue, usageNoticeSeen, usageOn } from '@/lib/track'

const WHAT = 'Anonymous usage data: which buttons are used, how scans and fixes end, and error messages with paths removed. Never your plugin code, questions, test cases or file paths.'

/** The switch in Settings. */
export function UsageDataSwitch() {
  const [on, setOn] = useState(usageOn)
  const blocked = browserOptedOut()
  return (
    <div className="flex items-start gap-3">
      <Switch id="usage-data" checked={on} disabled={blocked} onCheckedChange={(v) => {
        if (!v) track('usage_data_turned_off')
        setUsageOn(v)
        setOn(v)
        if (v) track('usage_data_turned_on')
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
        track('usage_data_turned_off', { from: 'notice' })
        setUsageOn(false)
        toast.success('Usage data is off')
      } },
    })
  }, [])
  return null
}
