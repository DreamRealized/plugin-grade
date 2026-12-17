/**
 * The guided tour of the scan screen: one part at a time in a spotlight, the rest under a dark overlay.
 * It opens once on its own after the first finished scan, and again from the Guide button. Parts that are
 * not on screen (no Fix button when every area is high, no save button on a local page) are skipped.
 */
import { driver, type DriveStep } from 'driver.js'
import 'driver.js/dist/driver.css'
import { track } from '@/lib/track'

const DONE_KEY = 'pg_tour_done'

const STEPS: (DriveStep & { element: string })[] = [
  {
    element: '[data-tour="score"]',
    popover: {
      title: 'Health score',
      description: 'One number from 0 to 100 for your plugin. It combines the four areas below.',
      side: 'right',
    },
  },
  {
    element: '[data-tour="areas"]',
    popover: {
      title: 'Four areas',
      description:
        '<b>Listing</b>: how it reads in the plugin directory.<br><b>Discovery</b>: does Codex pick it for the right questions?<br><b>Recommendations</b>: is it chosen over similar plugins?<br><b>Benchmark</b>: does it do the job well?',
      side: 'left',
    },
  },
  {
    element: '[data-tour="fix"]',
    popover: {
      title: 'Fix',
      description:
        'Codex improves this area\'s wording on a new branch, then scans again on questions it never saw. You see the score before and after, and the change. Nothing is pushed until you open the pull request.',
      side: 'left',
    },
  },
  {
    element: '[data-tour="issues"]',
    popover: { title: 'Fix these first', description: 'The biggest problems, in plain words.', side: 'top' },
  },
  {
    element: '[data-tour="scan"]',
    popover: { title: 'Scan again', description: 'Changed your plugin? Scan again to see if the score moved.', side: 'top' },
  },
  {
    element: '[data-tour="save"]',
    popover: {
      title: 'Save and share',
      description: 'Keeps the scores in the cloud and makes a share link. Your questions, test cases and code stay on your computer.',
      side: 'top',
    },
  },
  {
    element: '[data-tour="tabs"]',
    popover: {
      title: 'Edit the test',
      description: 'Change questions, similar plugins, test cases and rubrics here. Each area can run on its own.',
      side: 'bottom',
    },
  },
]

export function tourDone() {
  try {
    return localStorage.getItem(DONE_KEY) === '1'
  } catch {
    return true // no storage: do not pop up on every visit
  }
}

function markDone() {
  try {
    localStorage.setItem(DONE_KEY, '1')
  } catch {
    /* nothing stored */
  }
}

/** Start the tour over the parts now on screen. Returns false when there is nothing to show. */
export function startTour(from: 'auto' | 'help'): boolean {
  const steps = STEPS.filter((s) => {
    const el = document.querySelector<HTMLElement>(s.element)
    return !!el && el.offsetParent !== null
  })
  if (!steps.length) return false
  steps[0] = { ...steps[0], popover: { ...steps[0].popover, showButtons: ['next', 'close'] } } // nothing to go back to
  markDone()
  track('tour_started', { from })
  const d = driver({
    steps,
    showProgress: true,
    progressText: '{{current}} / {{total}}',
    nextBtnText: 'Next',
    prevBtnText: 'Back',
    doneBtnText: 'Done',
    overlayColor: '#03050a',
    overlayOpacity: 0.78,
    stagePadding: 6,
    stageRadius: 12,
    smoothScroll: true,
    allowClose: true,
    popoverClass: 'pg-tour',
    onDestroyStarted: () => {
      const at = d.getActiveIndex() ?? 0
      if (d.isLastStep()) track('tour_finished', { steps: steps.length })
      else track('tour_closed', { step: at + 1, steps: steps.length })
      d.destroy()
    },
  })
  d.drive()
  return true
}
