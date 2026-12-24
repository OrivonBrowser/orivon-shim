// Sockets, pipes and epoll where more than one thing happens at once (fixtures/concurrent-io.c): two receivers on one socket,
// bytes still going out when a program closes or ends, sendfile into a full socket, nested epoll sets, listeners that
// nobody may be left holding.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { createOrivonClient } from '../../worker/orivon-client.js'
import { serveOrivon } from '../../worker/orivon-server.js'
import type { SocketNet } from '../../wasi-p2/addresses.js'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram, type RunOptions, type RunResult } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) })

const program = fixture('concurrent-io')
const run = async (args: string[], options: Partial<RunOptions> = {}): Promise<RunResult> =>
  await runProgram(program, { guestSource, args: ['concurrent-io.wasm', ...args], ...options })
const lines = async (args: string[], options: Partial<RunOptions> = {}): Promise<string[]> => (await run(args, options)).stdout.trimEnd().split('\n')

const ADDRESSES = { remoteAddress: '127.0.0.1', remotePort: 443, localAddress: '127.0.0.1', localPort: 55_555, setNoDelay: async () => {}, setKeepAlive: async () => {} }

describe('two that wait on one socket', () => {
  it.each(['udp', 'tcp'])('%s: each message goes to one of them, and neither reads an end', async (kind) => {
    expect((await lines(['two', kind])).sort()).toEqual(['got 3 one', 'got 3 two', 'second message'])
  })
})

/**
 * The program's orivon.net across the Worker's channel, as a spawned program has it: a write reaches the broker `delay`
 * ms after it is posted, and a close drops whatever has not. The page closes every handle when the program has ended.
 */
async function sends (delay: number, size: number, how: string): Promise<number> {
  let landed = 0
  let closed = false
  const socket = {
    ...ADDRESSES,
    id: 'outside',
    closed: new Promise<void>(() => {}),
    close: async () => { closed = true },
    writable: new WritableStream<Uint8Array>({
      write: async (chunk) => {
        await new Promise((resolve) => setTimeout(resolve, delay))
        if (!closed) landed += chunk.length
      }
    }),
    readable: new ReadableStream<Uint8Array>()
  }
  const channel = new MessageChannel()
  const server = serveOrivon(channel.port1, { net: { connect: async () => socket } })
  await run(['sends', '443', String(size), how], { socketNet: (createOrivonClient(channel.port2) as { net: SocketNet }).net })
  await server.dispose()
  await new Promise((resolve) => setTimeout(resolve, 100))
  channel.port1.close()
  channel.port2.close()
  return landed
}

describe('bytes still going out', () => {
  it.each(['exit', 'close', 'shut close', 'shut close linger', 'shut'])('arrive when the program does: %s', async (how) => {
    expect(await sends(20, 100_000, how)).toBe(100_000)
  })

  it('close() answers at once though the peer reads nothing yet, and it all still arrives', async () => {
    expect(await lines(['closehang'])).toEqual(['filled 1', 'close = 0', 'all arrived 1, then 0'])
  })
})

describe('sendfile into a full socket', () => {
  it.each([[[]], [['pipe']]])('tells what it sent, so nothing goes twice or is lost %j', async (from) => {
    expect(await lines(['sendfile', ...from])).toEqual(['told 1, arrived 1, wrong 0'])
  })
})

describe('a large write to a pipe', () => {
  it('is copied a piece at a time and all arrives in order', async () => {
    expect((await lines(['pieces'])).sort()).toEqual(['read 1 wrong 0', 'wrote 1'])
  })
})

describe('nested epoll sets', () => {
  it('are looked through once each, five deep as Linux allows', async () => {
    expect(await lines(['nested'])).toEqual([
      '1 deep: 0 1', '2 deep: 0 1', '3 deep: 0 1', '4 deep: 0 1', '5 deep: 0 1'
    ])
  })
})

describe('sock_status', () => {
  it('is opening for a UDP socket with no port, as Wasmer says', async () => {
    expect(await lines(['status'])).toEqual(['new udp 0', 'bound udp 1'])
  })
})

describe('a listener', () => {
  /** orivon.net whose listeners are counted, and fail with `failure` once opened. */
  function counting (failure?: object): { net: SocketNet, open: () => number } {
    let open = 0
    let port = 40_000
    const net = {
      listen: async () => {
        open++
        return {
          id: 'server',
          localAddress: '127.0.0.1',
          localPort: port++,
          closed: new Promise<void>(() => {}),
          close: async () => { open-- },
          connections: new ReadableStream({ start (controller) { if (failure !== undefined) controller.error(failure) } })
        }
      },
      connect: async () => ({ ...ADDRESSES, id: 's', closed: new Promise<void>(() => {}), close: async () => {}, readable: new ReadableStream(), writable: new WritableStream() })
    }
    return { net: net as unknown as SocketNet, open: () => open }
  }

  it('is not left open by two binds at once, or by a socket that goes on to connect', async () => {
    const { net, open } = counting()
    expect(await lines(['listeners', '443'], { socketNet: net })).toEqual(['connect = 0'])
    // The last one closes as the program ends, on a slow computer a moment after.
    await vi.waitFor(() => { expect(open()).toBe(0) })
  })

  it('that failed says why at every accept, not that a connection was dropped', async () => {
    const { net } = counting(Object.assign(new Error('withdrawn'), { code: 'revoked' }))
    expect(await lines(['broken'], { socketNet: net })).toEqual(['accept = -1 Permission denied', 'accept = -1 Permission denied'])
  })
})
