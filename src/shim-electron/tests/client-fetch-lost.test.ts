// An answer whose connection is lost, or whose request is aborted, between its headers and the reading of its body
// (`client-fetch.ts`): the body says so rather than staying open.

import { afterEach, describe, expect, it } from 'vitest'
import { clientFetch, type ClientOptions } from '../client-fetch.js'
import { grantedHttp, serve, type Served } from './support/granted-http.js'

const servers: Served[] = []
afterEach(async () => { await Promise.all(servers.splice(0).map(async (server) => { await server.close() })) })

const wait = async (ms: number): Promise<void> => { await new Promise((resolve) => { setTimeout(resolve, ms) }) }

/** Reads an answer whose store takes a while to keep it, during which `meanwhile` runs. */
async function read (meanwhile: (cut: () => void, abort: AbortController) => void, whole = false): Promise<string> {
  let cut = (): void => {}
  const server = await serve((_request, response) => {
    cut = () => { response.socket?.destroy() }
    response.writeHead(200, { 'content-length': '4' })
    if (whole) response.end('body')
    else response.write('bo')
  })
  servers.push(server)
  const { layer } = grantedHttp([`127.0.0.1:${String(server.port)}`])
  const abort = new AbortController()
  const access = { header: async () => '', keep: async () => { meanwhile(cut, abort); await wait(100) } }
  const options = { node: layer, access, userAgent: '', classes: globalThis, page: false } as unknown as ClientOptions
  const response = await clientFetch(options, new URL(server.origin), new Request(server.origin, { signal: abort.signal }))
  return await response.text()
}

describe('the body of an answer', () => {
  it('fails once its connection was lost before it was read', async () => {
    await expect(read((cut) => { cut() })).rejects.toThrow()
  })

  it('fails with the signal\'s reason once the request was aborted before it was read', async () => {
    await expect(read((_cut, abort) => { abort.abort(new Error('stopped')) })).rejects.toThrow('stopped')
  })

  it('is read whole when nothing happens', async () => {
    await expect(read(() => {}, true)).resolves.toBe('body')
  })
})
