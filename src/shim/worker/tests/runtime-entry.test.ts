// The Worker's entry point (runtime.ts): what the scope a Node thread or child runs in still has.

import { afterAll, describe, expect, it, vi } from 'vitest'

const seen: unknown[] = []
vi.mock('../early-globals.js', () => ({}))
vi.mock('../runtime-fork.js', () => ({ runFork: async () => { seen.push(typeof (globalThis as { postMessage?: unknown }).postMessage) } }))
vi.mock('../runtime-thread.js', () => ({ runThread: async (_start: unknown, parent: { post: (message: unknown) => void }) => { seen.push(typeof (globalThis as { postMessage?: unknown }).postMessage); parent.post({ type: 'started' }) } }))

afterAll(() => { vi.unstubAllGlobals() })

describe('the scope of a thread and of a forked child', () => {
  it('has no postMessage, as Node has none, and still reaches its parent', async () => {
    const post = vi.fn()
    vi.stubGlobal('postMessage', post)
    vi.stubGlobal('onmessage', null)
    await import('../runtime.js')
    const receive = (globalThis as unknown as { onmessage: (event: unknown) => void }).onmessage
    receive({ data: { type: 'thread' } })
    receive({ data: { type: 'fork' } })
    expect(seen).toEqual(['undefined', 'undefined'])
    expect(post).toHaveBeenCalledWith({ type: 'started' }, [])
  })
})
