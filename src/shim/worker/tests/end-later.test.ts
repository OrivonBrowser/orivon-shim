// Whoever makes the Worker of a program ends it: by every way a Worker is made.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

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
