import { useEffect, useState } from 'react'
import type { Band, PublicReport } from './types'

/** Cloud saving lives on the hosted page; the copy served by `pgrade serve` on this computer links there. */
export const HOSTED = 'https://plugin-grade.vercel.app'
export const cloudHere = !['127.0.0.1', 'localhost', '[::1]'].includes(window.location.hostname)

export type CloudUser = { uid: string; login: string; name: string; avatar: string; admin?: boolean }
export type CloudRun = {
  id: string
  target: string
  version: string
  overall: number | null
  band: Band | null
  models: string[]
  started: string
  uploaded_at: string
  share: string | null
}

export class CloudError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  let r: Response
  try {
    r = await fetch(`/api/${path}`, { credentials: 'same-origin', ...init })
  } catch (e) {
    throw new CloudError(0, `Could not reach the cloud: ${e instanceof Error ? e.message : String(e)}`)
  }
  if (r.status === 204) return undefined as T
  const body = (await r.json().catch(() => ({}))) as { error?: string }
  if (!r.ok) throw new CloudError(r.status, body.error ?? `Cloud request failed (${r.status})`)
  return body as T
}

const send = (method: string, body?: unknown): RequestInit =>
  body === undefined ? { method } : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }

export const cloud = {
  async me(): Promise<CloudUser | null> {
    try {
      return await api<CloudUser>('me')
    } catch (e) {
      if (e instanceof CloudError && e.status === 401) return null
      throw e
    }
  },
  signInUrl: (next = hereWithoutSignInNote()) => `/api/auth/github?next=${encodeURIComponent(next)}`,
  signOut: () => api<void>('auth/logout', send('POST')),
  upload: (report: PublicReport) => api<{ id: string }>('runs', send('POST', report)),
  list: () => api<{ runs: CloudRun[] }>('runs'),
  get: (id: string) => api<{ id: string; report: PublicReport; uploaded_at: string; share: string | null }>(`runs/${id}`),
  remove: (id: string) => api<void>(`runs/${id}`, send('DELETE')),
  share: (id: string) => api<{ token: string; url: string }>(`runs/${id}/share`, send('POST')),
  unshare: (id: string) => api<void>(`runs/${id}/share`, send('DELETE')),
  shared: (token: string) => api<{ report: PublicReport; uploaded_at: string }>(`shared/${token}`),
  stats: (days = 14) => api<AdminStats>(`admin/stats?days=${days}`),
}

export type AdminDay = { date: string; counts: Record<string, number>; dims: Record<string, Record<string, number>>; sums: Record<string, Record<string, number>>; users: number }
export type AdminPlugin = { target: string; best: number | null; latest: number | null; band: Band | null; scans: number; savers: number; models: string[]; updated: string }
export type AdminStats = { days: AdminDay[]; plugins: AdminPlugin[] }

/** The signed-in GitHub account, shared by every component on the page. */
type MeState = { user: CloudUser | null; loading: boolean; error: string | null }
let meState: MeState = { user: null, loading: cloudHere, error: null }
const listeners = new Set<(s: MeState) => void>()
let started = false
function setMe(s: MeState) {
  meState = s
  listeners.forEach((l) => l(s))
}
export function refreshMe() {
  if (!cloudHere) return
  setMe({ ...meState, loading: true, error: null })
  cloud.me().then(
    (user) => setMe({ user, loading: false, error: null }),
    (e: unknown) => {
      console.error('cloud: could not read the signed-in account', e)
      setMe({ user: null, loading: false, error: e instanceof Error ? e.message : String(e) })
    },
  )
}
export function useCloudUser() {
  const [s, set] = useState(meState)
  useEffect(() => {
    listeners.add(set)
    if (!started) {
      started = true
      refreshMe()
    }
    return () => void listeners.delete(set)
  }, [])
  return {
    ...s,
    signOut: async () => {
      await cloud.signOut()
      setMe({ user: null, loading: false, error: null })
    },
  }
}

/** This page's path, minus the one-off ?signin= note, so signing in does not bring the note back. */
function hereWithoutSignInNote() {
  const q = new URLSearchParams(window.location.search)
  q.delete('signin')
  const rest = q.toString()
  return window.location.pathname + (rest ? `?${rest}` : '')
}

/** Remember a save the user asked for before signing in, so it happens on return. */
const PENDING = 'plugin-grade.save-after-sign-in'
export const pendingSave = {
  set: (run: string) => sessionStorage.setItem(PENDING, run),
  take: (run: string) => {
    if (sessionStorage.getItem(PENDING) !== run) return false
    sessionStorage.removeItem(PENDING)
    return true
  },
}
