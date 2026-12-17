import { createHmac, timingSafeEqual } from 'node:crypto'

/** A signed, expiring value for a cookie: base64url(JSON) "." base64url(HMAC-SHA256). */
export function sign(payload: Record<string, unknown> & { exp: number }, secret: string): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${body}.${mac(body, secret)}`
}

export function verify<T extends { exp: number }>(token: string | undefined, secret: string, nowSec: number): T | null {
  if (!token) return null
  const dot = token.indexOf('.')
  if (dot <= 0) return null
  const body = token.slice(0, dot)
  const got = Buffer.from(token.slice(dot + 1), 'base64url')
  const want = Buffer.from(mac(body, secret), 'base64url')
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null
  try {
    const v = JSON.parse(Buffer.from(body, 'base64url').toString()) as T
    return typeof v.exp === 'number' && v.exp > nowSec ? v : null
  } catch {
    return null
  }
}

function mac(body: string, secret: string) {
  return createHmac('sha256', secret).update(body).digest('base64url')
}

export function readCookie(header: string | null, name: string): string | undefined {
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=')
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim()
  }
  return undefined
}

export function cookie(name: string, value: string, maxAge: number, path = '/') {
  return `${name}=${value}; Path=${path}; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`
}
