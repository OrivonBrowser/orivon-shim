// What a synchronous fs call is held to on the page. The cap is the browser's: its synchronous-fs policy refuses a read
// or a write over 2 MiB with the code `limit`, and a page's main thread may not block to ask again, so the refusal is
// the read's answer, delivered once, as the code the browser gave, and a write over it is posted instead. The number
// is the browser's own and is stood in for here by a page that refuses above it. The calls that
// need the synchronous channel (a handle-based call, a Worker with no shared memory) refuse by name without it.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { withNoLinksOrivon } from '../../tests/support/link-table.js'

const SYNCHRONOUS = Symbol.for('orivon.synchronous')
type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

/** The most the browser's synchronous-fs policy lets one read or write carry. */
const CAP = 2 * 1024 * 1024

const refusal = (message: string): Error => Object.assign(new Error(message), { name: 'OrivonError', code: 'limit' })

/** A page: `readFileSync` and the twin's `writeFile` refuse above the cap, as the browser's policy does, and count the asks. */
function installPage (): { asked: string[], stored: Map<string, Uint8Array> } {
  const asked: string[] = []
  const stored = new Map<string, Uint8Array>()
  const twin = {
    stat: (path: string) => { asked.push(`stat ${path}`); const bytes = stored.get(path); if (bytes === undefined) throw Object.assign(new Error('missing'), { name: 'OrivonError', code: 'notFound' }); return { size: bytes.length, isFile: true, isDirectory: false, mtimeMs: 0 } },
    writeFile: (path: string, data: Uint8Array) => {
      asked.push(`writeFile ${path}`)
      if (data.length > CAP) throw refusal('the data exceeds the synchronous write size cap')
      stored.set(path, data)
    },
    rename: (from: string, to: string) => { stored.set(to, stored.get(from)!); stored.delete(from) },
    rm: (path: string) => { stored.delete(path) }
  }
  ;(globalThis as GlobalWithOrivon).orivon = withNoLinksOrivon({
    fs: {
      readFileSync: (path: string) => {
        asked.push(`readFileSync ${path}`)
        const bytes = stored.get(path)
        if (bytes === undefined) throw Object.assign(new Error('missing'), { name: 'OrivonError', code: 'not-found' })
        if (bytes.length > CAP) throw refusal('the file exceeds the synchronous read size cap')
        return bytes
      },
      // A posted write: here it lands as it is asked, as there is no other thread.
      writeFile: async (path: string, data: Uint8Array) => { if (path.startsWith('full')) return; stored.set(path, data) }
    },
    [SYNCHRONOUS]: { fs: twin }
  } as unknown as Orivon)
  return { asked, stored }
}

beforeEach(() => {
  // A page's main thread: Atomics.wait throws there, so a refused call is not asked again after a pause.
  vi.spyOn(Atomics, 'wait').mockImplementation(() => { throw new TypeError('Atomics.wait cannot be called in this context') })
})

afterEach(() => {
  vi.restoreAllMocks()
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
})

describe('a synchronous read on the page', () => {
  it('returns a file of exactly 2 MiB', async () => {
    const { stored } = installPage()
    stored.set('edge.bin', new Uint8Array(CAP).fill(7))
    const fs = await import('../fs.js')
    const bytes = fs.readFileSync('edge.bin') as Uint8Array
    expect(bytes.length).toBe(CAP)
  })

  it('is refused for a file one byte over 2 MiB, once, with the browser\'s code and words', async () => {
    const { asked, stored } = installPage()
    stored.set('big.bin', new Uint8Array(CAP + 1))
    const fs = await import('../fs.js')
    expect(() => fs.readFileSync('big.bin')).toThrow(expect.objectContaining({ code: 'limit', message: expect.stringContaining('exceeds the synchronous read size cap') }))
    expect(asked.filter((call) => call.startsWith('readFileSync'))).toHaveLength(1)
  })

  it('still answers existsSync for it, as a stat does not carry the bytes', async () => {
    const { stored } = installPage()
    stored.set('big.bin', new Uint8Array(CAP + 1))
    const fs = await import('../fs.js')
    expect(fs.existsSync('big.bin')).toBe(true)
  })
})

describe('a synchronous write on the page', () => {
  it('stores 2 MiB exactly', async () => {
    const { stored } = installPage()
    const fs = await import('../fs.js')
    fs.writeFileSync('edge.bin', new Uint8Array(CAP))
    expect(stored.get('edge.bin')?.length).toBe(CAP)
  })

  it('stores one byte more by posting it, and leaves no temporary file', async () => {
    const { stored } = installPage()
    const fs = await import('../fs.js')
    fs.writeFileSync('big.bin', new Uint8Array(CAP + 1))
    expect([...stored.keys()]).toEqual(['big.bin'])
    expect(stored.get('big.bin')?.length).toBe(CAP + 1)
  })

  it('reports a posted write the browser never shows as out of space', async () => {
    const { stored } = installPage()
    const fs = await import('../fs.js')
    let now = 0
    vi.spyOn(performance, 'now').mockImplementation(() => { now += 500; return now })
    expect(() => fs.writeFileSync('full.bin', new Uint8Array(CAP + 1))).toThrow(expect.objectContaining({ code: 'ENOSPC' }))
    expect(stored.size).toBe(0)
  })
})
