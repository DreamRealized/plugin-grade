import { BlobPreconditionFailedError, del, get, put } from '@vercel/blob'

export class Conflict extends Error {}

/** JSON documents by path, with conditional writes so concurrent updates of one index cannot lose entries. */
export interface Store {
  getJSON<T>(path: string): Promise<{ value: T; etag: string } | null>
  /** ifMatch: the etag read earlier ('' = must not exist yet). Throws Conflict when it changed. */
  putJSON(path: string, value: unknown, ifMatch?: string): Promise<void>
  del(paths: string[]): Promise<void>
}

export class MemoryStore implements Store {
  private docs = new Map<string, { body: string; etag: string }>()
  private n = 0
  async getJSON<T>(path: string) {
    const d = this.docs.get(path)
    return d ? { value: JSON.parse(d.body) as T, etag: d.etag } : null
  }
  async putJSON(path: string, value: unknown, ifMatch?: string) {
    const cur = this.docs.get(path)
    if (ifMatch !== undefined && (cur?.etag ?? '') !== ifMatch) throw new Conflict(path)
    this.docs.set(path, { body: JSON.stringify(value), etag: `e${++this.n}` })
  }
  async del(paths: string[]) {
    for (const p of paths) this.docs.delete(p)
  }
  paths() {
    return [...this.docs.keys()]
  }
}

/** Vercel Blob, private store: nothing is readable without the server's token. */
export class BlobStore implements Store {
  constructor(private token: string) {}
  async getJSON<T>(path: string) {
    const r = await get(path, { access: 'private', token: this.token, useCache: false })
    if (!r || r.statusCode !== 200) return null
    const text = await new Response(r.stream).text()
    return { value: JSON.parse(text) as T, etag: r.blob.etag }
  }
  async putJSON(path: string, value: unknown, ifMatch?: string) {
    try {
      await put(path, JSON.stringify(value), {
        access: 'private', token: this.token, contentType: 'application/json', addRandomSuffix: false,
        allowOverwrite: ifMatch !== '', ...(ifMatch ? { ifMatch } : {}),
      })
    } catch (e) {
      if (e instanceof BlobPreconditionFailedError) throw new Conflict(path)
      // allowOverwrite:false on an existing path: someone created it first
      if (ifMatch === '' && e instanceof Error && /already exists/i.test(e.message)) throw new Conflict(path)
      throw e
    }
  }
  async del(paths: string[]) {
    if (paths.length) await del(paths, { token: this.token })
  }
}
