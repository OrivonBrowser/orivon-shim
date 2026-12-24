// A removal or a rename made before this realm heard that names share bytes is put right after it. A refusal then is not
// the call's: it was made, and asked again would say the file was never there.

import { describe, expect, it, vi } from 'vitest'
import type { StoreFs } from '../link-store.js'

const refusing = new Proxy({} as StoreFs, {
  get: () => async () => { throw Object.assign(new Error('too many calls'), { name: 'OrivonError', code: 'limit' }) }
})

async function learnedMeanwhile (): Promise<{ names: typeof import('../names.js'), plainly: () => Promise<void>, made: () => number }> {
  vi.resetModules()
  const [names, links, store] = await Promise.all([import('../names.js'), import('../links.js'), import('../link-store.js')])
  store.useLinkFs(refusing)
  let times = 0
  return { names, plainly: async () => { times++; links.heardOf({ gen: 'g', seq: 1, hard: true, log: [] }) }, made: () => times }
}

describe('a call made before the links were known of', () => {
  const call = { syscall: 'unlink', path: 'a' }

  it.each([
    ['unlink', async (on: Awaited<ReturnType<typeof learnedMeanwhile>>) => { await on.names.removeOne('a', call, on.plainly) }],
    ['rm of a tree', async (on: Awaited<ReturnType<typeof learnedMeanwhile>>) => { await on.names.removeTree('a', call, on.plainly) }],
    ['rename', async (on: Awaited<ReturnType<typeof learnedMeanwhile>>) => { await on.names.renameOne('a', 'b', call, on.plainly) }]
  ])('%s answers as made', { timeout: 30_000 }, async (_, run) => {
    const on = await learnedMeanwhile()
    await run(on)
    expect(on.made()).toBe(1)
  })
})
