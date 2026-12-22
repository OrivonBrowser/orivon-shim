// The name of the BroadcastChannel a relayed connection travels: every context of the origin that opens a name hears every
// frame sent on it, so two relays that can ever name a link alike carry one client's bytes to another's socket, and a name
// a context can guess lets it read or inject a connection. Each relay takes a random name of its own.

import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Socket } from '../../net/socket.js'
import type { RelayHandle, RelayWorker } from '../relay.js'
import type { Intercom } from '../utils.js'
import { installPage } from './support/realm.js'

let page: ReturnType<typeof installPage>
const open: RelayHandle[] = []
beforeEach(() => { page = installPage() })
afterEach(() => {
  for (const handle of open.splice(0)) handle.remove({ id: 1, process: { connected: true, send: () => true } })
  page.dispose()
})

/** A realm of its own: the module is evaluated afresh, as a second tab or a forked child evaluates it. */
async function realm (): Promise<typeof import('../relay.js')> {
  vi.resetModules()
  return await import('../relay.js')
}

/** What the relay needs of an accepted connection. */
function connection (): Socket {
  return Object.assign(new EventEmitter(), {
    remoteAddress: '127.0.0.1', remotePort: 40000, localAddress: '127.0.0.1', localPort: 3000,
    write: (_bytes: unknown, done?: () => void) => { done?.(); return true },
    end: () => {}, destroy: () => {}, pause: () => {}, resume: () => {}
  }) as unknown as Socket
}

/** Listens, hands `count` connections to the one worker, and answers the names of the links the relay opened. */
async function linkNames (relay: typeof import('../relay.js'), count: number): Promise<string[]> {
  const names: string[] = []
  const worker: RelayWorker = { id: 1, process: { connected: true, send: () => true } }
  const intercom = {
    sendHelper: (_channel: unknown, message: Record<string, unknown>, _handle: unknown, callback?: (reply: Record<string, unknown>) => void) => {
      names.push(message.channel as string)
      callback?.({ accepted: true })
      return true
    },
    internal: () => () => {}
  } as unknown as Intercom
  const handle = new relay.RelayHandle('127.0.0.1:0:0', null, { port: 0 }, intercom, true)
  open.push(handle)
  await new Promise<void>((resolve) => { handle.add(worker, () => { resolve() }) })
  for (let at = 0; at < count; at++) handle.distribute(connection())
  return names
}

describe('the name of a relayed connection\'s link', () => {
  it('differs between two relays of two realms that start in the same millisecond', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000)
    const first = await linkNames(await realm(), 2)
    const second = await linkNames(await realm(), 2)
    expect(first).toHaveLength(2)
    expect(second).toHaveLength(2)
    expect(new Set([...first, ...second]).size).toBe(4)
  })

  it('carries 128 random bits of its relay and the number of the connection, and says nothing of the time', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000)
    const [first, second] = await linkNames(await realm(), 2)
    const parse = /^orivon-cluster:([0-9a-f-]+):(\d+)$/
    expect(first).toMatch(parse)
    expect(second).toMatch(parse)
    const [, nonce, number] = parse.exec(first as string) as RegExpExecArray
    expect(nonce?.replaceAll('-', '')).toMatch(/^[0-9a-f]{32}$/)
    expect(number).toBe('0')
    expect(nonce).not.toContain((1_700_000_000_000).toString(36))
    expect((second as string).replace(/:\d+$/, '')).toBe((first as string).replace(/:\d+$/, ''))
  })

  it('is as random where randomUUID is not offered, as outside a secure context', async () => {
    vi.stubGlobal('crypto', { getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto) })
    const first = await linkNames(await realm(), 1)
    const second = await linkNames(await realm(), 1)
    for (const name of [...first, ...second]) expect(name).toMatch(/^orivon-cluster:[0-9a-f]{32}:0$/)
    expect(first[0]).not.toBe(second[0])
  })
})
