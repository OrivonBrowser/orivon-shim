// sendmmsg() and recvmmsg() over orivon.net (fixtures/udp-bursts.c): the order, the address and the TTL of each datagram, a page that takes nothing more
// felt as EAGAIN, and what arrived handed over in few calls.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import type { Datagram } from '../../../contracts/handles.js'
import type { SocketNet } from '../../wasi-p2/addresses.js'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

describe('many datagrams in one call', () => {
  it('keep their order, address and TTL, and stop where there is no room', async () => {
    const left: Array<{ text: string, port: number, ttl: number | undefined }> = []
    let open = (): void => {}
    const gate = new Promise<void>((resolve) => { open = resolve })
    let incoming!: ReadableStreamDefaultController<Datagram>
    let printed = ''
    const net = {
      udpBind: async () => ({
        localPort: 40_000,
        localAddress: '0.0.0.0',
        readable: new ReadableStream<Datagram>({ start (controller) { incoming = controller } }),
        refusals: new ReadableStream(),
        writable: new WritableStream<Datagram & { ttl?: number }>({
          write: async ({ data, port, ttl }) => { await gate; left.push({ text: new TextDecoder().decode(data), port, ttl }) }
        }),
        close: async () => {}
      })
    } as unknown as SocketNet
    let sent = false
    const result = await runProgram(fixture('udp-bursts'), {
      guestSource,
      socketNet: net,
      stdout: (data) => {
        printed += new TextDecoder().decode(data)
        if (printed.includes('full\n')) open()
        if (sent || !printed.includes('listening\n')) return
        sent = true
        for (let i = 0; i < 50; i++) incoming.enqueue({ data: new TextEncoder().encode(`r${i}`), address: '192.0.2.1', port: 1000 + i, family: 'IPv4' })
      }
    })
    expect(result.stderr).toBe('')
    const room = Number(/room for: (\d+)/.exec(printed)?.[1])
    expect(room).toBeGreaterThan(0)
    expect(room).toBeLessThan(100)
    expect(printed).toBe(`20 sent: 20\nas many as there is room for: ${room}\nno room: EAGAIN\nfull\nroom again: 1\n5 sent: 5\nnothing waits: EAGAIN\nlistening\n50 came in order: 1, in few calls: 1\nthe end: 0\nan address of 0 bytes\n`)
    const numbered = (first: number, count: number): typeof left =>
      Array.from({ length: count }, (_, i) => ({ text: `n${first + i}`, port: i % 3 === 2 ? 2 : 1, ttl: i % 3 === 2 ? 30 + i : undefined }))
    expect(left).toEqual([...numbered(0, 20), ...numbered(20, room), ...numbered(20 + room, 5)])
  })
})
