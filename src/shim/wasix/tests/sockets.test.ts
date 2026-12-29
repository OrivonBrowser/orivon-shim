// The socket calls, run by a real program (fixtures/sockets.c): a program talking to itself over loopback, one talking
// to a server outside it, a site without the grant, and what Wasmer prints for the same cases. A line that differs
// from Wasmer 7.6.0 does so where Wasmer is wrong against POSIX.

import esbuild from 'esbuild'
import { connect, createServer, type AddressInfo } from 'node:net'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { SocketNet } from '../../wasi-p2/addresses.js'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram, type RunOptions, type RunResult } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) })

const program = fixture('sockets')
const run = async (args: string[], options: Partial<RunOptions> = {}): Promise<RunResult> =>
  await runProgram(program, { guestSource, args: ['sockets.wasm', ...args], ...options })
const lines = async (args: string[], options: Partial<RunOptions> = {}): Promise<string[]> => (await run(args, options)).stdout.trimEnd().split('\n')

/** A site that holds no network grant at all: orivon.net refuses everything, and counts what it was asked. */
function refusing (asked: string[] = []): SocketNet {
  const denied = (what: string) => async (): Promise<never> => {
    asked.push(what)
    throw Object.assign(new Error('denied'), { code: 'denied' })
  }
  return { connect: denied('connect'), listen: denied('listen'), udpBind: denied('udpBind'), lookup: denied('lookup') }
}

describe('a stream within one program', () => {
  it('connects, sends both ways, peeks, half-closes and ends', async () => {
    expect(await lines(['stream'])).toEqual([
      'connect: Operation in progress', 'writable: 1', 'so_error: 0', 'readable listener: 1', 'accepted: 1',
      'peer is the client\'s port: 1', 'getpeername port matches: 1', 'early recv: Resource temporarily unavailable',
      'writev: 11', 'peek: 5', 'recv: 11 hello world', 'send: 4', 'waitall: 4', 'shutdown write: 0',
      'send after shutdown: Broken pipe', 'recv at end: 0', 'still sends: 5', 'half closed reads: 5 after',
      'recv after close: 0'
    ])
  })

  it('holds a fast writer back and delivers everything', async () => {
    expect(await lines(['big'])).toEqual([
      'connect: 0', 'blocked with: Resource temporarily unavailable', 'some went: 1, not everything: 1',
      'writable now: 0', 'all arrived: 1', 'writable again: 1'
    ])
  })

  it('needs no grant, and asks orivon.net for nothing but the listener; the developer is told who reaches it', async () => {
    const asked: string[] = []
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const result = await lines(['stream'], { socketNet: refusing(asked) })
    expect(result).toContain('recv: 11 hello world')
    expect(asked).toEqual(['listen'])
    expect(warned.mock.calls.filter(([line]) => String(line).includes('only the programs of this family reach it'))).toHaveLength(1)
    warned.mockRestore()
  })

  it('waits for all it asked, loses one write to a peer that left, shares a UDP port and refuses a broadcast connect', async () => {
    expect(await lines(['edges'])).toEqual([
      'waitall: 6', 'first write after close: 1', 'second write fails: 1', 'bind one: 0', 'bind two: 0',
      'broadcast connect: Network unreachable'
    ])
  })

  it('works over IPv6 loopback', async () => {
    expect(await lines(['v6'])).toEqual(['bind: 0', 'listen: 0', 'connect: 0', 'send: 3', 'recv: 3'])
  })
})

describe('what a program is told', () => {
  it('refused: the errno at connect, and once from SO_ERROR', async () => {
    expect(await lines(['refused'])).toEqual([
      'blocking: Connection refused', 'nonblocking: Operation in progress', 'events: out=1 err=1',
      'so_error: Connection refused', 'so_error again: 0'
    ])
  })

  it('a site without the grant is told ACCES for a server meant for others and for a connect', async () => {
    expect(await lines(['anyserver'], { socketNet: refusing() })).toEqual(['bind: 0', 'listen: Permission denied'])
    expect((await lines(['client', '9'], { socketNet: refusing() }))[0]).toBe('connect: Permission denied')
  })

  it('a socket used before it is connected or listening', async () => {
    expect(await lines(['errors'])).toEqual([
      'accept without listen: Invalid argument', 'getpeername: Socket not connected', 'recv unconnected: Socket not connected',
      'send unconnected: Broken pipe', 'shutdown unconnected: Socket not connected', 'not a socket: Not a socket',
      'listen udp: Not supported', 'join: 43', 'unix socket: 1', 'unix bind: 0'
    ])
  })

  it('a receive or an accept that waited as long as SO_RCVTIMEO allows', async () => {
    expect(await lines(['timeouts'])).toEqual(['recv: Resource temporarily unavailable', 'accept the pending: 1'])
  })

  it('options are kept and read back', async () => {
    const out = await lines(['options'])
    // Linux keeps twice the buffer asked for, and reads it back so.
    expect(out).toContain('  value 200000')
    expect(out).toContain('  value 1 500000')
    expect(out.slice(0, 4)).toEqual(['reuseaddr: 0', '  get: 0', '  value 1', 'reuseport: 0'])
  })

  it('writes the port in network order, as Wasmer does', async () => {
    expect((await lines(['raw'])).slice(2)).toEqual(['01 00 12 34 7f 00 00 01 ', 'port 4660'])
  })
})

describe('datagrams', () => {
  it('hold unread what fits the receive buffer in bytes, however many they are (fixtures/udp-queue.c)', async () => {
    const result = await runProgram(fixture('udp-queue'), { guestSource })
    expect(result.stdout.trimEnd().split('\n')).toEqual([
      'small ones: 1041 of 1041', 'a larger buffer: 500 of 500', 'empty ones are bounded: 1',
      // The ceiling of SO_RCVBUF (4 MiB), filled by datagrams of 1000 bytes and 128 counted beside each.
      'a buffer past the ceiling: 3719 of 5000'
    ])
    expect(result.code).toBe(0)
  })

  it('peeks, cuts, filters by the connected peer and refuses one too long', async () => {
    expect(await lines(['udp'])).toEqual([
      'bind: 0', 'sendto: 12', 'sendto: 6', 'readable: 1', 'peek: 12', 'cut: 4 truncated=1', 'next: 6 second from 127.0.0.1=1',
      'connect: 0', 'send: 9', 'read: 9', 'oversize: Message too large', 'nothing: Resource temporarily unavailable',
      'unconnected peer: Socket not connected'
    ])
  })

  it('reach a socket of the same program without any grant', async () => {
    const asked: string[] = []
    expect(await lines(['udp'], { socketNet: refusing(asked) })).toContain('read: 9')
    expect(asked.filter((what) => what !== 'udpBind')).toEqual([])
  })
})

describe('names', () => {
  it('localhost and a literal address answer with no lookup', async () => {
    const asked: string[] = []
    const out = await lines(['names'], { socketNet: refusing(asked) })
    expect(out.slice(0, 3)).toEqual(['localhost: 0', '  127.0.0.1 8080', 'literal: 0'])
    expect(out[3]).toBe('unknown: failed')
    // `listen`: the throwaway socket that asks whether the computer has IPv6, for the `::1` line of `/etc/hosts`.
    expect(asked).toEqual(['listen', 'lookup'])
  })
})

describe('outside the program', () => {
  it('talks to a server it is not part of, and reads its end', async () => {
    const server = createServer((socket) => { socket.on('data', () => { socket.end('pong') }) })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    expect(await lines(['client', String((server.address() as AddressInfo).port)])).toEqual(['connect: 0', 'send: 4', 'got pong', 'end'])
    server.close()
  })

  it('reads a reset from a peer that resets', async () => {
    const server = createServer((socket) => { socket.on('data', () => { socket.resetAndDestroy() }) })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    expect(await lines(['client', String((server.address() as AddressInfo).port)])).toEqual(['connect: 0', 'send: 4', 'recv: Connection reset by peer'])
    server.close()
  })

  it('serves a client it is not part of', async () => {
    let answer: Promise<string> | undefined
    let out = ''
    const stdout = (data: Uint8Array): void => {
      out += new TextDecoder().decode(data)
      const port = /port (\d+)/.exec(out)?.[1]
      if (port === undefined || answer !== undefined) return
      answer = new Promise<string>((resolve, reject) => {
        let got = ''
        const socket = connect({ host: '127.0.0.1', port: Number(port) }, () => { socket.write('hello') })
        socket.on('data', (chunk) => { got += chunk.toString() })
        socket.on('end', () => { resolve(got) })
        socket.on('error', reject)
      })
    }
    expect((await run(['server'], { stdout })).code).toBe(0)
    expect(await answer).toBe('pong')
    expect(out).toContain('heard hello')
  })
})
