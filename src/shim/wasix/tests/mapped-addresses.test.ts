// An IPv4 address written `::ffff:a.b.c.d`, by a real program (fixtures/mapped-addresses.c): it reaches what the address
// written short reaches, on a computer with no IPv6 too, and the browser is asked for the short one, which is what it
// decides by. The expected text is what the source prints on Linux for IPv4 sockets, which every pair of families has to
// print here.

import esbuild from 'esbuild'
import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import type { SocketNet } from '../../wasi-p2/addresses.js'
import { FamilyNet } from '../kernel/sockets/family.js'
import { TcpSocket } from '../kernel/sockets/tcp.js'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { errnoOf, testCall } from './support/kernel-call.js'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

const run = async (args: readonly string[], options: object = {}): Promise<string> => {
  const result = await runProgram(fixture('mapped-addresses'), { guestSource, args: ['mapped-addresses.wasm', ...args], ...options })
  return `${result.stdout}${result.stderr}`
}

/** Refuses what a site may not reach by the text it is given, and records every text. */
function browser (): { readonly net: SocketNet, readonly asked: string[] } {
  const asked: string[] = []
  const isPrivate = (address: string): boolean => /^(127\.|10\.|169\.254\.|192\.168\.)/.test(address)
  const denied = (): Error => Object.assign(new Error('denied'), { code: 'denied' })
  let ports = 40_000
  const net = {
    connect: async ({ host, port }: { host: string, port: number }) => {
      asked.push(`tcp ${host} ${port}`)
      throw isPrivate(host) ? denied() : Object.assign(new Error('reset'), { code: 'reset', platformCode: 'ECONNREFUSED' })
    },
    listen: async () => { throw denied() },
    udpBind: async () => {
      let refuse!: ReadableStreamDefaultController<object>
      return {
        localPort: ports++,
        localAddress: '0.0.0.0',
        readable: new ReadableStream(),
        refusals: new ReadableStream({ start: (controller) => { refuse = controller } }),
        writable: new WritableStream<{ address: string, port: number, family: string }>({
          write: ({ address, port, family }) => {
            asked.push(`udp ${address} ${port} ${family}`)
            if (isPrivate(address)) refuse.enqueue({ address, port, code: 'denied' })
          }
        }),
        close: async () => {}
      }
    }
  }
  return { net: net as unknown as SocketNet, asked }
}

describe('an IPv4 address on an IPv6 socket', () => {
  const expected = readFileSync(new URL('fixtures/mapped-addresses.expected.txt', import.meta.url), 'utf8')
  it.each([['4', '4'], ['4', '6'], ['6', '4'], ['6', '6']])('serves on family %s and asks on family %s as IPv4 does', async (server, client) => {
    expect(await run([server, client])).toBe(expected)
  })

  it('does so in a browser that binds one address', async () => {
    expect(await run(['6', '6'], { members: true })).toBe(expected)
  })

  it('is refused by a socket that takes IPv6 alone', async () => {
    expect(await run(['only'])).toBe('stream: bind EINVAL, connect ENETUNREACH\ndatagram: bind EINVAL, connect ENETUNREACH, sendto ENETUNREACH\n')
  })

  it.each(['127.0.0.1', '10.0.0.1', '169.254.169.254', '192.0.2.7'])('asks the browser for %s, whichever way it is written', async (address) => {
    const [short, long] = [browser(), browser()]
    const said = await run(['outside', address, '80'], { socketNet: short.net })
    expect(await run(['outside', `::ffff:${address}`, '80'], { socketNet: long.net })).toBe(said)
    expect(long.asked).toEqual(short.asked)
    expect(short.asked[0]).toBe(`tcp ${address} 80`)
    expect(short.asked).toContain(`udp ${address} 80 IPv4`)
    expect(said).toContain(address === '192.0.2.7' ? 'connect ECONNREFUSED' : 'connect EACCES')
  })

  // Other ways to carry an IPv4 address in an IPv6 one. They are IPv6 addresses to Linux, so the browser is given each as it is, to judge.
  it.each([['::127.0.0.1', '0:0:0:0:0:0:7f00:1'], ['::ffff:0:10.0.0.1', '0:0:0:0:ffff:0:a00:1'], ['64:ff9b::10.0.0.1', '64:ff9b:0:0:0:0:a00:1'], ['2002:7f00:1::', '2002:7f00:1:0:0:0:0:0']])('leaves %s as it is written', async (address, text) => {
    const { net, asked } = browser()
    await run(['outside', address, '80'], { socketNet: net })
    expect(asked).toEqual([`tcp ${text} 80`])
  })

  it('is asked of the browser by the name it was resolved from, once the address itself is refused', async () => {
    const { net, asked } = browser()
    const family = new FamilyNet(net)
    family.names.remember('example.com', { tag: 'ipv4', val: [10, 0, 0, 7] })
    const to = { address: { tag: 'ipv6' as const, val: [0, 0, 0, 0, 0, 0xffff, 0x0a00, 0x0007] }, port: 80 }
    await errnoOf(async () => { await new TcpSocket(family, 6).connect(testCall(), to) })
    expect(asked).toEqual(['tcp 10.0.0.7 80', 'tcp example.com 80'])
  })
})
