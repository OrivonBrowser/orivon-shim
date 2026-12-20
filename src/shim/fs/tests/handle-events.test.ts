// A `FileHandle` is an event emitter, as Node's is, and emits what Node's emits: `'close'`, once, from the first call of
// `close()`, with no argument, after the close has started and before the call returns. Each case runs on the handle
// Node's `fs/promises` gives and on the package's, over the fake file handle of `tests/support/`.

import { open as nodeOpen } from 'node:fs/promises'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter as NodeEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createFakeFileHandle, type FakeFileHandle } from '../../tests/support/fake-file-handle.js'
import { withNoLinksOrivon } from '../../tests/support/link-table.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }
interface Handle { close: () => Promise<void>, on: NodeEmitter['on'], once: NodeEmitter['once'], off: NodeEmitter['off'], listenerCount: NodeEmitter['listenerCount'], emit: NodeEmitter['emit'], eventNames: NodeEmitter['eventNames'] }
interface Side { emitter: typeof NodeEmitter, handle: Handle, log: string[], closing: () => boolean, done: () => Promise<void> }

afterEach(() => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
})

/** Each side, with `closing()` true once its own file has been asked to close. */
const sides: Array<[string, () => Promise<Side>]> = [
  ['Node\'s', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orivon-handle-events-'))
    writeFileSync(join(dir, 'f'), 'abc')
    const real = await nodeOpen(join(dir, 'f'), 'r')
    let closeCalled = false
    const close = real.close.bind(real)
    // Node's handle keeps `close` as an own property; its first call is the one the event follows.
    Object.defineProperty(real, 'close', { value: () => { closeCalled = true; return close() } })
    return { emitter: NodeEmitter, handle: real as unknown as Handle, log: [], closing: () => closeCalled, done: async () => { await close(); rmSync(dir, { recursive: true, force: true }) } }
  }],
  ['the package\'s', async () => {
    const fake: FakeFileHandle = createFakeFileHandle(new Uint8Array([1, 2, 3]))
    ;(globalThis as GlobalWithOrivon).orivon = withNoLinksOrivon({ fs: { open: async () => fake.handle } } as unknown as Orivon)
    const fs = await import('../promises.js')
    // Read after the reset of the module registry, from the registry the handle's own `events` came from.
    const { EventEmitter: PageEmitter } = await import('../../polyfills/events.js')
    const handle = await (fs.default as unknown as { open: (path: string, flags: string) => Promise<Handle> }).open('f', 'r')
    return { emitter: PageEmitter as unknown as typeof NodeEmitter, handle, log: [], closing: () => fake.closed(), done: async () => { await handle.close() } }
  }]
]

describe.each(sides)('the FileHandle of %s fs.promises.open', (_side, open) => {
  it('is an event emitter of its side\'s package with no event until it closes', async () => {
    const { emitter, handle, done } = await open()
    expect(handle).toBeInstanceOf(emitter)
    expect(handle.eventNames()).toEqual([])
    expect(handle.listenerCount('close')).toBe(0)
    await done()
  })

  it('emits \'close\' once, with no argument, as close() is called: the close has started and the call has not returned', async () => {
    const { handle, log, closing, done } = await open()
    handle.on('close', (...args: unknown[]) => { log.push(`close event with ${args.length} arguments, closing ${String(closing())}`) })
    const promise = handle.close()
    log.push('close() returned')
    await promise
    log.push('close() settled')
    expect(log).toEqual(['close event with 0 arguments, closing true', 'close() returned', 'close() settled'])
    await done()
  })

  it('emits it for the first call only: a second call, even a concurrent one, adds none', async () => {
    const { handle, done } = await open()
    let count = 0
    handle.on('close', () => { count++ })
    const first = handle.close()
    const second = handle.close()
    await Promise.all([first, second])
    await handle.close()
    expect(count).toBe(1)
    await done()
  })

  it('takes once and off, and counts listeners', async () => {
    const { handle, done } = await open()
    let once = 0
    let removed = 0
    const listener = (): void => { removed++ }
    handle.once('close', () => { once++ })
    handle.on('close', listener)
    handle.off('close', listener)
    expect(handle.listenerCount('close')).toBe(1)
    await handle.close()
    expect([once, removed, handle.listenerCount('close')]).toEqual([1, 0, 0])
    await done()
  })

  it('lets the error of a listener out of close() at once, the close having started', async () => {
    const { handle, closing, done } = await open()
    handle.on('close', () => { throw new Error('listener threw') })
    let promise: Promise<void> | undefined
    expect(() => { promise = handle.close() }).toThrow('listener threw')
    expect(promise).toBeUndefined()
    expect(closing()).toBe(true)
    await done().catch(() => undefined)
  })

  it('throws for an \'error\' event nobody listens to, as an emitter does', async () => {
    const { handle, done } = await open()
    expect(() => handle.emit('error', new Error('unlistened'))).toThrow('unlistened')
    await done()
  })
})
