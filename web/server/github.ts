import type { GitHubUser } from './routes.js'

/** OAuth code -> access token -> public profile. The token is used once here and never stored. */
export function gitHubUserFetcher(clientId: string, clientSecret: string) {
  return async (code: string, redirectUri: string): Promise<GitHubUser> => {
    const tr = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code, redirect_uri: redirectUri }),
    })
    const tok = (await tr.json()) as { access_token?: string; error?: string; error_description?: string }
    if (!tok.access_token) throw new Error(`GitHub sign-in failed: ${tok.error_description ?? tok.error ?? tr.status}`)
    const ur = await fetch('https://api.github.com/user', {
      headers: { authorization: `Bearer ${tok.access_token}`, accept: 'application/vnd.github+json', 'user-agent': 'plugin-grade' },
    })
    if (!ur.ok) throw new Error(`GitHub profile request failed: ${ur.status}`)
    const u = (await ur.json()) as GitHubUser
    return { id: u.id, login: u.login, name: u.name, avatar_url: u.avatar_url }
  }
}
