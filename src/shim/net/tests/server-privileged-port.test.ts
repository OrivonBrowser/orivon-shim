// A listen on a port under 1024 never succeeds: the browser's manifest rules deny a privileged port outright at every
// tier, and answer the call as it answers any refusal. The package does not decide the port itself. It passes the
// number it was given, in both scopes, and the refusal reaches the app as Node's `EACCES` for that port, where 1024 and
// up listen. The browser is stood in for by a page that denies a port under 1024.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createFakeTcpServer } from '../../tests/support/fake-tcp-server.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }
interface Refusal extends Error { code?: string, errno?: number, syscall?: string, port?: number, orivonCode?: string }

let asked: Array<{ port: number, scope: string }> = []

beforeEach(() => {
  asked = []
  ;(globalThis as GlobalWithOrivon).orivon = {
    net: {
      listen: async (opts: { port: number, scope: string }) => {
        asked.push({ port: opts.port, scope: opts.scope })
        if (opts.port < 1024) throw Object.assign(new Error('the listener was not authorised'), { name: 'OrivonError', code: 'denied' })
        return createFakeTcpServer({ localAddress: '0.0.0.0', localPort: opts.port }).server
      }
    }
  } as unknown as Orivon
})

afterEach(() => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
})

describe('net.Server#listen on a port under 1024', () => {
  it.each([80, 443, 1023])('is Node\'s EACCES for port %i, after the package asked the browser for exactly that port', async (port) => {
    const net = await import('../net.js')
    const server = net.createServer()
    const refused = new Promise<Refusal>((resolve) => server.once('error', resolve))
    server.listen(port)
    const error = await refused
    expect({ code: error.code, errno: error.errno, syscall: error.syscall, port: error.port, orivonCode: error.orivonCode }).toEqual({ code: 'EACCES', errno: -13, syscall: 'listen', port, orivonCode: 'denied' })
    expect(error.message).toContain(`TCP port ${String(port)}`)
    expect([...new Set(asked.map((call) => call.port))]).toEqual([port])
    expect(server.listening).toBe(false)
  })

  it('is refused on the loopback scope as on every interface', async () => {
    const net = await import('../net.js')
    const server = net.createServer()
    const refused = new Promise<Refusal>((resolve) => server.once('error', resolve))
    server.listen(80, '127.0.0.1')
    expect((await refused).code).toBe('EACCES')
    expect(asked.map((call) => call.scope)).toEqual(['local'])
  })

  it('listens from 1024 up', async () => {
    const net = await import('../net.js')
    const server = net.createServer()
    await new Promise<void>((resolve) => server.listen(1024, resolve))
    expect(server.listening).toBe(true)
    expect(asked).toEqual([{ port: 1024, scope: 'network' }])
    expect((server.address() as { port: number }).port).toBe(1024)
  })
})
