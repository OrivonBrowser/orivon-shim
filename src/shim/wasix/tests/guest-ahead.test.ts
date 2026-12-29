// The Worker of a program's first thread, loaded before there is a kernel to take it (kernel/launch.ts).

import { afterEach, beforeEach, expect, it, vi } from 'vitest'

class FakeWorker {
  static readonly made: FakeWorker[] = []
  onerror: ((event: { preventDefault?: () => void }) => void) | null = null
  constructor () { FakeWorker.made.push(this) }
}
const launch = async (): Promise<typeof import('../kernel/launch.js')> => { vi.resetModules(); return await import('../kernel/launch.js') }

beforeEach(() => {
  FakeWorker.made.length = 0
  vi.stubGlobal('Worker', FakeWorker)
})
afterEach(() => { vi.unstubAllGlobals() })

it('is given to the first who asks, and to nobody else', async () => {
  const { createGuestWorker, startGuestWorker } = await launch()
  startGuestWorker()
  startGuestWorker()
  expect(FakeWorker.made).toHaveLength(1)
  expect(createGuestWorker()).toBe(FakeWorker.made[0])
  expect(createGuestWorker()).toBe(FakeWorker.made[1])
})

it('is made anew where it failed before anybody listened to it', async () => {
  const { createGuestWorker, startGuestWorker } = await launch()
  startGuestWorker()
  FakeWorker.made[0]?.onerror?.({})
  expect(createGuestWorker()).toBe(FakeWorker.made[1])
  expect(FakeWorker.made).toHaveLength(2)
})
