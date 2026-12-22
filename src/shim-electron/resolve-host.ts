// `net.resolveHost` and `session.resolveHost`: the realm's `dns.lookup`, which is the browser's own name resolution.

/** As much of the realm's `dns` as is asked. */
export interface Lookup {
  lookup: (host: string, options: { all: true, family?: number }, done: (error: unknown, addresses: ReadonlyArray<{ readonly address: string, readonly family: number }>) => void) => void
}

export interface ResolvedHost { readonly endpoints: Array<{ address: string, family: 'ipv4' | 'ipv6' }> }

const failure = (): Error => new Error('net::ERR_NAME_NOT_RESOLVED')

/** The addresses of `host`, or a rejection with Chromium's name for a name that does not resolve. */
export async function resolveHost (dns: Lookup | undefined, host: unknown, options?: { readonly queryType?: unknown }): Promise<ResolvedHost> {
  if (dns === undefined) throw failure()
  const family = options?.queryType === 'A' ? 4 : options?.queryType === 'AAAA' ? 6 : undefined
  return await new Promise((resolve, reject) => {
    dns.lookup(String(host), { all: true, ...(family === undefined ? {} : { family }) }, (error, addresses) => {
      if (error != null || addresses.length === 0) reject(failure())
      else resolve({ endpoints: addresses.map((each) => ({ address: each.address, family: each.family === 6 ? 'ipv6' : 'ipv4' })) })
    })
  })
}
