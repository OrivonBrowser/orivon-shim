// `port-releases.ts`: the wait of a listen or bind for a port this realm is letting go of says so, once, when it lasts.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WAIT_BEFORE_WARNING_MS, portReleased, releasesUnderWay, releasingPort } from '../port-releases.js'

let warn: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
  warn.mockRestore()
})

/** A release the test ends itself. */
function held (): { released: Promise<void>, end: () => void } {
  let end = (): void => {}
  const released = new Promise<void>((resolve) => { end = resolve })
  return { released, end }
}

describe('a wait for a port that is let go of', () => {
  it('warns once, after the delay, for a TCP listen: the server that held the port and the close the browser has not answered', async () => {
    const { released, end } = held()
    releasingPort('tcp', 9000, released)
    void portReleased('tcp', 9000)
    await vi.advanceTimersByTimeAsync(WAIT_BEFORE_WARNING_MS - 1)
    expect(warn).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(warn.mock.calls).toEqual([['orivon-node-shim: a listen on TCP port 9000 has waited 3 seconds for the server that held it to let go of it. The browser has not answered its close yet.']])
    end()
    await vi.advanceTimersByTimeAsync(10)
    expect(releasesUnderWay()).toBe(0)
  })

  it('says bind and UDP and a socket for a datagram socket', async () => {
    const { released, end } = held()
    releasingPort('udp', 9001, released)
    void portReleased('udp', 9001)
    await vi.advanceTimersByTimeAsync(WAIT_BEFORE_WARNING_MS)
    expect(warn.mock.calls).toEqual([['orivon-node-shim: a bind on UDP port 9001 has waited 3 seconds for the socket that held it to let go of it. The browser has not answered its close yet.']])
    end()
    await vi.advanceTimersByTimeAsync(10)
  })

  it('says once however many wait on the port, and again for a later wait once the port was let go of', async () => {
    const first = held()
    releasingPort('tcp', 9002, first.released)
    void [portReleased('tcp', 9002), portReleased('tcp', 9002)]
    await vi.advanceTimersByTimeAsync(WAIT_BEFORE_WARNING_MS * 5)
    expect(warn).toHaveBeenCalledTimes(1)
    first.end()
    await vi.advanceTimersByTimeAsync(10)

    const second = held()
    releasingPort('tcp', 9002, second.released)
    void portReleased('tcp', 9002)
    await vi.advanceTimersByTimeAsync(WAIT_BEFORE_WARNING_MS)
    expect(warn).toHaveBeenCalledTimes(2)
    second.end()
    await vi.advanceTimersByTimeAsync(10)
  })

  it('says nothing for a wait that ends in time, for a port that is not being let go of, and for port 0', async () => {
    const { released, end } = held()
    releasingPort('tcp', 9003, released)
    void portReleased('tcp', 9003)
    await vi.advanceTimersByTimeAsync(WAIT_BEFORE_WARNING_MS - 1)
    end()
    await vi.advanceTimersByTimeAsync(WAIT_BEFORE_WARNING_MS * 5)
    expect(portReleased('tcp', 9004)).toBeUndefined()
    expect(portReleased('tcp', 0)).toBeUndefined()
    await vi.advanceTimersByTimeAsync(WAIT_BEFORE_WARNING_MS * 5)
    expect(warn).not.toHaveBeenCalled()
  })

  it('keeps the wait itself as it was: the promise answered settles with the release', async () => {
    const { released, end } = held()
    releasingPort('tcp', 9005, released, 'A request is open.')
    const wait = portReleased('tcp', 9005)
    let settled = false
    void wait?.then(() => { settled = true })
    await vi.advanceTimersByTimeAsync(WAIT_BEFORE_WARNING_MS)
    expect(settled).toBe(false)
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/ A request is open\.$/)
    end()
    await vi.advanceTimersByTimeAsync(10)
    expect(settled).toBe(true)
  })
})
