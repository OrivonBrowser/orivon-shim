// A realm that dies in the middle of a change to the site's links: the next one finds the change made or not made, every
// byte under its names, and nothing left in the store (support/link-deaths.ts).

import { afterEach, describe, expect, it, vi } from 'vitest'
import { CHANGES, deathsOf, hiddenIn, type Family } from './support/link-deaths.js'

afterEach(() => {
  delete (globalThis as { orivon?: unknown }).orivon
  vi.unstubAllGlobals()
  vi.resetModules()
})

/** One driver runs every change where there is a channel and another where there is none: the first has them all, the others the longest ones. */
const LONGEST = ['the first link of a file', 'the rename of a folder with names in it', 'rm -r of a folder with names in it']
const CASES: Array<[Family, string]> = [
  ...Object.keys(CHANGES).map((name): [Family, string] => ['worker', name]),
  ...(['page', 'without a channel'] as const).flatMap((family) => LONGEST.map((name): [Family, string] => [family, name]))
]

describe('a realm that dies at any call of a change', () => {
  for (const [family, name] of CASES) {
    // Windows removes no folder that holds a file the stand-in disk still has open.
    const windows = process.platform === 'win32' && family === 'without a channel' && name.startsWith('rm -r')
    it.skipIf(windows)(`${family}: ${name} is made whole or not at all`, async () => {
      vi.stubGlobal('BroadcastChannel', undefined)
      const { before, after, deaths } = await deathsOf(name, family, async () => {
        vi.resetModules()
        const { linkTiming } = await import('../link-lock.js')
        Object.assign(linkTiming, { stale: 30, look: 3, readerWait: 5, looks: 2 })
        return await import('../fs.js')
      })
      expect(deaths.length).toBeGreaterThan(3)
      for (const { at, found, hidden, lock } of deaths) {
        expect([at, found]).toEqual([at, found['next'] !== undefined || JSON.stringify(found) === JSON.stringify(before) ? before : after])
        expect([at, hidden, lock]).toEqual([at, hiddenIn(found), ['free']])
      }
    })
  }
})
