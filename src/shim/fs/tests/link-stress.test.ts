// Reference: Node on Linux.
// Threads in two tabs that link, unlink, rename, remove, read and write the same files for a while, any of them, or a whole
// tab, killed at random and replaced (support/link-stress-loops.ts says what each does). No answered write may be lost, no
// name may vanish that nobody removed, and a name many go for has one winner. STRESS_MS sets how long they run.

import { afterAll, describe, expect, it, vi } from 'vitest'
import { runStress } from './support/link-stress-run.js'

const DURATION = Number(process.env['STRESS_MS'] ?? 8000)

afterAll(() => { delete (globalThis as { orivon?: unknown }).orivon })

describe(`threads of two tabs on the same links, killed at random, for ${String(DURATION)} ms`, () => {
  it('lose no byte and no name, and give a new name to one of those who go for it', async () => {
    const wanted = new Set(['lines', 'claims', 'link ok', 'link EEXIST', 'unlink ok', 'rename ok', 'whole ok', 'lock ok'])
    // On a busy computer one run may see no thread come to one of these, so there are more runs, up to four, until each was seen.
    for (let run = 1; run === 1 || (wanted.size > 0 && run <= 4); run++) {
      const { wrong, killed, did } = await runStress(DURATION, async () => {
        vi.resetModules()
        return await import('../fs.js')
      })
      expect(wrong).toEqual([])
      expect(killed).toBeGreaterThan(0)
      for (const what of wanted) if ((did[what] ?? 0) > 0) wanted.delete(what)
    }
    expect([...wanted]).toEqual([])
  }, 4 * DURATION + 90_000)

  it.each([
    { tab: 0, where: 'one tab' }, { tab: 1, where: 'one tab whose page has no fs' }, { tab: 'both', where: 'both tabs' }
  ] as const)('lose nothing on a site that made no hard link before, in $where', async ({ tab }) => {
    const { wrong, did } = await runStress(2000, async () => {
      vi.resetModules()
      return await import('../fs.js')
    }, tab)
    expect(wrong).toEqual([])
    expect(did['first link ok']).toBeGreaterThan(0)
  }, 60_000)
})
