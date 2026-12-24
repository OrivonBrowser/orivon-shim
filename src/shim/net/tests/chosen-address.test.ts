// `listen` and `bind` on one address (`address` of `listen` and `udpBind`): what is asked, what `address()` answers,
// the EADDRNOTAVAIL of an address this computer does not have (Node 24.11.1's words, syscall and errno), and a browser
// without the option, which is asked nothing new. The stand-in opens what it is asked and nothing real.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }
interface Asked { port: number, scope?: string, family?: string, address?: string }

const asked: Asked[] = []
const closed: string[] = []
const MINE = ['127.0.0.1', '127.0.0.2', '192.168.1.5']

/** `how`: a browser that honours the option, one that ignores it, or one of a Worker over an ignoring page. */
function install (how: 'honours' | 'ignores' | 'silent' = 'honours', refuse?: { code: string }): void {
  const open = async (options: Asked): Promise<unknown> => {
    asked.push({ ...options })
    if (refuse !== undefined) throw Object.assign(new Error('refused'), { name: 'OrivonError', ...refuse })
    if (how === 'honours' && options.address !== undefined && !MINE.includes(options.address)) {
      throw Object.assign(new Error('not here'), { name: 'OrivonError', code: 'unreachable', platformCode: 'EADDRNOTAVAIL' })
    }
    const localAddress = how === 'honours' && options.address !== undefined ? options.address : options.scope === 'network' ? '0.0.0.0' : '127.0.0.1'
    return {
      id: 'opened', closed: new Promise<void>(() => {}), localAddress, localPort: options.port || 40000,
      connections: new ReadableStream(), readable: new ReadableStream(), writable: new WritableStream(), refusals: new ReadableStream(),
      close: async () => { closed.push(localAddress) }
    }
  }
  ;(globalThis as GlobalWithOrivon).orivon = {
    ...(how === 'silent' ? {} : { app: { undeclaredResources: {} } }),
    net: { listen: open, udpBind: open }
  } as unknown as Orivon
}

afterEach(() => {
  asked.length = 0
  closed.length = 0
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
})

async function listen (port: number, host: string): Promise<{ address: unknown, error?: Record<string, unknown> }> {
  const net = await import('../net.js')
  const server = net.createServer()
  return await new Promise((resolve) => {
    server.once('error', (error) => { resolve({ address: null, error: error as unknown as Record<string, unknown> }) })
    server.listen(port, host, () => { resolve({ address: server.address() }) })
  })
}

async function bind (port: number, host: string): Promise<{ address: unknown, error?: Record<string, unknown> }> {
  const dgram = await import('../dgram.js')
  const socket = dgram.createSocket('udp4')
  return await new Promise((resolve) => {
    socket.once('error', (error) => { resolve({ address: null, error: error as unknown as Record<string, unknown> }) })
    socket.bind(port, host, () => { resolve({ address: socket.address() }) })
  })
}

describe('a listen or a bind on one address', () => {
  it.each([
    ['127.0.0.2', 'local'],
    ['192.168.1.5', 'network']
  ])('asks for %s at the %s scope and address() answers it', async (host, scope) => {
    install()
    expect((await listen(9100, host)).address).toEqual({ address: host, port: 9100, family: 'IPv4' })
    expect((await bind(9101, host)).address).toEqual({ address: host, port: 9101, family: 'IPv4' })
    expect(asked).toEqual([{ port: 9100, scope, address: host }, { port: 9101, scope, address: host }])
  })

  it('is EADDRNOTAVAIL for an address of no card, as Node words it', async () => {
    install()
    expect((await listen(0, '10.99.99.99')).error).toMatchObject({
      code: 'EADDRNOTAVAIL', errno: -99, syscall: 'listen', address: '10.99.99.99', message: 'listen EADDRNOTAVAIL: address not available 10.99.99.99'
    })
    expect((await bind(0, '10.99.99.99')).error).toMatchObject({ code: 'EADDRNOTAVAIL', syscall: 'bind', message: 'bind EADDRNOTAVAIL 10.99.99.99' })
  })

  it('is not asked again on this device only when the permission refuses it', async () => {
    install('honours', { code: 'denied' })
    expect((await listen(9100, '192.168.1.5')).error).toMatchObject({ code: 'EACCES', orivonCode: 'denied' })
    expect(asked).toHaveLength(1)
  })

  it('is closed and reported EADDRNOTAVAIL where the browser opened another one', async () => {
    install('ignores')
    expect((await listen(9100, '192.168.1.5')).error).toMatchObject({ code: 'EADDRNOTAVAIL' })
    expect((await bind(9101, '192.168.1.5')).error).toMatchObject({ code: 'EADDRNOTAVAIL' })
    expect(closed).toEqual(['0.0.0.0', '0.0.0.0'])
  })

  it('stays EADDRNOTAVAIL with nothing asked in a browser without the option', async () => {
    install('silent')
    expect((await listen(9100, '127.0.0.2')).error).toMatchObject({ code: 'EADDRNOTAVAIL' })
    expect((await bind(9101, '192.168.1.5')).error).toMatchObject({ code: 'EADDRNOTAVAIL' })
    expect(asked).toEqual([])
  })
})
