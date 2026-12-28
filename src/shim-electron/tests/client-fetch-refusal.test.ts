// Which refused requests the browser may make in the shim's place (`client-fetch.ts`): an element's load that the
// manifest refused is handed to the browser only where the browser would send it the same way.

import { afterEach, describe, expect, it } from 'vitest'
import { clientFetch, isNotTheBrowsers, type ClientOptions } from '../client-fetch.js'
import { grantedHttp, serve, type Served } from './support/granted-http.js'

const servers: Served[] = []
afterEach(async () => { await Promise.all(servers.splice(0).map(async (server) => { await server.close() })) })

async function refusal (url: string, given: Partial<ClientOptions> = {}): Promise<unknown> {
  const { layer } = grantedHttp(servers.map((each) => `127.0.0.1:${String(each.port)}`))
  return await clientFetch({ node: layer, access: undefined, userAgent: '', classes: globalThis, page: false, ...given }, new URL(url), new Request(url)).catch((error: unknown) => error)
}

describe('a request the manifest refuses', () => {
  const refused = 'http://127.0.0.1:3/x'

  it('is the browser\'s to make at the address it was asked for', async () => {
    const error = await refusal(refused)
    expect((error as { cause?: { code?: string } }).cause?.code).toBe('EACCES')
    expect(isNotTheBrowsers(error)).toBe(false)
  })

  it('is not, after a redirect, a hook\'s among them, or where the session\'s proxy takes the address', async () => {
    const other = await serve((_request, response) => { response.writeHead(302, { location: refused }); response.end() })
    servers.push(other)
    const trip = { beforeRequest: async ({ url }: { url: URL }) => url.port === '2' ? new URL(refused) : undefined, beforeRedirect: () => {}, beforeSendHeaders: async (_: unknown, headers: unknown) => headers, sendHeaders: () => {}, errorOccurred: () => {} }
    const hooks = { hooks: { trip: () => trip } as never, asker: { resourceType: 'image' } as const }
    const proxy = { applies: () => true, through: async () => { throw Object.assign(new Error('refused'), { code: 'EACCES' }) } } as never
    for (const error of [await refusal(other.origin), await refusal('http://127.0.0.1:2/y', { hooks }), await refusal(refused, { proxy })]) {
      expect(isNotTheBrowsers(error)).toBe(true)
    }
  })
})
