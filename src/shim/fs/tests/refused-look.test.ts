// A look at a path that the browser refuses for a moment is not an answer that nothing is there.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { withNoLinksOrivon } from '../../tests/support/link-table.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

afterEach(() => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
})

/** One file `a`, whose first `refusals` stats the limiter turns away. */
function install (refusals: number): void {
  let refused = refusals
  ;(globalThis as GlobalWithOrivon).orivon = withNoLinksOrivon({
    fs: {
      stat: async (path: string) => {
        if (refused-- > 0) throw Object.assign(new Error('this origin is calling too frequently; wait and retry'), { name: 'OrivonError', code: 'limit' })
        if (path !== 'a') throw Object.assign(new Error('missing'), { name: 'OrivonError', code: 'notFound' })
        return { size: 1, isFile: true, isDirectory: false, mtimeMs: 0 }
      }
    }
  } as unknown as Orivon)
}

describe('whether something is at a path', () => {
  it('is yes for a file the limiter refused twice, and no only for one that is not found', async () => {
    install(2)
    const { isThere } = await import('../paths.js')
    expect(await isThere('a', 'a')).toBe(true)
    expect(await isThere('b', 'b')).toBe(false)
  })
})
