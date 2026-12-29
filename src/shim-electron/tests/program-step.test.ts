// The boot's step for the program the app starts first (`BootConfig.early`): the Worker it makes, and what it tells it.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BootConfig } from '../boot-contract.js'
import { askForProgram, programStep } from '../program-step.js'
import type { BootEnv, EarlyFacts } from '../seams.js'

class FakeWorker {
  static readonly made: FakeWorker[] = []
  readonly sent: unknown[] = []
  ended = false
  onerror: ((event: object) => void) | null = null
  constructor (readonly url: URL, readonly options: object) { FakeWorker.made.push(this) }
  postMessage (message: unknown): void { this.sent.push(message) }
  terminate (): void { this.ended = true }
  addEventListener (): void {}
}

const HASH = '0'.repeat(64)
const early: NonNullable<BootConfig['early']> = {
  kernel: 'orivon-electron/program-kernel.js',
  command: '/tools/tool.wasm',
  argv0: 'tool',
  args: ['/orivon/app/app/main.data'],
  env: { HOME: '/orivon/app', PWD: '/orivon/app/app' },
  cwd: '/orivon/app/app',
  pipes: [3],
  sha256: HASH,
  files: [{ path: '/orivon/app/app/main.data', url: '/tools/main.data', sha256: HASH }]
}

const envOf = (global: object = {}, config: object = { early }): BootEnv => ({
  config,
  global: { crossOriginIsolated: true, location: { origin: 'https://site.example' }, Worker: FakeWorker, process: { pid: 7 }, ...global }
}) as unknown as BootEnv

async function asked (env: BootEnv): Promise<EarlyFacts | undefined> {
  const facts = programStep(env)
  await askForProgram(facts, async () => {})
  return facts
}

afterEach(() => { FakeWorker.made.length = 0; vi.useRealTimers() })

describe('programStep', () => {
  it('makes the Worker of the first start and tells it the program, its files and how it starts', async () => {
    const facts = await asked(envOf())
    const [worker] = FakeWorker.made
    expect(String(worker?.url)).toBe('https://site.example/orivon-electron/program-kernel.js')
    expect(worker?.options).toEqual({ type: 'module', name: 'program worker' })
    expect(facts?.worker).toBe(worker)
    const held = {
      key: HASH,
      path: '/tools/tool.wasm',
      args: ['tool', '/orivon/app/app/main.data'],
      env: { HOME: '/orivon/app', PWD: '/orivon/app/app' },
      preopens: { '/': '/orivon/app', '/orivon/app': '/orivon/app', '.': '/orivon/app/app' },
      pid: 8,
      ppid: 7,
      pipes: [3]
    }
    const files = [{ url: 'https://site.example/tools/main.data', sha256: HASH, path: 'app/main.data' }]
    expect(worker?.sent).toEqual([{ type: 'prepare', url: 'https://site.example/tools/tool.wasm', files, held }])
    expect(facts?.told).toEqual({ held, files })
  })

  it('makes that Worker before the runtime script has arrived, and tells it the program only then', async () => {
    const facts = programStep(envOf())
    expect(FakeWorker.made).toHaveLength(1)
    expect(FakeWorker.made[0]?.sent).toEqual([])
    expect(facts?.told).toBeUndefined()
    let arrived = (): void => {}
    const asking = askForProgram(facts, async () => { await new Promise<void>((resolve) => { arrived = resolve }) })
    expect(FakeWorker.made[0]?.sent).toEqual([])
    arrived()
    await asking
    expect(FakeWorker.made[0]?.sent).toHaveLength(1)
    const before = vi.fn(async () => {})
    await askForProgram(facts, before)
    await askForProgram(undefined, before)
    expect(before).not.toHaveBeenCalled()
  })

  it('asks the site for nothing', async () => {
    const fetch = vi.fn()
    await asked(envOf({ fetch }))
    expect(fetch).not.toHaveBeenCalled()
  })

  it('ends a Worker that fails and answers none where one may not be made', async () => {
    const facts = await asked(envOf())
    FakeWorker.made[0]?.onerror?.({ preventDefault: () => {}, message: 'blocked' })
    expect(facts).not.toHaveProperty('worker')
    // It may run the program by now.
    expect(FakeWorker.made[0]?.ended).toBe(true)
    expect(programStep(envOf({ Worker: class { constructor () { throw new Error('blocked') } } }))).toBeUndefined()
  })

  it('leaves a Worker that a start has taken to that start', async () => {
    const facts = await asked(envOf())
    delete facts?.worker
    FakeWorker.made[0]?.onerror?.({ preventDefault: () => {}, message: 'uncaught' })
    expect(FakeWorker.made[0]?.ended).toBe(false)
  })

  it('lets go of what nobody took in a minute', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    const facts = await asked(envOf())
    vi.advanceTimersByTime(59_000)
    expect(facts).toHaveProperty('worker')
    vi.advanceTimersByTime(2_000)
    expect(facts).not.toHaveProperty('worker')
    expect(FakeWorker.made[0]?.ended).toBe(true)
  })

  it.each([
    ['the config names no program', envOf({}, {})],
    ['there is no config', envOf({}, null as never)],
    ['the page is not cross-origin isolated', envOf({ crossOriginIsolated: false })],
    ['there is no page to have a site', envOf({ location: {} })],
    ['the frame is hidden', envOf({ parent: { __orivonElectron: { env: {}, runtime: {} } } })]
  ])('makes no Worker where %s', (_why, env) => {
    expect(programStep(env)).toBeUndefined()
    expect(FakeWorker.made).toEqual([])
  })
})
