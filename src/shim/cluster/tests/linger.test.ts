// A closed connection waits for what it wrote to be taken, and no longer once nothing is.

import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { endThenDestroy, LINGER_IDLE_MS } from '../linger.js'
import { randomName, RELAY_WINDOW, RelayLink, type LinkEvents } from '../relay-link.js'

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
afterEach(() => { vi.useRealTimers() })

function closing (): { socket: EventEmitter & { writableFinished: boolean }, end: ReturnType<typeof vi.fn<() => void>>, destroy: ReturnType<typeof vi.fn<() => void>> } {
  const socket = Object.assign(new EventEmitter(), { writableFinished: false })
  return { socket, end: vi.fn<() => void>(), destroy: vi.fn<() => void>() }
}

describe('ending a connection with writes under way', () => {
  it('releases it once they have left', () => {
    const { socket, end, destroy } = closing()
    endThenDestroy(socket, end, destroy)
    expect([end.mock.calls.length, destroy.mock.calls.length]).toEqual([1, 0])
    socket.emit('finish')
    expect(destroy).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(LINGER_IDLE_MS * 2)
    expect(destroy).toHaveBeenCalledTimes(1)
  })

  it('waits for a client that is slow, and releases one that takes nothing', () => {
    const { socket, end, destroy } = closing()
    const waiting = endThenDestroy(socket, end, destroy)
    for (let at = 0; at < 3; at++) {
      vi.advanceTimersByTime(LINGER_IDLE_MS - 1)
      waiting.moved()
    }
    expect(destroy).not.toHaveBeenCalled()
    vi.advanceTimersByTime(LINGER_IDLE_MS)
    expect(destroy).toHaveBeenCalledTimes(1)
  })
})

describe('closing a relay link with bytes waiting for room', () => {
  it('becomes a reset when the other end takes none of them', async () => {
    const name = `orivon-cluster:${randomName()}`
    const quiet: LinkEvents = { open: () => {}, data: () => {}, end: () => {}, close: () => {} }
    const heard: boolean[] = []
    let told!: () => void
    const closed = new Promise<void>((resolve) => { told = resolve })
    const sender = new RelayLink(name, quiet)
    void new RelayLink(name, { ...quiet, close: (reset) => { heard.push(reset); told() } })
    const sent = sender.send(new Uint8Array(RELAY_WINDOW + 1000))
    const gaveUp = expect(sent).rejects.toThrow('relay link closed')
    const done = vi.fn()
    sender.close(false, done, true)
    expect(done).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(LINGER_IDLE_MS)
    await gaveUp
    await closed
    expect(heard).toEqual([true])
    expect(done).toHaveBeenCalledTimes(1)
  })
})
