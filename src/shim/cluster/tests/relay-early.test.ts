// What a client does before the worker has opened its end of the link is not lost, and fails nothing.

import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { RelayHandle, type RelayWorker } from '../relay.js'
import { RelayLink } from '../relay-link.js'
import type { Intercom } from '../utils.js'

let server: EventEmitter
vi.mock('../../net/net.js', () => ({
  createServer: () => (server = Object.assign(new EventEmitter(), { listen: () => {}, close: () => {}, address: () => null }))
}))

function client (): EventEmitter & { readableEnded: boolean, destroyed: boolean } {
  return Object.assign(new EventEmitter(), {
    readableEnded: false,
    destroyed: false,
    writableFinished: true,
    remoteAddress: '127.0.0.1',
    remotePort: 1,
    localAddress: '127.0.0.1',
    localPort: 2,
    pause: () => {},
    resume: () => {},
    end: () => {},
    destroy: () => {},
    write: () => true
  })
}

/** A primary with one worker; `open` opens the worker's end of the latest connection and returns what it heard. */
function primary (): { handle: RelayHandle, offered: () => number[], accept: () => void, open: () => Promise<string[]> } {
  const channels: string[] = []
  const ports: number[] = []
  const replies: Array<(reply: { accepted: boolean }) => void> = []
  const intercom = {
    sendHelper: (_to: unknown, message: { channel: string, remotePort: number }, _handle: null, reply: (answer: { accepted: boolean }) => void) => {
      channels.push(message.channel)
      ports.push(message.remotePort)
      replies.push(reply)
      return true
    }
  } as unknown as Intercom
  const worker = { id: 1, process: {} } as unknown as RelayWorker
  const handle = new RelayHandle('key', null, { port: 0 }, intercom, true)
  handle.add(worker, () => {})
  server.emit('listening')
  const open = async (): Promise<string[]> => {
    const heard: string[] = []
    const link = new RelayLink(channels.at(-1)!, {
      open: () => {},
      data: () => {},
      end: () => { heard.push('end') },
      close: (reset) => { heard.push(reset ? 'reset' : 'close') }
    })
    link.hello()
    // A busy computer may take its time to bring the message over; a second one would come right behind the first.
    await vi.waitFor(() => { if (heard.length === 0) throw new Error('nothing heard yet') }, { timeout: 5000 }).catch(() => {})
    await new Promise((resolve) => setTimeout(resolve, 30))
    return heard
  }
  return { handle, offered: () => ports, accept: () => { replies.at(-1)!({ accepted: true }) }, open }
}

describe('a connection the worker has not taken yet', () => {
  it('that fails raises nothing in the primary', () => {
    const { handle } = primary()
    const socket = client()
    handle.distribute(socket as never)
    expect(() => socket.emit('error', new Error('reset'))).not.toThrow()
  })

  it('that the client ended is heard as ended', async () => {
    const { handle, open } = primary()
    const socket = client()
    handle.distribute(socket as never)
    socket.readableEnded = true
    socket.emit('end')
    expect(await open()).toEqual(['end'])
  })

  it('that the client reset is heard as reset', async () => {
    const { handle, open } = primary()
    const socket = client()
    handle.distribute(socket as never)
    socket.destroyed = true
    socket.emit('close', true)
    expect(await open()).toEqual(['reset'])
  })

  it('that closed while it waited for a free worker is not offered', () => {
    const { handle, offered, accept } = primary()
    handle.distribute(client() as never)
    const waiting = Object.assign(client(), { remotePort: 7 })
    handle.distribute(waiting as never)
    waiting.destroyed = true
    waiting.emit('close', true)
    handle.distribute(Object.assign(client(), { remotePort: 8 }) as never)
    accept()
    expect(offered()).toEqual([1, 8])
  })
})
