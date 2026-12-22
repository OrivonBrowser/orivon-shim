// A page's run ends when what its tests left pending is done. A timer the app itself makes meanwhile, outside every test,
// does not hold the summary: a page has no event loop that empties. One a test made still does, as in Node.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runSuite } from './support/run-suite.js'

beforeEach(() => { vi.stubGlobal('document', {}) })
afterEach(() => { vi.unstubAllGlobals() })

const heard = { addEventListener: () => {}, removeEventListener: () => {} }

describe('the end of a run on a page', () => {
  it('does not wait for a timer the app made after the first test was declared', async () => {
    let appTimer: ReturnType<typeof setTimeout> | undefined
    let pending = 0
    const outcome = await runSuite((h) => {
      void h.test('one', async () => { await new Promise((resolve) => { setTimeout(resolve, 5) }) })
      pending++
      appTimer = setTimeout(() => { pending-- }, 30_000)
    }, { pageEvents: heard, activeResources: () => Array<string>(pending).fill('Timeout') })
    clearTimeout(appTimer)
    expect(outcome.output).toContain('pass 1')
  }, 5_000)

  it('waits for a timer a test left behind', async () => {
    let pending = 0
    let fired = false
    await runSuite((h) => {
      void h.test('one', () => {
        pending++
        setTimeout(() => { pending--; fired = true }, 80)
      })
    }, { pageEvents: heard, activeResources: () => Array<string>(pending).fill('Timeout') })
    expect(fired).toBe(true)
  })
})
