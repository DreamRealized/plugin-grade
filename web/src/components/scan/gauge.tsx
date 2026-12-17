import { useEffect, useRef, useState } from 'react'
import { BAND } from '@/lib/grade'
import type { Band } from '@/lib/types'

const reduced = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

/** Counts from 0 up to `target` once per new target (skips the animation for reduced motion). */
export function useCountUp(target: number | null, ms = 1400) {
  const [value, setValue] = useState(target ?? 0)
  const frame = useRef(0)
  useEffect(() => {
    if (target == null) return
    if (reduced()) {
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

/**
 * The finished score arrives like a decrypted readout: random digits for a moment, then a count-up.
 * Returns the text to show and whether it has settled.
 */
export function useDecode(target: number | null, scrambleMs = 650, countMs = 1100) {
  const [text, setText] = useState(target == null ? '--' : String(target))
  const [settled, setSettled] = useState(true)
  const frame = useRef(0)
  useEffect(() => {
    if (target == null) {
      setText('--')
      return
    }
    if (reduced()) {
      setText(String(target))
      setSettled(true)
      return
    }
    setSettled(false)
    const digits = String(target).length
    const start = performance.now()
    let last = 0
    const tick = (now: number) => {
      const t = now - start
      if (t < scrambleMs) {
        if (now - last > 45) {
          last = now
          setText(Array.from({ length: digits }, () => Math.floor(Math.random() * 10)).join(''))
        }
      } else {
        const k = Math.min(1, (t - scrambleMs) / countMs)
        setText(String(Math.round(target * (1 - Math.pow(1 - k, 3)))))
        if (k >= 1) {
          setSettled(true)
          return
        }
      }
      frame.current = requestAnimationFrame(tick)
    }
    frame.current = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame.current)
  }, [target, scrambleMs, countMs])
  return { text, settled }
}

type Blip = { id: number; x: number; y: number }

/** A short-lived dot on the radar each time another session finishes. */
function useBlips(count: number, active: boolean) {
  const [blips, setBlips] = useState<Blip[]>([])
  const prev = useRef(count)
  const seq = useRef(0)
  useEffect(() => {
    const added = count - prev.current
    prev.current = count
    if (!active || added <= 0 || reduced()) return
    const fresh = Array.from({ length: Math.min(added, 4) }, () => {
      const a = Math.random() * Math.PI * 2
      const r = 18 + Math.random() * 26 // % of the dial, inside the sweep
      return { id: ++seq.current, x: 50 + r * Math.cos(a), y: 50 + r * Math.sin(a) }
    })
    setBlips((b) => [...b, ...fresh].slice(-12))
    const ids = new Set(fresh.map((f) => f.id))
    const t = setTimeout(() => setBlips((b) => b.filter((x) => !ids.has(x.id))), 1700)
    return () => clearTimeout(t)
  }, [count, active])
  return blips
}

const R = 84
const C = 2 * Math.PI * R
const TICKS = 72

/**
 * The round dial. Scanning: tick ring filling up, a radar sweep with a blip per finished session, rings turning
 * both ways. Finished: the overall score decoded then counted up, in its band colour, with a shockwave.
 * Idle: the last score, or a dash.
 */
export function Gauge({ mode, percent, score, band, sessions = 0 }: {
  mode: 'idle' | 'scanning' | 'done'
  percent: number
  score: number | null
  band: Band | null
  /** sessions finished so far, for the radar blips */
  sessions?: number
}) {
  const decoded = useDecode(mode === 'done' ? score : null)
  const blips = useBlips(sessions, mode === 'scanning')
  const value = mode === 'scanning' ? percent : mode === 'done' ? Number(decoded.text) || 0 : (score ?? 0)
  const color = mode === 'scanning' ? '#ff4a1c' : band ? BAND[band].ring : '#64748b'
  const fill = Math.max(0, Math.min(100, value)) / 100
  const lit = Math.round(fill * TICKS)
  const head = fill * 2 * Math.PI - Math.PI / 2
  const hx = 110 + R * Math.cos(head)
  const hy = 110 + R * Math.sin(head)
  const big = mode === 'done' ? decoded.text : score != null ? String(score) : '--'
  return (
    <div className="relative size-60 shrink-0 select-none sm:size-68" role="img"
      aria-label={mode === 'scanning' ? `Scanning, ${Math.round(percent)}% done` : score != null ? `Score ${score} of 100` : 'Not scanned yet'}>
      {/* soft halo in the current colour */}
      <div className="pg-glow absolute inset-6 rounded-full blur-2xl" style={{ background: `radial-gradient(circle, ${color}55, transparent 70%)` }} />
      {mode === 'scanning' && (
        <>
          <div className="pg-ping absolute inset-5 rounded-full border border-orange-400/40" />
          <div className="pg-ping absolute inset-5 rounded-full border border-orange-400/30 [animation-delay:1.2s]" />
          <div className="absolute inset-[22%] overflow-hidden rounded-full">
            <div className="pg-sweep absolute inset-0 rounded-full"
              style={{ background: 'conic-gradient(from 0deg, transparent 0deg, transparent 270deg, rgba(255,74,28,0.04) 290deg, rgba(255,74,28,0.4) 357deg, rgba(255,190,150,0.95) 360deg)' }} />
          </div>
          {blips.map((b) => (
            <span key={b.id} className="pg-blip absolute size-2 rounded-full bg-orange-200 shadow-[0_0_10px_3px_rgba(255,120,60,0.8)]"
              style={{ left: `${b.x}%`, top: `${b.y}%` }} />
          ))}
        </>
      )}
      {mode === 'done' && score != null && (
        <>
          <div key={`s1-${score}`} className="pg-shock absolute inset-4 rounded-full border-2" style={{ borderColor: color }} />
          <div key={`s2-${score}`} className="pg-shock absolute inset-4 rounded-full border [animation-delay:0.25s]" style={{ borderColor: color }} />
        </>
      )}
      <svg viewBox="0 0 220 220" className="absolute inset-0 -rotate-90 overflow-visible">
        {/* outer tick ring: lit up to the progress */}
        <g>
          {Array.from({ length: TICKS }, (_, i) => {
            const a = (i / TICKS) * 2 * Math.PI
            const major = i % 6 === 0
            const r1 = 104
            const r2 = major ? 96 : 99
            const on = i < lit
            return (
              <line key={i} x1={110 + r1 * Math.cos(a)} y1={110 + r1 * Math.sin(a)} x2={110 + r2 * Math.cos(a)} y2={110 + r2 * Math.sin(a)}
                stroke={on ? color : 'rgba(255,255,255,0.14)'} strokeWidth={major ? 1.6 : 1} strokeLinecap="round"
                style={{ transition: 'stroke 300ms', filter: on ? `drop-shadow(0 0 2px ${color})` : undefined }} />
            )
          })}
        </g>
        {/* turning rings */}
        <circle className={mode === 'scanning' ? 'pg-spin-fast' : 'pg-spin'} cx="110" cy="110" r="110" fill="none" stroke="rgba(255,255,255,0.18)" strokeWidth="0.8" strokeDasharray="2 10 30 10" />
        <circle className="pg-spin-rev" cx="110" cy="110" r={R - 18} fill="none" stroke={mode === 'scanning' ? 'rgba(255,140,90,0.35)' : 'rgba(255,255,255,0.10)'} strokeWidth="1.4" strokeDasharray="36 18 4 18" />
        <circle cx="110" cy="110" r={R - 26} fill="none" stroke="rgba(255,255,255,0.06)" strokeWidth="1" strokeDasharray="1 4" />
        {/* progress arc */}
        <circle cx="110" cy="110" r={R} fill="none" stroke="rgba(255,255,255,0.07)" strokeWidth="9" />
        <circle cx="110" cy="110" r={R} fill="none" stroke={color} strokeWidth="9" strokeLinecap="round"
          strokeDasharray={C} strokeDashoffset={C * (1 - fill)}
          style={{ transition: mode === 'done' ? 'none' : 'stroke-dashoffset 600ms ease, stroke 300ms', filter: `drop-shadow(0 0 6px ${color}aa)` }} />
        {fill > 0.005 && (
          <g>
            <circle cx={hx} cy={hy} r="9" fill={color} opacity="0.25" className="pg-glow" />
            <circle cx={hx} cy={hy} r="4.5" fill="#fff" style={{ filter: `drop-shadow(0 0 6px ${color})` }} />
          </g>
        )}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-white">
        {mode === 'scanning' ? (
          <>
            <span className="font-mono text-[10px] tracking-[0.3em] text-white/40">PROGRESS</span>
            <span className="text-5xl font-semibold tabular-nums">{Math.floor(percent)}<span className="text-2xl text-white/60">%</span></span>
            <span className="pg-blink mt-1 font-mono text-[11px] tracking-[0.3em] text-orange-300 uppercase">Scanning</span>
          </>
        ) : score != null ? (
          <>
            <span className="font-mono text-[10px] tracking-[0.3em] text-white/40">{mode === 'done' && !decoded.settled ? 'DECODING' : 'SCORE / 100'}</span>
            <span className={`text-6xl font-semibold tabular-nums ${mode === 'done' && !decoded.settled ? 'pg-glitch' : ''}`}>{big}</span>
            <span className={`mt-1 text-sm font-medium tracking-wide ${band ? BAND[band].text : 'text-white/60'}`}>{band ? BAND[band].label : ''}</span>
          </>
        ) : (
          <>
            <span className="text-6xl font-semibold text-white/30">--</span>
            <span className="mt-1 font-mono text-[11px] tracking-[0.2em] text-white/50 uppercase">Not scanned</span>
          </>
        )}
      </div>
    </div>
  )
}
