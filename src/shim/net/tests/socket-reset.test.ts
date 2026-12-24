// `resetAndDestroy()` over a handle with `reset`: the reset is the handle's, which drops a write under way where
// `writable.abort()` waits for it, and the peer of a real connection reads Node's ECONNRESET. A handle without it is
// aborted, and `destroy()` resets neither.

import * as nodeNet from 'node:net'
import { describe, expect, it } from 'vitest'
import { Socket, kDial, type NetDialFn } from '../socket.js'

interface Calls { done: string[] }

/** A handle whose writes never finish, as for a peer that stopped reading; `reset` is left out where `has` is false. */
function stalled (calls: Calls, has: boolean): NetDialFn {
  return async () => ({
    id: 'stalled', closed: new Promise<void>(() => {}), remoteAddress: '127.0.0.1', remotePort: 1, localAddress: '127.0.0.1', localPort: 2,
    readable: new ReadableStream<Uint8Array>(),
    writable: new WritableStream<Uint8Array>({ write: async () => await new Promise<void>(() => {}), abort: () => { calls.done.push('abort') } }),
    close: async () => { calls.done.push('close') },
    setNoDelay: async () => {}, setKeepAlive: async () => {},
    ...(has ? { reset: async () => { calls.done.push('reset') } } : {})
  })
}

async function destroyed (has: boolean, how: (socket: Socket) => void): Promise<string[]> {
  const calls: Calls = { done: [] }
  const socket = new Socket({ [kDial]: stalled(calls, has) })
  socket.on('error', () => {})
  await new Promise<void>((resolve) => { socket.connect(1, '127.0.0.1', resolve) })
  socket.write('unread')
  const closed = new Promise<void>((resolve) => { socket.once('close', () => { resolve() }) })
  how(socket)
  await closed
  return calls.done
}

describe('resetAndDestroy', () => {
  it('resets the handle and then frees it, with a write still under way', async () => {
    expect(await destroyed(true, (socket) => { socket.resetAndDestroy() })).toEqual(['reset', 'close'])
  })

  it('aborts a handle that has no reset', async () => {
    expect(await destroyed(false, (socket) => { socket.resetAndDestroy() })).toContain('close')
  })

  it('is no part of destroy()', async () => {
    expect(await destroyed(true, (socket) => { socket.destroy() })).toEqual(['close'])
  })

  it('reads as ECONNRESET to the peer of a real connection', async () => {
    let seen!: (code: string | undefined) => void
    const code = new Promise<string | undefined>((resolve) => { seen = resolve })
    const server = nodeNet.createServer((peer) => { peer.on('error', (error: NodeJS.ErrnoException) => { seen(error.code) }) })
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    const dial: NetDialFn = async ({ host, port }) => {
      const raw = nodeNet.connect({ host, port })
      await new Promise<void>((resolve) => { raw.once('connect', resolve) })
      return {
        id: 'real', closed: new Promise<void>(() => {}), remoteAddress: host, remotePort: port, localAddress: '127.0.0.1', localPort: raw.localPort as number,
        readable: new ReadableStream<Uint8Array>(), writable: new WritableStream<Uint8Array>(),
        close: async () => { raw.destroy() }, setNoDelay: async () => {}, setKeepAlive: async () => {},
        reset: async () => { raw.resetAndDestroy() }
      }
    }
    const client = new Socket({ [kDial]: dial })
    client.connect((server.address() as nodeNet.AddressInfo).port, '127.0.0.1', () => { client.resetAndDestroy() })
    expect(await code).toBe('ECONNRESET')
    server.close()
  })
})
