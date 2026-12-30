// A page that waits for a locked database while a program runs in the page itself: the console says that it may wait for nothing.

import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const page = { blocks: false, now: 0 }
vi.mock('../../worker/page-wait.js', () => ({
  mayBlock: () => page.blocks,
  waitOnPage: (_array: unknown, _index: number, _value: number, ms: number) => { page.now += ms; return 'timed-out' }
}))

const warned = vi.fn()
beforeEach(() => {
  vi.resetModules()
  page.blocks = false
  vi.spyOn(performance, 'now').mockImplementation(() => page.now)
  vi.spyOn(console, 'warn').mockImplementation(warned)
})
afterEach(() => { vi.restoreAllMocks(); warned.mockClear() })

const waits = async (tries: number): Promise<void> => {
  const { pauseForLock } = await import('../lock-timing.js')
  for (let at = 0; at < tries; at++) pauseForLock(100)
}
const running = async (): Promise<() => void> => (await import('../../worker/runs-in-page.js')).startsInPage()

it('says it once, after half a second of one wait', async () => {
  const over = await running()
  await waits(4)
  expect(warned).not.toHaveBeenCalled()
  await waits(20)
  expect(warned).toHaveBeenCalledTimes(1)
  expect(warned.mock.calls[0]?.[0]).toContain('inPage')
  over()
})

it('says nothing of short waits with work between them, with no program in the page, or where the thread may block', async () => {
  const over = await running()
  for (let at = 0; at < 10; at++) { await waits(2); page.now += 1000 }
  page.blocks = true
  await waits(20)
  page.blocks = false
  over()
  over()
  page.now += 1000
  await waits(20)
  expect(warned).not.toHaveBeenCalled()
})
