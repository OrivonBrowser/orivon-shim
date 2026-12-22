// A socket a Worker writes: what the page makes of its writes, its FIN and its reset, and in which order.

import { afterEach, describe, expect, it } from 'vitest'
import { createOrivonClient } from '../orivon-client.js'
import { type OrivonServer, serveOrivon } from '../orivon-server.js'
import { WRITTEN_WAIT_MS } from '../relayed-writable.js'

let server: OrivonServer | undefined
let channel: MessageChannel | undefined

afterEach(async () => {
  await server?.dispose()
  channel?.port2.close()
  server = undefined
})

const turn = async (ms = 0): Promise<void> => { await new Promise((resolve) => { setTimeout(resolve, ms) }) }
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)

interface Remote { writable: WritableStream<Uint8Array>, close: () => Promise<void> }

/** The page's socket: `write` is how the broker takes a chunk, and `made` is what reached it, in order. */
async function socketOf (write: (text: string) => Promise<void>, strategy?: QueuingStrategy<Uint8Array>): Promise<{ made: string[], remote: Remote }> {
  const made: string[] = []
  let settle: () => void = () => {}
  const socket = {
    id: 's',
    closed: new Promise<void>((resolve) => { settle = resolve }),
    writable: new WritableStream<Uint8Array>({
      write: async (chunk) => { const text = new TextDecoder().decode(chunk); await write(text); made.push(text) },
      close: () => { made.push('fin') },
      abort: () => { made.push('reset') }
    }, strategy),
    close: async () => { made.push('close'); settle() }
  }
  channel = new MessageChannel()
  server = serveOrivon(channel.port1, { net: { connect: async () => socket } })
  const client = createOrivonClient(channel.port2) as unknown as { net: { connect: (options: object) => Promise<Remote> } }
  return { made, remote: await client.net.connect({}) }
}

describe('a socket written from a Worker', () => {
  it('has its writes and its FIN made before its close, however slowly the page takes them', async () => {
    const { made, remote } = await socketOf(async () => { await turn(5) })
    const writer = remote.writable.getWriter()
    for (const text of ['head', 'body', 'end']) await writer.write(bytes(text))
    await writer.close()
    // The FIN answers once the page has made it, so an end() that finished means the bytes are out.
    expect(made).toEqual(['head', 'body', 'end', 'fin'])
    await remote.close()
    expect(made).toEqual(['head', 'body', 'end', 'fin', 'close'])
  })

  it('has what it wrote made before a close with no FIN', async () => {
    const { made, remote } = await socketOf(async () => { await turn(5) }, new ByteLengthQueuingStrategy({ highWaterMark: 1024 }))
    const writer = remote.writable.getWriter()
    for (const text of ['one', 'two', 'three']) await writer.write(bytes(text))
    await remote.close()
    expect(made).toEqual(['one', 'two', 'three', 'close'])
  })

  it('is reset before it is closed', async () => {
    const { made, remote } = await socketOf(async () => {})
    const writer = remote.writable.getWriter()
    await writer.write(bytes('one'))
    await writer.abort(new Error('gone'))
    await remote.close()
    expect(made.slice(-2)).toEqual(['reset', 'close'])
  })

  it('closes though the peer takes nothing, after a moment', async () => {
    const { made, remote } = await socketOf(async () => { await new Promise(() => {}) })
    const writer = remote.writable.getWriter()
    await writer.write(bytes('one'))
    const before = Date.now()
    await remote.close()
    expect(Date.now() - before).toBeGreaterThanOrEqual(WRITTEN_WAIT_MS - 50)
    expect(made).toEqual(['close'])
  })

  it('fails its writes and its FIN once the page\'s own stream has failed', async () => {
    const { remote } = await socketOf(async () => { throw new Error('the peer has gone') })
    const writer = remote.writable.getWriter()
    writer.closed.catch(() => {})
    await writer.write(bytes('one')).catch(() => {})
    await expect(writer.close()).rejects.toThrow('the peer has gone')
    await expect(writer.write(bytes('two'))).rejects.toThrow()
  })

  it('holds the Worker back as the page\'s stream does', async () => {
    const release: Array<() => void> = []
    const { made, remote } = await socketOf(async () => { await new Promise<void>((resolve) => { release.push(resolve) }) }, new ByteLengthQueuingStrategy({ highWaterMark: 4 }))
    const writer = remote.writable.getWriter()
    let posted = 0
    const all = Promise.all(Array.from({ length: 20 }, async () => { await writer.write(bytes('1234')); posted++ }))
    await turn(50)
    expect(posted).toBeLessThan(6)
    while (made.length < 20) { release.shift()?.(); await turn() }
    await all
    expect(made).toHaveLength(20)
  })
})
