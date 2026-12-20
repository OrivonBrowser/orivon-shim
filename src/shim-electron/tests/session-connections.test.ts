// `session.closeAllConnections` and `session.clearData`, as Electron's: the first closes the connections the shim's
// client holds open in that session, failing what is in flight, and resolves once they are closed; the second clears
// what the session holds, its cookies. An app that keeps a partition for a worker calls both after each job. Every
// request leaves the shim's `http` for a server on this computer.

import { afterEach, describe, expect, it } from 'vitest'
import type { ElectronModule } from '../runtime.js'
import { grantedHttp, serve, type Served } from './support/granted-http.js'
import { until } from './support/held-page.js'
import { realPage } from './support/real-page.js'

const SITE = 'http://site.test'

const servers: Served[] = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map(async (server) => { await server.close() }))
})

/**
 * A loopback server: `/slow` sends its headers and one line, and finishes only when the test lets it go; `/never`
 * answers nothing; anything else answers at once.
 */
async function server (): Promise<Served & { readonly finish: () => void }> {
  const held: Array<() => void> = []
  const made = await serve((request, response) => {
    if (request.url === '/never') return
    if (request.url !== '/slow') {
      response.end(`answer of ${String(request.url)}`)
      return
    }
    response.writeHead(200, { 'content-type': 'text/plain' })
    response.write('first line\n')
    held.push(() => { response.end('last line') })
  })
  servers.push(made)
  return { ...made, finish: () => { for (const end of held.splice(0)) end() } }
}

function app (granted: readonly Served[]): ElectronModule {
  const { electron, global } = realPage({ fetch: async () => new Response('from the site'), location: new URL(`${SITE}/index.html`) as unknown as Location })
  const { layer } = grantedHttp(granted.map((each) => `127.0.0.1:${String(each.port)}`))
  const modules: Record<string, unknown> = { http: layer.http, https: layer.https, buffer: { Buffer } }
  Object.assign(global, { __orivonElectron: { runtime: { require: (specifier: string) => modules[specifier] } } })
  return electron
}

const settle = async (promise: Promise<unknown>): Promise<unknown> => await promise.then((value) => value, (error: unknown) => error)

describe('session.closeAllConnections', () => {
  it('closes the connections the session\'s requests hold open, failing them as aborted, and resolves once they are closed', async () => {
    const remote = await server()
    const electron = app([remote])
    const worker = electron.session.fromPartition('worker')
    const errors: string[] = []
    worker.webRequest.onErrorOccurred((details: { url: string, error: string }) => { errors.push(`${details.url} ${details.error}`) })

    await expect(worker.closeAllConnections()).resolves.toBeUndefined()

    const waiting = settle(worker.fetch(`${remote.origin}/never`))
    const streaming = await worker.fetch(`${remote.origin}/slow`) as Response
    const body = settle(streaming.text())
    // A request of another session is left as it is.
    const other = electron.net.fetch(`${remote.origin}/slow`) as Promise<Response>
    // Each request is on its connection before the close: the server has read all three.
    await until('the server reads /never, and /slow of both sessions', () => remote.seen.length === 3)

    await worker.closeAllConnections()
    const failed = await waiting as TypeError & { cause?: { netError?: string } }
    expect([failed.name, failed.message, failed.cause?.netError]).toEqual(['TypeError', 'fetch failed', 'net::ERR_ABORTED'])
    expect(await body).toMatchObject({ netError: 'net::ERR_ABORTED' })
    expect(errors.sort()).toEqual([`${remote.origin}/never net::ERR_ABORTED`, `${remote.origin}/slow net::ERR_ABORTED`])

    remote.finish()
    await expect((await other).text()).resolves.toBe('first line\nlast line')
    // The session sends again afterwards.
    await expect((await worker.fetch(`${remote.origin}/again`) as Response).text()).resolves.toBe('answer of /again')
  })
})

describe('session.clearData', () => {
  it('clears the session\'s cookies, all of them or those of the origins it names, and leaves every other session\'s', async () => {
    const electron = app([])
    const worker = electron.session.fromPartition('worker')
    const set = async (session: typeof worker, url: string, name: string, domain?: string): Promise<void> => {
      await session.cookies.set({ url, name, value: '1', ...(domain === undefined ? {} : { domain }) })
    }
    const names = async (session: typeof worker): Promise<string[]> => (await session.cookies.get({}) as Array<{ name: string }>).map((cookie) => cookie.name).sort()
    await set(worker, 'https://www.example.com', 'host')
    await set(worker, 'https://www.example.com', 'wide', 'example.com')
    await set(worker, 'https://other.test', 'other')
    await set(electron.session.defaultSession, 'https://www.example.com', 'kept')

    // A data type the session holds none of here clears nothing.
    await worker.clearData({ dataTypes: ['localStorage', 'cache'] })
    expect(await names(worker)).toEqual(['host', 'other', 'wide'])

    await worker.clearData({ excludeOrigins: ['https://other.test'] })
    expect(await names(worker)).toEqual(['other'])
    await set(worker, 'https://www.example.com', 'host')
    await worker.clearData({ dataTypes: ['cookies'], origins: ['https://other.test'] })
    expect(await names(worker)).toEqual(['host'])
    await worker.clearData()
    expect(await names(worker)).toEqual([])
    expect(await names(electron.session.defaultSession)).toEqual(['kept'])

    expect(() => worker.clearData({ origins: ['https://a.test'], excludeOrigins: ['https://b.test'] })).toThrow("Cannot provide both 'origins' and 'excludeOrigins'")
  })
})
