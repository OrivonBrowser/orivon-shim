// The changes a program's kernel asks the realm that serves it for, one after the other: the realm goes on holding the store's token between them, and
// writes out a name only once it is known to stay. A realm that dies at any call leaves each change that was answered made, and the one under way made or not.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { STORE_CHANGE } from '../../worker/sync-channel.js'
import { dying, hiddenIn, orivonOf, seen, type Family } from './support/link-deaths.js'
import type { LinkFs } from './support/link-stress-loops.js'

const globals = globalThis as { orivon?: unknown, [STORE_CHANGE]?: (order: readonly unknown[]) => Promise<{ outcome: { errno?: string } }> }

afterEach(() => {
  delete globals.orivon
  vi.unstubAllGlobals()
  vi.resetModules()
})

/** `stale`: how long a holder is silent before another takes it for dead. A busy computer holds up a live one for longer than the tests of dead ones wait. */
const realm = async (stale = 30): Promise<LinkFs> => {
  vi.resetModules()
  const { linkTiming } = await import('../link-lock.js')
  Object.assign(linkTiming, { stale, look: 3, readerWait: 5, looks: 2 })
  return await import('../fs.js')
}

type Order = readonly [string, ...string[]]
const RUNS: Readonly<Record<string, readonly Order[]>> = {
  'a file linked to the name it is to have, and its first name removed, twice': [['linking', 'f/a', 'f/n'], ['unlinking', 'f/a'], ['linking', 'f/z', 'f/d/n'], ['unlinking', 'f/z']],
  'a file linked, and the new name removed': [['linking', 'f/a', 'f/n'], ['unlinking', 'f/n']],
  'a file linked, renamed, and another removed': [['linking', 'f/a', 'f/n'], ['renaming', 'f/a', 'f/b'], ['unlinking', 'f/z']],
  'three names, the first removed': [['linking', 'f/a', 'f/n'], ['linking', 'f/a', 'f/m'], ['unlinking', 'f/a']],
  'a name taken again by another file': [['linking', 'f/a', 'f/n'], ['unlinking', 'f/a'], ['renaming', 'f/z', 'f/a'], ['linking', 'f/a', 'f/z'], ['unlinking', 'f/n']]
}

async function site (disk: RealDiskFs, family: Family, stale?: number): Promise<void> {
  globals.orivon = orivonOf(disk, family)
  const { promises: p } = await realm(stale)
  await p.mkdir('f/d', { recursive: true })
  for (const path of ['f/a', 'f/z', 'w']) await p.writeFile(path, `bytes of ${path}`)
  await p.link('w', 'w2')
}

const BY_NODE = { linking: 'link', unlinking: 'unlink', renaming: 'rename' } as Readonly<Record<string, 'link' | 'unlink' | 'rename'>>

/** What the site holds before the first of `orders` and after each. */
async function states (orders: readonly Order[]): Promise<Array<Record<string, string>>> {
  const disk = await createRealDiskFs()
  try {
    await site(disk, 'worker')
    const fs = await realm()
    const all = [await seen(fs)]
    for (const [name, ...paths] of orders) {
      await (fs.promises[BY_NODE[name] as 'link'] as (...paths: string[]) => Promise<void>)(...paths)
      all.push(await seen(fs))
    }
    return all
  } finally {
    await disk.cleanup()
  }
}

describe.each(['page', 'without a channel'] as const)('a realm that dies between or in the changes of a program, %s', (family) => {
  it.each(Object.keys(RUNS))('%s', async (name) => {
    vi.stubGlobal('BroadcastChannel', undefined)
    const orders = RUNS[name] as readonly Order[]
    const wanted = await states(orders)
    let deaths = 0
    for (let count = 1; ; count += 1) {
      const disk = await createRealDiskFs()
      try {
        await site(disk, family)
        const doomed = await realm()
        await doomed.promises.stat('w')
        let answered = 0
        let at: string | undefined
        const death = new Promise<void>((resolve) => { globals.orivon = dying(disk, family, count, (call) => { at = call; resolve() }) })
        const change = globals[STORE_CHANGE] as NonNullable<(typeof globals)[typeof STORE_CHANGE]>
        const all = (async () => { for (const order of orders) { expect((await change(order)).outcome.errno).toBeUndefined(); if (at === undefined) answered += 1 } })()
        await Promise.race([all.catch(() => {}), death.then(async () => { await new Promise((resolve) => setTimeout(resolve, 5)) })])
        // The token is given back, or its holder dies at that.
        if (at === undefined) await new Promise((resolve) => setTimeout(resolve, 80))

        globals.orivon = orivonOf(disk, family)
        const next = await realm()
        await next.promises.symlink('nowhere', 'next')
        await next.promises.unlink('next')
        const found = await seen(await realm())
        const store = await disk.orivon.fs.readdir('.orivon-shim-links')
        const could = [wanted[answered], ...(at === undefined ? [] : [wanted[answered + 1] ?? wanted[answered]])]
        expect(could.map((one) => JSON.stringify(one)), `died at ${String(at)} after ${String(answered)}`).toContain(JSON.stringify(found))
        expect([store.filter((file) => file.startsWith('h')).length, await disk.orivon.fs.readdir('.orivon-shim-links/lock')]).toEqual([hiddenIn(found), ['free']])
        if (at === undefined) break
        deaths += 1
      } finally {
        await disk.cleanup()
      }
    }
    expect(deaths).toBeGreaterThan(8)
  }, 300_000)
})

it('a page that goes in the middle of a change, as its blocking calls come up, leaves the change to whoever takes over', async () => {
  vi.stubGlobal('BroadcastChannel', undefined)
  const goes: Array<() => void> = []
  vi.stubGlobal('addEventListener', (type: string, listener: () => void) => { if (type === 'pagehide') goes.push(listener) })
  const orders = RUNS['three names, the first removed'] as readonly Order[]
  const wanted = await states(orders)
  for (let count = 1; ; count += 1) {
    const disk = await createRealDiskFs()
    try {
      await site(disk, 'without a channel')
      const doomed = await realm()
      await doomed.promises.stat('w')
      goes.splice(0, goes.length - 1)
      let answered = 0
      let at: string | undefined
      const death = new Promise<void>((resolve) => { globals.orivon = dying(disk, 'without a channel', count, (call) => { at = call; resolve() }) })
      const change = globals[STORE_CHANGE] as NonNullable<(typeof globals)[typeof STORE_CHANGE]>
      const all = (async () => { for (const order of orders) { await change(order); if (at === undefined) answered += 1 } })()
      await Promise.race([all, death])
      if (at === undefined) break
      await new Promise((resolve) => setTimeout(resolve, 5))
      globals.orivon = orivonOf(disk, 'page')
      for (const gone of goes) gone()

      const next = await realm()
      await next.promises.symlink('nowhere', 'next')
      await next.promises.unlink('next')
      const found = await seen(await realm())
      expect([wanted[answered], wanted[answered + 1]].map((one) => JSON.stringify(one)), `died at ${at} after ${String(answered)}`).toContain(JSON.stringify(found))
    } finally {
      await disk.cleanup()
    }
  }
}, 300_000)

describe('the token between two changes of a program', () => {
  /** A site, the changes a program asks for in it, the calls each costs, and a second realm. */
  async function world (channel = false, family: Family = 'page') {
    if (!channel) vi.stubGlobal('BroadcastChannel', undefined)
    const disk = await createRealDiskFs()
    // With a channel the holder is alive and asked: none of the realms, the one that made the site among them, may take it for dead.
    const stale = channel ? 3000 : 30
    await site(disk, family, stale)
    const { promises: p } = await realm(stale)
    const change = globals[STORE_CHANGE] as NonNullable<(typeof globals)[typeof STORE_CHANGE]>
    await p.stat('w')
    return { disk, p, change, other: (await realm(stale)).promises }
  }

  it('is not taken again for each: a file linked and its first name removed is one rename', async () => {
    const { disk, change } = await world()
    try {
      const calls: string[] = []
      const twin = (globals.orivon as Record<symbol, { fs: Record<string, (...args: unknown[]) => unknown> }>)[Symbol.for('orivon.synchronous')]!.fs
      for (const [name, member] of Object.entries(twin)) twin[name] = (...args) => { calls.push(`${name} ${String(args[0])}`); return member(...args) }
      await change(['linking', 'f/a', 'f/n'])
      calls.length = 0
      await change(['unlinking', 'f/a'])
      await change(['linking', 'f/z', 'f/m'])
      await change(['unlinking', 'f/z'])
      expect(calls.filter((one) => one.startsWith('rename')).length).toBe(2)
      expect(calls.length).toBeLessThan(17)
    } finally {
      await disk.cleanup()
    }
  })

  // The state goes to an open file and the name is made by a call of its own: nothing makes the two in the order they were asked in.
  it('makes the new name only once the state tells of it: a realm that dies before its state is written leaves no empty file there', async () => {
    const { disk, p, change } = await world(false, 'without a channel')
    try {
      await change(['linking', 'f/z', 'f/m'])
      await p.stat('f/m')
      const orivon = globals.orivon as { fs: Record<string, (...args: unknown[]) => Promise<unknown>> }
      const never = new Promise<never>(() => {})
      let dead = false
      const files = new Proxy(orivon.fs, {
        get: (fs, name: string) => {
          const member = fs[name] as (...args: unknown[]) => Promise<unknown>
          return async (...args: unknown[]) => {
            if (dead) return await never
            const answer = await member.apply(fs, args)
            if (name !== 'open' || !String(args[0]).includes('/lock/')) return answer
            // Written by a thread that is gone before its turn comes, as a tab that is closed leaves it.
            return Object.assign(Object.create(answer as object) as object, { write: async () => { setTimeout(() => { dead = true }, 30); return await never } })
          }
        }
      })
      globals.orivon = { ...orivon, fs: files }
      const { promises: doomed } = await realm()
      await doomed.stat('w')
      const last = globals[STORE_CHANGE] as NonNullable<(typeof globals)[typeof STORE_CHANGE]>
      void last(['linking', 'f/a', 'f/n']).catch(() => {})
      await vi.waitFor(() => { expect(dead).toBe(true) }, { timeout: 5000 })
      globals.orivon = orivon
      const next = (await realm()).promises
      await next.symlink('nowhere', 'next')
      expect(await next.readFile('f/n', 'utf8').then(String, (error: unknown) => (error as { code?: unknown }).code)).toBe('ENOENT')
      expect(await next.readFile('f/a', 'utf8')).toBe('bytes of f/a')
    } finally {
      await disk.cleanup()
    }
  })

  it('is made whole before the realm that holds it looks at the file: both names stay names of it', async () => {
    const { disk, p, change } = await world()
    try {
      await change(['linking', 'f/a', 'f/n'])
      expect([(await p.lstat('f/a')).nlink, (await p.lstat('f/n')).nlink]).toEqual([2, 2])
      expect([await p.readFile('f/a', 'utf8'), await p.readFile('f/n', 'utf8')]).toEqual(['bytes of f/a', 'bytes of f/a'])
      await change(['linking', 'f/z', 'f/m'])
      await p.lstat('f/z')
      await p.lstat('f/m')
      await p.appendFile('f/z', ' and more')
      expect([await p.readFile('f/z', 'utf8'), await p.readFile('f/m', 'utf8')]).toEqual(['bytes of f/z and more', 'bytes of f/z and more'])
    } finally {
      await disk.cleanup()
    }
  })

  it('goes back to a realm that asks: what it finds is whole', async () => {
    const { disk, p, change, other } = await world(true)
    try {
      await change(['linking', 'f/a', 'f/n'])
      const from = performance.now()
      expect([await other.readFile('f/n', 'utf8'), (await other.stat('f/a')).nlink, await p.readFile('f/n', 'utf8')]).toEqual(['bytes of f/a', 2, 'bytes of f/a'])
      expect(performance.now() - from).toBeLessThan(2000)
      await change(['linking', 'f/z', 'f/m'])
      await other.unlink('f/z')
      await change(['unlinking', 'f/n'])
      expect([await other.readFile('f/m', 'utf8'), (await p.stat('f/m')).nlink, (await other.stat('f/a')).nlink]).toEqual(['bytes of f/z', 1, 1])
    } finally {
      await disk.cleanup()
    }
  })

  // What is refused, and whether it is while the link is asked for: what is left for later needs no room, but a disk may refuse anything.
  it.each([
    ['an entry', 'writeFile', /links\/[0-9a-f]{16}$/, true],
    ['the move of the bytes', 'rename', /^f\/a$/, false],
    ['the first name\'s empty file', 'writeFile', /^f\/a$/, false]
  ] as const)('a disk that refuses %s loses no byte, and the site\'s other files are removed as ever', async (_what, member, which, atOnce) => {
    const { disk, change } = await world()
    const told = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const twin = (globals.orivon as Record<symbol, { fs: Record<string, (...args: unknown[]) => unknown> }>)[Symbol.for('orivon.synchronous')]!.fs
      const real = twin[member] as (...args: unknown[]) => unknown
      let refusals = 0
      twin[member] = (...args) => {
        if (!which.test(String(args[0]))) return real(...args)
        refusals += 1
        throw Object.assign(new Error('no room'), { name: 'OrivonError', code: 'internal', platformCode: 'ENOSPC' })
      }
      const linked = await change(['linking', 'f/a', 'f/n']).then(() => true, () => false)
      expect(linked).toBe(!atOnce)
      // The disk goes on refusing, and room can be made.
      expect((await change(['unlinking', 'f/z'])).outcome.errno).toBeUndefined()
      expect(refusals).toBeGreaterThan(0)
      await new Promise((resolve) => setTimeout(resolve, 100))
      twin[member] = real
      const next = (await realm()).promises
      expect([await next.readFile('f/a', 'utf8'), (await next.stat('f/a')).nlink, [...await next.readdir('f')].sort()]).toEqual(['bytes of f/a', 1, ['a', 'd']])
      const store = await disk.orivon.fs.readdir('.orivon-shim-links')
      expect([store.filter((name) => name.startsWith('h')).length, await disk.orivon.fs.readdir('.orivon-shim-links/lock')]).toEqual([1, ['free']])
      expect(told.mock.calls.length > 0).toBe(!atOnce)
    } finally {
      told.mockRestore()
      await disk.cleanup()
    }
  })

  it('a full disk refuses a link at once, whatever code it shares with a limiter that is busy', async () => {
    const { disk, p, change } = await world()
    try {
      const twin = (globals.orivon as Record<symbol, { fs: Record<string, (...args: unknown[]) => unknown> }>)[Symbol.for('orivon.synchronous')]!.fs
      const real = twin['writeFile'] as (...args: unknown[]) => unknown
      twin['writeFile'] = (...args) => {
        if (!/links\/[0-9a-f]{16}$/.test(String(args[0]))) return real(...args)
        throw Object.assign(new Error('the filesystem operation failed'), { name: 'OrivonError', code: 'limit', platformCode: 'ENOSPC' })
      }
      const from = performance.now()
      await expect(change(['linking', 'f/a', 'f/n'])).rejects.toMatchObject({ platformCode: 'ENOSPC' })
      expect(performance.now() - from).toBeLessThan(2000)
      twin['writeFile'] = real
      expect([await p.readFile('f/a', 'utf8'), (await p.stat('f/a')).nlink]).toEqual(['bytes of f/a', 1])
    } finally {
      await disk.cleanup()
    }
  })

  it.each(['without a channel', 'page'] as const)('a disk that is full by the time a link is written out has the room that was kept for it, %s', async (family) => {
    const { disk, p, change } = await world(false, family)
    const told = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await change(['linking', 'f/a', 'f/n'])
      const orivon = globals.orivon as { fs: object, [Symbol.iterator]?: unknown } & Record<symbol, { fs: object }>
      const files = (family === 'page' ? orivon[Symbol.for('orivon.synchronous')]!.fs : orivon.fs) as Record<string, (...args: unknown[]) => unknown>
      const real = files['writeFile'] as (...args: unknown[]) => unknown
      // Room that is given back is somebody else's at once: a file is written over where it is, or not at all.
      files['writeFile'] = (...args) => {
        if ((args[1] as Uint8Array).length === 0) return real(...args)
        const error = Object.assign(new Error('no room'), { name: 'OrivonError', code: 'limit', platformCode: 'ENOSPC' })
        if (family === 'page') throw error
        return Promise.reject(error)
      }
      await new Promise((resolve) => setTimeout(resolve, 200))
      expect([await disk.orivon.fs.readdir('.orivon-shim-links/lock'), told.mock.calls.length]).toEqual([['free'], 0])
      expect([await p.readFile('f/n', 'utf8'), await p.readFile('f/a', 'utf8'), (await p.stat('f/n')).nlink]).toEqual(['bytes of f/a', 'bytes of f/a', 2])
      // What a program's kernel does then: the first name goes, and the bytes stay under the other.
      if (family !== 'page') expect((await change(['unlinking', 'f/a'])).outcome.errno).toBeUndefined()
      files['writeFile'] = real
      expect(await p.readFile('f/n', 'utf8')).toBe('bytes of f/a')
    } finally {
      told.mockRestore()
      await disk.cleanup()
    }
  })

  it.each(['without a channel', 'page'] as const)('a full disk refuses each link that finds no room, not the first alone, %s', async (family) => {
    const { disk, p, change } = await world(false, family)
    const told = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const files = (family === 'page' ? (globals.orivon as Record<symbol, { fs: object }>)[Symbol.for('orivon.synchronous')]!.fs : (globals.orivon as { fs: object }).fs) as Record<string, (...args: unknown[]) => unknown>
      const real = files['writeFile'] as (...args: unknown[]) => unknown
      files['writeFile'] = (...args) => {
        // The state's own file is written where it is by whoever can.
        if ((args[1] as Uint8Array).length === 0 || String(args[0]).includes('/lock/')) return real(...args)
        const error = Object.assign(new Error('no room'), { name: 'OrivonError', code: 'limit', platformCode: 'ENOSPC' })
        if (family === 'page') throw error
        return Promise.reject(error)
      }
      for (const to of ['f/n', 'f/m', 'f/o']) await expect(change(['linking', 'f/a', to])).rejects.toMatchObject({ platformCode: 'ENOSPC' })
      await new Promise((resolve) => setTimeout(resolve, 200))
      files['writeFile'] = real
      expect([await p.readFile('f/a', 'utf8'), (await p.stat('f/a')).nlink, [...await p.readdir('f')].sort()]).toEqual(['bytes of f/a', 1, ['a', 'd', 'z']])
      await change(['linking', 'f/a', 'f/n'])
      await new Promise((resolve) => setTimeout(resolve, 200))
      expect([await p.readFile('f/n', 'utf8'), (await p.stat('f/a')).nlink, await disk.orivon.fs.readdir('.orivon-shim-links/lock')]).toEqual(['bytes of f/a', 2, ['free']])
      expect((await disk.orivon.fs.readdir('.orivon-shim-links')).filter((name) => name.startsWith('t'))).toEqual([])
    } finally {
      told.mockRestore()
      await disk.cleanup()
    }
  })

  it.each(['without a channel', 'page'] as const)('a link that is refused was never said to be made: no realm takes its names from the files that have them, %s', async (family) => {
    const { disk, change } = await world(false, family)
    try {
      const stateOf = async (): Promise<{ seq: number, log: unknown[] }> => ((await change(['looking'] as never)) as unknown as { state: { seq: number, log: unknown[] } }).state
      const before = await stateOf()
      for (const [from, to, errno] of [['f/none', 'f/z', 'ENOENT'], ['f/a', 'f/z', 'EEXIST'], ['f/d', 'f/n', 'EPERM'], ['f/a', 'none/n', 'ENOENT']]) expect((await change(['linking', from as string, to as string])).outcome.errno).toBe(errno)
      const after = await stateOf()
      expect([after.seq, after.log]).toEqual([before.seq, before.log])
    } finally {
      await disk.cleanup()
    }
  })

  it('a name that is there is refused, and the file keeps its one name', async () => {
    const { disk, p, change } = await world()
    try {
      expect((await change(['linking', 'f/a', 'f/z'])).outcome.errno).toBe('EEXIST')
      expect([(await p.stat('f/a')).nlink, await p.readFile('f/z', 'utf8')]).toEqual([1, 'bytes of f/z'])
    } finally {
      await disk.cleanup()
    }
  })
})
