// What a Worker takes for news from outside when the realm that serves it changes the links for it: somebody else's change, for then whatever it
// remembers of the site's files may be old, and not its own, or a program that links each file it makes would remember nothing.

import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { STORE_CHANGE } from '../../worker/sync-channel.js'
import { createOrivonClient } from '../../worker/orivon-client.js'
import { serveOrivon } from '../../worker/orivon-server.js'

const globals = globalThis as { orivon?: unknown }
type Log = Array<readonly [number, { name: string, path: string, target: string | null, hard?: string }]>
let ends: Array<() => void> = []
beforeEach(() => { vi.resetModules(); vi.stubGlobal('BroadcastChannel', undefined) })
afterEach(() => { for (const end of ends.splice(0)) end(); delete globals.orivon; vi.unstubAllGlobals() })

const named = (at: number, path: string, id: string): Log[number] => [at, { name: `e${String(at)}`, path, target: `/orivon/app/.orivon-shim-links/h${id}`, hard: id }]

/** A Worker's links over a serving realm that answers each change with the next of `answers`. */
async function worker (answers: ReadonlyArray<{ outcome: object, log: Log }>): Promise<{ change: (order: readonly unknown[]) => Promise<unknown>, heard: () => number }> {
  const left = [...answers]
  let state = { gen: 'g', seq: 0, hard: true, log: [] as Log }
  const ask = async (): Promise<unknown> => {
    const next = left.shift()
    if (next === undefined) throw new Error('nothing more was to be asked')
    state = { ...state, seq: next.log.at(-1)?.[0] ?? state.seq, log: [...state.log, ...next.log] }
    return { outcome: next.outcome, state }
  }
  globals.orivon = { fs: { readdir: async () => [], stat: async () => { throw Object.assign(new Error('none'), { code: 'notFound' }) } }, [STORE_CHANGE]: { ask } }
  const links = await import('../links.js')
  const { onArrival } = await import('../outside.js')
  const { change } = await import('../link-changes.js')
  links.replaceAll([], state)
  let count = 0
  onArrival(() => { count++ })
  return { change: change as never, heard: () => count }
}

it('is nothing of its own: a file linked, and its first name removed', async () => {
  const { change, heard } = await worker([
    { outcome: { done: true, late: true }, log: [named(1, 'd/tmp', 'a1'), named(2, 'd/new', 'a1')] },
    { outcome: { done: true, late: true }, log: [[3, { name: 'e1', path: 'd/tmp', target: null }], [4, { name: 'e2', path: 'd/new', target: null }]] }
  ])
  await change(['linking', 'd/tmp', 'd/new'])
  await change(['unlinking', 'd/tmp'])
  expect(heard()).toBe(0)
})

it('is a change somebody else made before, a name that was taken, and a call that failed', async () => {
  const others = await worker([{ outcome: { done: true }, log: [named(1, 'x/theirs', 'b1'), named(2, 'd/tmp', 'a1'), named(3, 'd/new', 'a1')] }])
  await others.change(['linking', 'd/tmp', 'd/new'])
  expect(others.heard()).toBe(1)
  vi.resetModules()
  const taken = await worker([{ outcome: { errno: 'EEXIST' }, log: [] }])
  await taken.change(['linking', 'd/tmp', 'd/new'])
  expect(taken.heard()).toBe(1)
  vi.resetModules()
  const failed = await worker([])
  await expect(failed.change(['linking', 'd/tmp', 'd/new'])).rejects.toThrow()
  expect(failed.heard()).toBe(1)
})
