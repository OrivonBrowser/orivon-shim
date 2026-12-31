// Whoever makes the Worker of a program ends it: by every way a Worker is made.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Liveness, trackScope } from '../liveness.js'
import { WORKER_THREADS_SYMBOL } from '../symbols.js'

vi.mock('orivon-shim-worker-files', () => ({ RUNTIME_FILE: 'r.js', WASIX_RUNTIME_FILE: 'w.js', WASIX_WINDOW_RUNTIME_FILE: 'd.js' }))

class FakeWorker extends EventTarget {
  static last: FakeWorker | undefined
  over = 0
  constructor () { super(); FakeWorker.last = this }
  terminate (): void { this.over++ }
}

beforeEach(() => {
  vi.stubGlobal('Worker', FakeWorker)
  vi.stubGlobal('__orivonBundleUrl', 'https://a.example/app.js')
  vi.stubGlobal('self', { location: { href: 'blob:x' } })
})
afterEach(() => { vi.unstubAllGlobals() })

it.each([
  ['a page or a child host, a program', async () => { (await import('../launch.js')).createChildWorker('p', true) }],
  ['a page or a child host, the whole runtime', async () => { (await import('../launch.js')).createChildWorker('p') }],
  ['a page with a display', async () => { (await import('../launch-wasix.js')).createChildWorker('p', true, true) }],
  ['a bundle with the scripts beside it', async () => { (await import('../launch-file.js')).createChildWorker('p', true) }],
  ['a Worker of the runtime itself', async () => { (await import('../launch-self.js')).createChildWorker('p') }]
])('%s', async (_, make) => {
  await make()
  const worker = FakeWorker.last as FakeWorker
  worker.dispatchEvent(new MessageEvent('message', { data: { type: 'exit' } }))
  expect(worker.over).toBe(0)
  worker.dispatchEvent(new MessageEvent('message', { data: { type: 'over' } }))
  expect(worker.over).toBe(1)
})

// A forked child is alive for as long as a timer of its own is due (liveness.ts): what waits for its ended programs' Workers is none.
describe('a forked child whose program has ended', () => {
  let liveness: Liveness
  beforeEach(() => {
    vi.useFakeTimers()
    liveness = new Liveness(() => {}, (run) => { run() })
    const scope = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout }
    trackScope(scope as unknown as Parameters<typeof trackScope>[0], liveness)
    vi.stubGlobal('setTimeout', scope.setTimeout)
    vi.stubGlobal('clearTimeout', scope.clearTimeout)
  })
  // What one test left waiting is on a clock that has stopped.
  afterEach(() => { vi.useRealTimers(); delete (globalThis as Record<symbol, unknown>)[Symbol.for('orivon.shim.workers-ending')] })

  it('is told to be over at once, and its own Worker is once the program\'s says that it is over', async () => {
    const { endLater, programsOver } = await import('../end-later.js')
    expect(programsOver()).toBeUndefined()
    const worker = new FakeWorker()
    endLater(worker as unknown as Worker)
    expect(liveness.idle).toBe(true)
    let over = false
    void programsOver()?.then(() => { over = true })
    await vi.advanceTimersByTimeAsync(1000)
    expect(over).toBe(false)
    worker.dispatchEvent(new MessageEvent('message', { data: { type: 'over' } }))
    // It was ended by that word, and takes a moment to be gone.
    await vi.advanceTimersByTimeAsync(499)
    expect(over).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(over).toBe(true)
    expect(programsOver()).toBeUndefined()
  })

  it('is held a second at most where it is a thread, whose maker ends it at once', async () => {
    vi.stubGlobal(WORKER_THREADS_SYMBOL as never, {})
    const { endLater } = await import('../end-later.js')
    const [said, silent] = [new FakeWorker(), new FakeWorker()]
    endLater(said as unknown as Worker)
    said.dispatchEvent(new MessageEvent('message', { data: { type: 'over' } }))
    await vi.advanceTimersByTimeAsync(0)
    expect(liveness.idle).toBe(true)
    endLater(silent as unknown as Worker)
    expect(liveness.idle).toBe(false)
    await vi.advanceTimersByTimeAsync(1000)
    expect(liveness.idle).toBe(true)
    expect(silent.over).toBe(0)
    silent.dispatchEvent(new MessageEvent('message', { data: { type: 'over' } }))
  })

  it('waits no longer than its time for one that never says so, which is ended then', async () => {
    const { endLater, ENDED_WORKER_MS, programsOver } = await import('../end-later.js')
    const worker = new FakeWorker()
    endLater(worker as unknown as Worker)
    await vi.advanceTimersByTimeAsync(ENDED_WORKER_MS - 1)
    expect(worker.over).toBe(0)
    expect(programsOver()).toBeDefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(worker.over).toBe(1)
    // The wait for it to be gone begins once its end is heard.
    await vi.advanceTimersByTimeAsync(501)
    expect(programsOver()).toBeUndefined()
  })

  it('is not held by what the page\'s count waits for', async () => {
    const { leavesUnused, realmEnds, rowEnds } = await import('../end-later.js')
    const tab = { block: new SharedArrayBuffer(1 << 20), row: 0, id: 1 }
    rowEnds({ tab } as Parameters<typeof rowEnds>[0])
    realmEnds(tab)
    expect(liveness.idle).toBe(true)
    leavesUnused(Object.assign(new FakeWorker(), { postMessage: () => {} }) as unknown as Worker, tab)
    vi.advanceTimersByTime(1000)
    expect(liveness.idle).toBe(true)
  })
})

it('keeps no forked child alive that has nothing else to do: its timers are Node\'s, and the host\'s own do not count', async () => {
  const { endLater, leaves, leavesUnused, realmEnds, rowEnds } = await import('../end-later.js')
  const { tabForRealm } = await import('../../wasix/tab-share.js')
  vi.stubGlobal('crossOriginIsolated', true)
  const liveness = new Liveness(() => {}, (run) => { queueMicrotask(run) })
  const scope = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout }
  trackScope(scope as never, liveness)
  vi.stubGlobal('setTimeout', scope.setTimeout)
  vi.stubGlobal('clearTimeout', scope.clearTimeout)
  const worker = Object.assign(new FakeWorker(), { postMessage: () => {} }) as unknown as Worker
  const row = (): NonNullable<ReturnType<typeof tabForRealm>> => tabForRealm() as never
  expect(row()).toBeDefined()
  endLater(worker)
  leaves(worker)
  leavesUnused(worker, row())
  rowEnds({ tab: row() })
  realmEnds(row())
  worker.dispatchEvent(new MessageEvent('message', { data: { type: 'over' } }))
  expect(liveness.idle).toBe(true)
  scope.setTimeout(() => {}, 1)
  expect(liveness.idle).toBe(false)
})
