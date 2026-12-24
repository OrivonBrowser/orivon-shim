// `localPort` and `localAddress` of a connect, over a browser that carries the port: what the dial is given, Node
// 24.11.1's errors for a port that is taken or below 1024 and for an address the connection did not leave from
// (syscall `bind`), and a browser without the port, which is dialled as before.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

const asked: Array<Record<string, unknown>> = []
let closed = 0

function install (honours = true, refuse?: Record<string, unknown>): void {
  const connect = async (options: Record<string, unknown>): Promise<unknown> => {
    const { signal: _signal, ...rest } = options
    asked.push(rest)
    if (refuse !== undefined) throw Object.assign(new Error('refused'), { name: 'OrivonError', ...refuse })
    return {
      id: 'dialled', closed: new Promise<void>(() => {}), close: async () => { closed += 1 },
      remoteAddress: '127.0.0.1', remotePort: options.port, localAddress: '127.0.0.1', localPort: options.localPort ?? 40000,
      readable: new ReadableStream(), writable: new WritableStream(), setNoDelay: async () => {}, setKeepAlive: async () => {}
    }
  }
  ;(globalThis as GlobalWithOrivon).orivon = {
    ...(honours ? { app: { undeclaredResources: {} } } : {}),
    net: { connect, connectSecure: connect }
  } as unknown as Orivon
}

afterEach(() => {
  asked.length = 0
  closed = 0
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
})

async function dial (options: Record<string, unknown>): Promise<{ localPort?: number, error?: Record<string, unknown> }> {
  const net = await import('../net.js')
  return await new Promise((resolve) => {
    const socket = net.connect({ port: 80, host: '127.0.0.1', ...options }, () => { resolve({ localPort: socket.localPort as number }) })
    socket.on('error', (error) => { resolve({ error: error as unknown as Record<string, unknown> }) })
  })
}

describe('a connect from a chosen end', () => {
  it('leaves from the port named', async () => {
    install()
    expect(await dial({ localPort: 45000 })).toEqual({ localPort: 45000 })
    expect(asked).toEqual([{ host: '127.0.0.1', port: 80, localPort: 45000 }])
  })

  it('takes an address the connection leaves from, and every interface', async () => {
    install()
    expect((await dial({ localAddress: '127.0.0.1' })).error).toBeUndefined()
    expect((await dial({ localAddress: '0.0.0.0' })).error).toBeUndefined()
  })

  it('refuses an address it did not leave from, and closes it', async () => {
    install()
    expect((await dial({ localAddress: '10.99.99.99' })).error).toMatchObject({
      code: 'EADDRNOTAVAIL', errno: -99, syscall: 'bind', address: '10.99.99.99', message: 'bind EADDRNOTAVAIL 10.99.99.99'
    })
    expect(closed).toBe(1)
  })

  it('reports a taken port as Node does, after one dial', async () => {
    install(true, { code: 'limit', platformCode: 'EADDRINUSE' })
    expect((await dial({ localPort: 45000 })).error).toMatchObject({
      code: 'EADDRINUSE', syscall: 'bind', address: '0.0.0.0', port: 45000, message: 'bind EADDRINUSE 0.0.0.0:45000'
    })
    expect(asked).toHaveLength(1)
  })

  it('refuses a port below 1024 with nothing dialled', async () => {
    install()
    expect((await dial({ localPort: 80 })).error).toMatchObject({ code: 'EACCES', syscall: 'bind', message: 'bind EACCES 0.0.0.0:80' })
    expect(asked).toEqual([])
  })

  it('carries the port to a TLS connect', async () => {
    install(true, { code: 'limit', platformCode: 'EADDRINUSE' })
    const tls = await import('../tls.js')
    const error = await new Promise((resolve) => { tls.connect({ port: 443, host: '127.0.0.1', localPort: 45001 }).on('error', resolve) })
    expect(error).toMatchObject({ code: 'EADDRINUSE', syscall: 'bind', port: 45001 })
    expect(asked[0]).toMatchObject({ localPort: 45001 })
  })

  it('carries the port of an http request', async () => {
    install(true, { code: 'limit', platformCode: 'EADDRINUSE' })
    const http = await import('../../http/http.js')
    const error = await new Promise((resolve) => { http.request({ host: '127.0.0.1', port: 80, localPort: 45002, localAddress: '127.0.0.1' }).on('error', resolve).end() })
    expect(error).toMatchObject({ code: 'EADDRINUSE', syscall: 'bind', address: '127.0.0.1', port: 45002 })
    expect(asked).toEqual([{ host: '127.0.0.1', port: 80, localPort: 45002 }])
  })

  it('dials as before in a browser without it', async () => {
    install(false)
    expect((await dial({ localPort: 45000, localAddress: '10.99.99.99' })).error).toBeUndefined()
    expect(asked).toEqual([{ host: '127.0.0.1', port: 80 }])
  })
})
