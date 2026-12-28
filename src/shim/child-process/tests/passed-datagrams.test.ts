// The datagrams of a bound socket given to a child: what the child has not taken is bounded, as a socket's receive
// buffer bounds it, and what comes past that is dropped.

import { describe, expect, it, vi } from 'vitest'
import type { Datagram } from '../../../contracts/handles.js'
import { originChannel } from '../../origin-channel.js'
import { type Socket } from '../../net/dgram-socket.js'
import { kShare } from '../../net/passable.js'
import { carryDatagram } from '../passed-dgram.js'

const datagram = (size: number): Datagram => ({ data: new Uint8Array(size), address: '10.0.0.1', port: 9, family: 'IPv4' })

interface Frame { t: string, datagram?: Datagram, size?: number }

describe('datagrams forwarded to a child that takes none', () => {
  it('stop at a bound and go on once the child takes them', async () => {
    const socket = { writer: {}, address: () => ({ address: '0.0.0.0', port: 5 }), listenerCount: () => 0 } as unknown as Socket
    const { passed, held } = carryDatagram(socket)
    const child = originChannel<Frame>(passed.channel, 'pair')
    const got: Datagram[] = []
    child.onmessage = ({ data }) => { got.push(data.datagram!) }
    child.postMessage({ t: 'hello' })
    const share = (socket as unknown as Record<symbol, { offer: (datagram: Datagram, socket: Socket) => boolean }>)[kShare]!
    await vi.waitFor(() => { expect(share.offer(datagram(1), socket)).toBe(true) })

    // Every one is consumed, forwarded or dropped, since this socket has no listener of its own.
    for (let sent = 0; sent < 100; sent++) expect(share.offer(datagram(65_000), socket)).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 100))
    const before = got.length
    expect(before).toBeGreaterThan(1)
    expect(before).toBeLessThan(40)

    for (const taken of got) child.postMessage({ t: 'taken', size: taken.data.byteLength })
    await new Promise((resolve) => setTimeout(resolve, 100))
    share.offer(datagram(65_000), socket)
    await vi.waitFor(() => { expect(got.length).toBe(before + 1) })
    child.close()
    held.peerGone()
  })
})
