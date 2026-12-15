// An http server listened, closed and listened for again on one port in one turn: a page that runs a server from a
// React component's effect, under React's Strict Mode, which runs the effect, its cleanup and the effect again. Each
// expected order is what Node 24 (24.11.1 and 24.22.2, Linux) did with the same calls on real ports.
// The broker is tests/support/fake-port-broker.ts, installed as `orivon.net`, so the server is the one a page gets
// from `http.createServer`.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createFakePortBroker, type FakePortBroker } from '../../tests/support/fake-port-broker.js'
import { createFakeTcpSocket, type FakeTcpSocket } from '../../tests/support/fake-tcp-socket.js'

afterEach(() => {
  delete (globalThis as { orivon?: Orivon }).orivon
  vi.resetModules()
})

function install (): FakePortBroker {
  const broker = createFakePortBroker()
  ;(globalThis as { orivon?: Orivon }).orivon = { net: { listen: broker.listen, listenSecure: broker.listen } } as unknown as Orivon
  return broker
}

function wrote (client: FakeTcpSocket): string {
  return client.written.map((chunk) => new TextDecoder().decode(chunk)).join('')
}

/** Sends one request to the listener holding `port` and returns the connection, to read its answer. */
function request (broker: FakePortBroker, port: number, path: string, extra = ''): FakeTcpSocket {
  const client = createFakeTcpSocket({ localPort: port })
  broker.listener(port)?.deliver(client.socket)
  client.push(new TextEncoder().encode(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n${extra}\r\n`))
  return client
}

function watch (seen: string[], name: string, server: { on: (event: string, listener: (error?: { code?: string }) => void) => unknown }): void {
  for (const event of ['listening', 'close', 'error']) {
    server.on(event, (error) => seen.push(event === 'error' ? `${name} error ${String(error?.code)}` : `${name} ${event}`))
  }
}

describe('http.createServer: listen, close, listen on one port', () => {
  it('runs a server from a React effect under Strict Mode: effect, cleanup, effect in one turn, and the second server answers', async () => {
    const broker = install()
    const http = (await import('../http.js')).default
    const seen: string[] = []
    let url = ''

    // The effect: create, listen with a callback that shows the address, and close in the cleanup.
    const effect = (name: string): (() => void) => {
      const server = http.createServer((request, response) => {
        seen.push(`${name} request ${String(request.url)}`)
        response.end(`Hello. You asked for ${String(request.url)}`)
      })
      watch(seen, name, server)
      server.listen(8080, '127.0.0.1', () => { seen.push(`${name} listen-callback`); url = 'http://127.0.0.1:8080' })
      return () => {
        server.close()
      }
    }
    const cleanup = effect('s1')
    cleanup()
    const cleanupAgain = effect('s2')

    await vi.waitFor(() => expect(seen.some((line) => line === 's2 listening' || line.startsWith('s2 error'))).toBe(true))
    expect(url).toBe('http://127.0.0.1:8080')
    const client = request(broker, 8080, '/hello')
    await vi.waitFor(() => expect(wrote(client)).toContain('Hello. You asked for /hello'))
    expect(wrote(client)).toMatch(/^HTTP\/1\.1 200 OK\r\n/)

    expect(seen).toEqual(['s1 close', 's2 listening', 's2 listen-callback', 's2 request /hello'])
    cleanupAgain()
  })

  it('listens again after a close that closes an idle keep-alive connection first', async () => {
    const broker = install()
    const http = (await import('../http.js')).default
    const seen: string[] = []
    const first = http.createServer((_request, response) => { response.end('one') })
    const second = http.createServer((_request, response) => { response.end('two') })
    watch(seen, 's1', first)
    watch(seen, 's2', second)
    await new Promise<void>((resolve) => { first.listen(8080, '127.0.0.1', resolve) })
    const kept = request(broker, 8080, '/')
    await vi.waitFor(() => expect(wrote(kept)).toContain('one'))
    seen.push('-- s1 answered, keep-alive connection idle')

    first.close((error?: Error & { code?: string }) => seen.push(`s1 close-callback ${error?.code ?? 'undefined'}`))
    second.listen(8080, '127.0.0.1', () => seen.push('s2 listen-callback'))
    await vi.waitFor(() => expect(seen.some((line) => line === 's2 listening' || line.startsWith('s2 error'))).toBe(true))
    const client = request(broker, 8080, '/')
    await vi.waitFor(() => expect(wrote(client)).toContain('two'))

    expect(seen).toEqual(['s1 listening', '-- s1 answered, keep-alive connection idle', 's1 close', 's1 close-callback undefined', 's2 listening', 's2 listen-callback'])
    second.close()
  })

  it('listens again once a request in flight has been answered, where Node listens at once', async () => {
    // Node: s2 listens at once and s1 closes after its answer, since Node frees the port when close() is called.
    // Here the port is freed when the last request ends (close() would end them otherwise), so s2 listens then.
    const broker = install()
    const http = (await import('../http.js')).default
    const seen: string[] = []
    let finish = (): void => {}
    const first = http.createServer((_request, response) => { seen.push('s1 request'); finish = () => { response.end('one') } })
    const second = http.createServer((_request, response) => { response.end('two') })
    watch(seen, 's1', first)
    watch(seen, 's2', second)
    await new Promise<void>((resolve) => { first.listen(8080, '127.0.0.1', resolve) })
    const slow = request(broker, 8080, '/')
    await vi.waitFor(() => expect(seen).toContain('s1 request'))

    first.close()
    second.listen(8080, '127.0.0.1')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(seen).toEqual(['s1 listening', 's1 request'])
    finish()
    await vi.waitFor(() => expect(wrote(slow)).toContain('one'))
    await vi.waitFor(() => expect(seen.some((line) => line === 's2 listening' || line.startsWith('s2 error'))).toBe(true))

    expect(seen).toEqual(['s1 listening', 's1 request', 's1 close', 's2 listening'])
    second.close()
  })
})

describe('a listen that waits for a request of the closed server', () => {
  /** The first server answers nothing until `finish` is called, as an event stream does; the second listens on its port. */
  async function waiting (): Promise<{ finish: () => void, second: { close: () => unknown }, seen: string[], client: FakeTcpSocket }> {
    const broker = install()
    const http = (await import('../http.js')).default
    const seen: string[] = []
    let finish = (): void => {}
    const first = http.createServer((_request, response) => { seen.push('s1 request'); finish = () => { response.end('one') } })
    const second = http.createServer((_request, response) => { response.end('two') })
    watch(seen, 's1', first)
    watch(seen, 's2', second)
    first.listen(8080, '127.0.0.1')
    await vi.advanceTimersByTimeAsync(10)
    const client = request(broker, 8080, '/events')
    await vi.advanceTimersByTimeAsync(10)
    expect(seen).toContain('s1 request')
    first.close()
    second.listen(8080, '127.0.0.1')
    return { finish: () => { finish() }, second, seen, client }
  }

  it('says so once, after a few seconds, naming the port, and goes on waiting', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { finish, second, seen, client } = await waiting()
      await vi.advanceTimersByTimeAsync(2900)
      expect(warn).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(200)
      expect(warn).toHaveBeenCalledTimes(1)
      const message = String(warn.mock.calls[0]?.[0])
      expect(message).toContain('a listen on TCP port 8080 has waited 3 seconds for the server that held it to let go of it')
      expect(message).toContain('A request of that server is still open')
      expect(message).toContain('closeAllConnections()')
      await vi.advanceTimersByTimeAsync(30_000)
      expect(warn).toHaveBeenCalledTimes(1)
      expect(seen).not.toContain('s2 listening')
      // The wait itself is as it was: the second server listens once the request ends.
      finish()
      await vi.advanceTimersByTimeAsync(10)
      expect(wrote(client)).toContain('one')
      expect(seen).toContain('s2 listening')
      expect(warn).toHaveBeenCalledTimes(1)
      second.close()
    } finally {
      vi.useRealTimers()
      warn.mockRestore()
    }
  })

  it('says nothing when the request ends within the few seconds', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { finish, second, seen } = await waiting()
      await vi.advanceTimersByTimeAsync(1000)
      finish()
      await vi.advanceTimersByTimeAsync(10)
      expect(seen).toContain('s2 listening')
      await vi.advanceTimersByTimeAsync(60_000)
      expect(warn).not.toHaveBeenCalled()
      second.close()
    } finally {
      vi.useRealTimers()
      warn.mockRestore()
    }
  })
})

describe('https.createServer: listen, close, listen on one port', () => {
  it('ends with the second server listening, through the secure listener', async () => {
    const broker = install()
    const https = (await import('../https.js')).default
    const seen: string[] = []
    const first = https.createServer({ cert: 'C', key: 'K' })
    const second = https.createServer({ cert: 'C', key: 'K' })
    watch(seen, 's1', first)
    watch(seen, 's2', second)
    first.listen(8443, '127.0.0.1')
    first.close()
    second.listen(8443, '127.0.0.1')
    await vi.waitFor(() => expect(seen.some((line) => line === 's2 listening' || line.startsWith('s2 error'))).toBe(true))

    expect(seen).toEqual(['s1 close', 's2 listening'])
    expect(broker.log).toEqual(['tcp listen 8443', 'tcp listening 8443', 'tcp close 8443', 'tcp released 8443', 'tcp listen 8443', 'tcp listening 8443'])
    second.close()
  })
})
