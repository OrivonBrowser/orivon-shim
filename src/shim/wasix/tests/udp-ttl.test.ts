// A datagram leaves with the TTL the socket had when the program sent it (fixtures/udp-ttl.c), though the packets
// wait in orivon.net's queue until after the program has set it back.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import type { SocketNet } from '../../wasi-p2/addresses.js'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

describe('the TTL of a datagram', () => {
  it('is the one the socket had at the send', async () => {
    const left: Array<number | undefined> = []
    let open = (): void => {}
    const gate = new Promise<void>((resolve) => { open = resolve })
    let printed = ''
    const net = {
      udpBind: async () => ({
        localPort: 40_000,
        localAddress: '0.0.0.0',
        readable: new ReadableStream(),
        refusals: new ReadableStream(),
        writable: new WritableStream<{ ttl?: number }>({ write: async (datagram) => { await gate; left.push(datagram.ttl) } }),
        close: async () => {}
      })
    } as unknown as SocketNet
    const result = await runProgram(fixture('udp-ttl'), {
      guestSource,
      socketNet: net,
      stdout: (data) => { printed += new TextDecoder().decode(data); if (printed.includes('sent\n')) open() }
    })
    expect(result.stderr).toBe('')
    expect(printed).toBe('reads 64\nset 5: 0\nset 64: 0\nset 0: 0\nsent\n')
    // Set back to the usual 64 a datagram names none: one that names any is refused in a tunnel or behind a proxy.
    expect(left).toEqual([undefined, 5, undefined, undefined])
  })
})
