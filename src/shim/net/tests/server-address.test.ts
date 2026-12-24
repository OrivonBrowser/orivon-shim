// What a server answers right after `listen`, beside Node's: the address of a listen with no host, at once.

import { describe, expect, it } from 'vitest'
import { Server } from '../server.js'
import { listenViaRealSocket } from '../../tests/support/real-tcp-listen.js'
import { HOST_IS_LINUX } from '../../tests/support/linux-errno.js'

const real = process.getBuiltinModule('node:net')
const listen = listenViaRealSocket()
type AnyServer = Pick<Server, 'listen' | 'address' | 'once' | 'close'> & { allowHalfOpen?: unknown }

const listening = async (server: AnyServer): Promise<void> => await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject) })
const closed = async (server: AnyServer): Promise<void> => await new Promise((resolve) => { server.close(() => resolve()) })
const port = (server: AnyServer): number => (server.address() as { port: number }).port

async function freePort (): Promise<number> {
  const server = real.createServer().listen(0)
  await listening(server as never)
  const found = (server.address() as { port: number }).port
  await closed(server as never)
  return found
}

const make = [['Node', (): AnyServer => real.createServer() as never], ['the shim', (): AnyServer => new Server(listen)]] as const

/**
 * A listen that has whatever port it is asked for. A port the shim picks for an `address()` read at once is one another
 * program on this computer may hold, which is the test of a taken port below, not of what `address()` answers.
 */
const everyPortFree: typeof listen = async (options) => {
  const handle = await listen({ ...options, port: 0 })
  return options.port === 0 ? handle : { ...handle, localPort: options.port }
}

describe.each(make)('address() right after listen, on %s', (_who, create) => {
  it('answers the port given, before \'listening\'', async () => {
    const asked = await freePort()
    const server = create()
    server.listen(asked)
    expect(port(server)).toBe(asked)
    await listening(server)
    expect(port(server)).toBe(asked)
    await closed(server)
  })

  it('answers the port the server then has, for port 0', async () => {
    const server = _who === 'the shim' ? new Server(everyPortFree) : create()
    server.listen(0)
    const early = port(server)
    expect(early).toBeGreaterThan(0)
    await listening(server)
    expect(port(server)).toBe(early)
    await closed(server)
  })

  it('is null for a listen with a host until it is bound, and after a close', async () => {
    const server = create()
    server.listen(0, '127.0.0.1')
    expect(server.address()).toBeNull()
    await listening(server)
    expect(port(server)).toBeGreaterThan(0)
    await closed(server)
    server.listen(0)
    server.close()
    expect(server.address()).toBeNull()
  })

  // Which port is free and what taking it answers are the host's.
  it.runIf(HOST_IS_LINUX)('says a port that turns out taken in the listen\'s error', async () => {
    const holder = real.createServer().listen(0, '127.0.0.1')
    await listening(holder as never)
    const taken = (holder.address() as { port: number }).port
    const server = create()
    const failed = new Promise<NodeJS.ErrnoException>((resolve) => { server.once('error', resolve) })
    server.listen({ port: taken })
    // Node has tried the bind by now and answers null; the shim's is still on its way. Node on Linux binds every
    // interface, which the loopback holder takes too.
    if (_who === 'the shim') expect(port(server)).toBe(taken)
    else expect(server.address()).toBeNull()
    expect((await failed).code).toBe('EADDRINUSE')
    expect(server.address()).toBeNull()
    await closed(holder as never)
  })
})

describe('server.allowHalfOpen', () => {
  it('is the option, false without one, as in Node', () => {
    expect(new Server(listen).allowHalfOpen).toBe((real.createServer() as { allowHalfOpen?: unknown }).allowHalfOpen)
    expect(new Server(listen, { allowHalfOpen: true }).allowHalfOpen).toBe((real.createServer({ allowHalfOpen: true }) as { allowHalfOpen?: unknown }).allowHalfOpen)
  })
})
