// A request to a port every browser refuses (`bad-ports.ts`) is not sent, whichever way it came to that address.

import { afterEach, describe, expect, it } from 'vitest'
import { clientFetch } from '../client-fetch.js'
import { grantedHttp, serve, type Served } from './support/granted-http.js'

const servers: Served[] = []
afterEach(async () => { await Promise.all(servers.splice(0).map(async (server) => { await server.close() })) })

async function ask (url: string, granted: string[] = []): Promise<unknown> {
  const { layer } = grantedHttp(['127.0.0.1:6667', '127.0.0.1:25', ...granted])
  return await clientFetch({ node: layer, access: undefined, userAgent: '', classes: globalThis, page: false }, new URL(url), new Request(url)).catch((error: unknown) => error)
}

const why = (error: unknown): unknown => (error as { cause?: { netError?: string } }).cause?.netError

describe('a port no browser sends a request to', () => {
  it('is refused at the first address', async () => {
    expect(why(await ask('http://127.0.0.1:6667/'))).toBe('net::ERR_UNSAFE_PORT')
    expect(why(await ask('https://127.0.0.1:25/'))).toBe('net::ERR_UNSAFE_PORT')
  })

  it('is refused where a redirect leads', async () => {
    const server = await serve((_request, response) => { response.writeHead(307, { location: 'http://127.0.0.1:6667/' }); response.end() })
    servers.push(server)
    expect(why(await ask(server.origin, [`127.0.0.1:${String(server.port)}`]))).toBe('net::ERR_UNSAFE_PORT')
  })

  it('leaves any other port as it was', async () => {
    const server = await serve((_request, response) => { response.end('ok') })
    servers.push(server)
    const answer = await ask(server.origin, [`127.0.0.1:${String(server.port)}`]) as Response
    expect(await answer.text()).toBe('ok')
  })
})
