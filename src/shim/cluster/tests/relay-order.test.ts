// The order of a carried connection, from its client to the other end of the link: the client's last bytes can still
// wait for room on the link when its end has been read, and the other end is told of the end, and of the close, only
// after them. A link of the test's own stands for that end and decides when there is room again.

import { connect } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { RELAY_WINDOW, RelayLink } from '../relay-link.js'
import { RelayHandle } from '../relay.js'
import { carrySocket } from '../../child-process/passed-socket.js'
import { createServer } from '../../net/net.js'
import type { Socket } from '../../net/socket.js'
import { installPage, until } from './support/realm.js'

let page: ReturnType<typeof installPage>
beforeEach(() => { page = installPage() })
afterEach(() => { page.dispose() })

// What the worker's end of the link heard, and the room it has not yet given back.
function workerEnd (channel: string): { link: RelayLink, heard: Array<number | 'end' | 'close'>, got: () => number, makeRoom: () => void } {
  const heard: Array<number | 'end' | 'close'> = []
  let held = 0
  const link: RelayLink = new RelayLink(channel, {
    open: () => {},
    data: (bytes) => { heard.push(bytes.length); held += bytes.length },
    end: () => { heard.push('end') },
    close: () => { heard.push('close') }
  })
  link.hello()
  return {
    link,
    heard,
    got: () => heard.reduce<number>((total, one) => total + (typeof one === 'number' ? one : 0), 0),
    makeRoom: () => { link.ack(held); held = 0 }
  }
}

/** Fills the link's whole window, then sends the last bytes and the end, which find no room. */
async function endWithNoRoom (client: ReturnType<typeof connect>, far: ReturnType<typeof workerEnd>): Promise<void> {
  client.write(Buffer.alloc(RELAY_WINDOW))
  await until(() => far.got() === RELAY_WINDOW)
  await new Promise<void>((resolve) => { client.end('last', () => { resolve() }) })
  // Long enough for the end to be read while the last bytes wait; a slower machine only makes this pass.
  await new Promise((resolve) => setTimeout(resolve, 100))
}

/** A connection of a relay handle's one worker, and the name of the link that carries it. */
async function relayed (): Promise<{ client: ReturnType<typeof connect>, channel: string, done: () => void }> {
  let channel = ''
  const intercom = {
    sendHelper: (_process: unknown, message: Record<string, unknown>, _handle: null, answer: (reply: Record<string, unknown>) => void): boolean => {
      channel = message.channel as string
      queueMicrotask(() => { answer({ accepted: true }) })
      return true
    }
  }
  const worker = { id: 1, process: {} }
  const relay = new RelayHandle('key', '127.0.0.1', { port: 0 }, intercom as never, true)
  const port = await new Promise<number>((resolve) => { relay.add(worker as never, (_errno, reply) => { resolve((reply?.sockname as { port: number }).port) }) })
  const client = connect({ port, host: '127.0.0.1', allowHalfOpen: true })
  client.on('error', () => {})
  await until(() => channel !== '')
  return { client, channel, done: () => { client.destroy(); relay.remove(worker as never) } }
}

describe('a connection carried over a relay link', () => {
  it('tells the worker of the client\'s end after every byte, one still waiting for room among them', async () => {
    const { client, channel, done } = await relayed()
    const far = workerEnd(channel)
    await endWithNoRoom(client, far)
    far.makeRoom()
    await until(() => far.heard.includes('end') && far.got() === RELAY_WINDOW + 4)
    expect(far.heard.at(-1)).toBe('end')
    far.link.close(false)
    done()
  })

  it('closes the link after every byte, when the worker had ended its side first', async () => {
    const { client, channel, done } = await relayed()
    client.resume()
    const far = workerEnd(channel)
    const ended = new Promise<void>((resolve) => { client.once('end', () => { resolve() }) })
    far.link.end()
    await ended
    await endWithNoRoom(client, far)
    far.makeRoom()
    await until(() => far.heard.includes('close'))
    expect(far.got()).toBe(RELAY_WINDOW + 4)
    expect(far.heard.slice(-2)).toEqual(['end', 'close'])
    done()
  })

  it('keeps the same order for a socket given to another process', async () => {
    let carried: Socket | undefined
    const server = createServer({ allowHalfOpen: true }, (socket: Socket) => { carried = socket })
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', () => { resolve() }) })
    const client = connect({ port: (server.address() as { port: number }).port, host: '127.0.0.1' })
    client.on('error', () => {})
    await until(() => carried !== undefined)
    const { passed } = carrySocket(carried!, false, () => {})
    const far = workerEnd(passed.channel)
    await endWithNoRoom(client, far)
    far.makeRoom()
    await until(() => far.heard.includes('end') && far.got() === RELAY_WINDOW + 4)
    expect(far.heard.indexOf('end')).toBeGreaterThan(far.heard.findLastIndex((one) => typeof one === 'number'))
    far.link.close(false)
    client.destroy()
    server.close()
  })
})
