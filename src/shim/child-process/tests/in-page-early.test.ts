// The program the boot starts before the app asks (../../../shim-electron/program-step.ts), and the `spawn` with `inPage`
// that goes on with it. The stand-in program says "ready to run" when it was started that way.

import { once } from 'node:events'
import type { Duplex } from 'node:stream'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import type { BootConfig } from '../../../shim-electron/boot-contract.js'
import { askForProgram, programStep } from '../../../shim-electron/program-step.js'
import { RUNTIME_GLOBAL, type BootEnv, type EarlyFacts } from '../../../shim-electron/seams.js'
import { type ChildProcess, spawn } from '../index.js'
import { DATA, data, extra, live, newKernel, ORIGIN, openPage, PROGRAM, program, removeSite, served, setUpSite, sha256, spawns } from './support/program-site.js'

vi.mock('../../worker/launch-wasix.js', async (original) => ({
  ...await original<typeof import('../../worker/launch-wasix.js')>(),
  loadChildRuntime: () => undefined,
  createChildWorker: (await import('./support/program-site.js')).newKernel
}))

/** The number the next child gets, where a test says: the held program was told the one after the page's own. */
const numbered = vi.hoisted((): { next: number | undefined } => ({ next: undefined }))
vi.mock('../pids.js', async (original) => {
  const real = await original<typeof import('../pids.js')>()
  return { ...real, registerChild: (child: Parameters<typeof real.registerChild>[0]) => { const pid = real.registerChild(child); return numbered.next ?? pid } }
})

beforeAll(setUpSite, 60_000)
afterAll(removeSite)
beforeEach(async () => { await openPage(); numbered.next = process.pid + 1 })

const made: EarlyFacts[] = []
const noneLeft = async (): Promise<void> => { await vi.waitFor(() => { expect(live).toBe(0) }, 10_000) }
afterEach(async () => {
  for (const facts of made.splice(0)) facts.worker?.terminate()
  await noneLeft()
  vi.unstubAllGlobals()
})

type Early = NonNullable<BootConfig['early']>
type Start = Omit<Early, 'kernel'>

/** A start as a build says it once, for the config and for the `spawn` alike. */
const startOf = (change: Partial<Start> = {}): Start => ({
  command: PROGRAM,
  argv0: 'tool',
  args: [DATA],
  env: { HOME: '/orivon/app', TMPDIR: '/orivon/app/tmp', PWD: '/orivon/app' },
  cwd: '/orivon/app',
  pipes: [3],
  sha256: sha256(program),
  files: [{ path: DATA, url: '/files/tool.data', sha256: sha256(data) }],
  ...change
})

/** What the boot does with `early`, up to telling the Worker. `settle`: long enough for the program to be ready. */
async function booted (early: Start, settle = true): Promise<EarlyFacts> {
  const env = {
    config: { early: { kernel: 'orivon-electron/program-kernel.js', ...early } },
    global: { crossOriginIsolated: true, location: { origin: ORIGIN }, process: { pid: process.pid }, Worker: class { constructor () { return newKernel() } } }
  } as unknown as BootEnv
  const facts = programStep(env) as EarlyFacts
  await askForProgram(facts, async () => {})
  vi.stubGlobal(RUNTIME_GLOBAL, { env: { early: facts }, runtime: null })
  made.push(facts)
  if (settle) await new Promise((resolve) => { setTimeout(resolve, 1500) })
  return facts
}

function run (start: Start, more: readonly string[] = [], stdio = ['pipe', 'pipe', 'pipe', ...start.pipes.map(() => 'pipe')]): ChildProcess {
  return spawn(start.command, [...start.args, ...more], {
    argv0: start.argv0, cwd: start.cwd, env: start.env, stdio: stdio as never, inPage: { sha256: start.sha256, files: start.files }
  })
}

async function ended (child: ChildProcess): Promise<{ out: string[], err: string, exit: [number | null, string | null] }> {
  const out: Buffer[] = []
  const err: Buffer[] = []
  child.stdout?.on('data', (chunk: Buffer) => out.push(chunk))
  child.stderr?.on('data', (chunk: Buffer) => err.push(chunk))
  const exit = await once(child, 'close') as [number | null, string | null]
  return { out: Buffer.concat(out).toString().split('\n'), err: Buffer.concat(err).toString(), exit }
}

const AHEAD = `ready to run ${DATA}: the file`

describe('a start that says what `early` says', () => {
  it('goes on with the program started early, and gives what a start without it gives', async () => {
    const start = startOf()
    const plain = await ended(run(start, ['info', 'two words']))
    const facts = await booted(start)
    const before = spawns.length
    const taken = await ended(run(start, ['info', 'two words']))
    expect(facts.worker).toBeUndefined()
    expect(taken.out[0]).toBe(AHEAD)
    expect(taken.out.slice(1)).toEqual(plain.out)
    expect([taken.err, taken.exit]).toEqual([plain.err, plain.exit])
    // The page read nothing of it.
    expect(spawns[before]?.program).not.toHaveProperty('bytes')
    expect(spawns[before]?.files).toEqual([])
    // The next one is no longer the one that was made ready.
    expect((await ended(run(start, ['info', 'two words']))).out).toEqual(plain.out)
  }, 30_000)

  it('goes on where the app asks before the program has run its first instruction', async () => {
    const start = startOf()
    await booted(start, false)
    const taken = await ended(run(start, ['info']))
    expect(taken.out[0]).toBe(AHEAD)
    expect(taken.exit).toEqual([0, null])
  }, 30_000)

  it('has its streams and signals', async () => {
    const start = startOf()
    await booted(start)
    const echo = run(start)
    const back: Buffer[] = []
    ;(echo.stdio[3] as unknown as Duplex).on('data', (chunk: Buffer) => back.push(chunk))
    const done = ended(echo)
    ;(echo.stdio[3] as unknown as Duplex).end('there and back')
    expect((await done).exit).toEqual([0, null])
    expect(Buffer.concat(back).toString()).toBe('there and back')

    await booted(start)
    const reads = run(start, ['stdin'])
    const read = ended(reads)
    reads.stdin?.end('typed')
    expect(await read).toMatchObject({ exit: [3, null], out: [AHEAD, 'typed'] })

    await booted(start)
    const waits = run(start, ['wait'])
    const [said] = await once(waits.stdio[3] as unknown as Duplex, 'data') as [Buffer]
    expect(said.toString()).toBe('waiting')
    const gone = once(waits, 'exit')
    waits.kill('SIGINT')
    expect(await gone).toEqual([null, 'SIGINT'])
  }, 30_000)

  it('runs nothing beside a file that is not the listed one', async () => {
    const start = startOf({ files: [{ path: DATA, url: '/files/tool.data', sha256: sha256(extra) }] })
    await booted(start)
    const child = run(start, ['info'])
    const [error] = await once(child, 'error') as [Error]
    expect(error).toMatchObject({ code: 'ENOENT', orivonCode: 'unavailable', message: expect.stringContaining('its SHA-256 differs') as unknown })
  }, 30_000)

  it('says why where the Worker could not read the program, and the next start reads it', async () => {
    const start = startOf({ command: '/late.wasm' })
    await booted(start)
    served.set('/late.wasm', program)
    try {
      const [error] = await once(run(start, ['info']), 'error') as [Error]
      expect(error.message).toContain('the site answered 404')
      expect((await ended(run(start, ['info']))).exit).toEqual([0, null])
    } finally {
      served.delete('/late.wasm')
    }
  }, 30_000)

  it('is started in a Worker of its own where the taken one\'s script fails before it is asked', async () => {
    // A folder of its own below the app's, which the start makes before it hands the program over.
    const start = startOf({ cwd: '/orivon/app/elsewhere' })
    const worker = (await booted(start)).worker as Worker
    const orivon = (globalThis as unknown as { orivon: Orivon }).orivon
    // The script fails once the Worker is this start's: it hears nothing more and says nothing more.
    worker.postMessage = () => {}
    vi.stubGlobal('orivon', { ...orivon, fs: { ...orivon.fs, mkdir: async (...args: Parameters<Orivon['fs']['mkdir']>) => {
      worker.onerror?.({ message: 'the script could not be loaded', preventDefault: () => {} } as ErrorEvent)
      await orivon.fs.mkdir(...args)
    } } })
    const got = await ended(run(start, ['info']))
    expect(got.out[0]).toBe('argv 0 tool')
    expect(got.out).toContain('file the file')
    expect(got.exit).toEqual([0, null])
  }, 30_000)

  it('ends that Worker where the page has no orivon', async () => {
    const start = startOf()
    await booted(start)
    vi.stubGlobal('orivon', undefined)
    const [error] = await once(run(start, ['info']), 'error') as [Error]
    expect(error).toMatchObject({ code: 'ENOENT' })
    await noneLeft()
  }, 30_000)
})

describe('a start that differs in one value', () => {
  const other = new Uint8Array([...program, 0, 1, 0])

  it.each([
    ['the program', { sha256: sha256(other), command: '/other.wasm' }],
    ['the command', { command: '/copy.wasm' }],
    ['argv0', { argv0: 'other' }],
    ['a known argument', { args: ['/orivon/app/second.data'], files: [{ path: '/orivon/app/second.data', url: '/files/tool.data', sha256: sha256(data) }] }],
    ['the environment', { env: { HOME: '/orivon/app' } }],
    ['the folder', { cwd: '/orivon/app/elsewhere' }],
    ['the pipes', { pipes: [3, 4] }],
    ['the files', { files: [{ path: DATA, url: '/files/tool.data', sha256: sha256(data) }, { path: '/orivon/app/extra', url: '/files/extra', sha256: sha256(extra) }] }]
  ] as ReadonlyArray<readonly [string, Partial<Start>]>)('is started anew, and works: %s', async (_what, change) => {
    served.set('/copy.wasm', program)
    served.set('/other.wasm', other)
    const facts = await booted(startOf())
    const start = startOf(change)
    const got = await ended(run(start, ['info']))
    expect(facts.worker).toBeDefined()
    expect(got.out.slice(0, 3)).toEqual([`argv 0 ${start.argv0}`, `argv 1 ${start.args[0] as string}`, 'argv 2 info'])
    expect(got.out).toContain(`cwd ${start.cwd}`)
    expect(got.out).toContain('file the file')
    expect(got.exit).toEqual([0, null])
  }, 30_000)

  it('holds up no start that differs, which waits for none of its files', async () => {
    await booted(startOf({ files: [{ path: '/orivon/app/other.data', url: '/never', sha256: sha256(data) }] }), false)
    const got = await ended(run(startOf(), ['info']))
    expect(got.out).toContain('file the file')
    expect(got.exit).toEqual([0, null])
  }, 30_000)

  it('is started anew by the Worker where the child has another number than the one it was told', async () => {
    await booted(startOf())
    numbered.next = 77
    const got = await ended(run(startOf(), ['info']))
    expect(got.out[0]).toBe('argv 0 tool')
    expect(got.exit).toEqual([0, null])
  }, 30_000)

  it.each([
    ['a program that leaves before it is asked', { LEAVES: '1' }],
    ['a program that asks the page for its file first', { LOOKS: '1' }]
  ])('answers as any start does for %s', async (_what, env) => {
    const start = startOf({ env })
    await booted(start)
    const got = await ended(run(start, ['info']))
    expect(got.out).toContain('file the file')
    expect(got.exit).toEqual([0, null])
  }, 30_000)
})
