// The Worker of a program's first thread, loaded before there is a kernel to take it (kernel/launch.ts).

import { afterEach, beforeEach, expect, it, vi } from 'vitest'

class FakeWorker {
  static readonly made: FakeWorker[] = []
  onerror: ((event: { preventDefault?: () => void }) => void) | null = null
  readonly held: string[] = []
  constructor () { FakeWorker.made.push(this) }
  postMessage ({ name }: { name: string }): void { this.held.push(name) }
  terminate (): void { this.over = true }
  over = false
  readonly #heard = new Map<string, (event: { data: unknown }) => void>()
  addEventListener (type: string, hear: (event: { data: unknown }) => void): void { this.#heard.set(type, hear) }
  say (type: string): void { this.#heard.get('message')?.({ data: { type } }) }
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

it('is waited for once it was ended, until the browser gives back the lock it held', async () => {
  const waiting = new Map<string, () => void>()
  vi.stubGlobal('navigator', { locks: { request: async (name: string) => { await new Promise<void>((resolve) => { waiting.set(name, resolve) }) } } })
  const { createGuestWorker, workersGone } = await launch()
  const worker = createGuestWorker()
  const [name] = FakeWorker.made[0]?.held ?? []
  await workersGone(10_000)
  worker.terminate()
  // Its script has not run, and nobody would learn that it is gone.
  await new Promise((resolve) => { setTimeout(resolve, 20) })
  expect(FakeWorker.made[0]?.over).toBe(false)
  FakeWorker.made[0]?.say('holds')
  let gone = false
  const waits = workersGone(10_000).then(() => { gone = true })
  await new Promise((resolve) => { setTimeout(resolve, 20) })
  expect([gone, [...waiting.keys()]]).toEqual([false, [name]])
  waiting.get(name as string)?.()
  await waits
  await worker.ended
  createGuestWorker().terminate()
  const began = performance.now()
  await workersGone(50)
  expect(performance.now() - began).toBeGreaterThan(40)
})
