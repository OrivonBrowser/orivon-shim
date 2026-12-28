// Posted writes on a page that sends only two large file calls at once and holds the rest until it has run again, as
// the browser does: what was never sent is not reported as a full disk, later writes of the turn do not wait for it, and
// nothing is left behind.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { withNoLinksOrivon } from '../../tests/support/link-table.js'

const SYNCHRONOUS = Symbol.for('orivon.synchronous')
type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }
const CAP = 2 * 1024 * 1024
const AT_ONCE = 2

function installPage (): { stored: Map<string, Uint8Array>, posted: string[], names: () => string[], reading: string[] } {
  const stored = new Map<string, Uint8Array>()
  const posted: string[] = []
  const reading: string[] = []
  /** The app's own files, without the shim's. */
  const names = (): string[] => [...stored.keys()].filter((path) => !path.startsWith('.orivon')).sort()
  const missing = (): Error => Object.assign(new Error('missing'), { name: 'OrivonError', code: 'notFound' })
  let held = 0
  const queue: Array<() => void> = []
  /** As the browser's preload: a turn is given back only after the page has run again. */
  const inTurn = async (run: () => void): Promise<void> => {
    if (held >= AT_ONCE) await new Promise<void>((resolve) => queue.push(resolve))
    held++
    run()
    await new Promise((resolve) => setTimeout(resolve, 0))
    held--
    queue.shift()?.()
  }
  const twin = {
    stat: (path: string) => { const bytes = stored.get(path); if (bytes === undefined) throw missing(); return { size: bytes.length, isFile: true, isDirectory: false, mtimeMs: 0 } },
    writeFile: (path: string, data: Uint8Array) => { stored.set(path, data) },
    rename: (from: string, to: string) => { stored.set(to, stored.get(from)!); stored.delete(from) },
    rm: (path: string) => { if (!stored.delete(path)) throw missing() },
    readdir: () => [],
    mkdir: () => {}
  }
  ;(globalThis as GlobalWithOrivon).orivon = withNoLinksOrivon({
    [SYNCHRONOUS]: { fs: twin },
    fs: {
      writeFile: async (path: string, data: Uint8Array) => { posted.push(path); await inTurn(() => { stored.set(path, data) }) },
      readFile: async (path: string) => { let bytes: Uint8Array | undefined; await inTurn(() => { reading.push(path); bytes = stored.get(path) }); return bytes ?? new Uint8Array(0) },
      rm: async (path: string) => { stored.delete(path) }
    }
  } as unknown as Orivon)
  return { stored, posted, names, reading }
}

afterEach(() => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.restoreAllMocks()
  vi.resetModules()
})

/** A clock that runs 500 ms at each look, so a wait ends at once. */
function quickClock (): void {
  let now = 0
  vi.spyOn(performance, 'now').mockImplementation(() => { now += 500; return now })
}

const turnsEnd = async (): Promise<void> => await new Promise((resolve) => setTimeout(resolve, 20))
const big = new Uint8Array(CAP + 1)

describe('more large synchronous writes in one turn than the page can send', () => {
  it('saves what was sent, does not call the rest a full disk, and leaves nothing behind', async () => {
    const { posted, names } = installPage()
    const fs = await import('../fs.js')
    quickClock()
    fs.writeFileSync('a', big)
    fs.writeFileSync('b', big)
    const unsent = expect.objectContaining({ code: 'ERR_ORIVON_FS_SYNC_UNSUPPORTED' })
    expect(() => fs.writeFileSync('c', big)).toThrow(unsent)
    const asked = posted.length
    expect(() => fs.writeFileSync('d', big)).toThrow(unsent)
    // Awaiting what is settled already lets no answer in.
    await Promise.resolve()
    expect(() => fs.writeFileSync('d', big)).toThrow(unsent)
    expect(posted.length).toBe(asked)
    await turnsEnd()
    expect(names()).toEqual(['a', 'b'])
    fs.writeFileSync('c', big)
    expect(names()).toEqual(['a', 'b', 'c'])
  })

  it('says the same where asynchronous reads of the app hold the page\'s turns', async () => {
    const { stored, reading } = installPage()
    stored.set('x', new Uint8Array(1))
    stored.set('y', new Uint8Array(1))
    const fs = await import('../fs.js')
    const reads = [fs.promises.readFile('x'), fs.promises.readFile('y')]
    while (reading.length < 2) await Promise.resolve()
    quickClock()
    expect(() => fs.writeFileSync('a', big)).toThrow(expect.objectContaining({ code: 'ERR_ORIVON_FS_SYNC_UNSUPPORTED' }))
    vi.restoreAllMocks()
    await Promise.all(reads)
    await turnsEnd()
  })
})
