// The Worker a WASIX program's kernel runs in: what its entry point does before the program starts.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ParentChannel } from '../parent.js'
import type { FromWorker, ToWorker } from '../protocol.js'
import { NOTICES } from '../sync-channel.js'

const heard: string[] = []
const handled: ToWorker[] = []
let ended = (): void => {}

vi.mock('../runtime-spawn-wasix.js', () => ({
  // Stands for the kernel, whose watchers and link store open the channel of the files.
  runThreaded: async (_start: unknown, _program: unknown, parent: ParentChannel) => {
    const { subscribeToOthers } = await import('../../fs/notices.js')
    parent.onMessage((message) => { handled.push(message) })
    subscribeToOthers((path, kind) => { heard.push(`${kind} ${path}`) })
    await new Promise<void>((resolve) => { ended = resolve })
  }
}))

afterEach(() => { vi.unstubAllGlobals() })

describe("a WASIX program's Worker", () => {
  it('hears of the changes the page makes to the files, which are in another partition', async () => {
    const posted: FromWorker[] = []
    const close = vi.fn()
    vi.stubGlobal('postMessage', (message: FromWorker) => { posted.push(message) })
    vi.stubGlobal('close', close)
    await import('../runtime-wasix.js')
    const send = (message: unknown): void => { (globalThis as unknown as { onmessage: (event: { data: unknown }) => void }).onmessage({ data: message }) }
    send({ type: 'spawn', program: { kind: 'threaded' }, args: [], env: {}, preopens: {}, origin: { names: [NOTICES] } })
    expect(posted).toEqual([{ type: 'origin', said: { t: 'up', names: [] } }])
    await vi.waitFor(() => { expect(posted).toContainEqual({ type: 'origin', said: { t: 'open', name: NOTICES } }) }, { timeout: 30_000 })
    send({ type: 'origin', said: { t: 'frame', name: NOTICES, data: { t: 'fs', path: 'made', kind: 'rename' } } })
    await vi.waitFor(() => { expect(heard).toEqual(['rename made']) })
    send({ type: 'signal', signal: 15 })
    expect(handled).toEqual([{ type: 'signal', signal: 15 }])
    ended()
    // One that closes itself may stay for good with the Workers it made: its maker is told, and ends it.
    await vi.waitFor(() => { expect(posted.at(-1)).toEqual({ type: 'over' }) })
    expect(close).not.toHaveBeenCalled()
  })
})
