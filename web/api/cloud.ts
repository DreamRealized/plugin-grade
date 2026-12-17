import { gitHubUserFetcher } from '../server/github.js'
import { handle, type Deps } from '../server/routes.js'
import { cleanSetting } from '../server/env.js'
import { BlobStore } from '../server/store.js'

function need(name: string, minLength = 1): string {
  const v = cleanSetting(process.env[name])
  if (v.length < minLength) throw new Error(`Missing ${name}: set it with \`vercel env add ${name}\` (see web/README.md, Cloud).`)
  return v
}

let deps: Deps | null = null
function getDeps(): Deps {
  if (!deps) {
    const clientId = need('GITHUB_CLIENT_ID')
    const clientSecret = need('GITHUB_CLIENT_SECRET')
    deps = {
      store: new BlobStore(need('BLOB_READ_WRITE_TOKEN')),
      secret: need('SESSION_SECRET', 32),
      site: (cleanSetting(process.env.SITE_ORIGIN) || 'https://plugin-grade.vercel.app').replace(/\/$/, ''),
      github: { clientId, clientSecret },
      fetchGitHubUser: gitHubUserFetcher(clientId, clientSecret),
      now: () => Date.now(),
      admins: cleanSetting(process.env.ADMIN_GITHUB_IDS).split(',').map((x) => x.trim()).filter(Boolean).map((x) => `gh_${x}`),
    }
  }
  return deps
}

async function serve(req: Request): Promise<Response> {
  let d: Deps
  try {
    d = getDeps()
  } catch (e) {
    console.error(e)
    return Response.json({ error: 'Cloud saving is not set up on this deployment yet.' }, { status: 503 })
  }
  return handle(req, d)
}

export const GET = serve
export const POST = serve
export const DELETE = serve
export const PUT = serve
export const OPTIONS = serve
