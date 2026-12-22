// The random names realms are told apart by (`realm-views.ts`, `realm-presence.ts`): every byte drawn is its own two
// digits, so no value of a name is likelier than another.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { realmToken } from '../../worker/realm-views.js'
import { storedManager } from '../realm-presence.js'

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

const draws = (value: number): void => {
  vi.spyOn(crypto, 'getRandomValues').mockImplementation(<T extends ArrayBufferView | null>(into: T): T => { (into as unknown as Uint8Array).fill(value); return into })
}

/** Just enough of IndexedDB for one store that holds nothing yet. */
function emptyDatabase (): unknown {
  const soon = (run: () => void): void => { queueMicrotask(run) }
  return {
    open: () => {
      const change: { oncomplete?: () => void, objectStore?: () => unknown } = {}
      change.objectStore = () => ({
        get: () => {
          const reading: { result?: unknown, onsuccess?: () => void } = {}
          soon(() => { reading.onsuccess?.(); soon(() => { change.oncomplete?.() }) })
          return reading
        },
        put: () => {}
      })
      const opening: { result: unknown, onsuccess?: () => void } = { result: { transaction: () => change, close: () => {} } }
      soon(() => { opening.onsuccess?.() })
      return opening
    }
  }
}

describe('a realm\'s random names', () => {
  it('spells each byte of the token as itself', () => {
    delete (globalThis as unknown as Record<symbol, unknown>)[Symbol.for('orivon.shim.realm-token')]
    draws(252)
    expect(realmToken()).toBe('fc'.repeat(12))
    delete (globalThis as unknown as Record<symbol, unknown>)[Symbol.for('orivon.shim.realm-token')]
  })

  it('spells each byte of the stored manager number as itself', async () => {
    vi.stubGlobal('indexedDB', emptyDatabase())
    draws(252)
    expect(await storedManager()).toBe('fc'.repeat(8))
  })
})
