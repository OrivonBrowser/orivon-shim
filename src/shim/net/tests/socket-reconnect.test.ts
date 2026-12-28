// A socket connected again while its earlier connect has not answered: only the connect the socket is on can connect it,
// fail it or write on it.

import { describe, expect, it, vi } from 'vitest'
import { Socket, kDial, type NetDialFn } from '../socket.js'
import { createFakeTcpSocket, type FakeTcpSocket } from '../../tests/support/fake-tcp-socket.js'
import type { TcpSocket } from '../../../contracts/handles.js'
import type { Orivon } from '../../../contracts/capability-api.js'

interface Dial { readonly host: string, answer: (socket: TcpSocket) => void, fail: (error: Error) => void }

/** A dial that answers only when told to, abort or not: an answer can be on its way when the abort is made. */
function heldDialer (): { dial: NetDialFn, dials: Dial[] } {
  const dials: Dial[] = []
  const dial: NetDialFn = async ({ host }) => await new Promise((answer, fail) => { dials.push({ host, answer, fail }) })
  return { dial, dials }
}

const settled = async (): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, 10)) }

/** A socket that connected to `first.example`, gave up, and is connecting to `second.example`. */
async function reconnecting (): Promise<{ socket: Socket, dials: Dial[], events: string[], written: Array<string | undefined> }> {
  const { dial, dials } = heldDialer()
  const socket = new Socket({ [kDial]: dial })
  const events: string[] = []
  const written: Array<string | undefined> = []
  for (const name of ['connect', 'ready', 'close']) socket.on(name, () => events.push(name))
  socket.on('error', (error: Error) => events.push(`error ${error.message}`))
  socket.connect(80, 'first.example')
  socket.write('old', (error) => written.push((error as { code?: string } | null | undefined)?.code))
  await vi.waitFor(() => expect(dials).toHaveLength(1))
  socket.destroy()
  socket.connect(80, 'second.example')
  await vi.waitFor(() => expect(dials).toHaveLength(2))
  return { socket, dials, events, written }
}

const text = (fake: FakeTcpSocket): string => Buffer.concat(fake.written).toString()

describe('a socket connected again before its earlier connect answered', () => {
  it('is not failed by the earlier connect failing late, and connects', async () => {
    const { socket, dials, events, written } = await reconnecting()
    dials[0]!.fail(new Error('too late'))
    await settled()
    expect(socket.destroyed).toBe(false)
    expect(socket.connecting).toBe(true)
    const second = createFakeTcpSocket()
    dials[1]!.answer(second.socket)
    socket.write('new')
    await settled()
    expect(events).toEqual(['close', 'connect', 'ready'])
    expect(written).toEqual(['ERR_SOCKET_CLOSED_BEFORE_CONNECTION'])
    expect(text(second)).toBe('new')
  })

  it('is not attached to the earlier peer answering late, whose connection is closed', async () => {
    const { socket, dials, events } = await reconnecting()
    const first = createFakeTcpSocket()
    const closed = vi.spyOn(first.socket, 'close')
    dials[0]!.answer(first.socket)
    await settled()
    expect(closed).toHaveBeenCalledOnce()
    expect(events).toEqual(['close'])
    const second = createFakeTcpSocket()
    dials[1]!.answer(second.socket)
    socket.write('new')
    await settled()
    expect(events).toEqual(['close', 'connect', 'ready'])
    expect(text(first)).toBe('')
    expect(text(second)).toBe('new')
  })

  it('writes what the new connect was given to the new peer alone', async () => {
    const { socket, dials } = await reconnecting()
    socket.write('new')
    const first = createFakeTcpSocket()
    const second = createFakeTcpSocket()
    dials[0]!.answer(first.socket)
    dials[1]!.answer(second.socket)
    await settled()
    expect(text(first)).toBe('')
    expect(text(second)).toBe('new')
  })

  it('abandons the second dial when destroyed again, after the first answered late', async () => {
    const signals: AbortSignal[] = []
    const { dials, dial } = heldDialer()
    const socket = new Socket({ [kDial]: async (options) => { signals.push(options.signal!); return await dial(options) } })
    socket.on('error', () => {})
    socket.connect(80, 'first.example')
    await vi.waitFor(() => expect(dials).toHaveLength(1))
    socket.destroy()
    socket.connect(80, 'second.example')
    await vi.waitFor(() => expect(dials).toHaveLength(2))
    dials[0]!.fail(new Error('too late'))
    await settled()
    socket.destroy()
    expect(signals[1]!.aborted).toBe(true)
  })
})

describe('a TLS socket connected again before its earlier connect answered', () => {
  it('keeps the certificate of the peer it is on, and closes the earlier one unchecked', async () => {
    const { dial, dials } = heldDialer()
    ;(globalThis as { orivon?: unknown }).orivon = { net: { connectSecure: dial } } as unknown as Orivon
    try {
      const tls = await import('../tls.js')
      const secure = (name: string): TcpSocket => Object.assign(createFakeTcpSocket().socket, { authorized: true, peerCertificate: { subject: { CN: name }, raw: new Uint8Array([48, 0]) } })
      const checked: string[] = []
      const socket = tls.connect({ host: 'first.example', port: 443, checkServerIdentity: (host: string) => { checked.push(host); return undefined } } as never)
      socket.on('error', () => {})
      await vi.waitFor(() => expect(dials).toHaveLength(1))
      socket.destroy()
      socket.connect(443, 'second.example')
      await vi.waitFor(() => expect(dials).toHaveLength(2))
      dials[1]!.answer(secure('second.example'))
      await settled()
      const first = secure('first.example')
      const closed = vi.spyOn(first, 'close')
      dials[0]!.answer(first)
      await settled()
      expect(closed).toHaveBeenCalledOnce()
      expect(checked).toHaveLength(1)
      expect(socket.getPeerCertificate()).toMatchObject({ subject: { CN: 'second.example' } })
    } finally { delete (globalThis as { orivon?: unknown }).orivon }
  })
})
