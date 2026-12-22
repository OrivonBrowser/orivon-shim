// `destroy(err)` and `resetAndDestroy()` of a socket whose peer stopped reading close it, as Node's do: the write in
// flight never ends.

import { describe, expect, it } from 'vitest'
import { Socket, kDial } from '../socket.js'
import { createFakeTcpSocket } from '../../tests/support/fake-tcp-socket.js'

async function stalled (): Promise<{ socket: Socket, closed: () => boolean }> {
  const fake = createFakeTcpSocket()
  const handle = { ...fake.socket, writable: new WritableStream<Uint8Array>({ write: async () => await new Promise<void>(() => {}) }) }
  const socket = new Socket({ [kDial]: async () => handle }).connect(1, '127.0.0.1')
  await new Promise<void>((resolve) => { socket.once('connect', resolve) })
  socket.write('never taken')
  await new Promise((resolve) => setTimeout(resolve, 5))
  return { socket, closed: fake.closed }
}

const closedWith = async (socket: Socket): Promise<boolean> => await new Promise((resolve) => { socket.once('close', resolve) })

describe('a socket with a write the peer never takes', () => {
  it('closes on destroy(err), with its error', async () => {
    const { socket, closed } = await stalled()
    const errors: string[] = []
    socket.on('error', (error) => errors.push(error.message))
    const done = closedWith(socket)
    socket.destroy(new Error('gave up'))
    expect(await done).toBe(true)
    expect(closed()).toBe(true)
    expect(errors).toEqual(['gave up'])
  }, 5000)

  it('closes on resetAndDestroy()', async () => {
    const { socket, closed } = await stalled()
    const done = closedWith(socket)
    socket.resetAndDestroy()
    await done
    expect(closed()).toBe(true)
  }, 5000)
})
