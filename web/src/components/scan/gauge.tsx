import { useEffect, useRef, useState } from 'react'
import { BAND } from '@/lib/grade'
import type { Band } from '@/lib/types'

/** Counts from 0 up to `target` once per new target (skips the animation for reduced motion). */
export function useCountUp(target: number | null, ms = 1400) {
  const [value, setValue] = useState(target ?? 0)
  const frame = useRef(0)
  useEffect(() => {
    if (target == null) return
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      setValue(target)
      return
    }
    const start = performance.now()
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / ms)
      setValue(Math.round(target * (1 - Math.pow(1 - t, 3))))
      if (t < 1) frame.current = requestAnimationFrame(tick)
    }
    frame.current = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame.current)
  }, [target, ms])
  return value
}

const R = 88
const C = 2 * Math.PI * R

/**
 * The round dial. Scanning: a radar sweep with the share of sessions done. Finished: the overall score,
 * counted up, in its band colour. Idle: the last score, or a dash.
 */
export function Gauge({ mode, percent, score, band }: { mode: 'idle' | 'scanning' | 'done'; percent: number; score: number | null; band: Band | null }) {
  const shown = useCountUp(mode === 'done' ? score : null)
  const value = mode === 'scanning' ? percent : mode === 'done' ? shown : (score ?? 0)
  const color = mode === 'scanning' ? '#ff4a1c' : band ? BAND[band].ring : '#64748b'
  const fill = Math.max(0, Math.min(100, value)) / 100
  return (
    <div className="relative size-56 shrink-0 select-none sm:size-64" role="img"
      aria-label={mode === 'scanning' ? `Scanning, ${Math.round(percent)}% done` : score != null ? `Score ${score} of 100` : 'Not scanned yet'}>
      {mode === 'scanning' && (
        <>
          <div className="pg-ping absolute inset-3 rounded-full border border-orange-400/40" />
          <div className="pg-ping absolute inset-3 rounded-full border border-orange-400/30 [animation-delay:1.2s]" />
          <div className="absolute inset-[18px] overflow-hidden rounded-full">
            <div className="pg-sweep absolute inset-0 rounded-full"
              style={{ background: 'conic-gradient(from 0deg, transparent 0deg, transparent 280deg, rgba(255,74,28,0.05) 300deg, rgba(255,74,28,0.45) 358deg, rgba(255,160,120,0.9) 360deg)' }} />
          </div>
        </>
      )}
      <svg viewBox="0 0 200 200" className="absolute inset-0 -rotate-90">
        <circle cx="100" cy="100" r={R} fill="none" stroke="rgba(255,255,255,0.08)" strokeWidth="10" />
        <circle cx="100" cy="100" r={R - 16} fill="none" stroke="rgba(255,255,255,0.06)" strokeWidth="1" strokeDasharray="2 6" />
        <circle cx="100" cy="100" r={R} fill="none" stroke={color} strokeWidth="10" strokeLinecap="round"
          strokeDasharray={C} strokeDashoffset={C * (1 - fill)}
          style={{ transition: mode === 'done' ? 'none' : 'stroke-dashoffset 600ms ease, stroke 300ms', filter: `drop-shadow(0 0 6px ${color}88)` }} />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-white">
        {mode === 'scanning' ? (
          <>
            <span className="text-5xl font-semibold tabular-nums">{Math.floor(percent)}<span className="text-2xl text-white/60">%</span></span>
            <span className="pg-blink mt-1 text-xs tracking-[0.25em] text-orange-300 uppercase">Scanning</span>
          </>
        ) : score != null ? (
          <>
            <span className="text-6xl font-semibold tabular-nums">{mode === 'done' ? shown : score}</span>
            <span className={`mt-1 text-sm font-medium ${band ? BAND[band].text : 'text-white/60'}`}>{band ? BAND[band].label : ''}</span>
          </>
        ) : (
          <>
            <span className="text-6xl font-semibold text-white/30">--</span>
            <span className="mt-1 text-xs text-white/50">Not scanned yet</span>
          </>
        )}
      </div>
    </div>
  )
}
