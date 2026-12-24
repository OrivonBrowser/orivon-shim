// A UDP socket bound to `::` speaks IPv4 too, as on Linux (fixtures/udp-dual.c): UDX binds one when no address is
// named, and orivon.net carries IPv4.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import type { SocketNet } from '../../wasi-p2/addresses.js'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

describe('a UDP socket at ::', () => {
  it('reaches IPv4 peers by their mapped addresses, inside and outside', async () => {
    const left: Array<{ address: string, port: number, family: string }> = []
    let ports = 40_000
    const net = {
      udpBind: async () => ({
        localPort: ports++,
        localAddress: '0.0.0.0',
        readable: new ReadableStream(),
        refusals: new ReadableStream(),
        writable: new WritableStream<{ address: string, port: number, family: string }>({ write: ({ address, port, family }) => { left.push({ address, port, family }) } }),
        close: async () => {}
      })
    } as unknown as SocketNet
    const result = await runProgram(fixture('udp-dual'), { guestSource, socketNet: net })
    expect(result.stderr).toBe('')
    expect(result.stdout.trim().split('\n').map((line) => line.trim())).toEqual([
      'bind 0', 'mapped, inside: 3', 'IPv4 got 3 from 127.0.0.1', 'IPv6 got 6 from ::ffff:127.0.0.1, its port 1',
      'mapped, outside: 3', 'IPv6, outside: -1 ENETUNREACH',
      'bind 0', 'mapped, IPv6 only: -1 ENETUNREACH'
    ])
    expect(left).toEqual([{ address: '192.0.2.1', port: 9, family: 'IPv4' }])
  })
})
