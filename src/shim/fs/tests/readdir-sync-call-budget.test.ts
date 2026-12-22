// `readdirSync` with `withFileTypes` stats each entry over the synchronous twin. A stat the origin's budget refuses is asked
// again as every synchronous call is (sync-orivon.ts's `guardedSync`); only an entry that vanished reads as no kind.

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
    expect(() => fs.readdirSync('top', { withFileTypes: true })).toThrow(expect.objectContaining({ code: 'denied', syscall: 'lstat', path: 'top/locked' }))
  })

  it('spins a refused stat out on a thread that may not block', async () => {
    // The page's main thread cannot wait (Atomics.wait is refused there).
    let refused = 3
    installTwin(['a.txt'], () => {
      if (refused-- > 0) throw Object.assign(new Error('this origin is calling too frequently; wait and retry'), { name: 'OrivonError', code: 'limit' })
      return file
    })
    const wait = vi.spyOn(Atomics, 'wait').mockImplementation(() => { throw new TypeError('Atomics.wait cannot be called in this context') })
    const fs = await import('../fs.js')
    const [entry] = fs.readdirSync('top', { withFileTypes: true }) as readonly Listed[]
    expect(entry!.isFile()).toBe(true)
    wait.mockRestore()
  })
})
