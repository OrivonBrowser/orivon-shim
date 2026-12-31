// A store whose lock folder has no token is given one. A realm that ends at any call of that leaves the next one a token,
// the names as they were and a state that says the site has hard links.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { dying, orivonOf, seen, type Family } from './support/link-deaths.js'
import type { LinkFs } from './support/link-stress-loops.js'

const globals = globalThis as { orivon?: unknown }

afterEach(() => {
  delete globals.orivon
  vi.unstubAllGlobals()
  vi.resetModules()
})

const realm = async (): Promise<LinkFs> => {
  vi.resetModules()
  const { linkTiming } = await import('../link-lock.js')
  Object.assign(linkTiming, { stale: 30, look: 3, readerWait: 5, looks: 2 })
  return await import('../fs.js')
}

const LOCK = '.orivon-shim-links/lock'

/** A realm keeps the token for a moment after its change. */
async function givenBack (disk: RealDiskFs): Promise<void> {
  await expect.poll(async () => await disk.orivon.fs.readdir(LOCK), { timeout: 20_000 }).toEqual(['free'])
}

async function state (disk: RealDiskFs): Promise<{ names: readonly string[], hard: unknown }> {
  await givenBack(disk)
  const names = await disk.orivon.fs.readdir(LOCK)
  const bytes = await disk.orivon.fs.readFile(`${LOCK}/${String(names[0])}`)
  return { names, hard: (JSON.parse(new TextDecoder().decode(bytes)) as { hard: unknown }).hard }
}

async function broken (disk: RealDiskFs, family: Family): Promise<void> {
  globals.orivon = orivonOf(disk, family)
  const first = await realm()
  // In a folder: a name of the root is listed from an index that is written after it.
  await first.promises.mkdir('f')
  await first.promises.writeFile('f/a', 'bytes')
  await first.promises.link('f/a', 'f/b')
  await givenBack(disk)
  await disk.orivon.fs.rm(`${LOCK}/free`)
}

describe.each(['page', 'without a channel'] as const)('a lock folder without a token, %s', (family) => {
  it('is given one, whichever call the realm that gives it ends at', async () => {
    vi.stubGlobal('BroadcastChannel', undefined)
    let deaths = 0
    for (let count = 1; ; count += 1) {
      const disk = await createRealDiskFs()
      try {
        await broken(disk, family)
        const doomed = await realm()
        let at: string | undefined
        const death = new Promise<void>((resolve) => { globals.orivon = dying(disk, family, count, (call) => { at = call; resolve() }) })
        await Promise.race([doomed.promises.link('f/a', 'f/c').catch(() => {}), death.then(async () => { await new Promise((resolve) => setTimeout(resolve, 5)) })])
        globals.orivon = orivonOf(disk, family)
        const next = await realm()
        await next.promises.symlink('nowhere', 'next')
        await next.promises.unlink('next')
        const found = await seen(await realm())
        const made = 'f/c' in found
        const what = `bytes (${made ? '3' : '2'})`
        expect(found, `died at ${String(at)}`).toEqual({ 'f/': '', 'f/a': what, 'f/b': what, ...(made ? { 'f/c': what } : {}) })
        expect(await state(disk), `died at ${String(at)}`).toEqual({ names: ['free'], hard: true })
        if (at === undefined) break
        deaths += 1
      } finally {
        await disk.cleanup()
      }
    }
    expect(deaths).toBeGreaterThan(10)
  }, 300_000)

  it('is given one where several realms find it at once, and each makes its link', async () => {
    vi.stubGlobal('BroadcastChannel', undefined)
    for (let round = 0; round < 20; round += 1) {
      const disk = await createRealDiskFs()
      try {
        await broken(disk, family)
        const all = [await realm(), await realm(), await realm()]
        await Promise.all(all.map(async (one, index) => {
          await new Promise((resolve) => setTimeout(resolve, Math.random() * 4))
          await one.promises.link('f/a', `f/c${String(index)}`)
        }))
        expect(await state(disk)).toEqual({ names: ['free'], hard: true })
        expect(Object.values(await seen(await realm()))).toEqual(['', ...Array.from({ length: 5 }, () => 'bytes (5)')])
      } finally {
        await disk.cleanup()
      }
    }
  }, 300_000)
})
