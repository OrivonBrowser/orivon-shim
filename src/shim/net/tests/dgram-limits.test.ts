// What the table says dgram does differently. `createSocket('udp6')` gives the same IPv4 socket as 'udp4': the type is
// accepted and not read, and the bind asks the browser for a port and a scope, never a family. A send the browser's
// permissions refuse is not reported to the app: the write is accepted, the callback gets no error and no 'error'
// event follows, so a datagram can vanish without a word.
// The options that tune delivery and the memberships are `dgram-options.test.ts`.

import nodeDgram from 'node:dgram'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import type { SendRefusal } from '../../../contracts/handles.js'
import { createFakeUdpSocket } from '../../tests/support/fake-udp-socket.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

/** A page whose broker binds an IPv4 socket and drops every datagram its permissions refuse, as the contract describes. */
function installBroker (options: { refuseSends?: boolean } = {}): { binds: Array<Record<string, unknown>>, sent: unknown[], refusals: SendRefusal[] } {
  const binds: Array<Record<string, unknown>> = []
  const refusals: SendRefusal[] = []
  const sent: unknown[] = []
  ;(globalThis as GlobalWithOrivon).orivon = {
    net: {
      udpBind: async (opts: Record<string, unknown>) => {
        binds.push(opts)
        const fake = createFakeUdpSocket({ localAddress: '0.0.0.0', localPort: 6881 })
        const writer = new WritableStream<{ data: Uint8Array, address: string, port: number }>({
          write (datagram) {
            // The browser accepts the write and counts what it will not send: the write never rejects.
            if (options.refuseSends === true) refusals.push({ address: datagram.address, port: datagram.port, code: 'denied' })
            else sent.push(datagram)
          }
        })
        return { ...fake.socket, writable: writer } as unknown as Awaited<ReturnType<NonNullable<Orivon['net']>['udpBind']>>
      }
    }
  } as unknown as Orivon
  return { binds, sent, refusals }
}

afterEach(() => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
})

describe('dgram.createSocket(\'udp6\')', () => {
  it('gives an IPv4 socket: the bind asks for a port and a scope only, and the address is IPv4', async () => {
    const { binds } = installBroker()
    const dgram = await import('../dgram.js')
    const socket = dgram.createSocket('udp6')
    const listening = new Promise((resolve) => socket.once('listening', resolve))
    socket.bind(6881)
    await listening
    expect(binds).toHaveLength(1)
    expect(Object.keys(binds[0] ?? {}).sort()).toEqual(['port', 'scope'])
    expect(socket.address()).toEqual({ address: '0.0.0.0', port: 6881, family: 'IPv4' })
    socket.close()
  })

  it('does the same for the options form, and as udp4 does', async () => {
    const { binds } = installBroker()
    const dgram = await import('../dgram.js')
    const six = dgram.createSocket({ type: 'udp6' })
    const four = dgram.createSocket('udp4')
    six.bind(6881)
    four.bind(6882)
    await vi.waitFor(() => expect(binds).toHaveLength(2))
    expect(binds.map((bind) => Object.keys(bind).sort())).toEqual([['port', 'scope'], ['port', 'scope']])
    six.close()
    four.close()
  })

  it('is a socket Node reports as IPv6 for the same type', async () => {
    const socket = nodeDgram.createSocket('udp6')
    try {
      await new Promise<void>((resolve, reject) => { socket.once('error', reject); socket.bind(0, '::1', resolve) })
      expect(socket.address().family).toBe('IPv6')
    } catch (error) {
      // A machine with no IPv6 loopback cannot bind one: the contrast is then the family of the type, which Node keeps.
      expect((error as { code?: string }).code).toMatch(/EADDRNOTAVAIL|EAFNOSUPPORT|EINVAL/)
    } finally {
      socket.close()
    }
  })
})

describe('a send the browser refuses', () => {
  it('calls back with no error and emits no error event, so nothing tells the app it was dropped', async () => {
    const { refusals, sent } = installBroker({ refuseSends: true })
    const dgram = await import('../dgram.js')
    const socket = dgram.createSocket('udp4')
    const errors: Error[] = []
    socket.on('error', (error: Error) => errors.push(error))
    socket.bind(6881)
    await new Promise((resolve) => socket.once('listening', resolve))
    const result = await new Promise<Error | null>((resolve) => { socket.send(Buffer.from('ping'), 9999, '203.0.113.9', resolve) })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(result).toBeNull()
    expect(errors).toEqual([])
    expect(refusals).toEqual([{ address: '203.0.113.9', port: 9999, code: 'denied' }])
    expect(sent).toEqual([])
    socket.close()
  })
})

describe('a port asked for while the browser\'s limiter is busy', () => {
  it('is bound once the limiter lets it in, as after a burst of file calls at a start', async () => {
    installBroker()
    const broker = (globalThis as GlobalWithOrivon).orivon as unknown as { net: { udpBind: (opts: Record<string, unknown>) => Promise<unknown> } }
    const bind = broker.net.udpBind
    let asked = 0
    broker.net.udpBind = async (opts) => {
      if (++asked < 4) throw Object.assign(new Error('called too frequently'), { name: 'OrivonError', code: 'limit' })
      return await bind(opts)
    }
    const dgram = await import('../dgram.js')
    const socket = dgram.createSocket('udp4')
    await new Promise<void>((resolve, reject) => { socket.once('error', reject); socket.bind(6881, resolve) })
    expect(asked).toBe(4)
    socket.close()
  })
})
