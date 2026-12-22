// `readdirSync` with `withFileTypes` asks an entry's kind, a `stat` over the synchronous twin, when the entry is first looked
// at, or takes it from the cache of what this realm has already met (kind-cache.ts). A stat the origin's budget refuses is
// asked again as every synchronous call is (sync-orivon.ts's `guardedSync`); only an entry that vanished reads as no kind.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import type { FileStat } from '../../../contracts/handles.js'
import { withNoLinksOrivon } from '../../tests/support/link-table.js'

const SYNCHRONOUS = Symbol.for('orivon.synchronous')

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

const folder: FileStat = { size: 0, isFile: false, isDirectory: true, mtimeMs: 0 }
const file: FileStat = { size: 1, isFile: true, isDirectory: false, mtimeMs: 0 }

function failure (code: string, platformCode?: string): Error {
  return Object.assign(new Error(`${code} failure`), { name: 'OrivonError', code, ...(platformCode === undefined ? {} : { platformCode }) })
}

/** A Worker's synchronous twin over a folder `top` of the names given, each stat answered by `stat`. */
function installTwin (names: readonly string[], stat: (path: string) => FileStat): void {
  const fs = { readdir: () => names, stat }
  ;(globalThis as GlobalWithOrivon).orivon = withNoLinksOrivon({ [SYNCHRONOUS]: { fs } } as unknown as Orivon)
}

afterEach(() => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
})

interface Listed { name: string, isFile: () => boolean, isDirectory: () => boolean }

describe('readdirSync with withFileTypes', () => {
  it('asks a refused stat again and answers the real kind', async () => {
    let refused = 3
    installTwin(['a.txt', 'sub'], (path) => {
      if (refused-- > 0) throw failure('limit')
      return path.endsWith('sub') ? folder : file
    })
    const fs = await import('../fs.js')
    const entries = fs.readdirSync('top', { withFileTypes: true }) as readonly Listed[]
    expect(entries.map((entry) => [entry.name, entry.isFile(), entry.isDirectory()])).toEqual([['a.txt', true, false], ['sub', false, true]])
  })

  it('reads an entry that vanished since the listing as neither a file nor a folder', async () => {
    installTwin(['kept', 'gone'], (path) => {
      if (path.endsWith('gone')) throw failure('notFound', 'ENOENT')
      return file
    })
    const fs = await import('../fs.js')
    const entries = fs.readdirSync('top', { withFileTypes: true }) as readonly Listed[]
    expect(entries.map((entry) => [entry.name, entry.isFile(), entry.isDirectory()])).toEqual([['kept', true, false], ['gone', false, false]])
  })

  it('throws the stat\'s own error for any other failure, never a kindless entry', async () => {
    installTwin(['kept', 'locked'], (path) => {
      if (path.endsWith('locked')) throw failure('denied')
      return file
    })
    const fs = await import('../fs.js')
    const [, locked] = fs.readdirSync('top', { withFileTypes: true }) as readonly Listed[]
    expect(() => locked?.isFile()).toThrow(expect.objectContaining({ code: 'denied', syscall: 'lstat', path: 'top/locked' }))
  })

  it('waits the budget out on a thread that may not block, and gives up on a budget that never refills', async () => {
    // The page's main thread cannot block (Atomics.wait is refused there), so it spins until the budget admits the call.
    let refusals = 3
    installTwin(['a.txt'], () => { if (refusals-- > 0) throw Object.assign(failure('limit'), { message: 'this origin is calling too frequently; wait and retry' }); return file })
    const wait = vi.spyOn(Atomics, 'wait').mockImplementation(() => { throw new TypeError('Atomics.wait cannot be called in this context') })
    const fs = await import('../fs.js')
    const [entry] = fs.readdirSync('top', { withFileTypes: true }) as readonly Listed[]
    expect(entry?.isFile()).toBe(true)
    refusals = Number.POSITIVE_INFINITY
    let now = 0
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => (now += 500))
    const [again] = fs.readdirSync('other', { withFileTypes: true }) as readonly Listed[]
    expect(() => again?.isFile()).toThrow(expect.objectContaining({ code: 'limit' }))
    clock.mockRestore()
    wait.mockRestore()
  })

  it('costs one call for 10,000 entries until a kind is asked, then one for each entry asked, once', async () => {
    const names = Array.from({ length: 10_000 }, (_, index) => `f${index}`)
    let stats = 0
    installTwin(names, () => { stats += 1; return file })
    const fs = await import('../fs.js')
    const entries = fs.readdirSync('top', { withFileTypes: true }) as readonly Listed[]
    expect(entries.map((entry) => entry.name)).toEqual(names)
    expect(stats).toBe(0)
    expect([entries[7]?.isFile(), entries[7]?.isDirectory(), entries[7]?.isFile()]).toEqual([true, false, true])
    expect(stats).toBe(1)
  })

  it('answers a kind it has already met without a stat, until the path is removed or renamed', async () => {
    let stats = 0
    const fs = { readdir: () => ['a', 'sub'], stat: (path: string) => { stats += 1; return path.endsWith('sub') ? folder : file }, rm: () => {}, rename: () => {}, mkdir: () => {}, writeFile: () => {} }
    ;(globalThis as GlobalWithOrivon).orivon = withNoLinksOrivon({ [SYNCHRONOUS]: { fs } } as unknown as Orivon)
    const shim = await import('../fs.js')
    const list = (): Array<[boolean, boolean]> => (shim.readdirSync('top', { withFileTypes: true }) as readonly Listed[]).map((entry) => [entry.isFile(), entry.isDirectory()])
    expect(list()).toEqual([[true, false], [false, true]])
    expect(stats).toBe(2)
    expect(list()).toEqual([[true, false], [false, true]])
    expect(stats).toBe(2)
    shim.rmSync('top/sub', { recursive: true })
    stats = 0
    list()
    expect(stats).toBe(1)
    shim.renameSync('top', 'other')
    stats = 0
    list()
    expect(stats).toBe(2)
  })
})
