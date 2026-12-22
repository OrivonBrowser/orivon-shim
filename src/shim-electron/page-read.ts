// The bytes behind an address, as a page of the app can get them: its own `fetch` (the site's files, `data:`, `blob:`
// and what CORS lets it read), and then the app's own network (`session.fetch`, which reads another origin under the
// site's network permission). `savePage` and `copyImageAt` read through this.

export interface ReadResource {
  readonly bytes: Uint8Array
  /** The media type of the answer, without its parameters; `''` when it names none. */
  readonly type: string
}

export interface ReadDeps {
  /** The fetch of the page whose addresses are read. */
  readonly page?: ((url: string, init?: RequestInit) => Promise<Response>) | undefined
  /** The shim's own network, which answers for what the page may not read. */
  readonly network?: ((url: string) => Promise<Response>) | undefined
}

export type ReadAddress = (url: string) => Promise<ReadResource | null>

async function answered (response: Response): Promise<ReadResource | null> {
  if (!response.ok) return null
  const type = (response.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? ''
  return { bytes: new Uint8Array(await response.arrayBuffer()), type }
}

/** A reader that asks each address once; `null` where neither the page nor the app may read it. */
export function createReader (deps: ReadDeps): ReadAddress {
  const seen = new Map<string, Promise<ReadResource | null>>()
  const once = async (url: string): Promise<ReadResource | null> => {
    for (const ask of [deps.page === undefined ? undefined : async () => await deps.page?.(url, { cache: 'force-cache' }) as Response, deps.network === undefined ? undefined : async () => await deps.network?.(url) as Response]) {
      if (ask === undefined) continue
      try {
        const got = await answered(await ask())
        if (got !== null) return got
      } catch {}
    }
    return null
  }
  return async (url) => {
    let found = seen.get(url)
    if (found === undefined) seen.set(url, found = once(url))
    return await found
  }
}
