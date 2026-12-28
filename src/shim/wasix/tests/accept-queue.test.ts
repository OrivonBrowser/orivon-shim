// orivon.net closes a listener's accepted connections with it, which close() on a listening socket never does.

import { describe, expect, it, vi } from 'vitest'
import type { TcpServer, TcpSocket } from '../../../contracts/handles.js'
import { AcceptQueue } from '../kernel/sockets/accept-queue.js'
import { TcpOutside } from '../kernel/sockets/outside.js'

function connection (): { handle: TcpSocket, end: () => void, closed: () => boolean } {
  let end = (): void => {}
  let closed = false
  const gone = new Promise<void>((resolve) => { end = resolve })
  const handle = { localAddress: '127.0.0.1', closed: gone, close: async () => { closed = true; end() }, writable: new WritableStream() } as unknown as TcpSocket
  return { handle, end: () => { end() }, closed: () => closed }
}

function listener (): { outside: TcpOutside, arrive: (handle: TcpSocket) => void, closed: () => boolean } {
  let controller!: ReadableStreamDefaultController<TcpSocket>
  let closed = false
  const connections = new ReadableStream<TcpSocket>({ start (c) { controller = c } })
  const server = { connections, localAddress: '127.0.0.1', localPort: 8080, close: async () => { closed = true } } as unknown as TcpServer
  return { outside: new TcpOutside(server, 'local 127.0.0.1', () => {}), arrive: (handle) => { controller.enqueue(handle) }, closed: () => closed }
}

/** A socket that listens on `outside`, and how it lets go. */
function listening (outside: TcpOutside): { queue: AcceptQueue, stop: () => void } {
  const queue = new AcceptQueue(() => {})
  const user = {}
  outside.join(user)
  outside.listen({ queue, at: { tag: 'ipv4', val: [127, 0, 0, 1] }, onLoopbackDevice: () => false })
  return { queue, stop: () => { outside.unlisten(queue, queue.close()); outside.leave(user) } }
}

describe('closing a listener', () => {
  it('may drop the outside listener at once where nothing was accepted', async () => {
    const { outside, arrive, closed } = listener()
    const { queue, stop } = listening(outside)
    const waiting = connection()
    arrive(waiting.handle)
    await vi.waitFor(() => { expect(queue.length).toBe(1) })
    stop()
    expect(closed()).toBe(true)
    expect(waiting.closed()).toBe(true)
  })

  it('keeps it until the accepted connections have closed, and resets what arrives meanwhile', async () => {
    const { outside, arrive, closed } = listener()
    const { queue, stop } = listening(outside)
    const taken = connection()
    arrive(taken.handle)
    await vi.waitFor(() => { expect(queue.length).toBe(1) })
    queue.take()
    stop()
    const late = connection()
    arrive(late.handle)
    await vi.waitFor(() => { expect(late.closed()).toBe(true) })
    expect(closed()).toBe(false)
    expect(taken.closed()).toBe(false)
    taken.end()
    await vi.waitFor(() => { expect(closed()).toBe(true) })
  })
})
