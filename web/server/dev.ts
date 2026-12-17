/**
 * Local stand-in for the Vercel deployment: serves dist/ and the cloud API with an in-memory store and a fake
 * GitHub sign-in (no network). Open http://plugin-grade.localhost:8791 so the page counts as the hosted copy.
 *   npx tsx server/dev.ts
 */
import { createReadStream, existsSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join, normalize } from 'node:path'
import { handle } from './routes.js'
import { MemoryStore } from './store.js'

const PORT = Number(process.env.PORT ?? 8791)
const SITE = `http://plugin-grade.localhost:${PORT}`
const DIST = join(import.meta.dirname, '..', 'dist')
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2' }
const store = new MemoryStore()
const deps = {
  store, secret: 'dev-only-secret-0123456789abcdef0123', site: SITE, github: { clientId: 'dev', clientSecret: 'dev' },
  fetchGitHubUser: async () => ({ id: 1, login: 'dev-user', name: 'Dev User', avatar_url: '' }),
  now: () => Date.now(),
}

createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', SITE)
  if (url.pathname.startsWith('/api/')) {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const headers = new Headers()
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v)
    const r = await handle(new Request(url, { method: req.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined }), deps)
    // Skip GitHub: send the browser straight back to the callback with a fake code.
    let location = r.headers.get('location')
    if (location?.startsWith('https://github.com/login/oauth/authorize')) {
      const state = new URL(location).searchParams.get('state')
      location = `${SITE}/api/auth/callback?code=dev&state=${state}`
    }
    const out: Record<string, string | string[]> = {}
    r.headers.forEach((v, k) => { if (k !== 'set-cookie') out[k] = v })
    const cookies = r.headers.getSetCookie().map((c) => c.replace('; Secure', '')) // plain http here
    if (cookies.length) out['set-cookie'] = cookies
    if (location) out.location = location
    res.writeHead(r.status, out)
    res.end(Buffer.from(await r.arrayBuffer()))
    return
  }
  let file = normalize(join(DIST, url.pathname))
  if (!file.startsWith(DIST) || !existsSync(file) || statSync(file).isDirectory()) file = join(DIST, 'index.html')
  res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' })
  createReadStream(file).pipe(res)
}).listen(PORT, '127.0.0.1', () => console.log(`cloud dev on ${SITE}`))
