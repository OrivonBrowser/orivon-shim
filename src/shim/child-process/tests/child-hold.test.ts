// What a `ChildProcess` holds its realm with (child-hold.ts), where that realm ends on its own. What a browser does
// with the counts (a forked child that waits for its own child and then exits) is a browser's; this holds the counts.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FORK_LIVENESS_SYMBOL } from '../../worker/symbols.js'
import { ChildProcess, type ChildOptions } from '../child.js'

const own = globalThis as unknown as Record<symbol, unknown>
let held = 0

beforeEach(() => { held = 0; own[FORK_LIVENESS_SYMBOL] = { ref: () => { held++ }, unref: () => { held-- } } })
afterEach(() => { delete own[FORK_LIVENESS_SYMBOL]; vi.restoreAllMocks() })

const child = (over: Partial<ChildOptions> = {}): ChildProcess => new ChildProcess({ spawnfile: 'node', spawnargs: ['node'], stdio: ['pipe', 'pipe', 'pipe'], ipc: false, serialization: 'json', ...over })
const closed = async (process: ChildProcess): Promise<void> => { await new Promise((resolve) => process.once('close', resolve)) }

describe('a child process holds the realm that started it', () => {
  it('holds it with the process and each piped output until it has closed', async () => {
    const running = child()
    expect(held).toBe(3)
    const end = closed(running)
    running.kill()
    await end
    expect(held).toBe(0)
  })

  it('lets go of each handle that is unref\'d, and takes it back', () => {
    const running = child({ ipc: true })
    expect(held).toBe(4)
    running.unref()
    ;(running.stdout as unknown as { unref: () => void }).unref()
    ;(running.stderr as unknown as { unref: () => void }).unref()
    expect(held).toBe(1)
    running.channel!.unref()
    expect(held).toBe(0)
    running.ref()
    expect(held).toBe(1)
  })

  it('has only the process and the channel where nothing is piped, and disconnect gives the channel back', () => {
    const running = child({ stdio: ['ignore', 'ignore', 'ignore'], ipc: true })
    expect(held).toBe(2)
    running.disconnect()
    expect(held).toBe(1)
    running.unref()
    expect(held).toBe(0)
  })

  it('is not held by a thread, which its Worker holds', () => {
    child({ thread: true })
    expect(held).toBe(0)
  })
})
