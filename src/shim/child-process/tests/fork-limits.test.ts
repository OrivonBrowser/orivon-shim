// What the table says `fork` and the synchronous forms need. A forked module is run by a module Worker's `import()`
// of its address on the app's own origin, so it has to be an ES module the site serves at its path (and lists in
// the manifest's assets, which the browser checks when it serves the file). Here: the address a path becomes, whatever
// way the path was written; the Worker made for it is a module Worker; a module that cannot load ends the child as an
// uncaught error does, with exit code 1, and the parent hears 'exit' and 'close'. The
// synchronous forms work only over the channel a Worker of a cross-origin isolated site has, as spawn-sync-client.test.ts
// and child-process.test.ts show for the refusal and the calls, and as is read here for the reason it gives.
// The Worker runtime runs in this process (support/in-process-worker.ts), as in child-process.test.ts.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import type { ToWorker } from '../../worker/protocol.js'
import { execFileSync, execSync, fork, spawnSync } from '../index.js'
import { InProcessWorker, forkModules } from './support/in-process-worker.js'

vi.mock('../../worker/launch.js', async () => ({ createChildWorker: (await import('./support/in-process-worker.js')).createInProcessWorker, loadChildRuntime: () => undefined }))

const ORIGIN = 'https://app.test'

beforeEach(() => {
  vi.stubGlobal('location', { origin: ORIGIN })
  vi.stubGlobal('orivon', {} as Orivon)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  forkModules.clear()
})

/** The messages posted to Workers that start a fork, as `fork` sends them. */
function recordStarts (): Array<Extract<ToWorker, { type: 'fork' }>> {
  const starts: Array<Extract<ToWorker, { type: 'fork' }>> = []
  const post = InProcessWorker.prototype.postMessage
  vi.spyOn(InProcessWorker.prototype, 'postMessage').mockImplementation(function (this: InProcessWorker, message: ToWorker) {
    if (message.type === 'fork') starts.push(message)
    post.call(this, message)
  })
  return starts
}

describe('the module a fork runs', () => {
  it('is asked for at its path on the app\'s own origin, however the path was written', async () => {
    const starts = recordStarts()
    const children = [fork('/child.js', [], { silent: true }), fork('child.js', [], { silent: true }), fork('dist/child.js', [], { silent: true }), fork(new URL('file:///site/child.js'), [], { silent: true })]
    await vi.waitFor(() => expect(starts).toHaveLength(4))
    for (const child of children) child.kill()
    expect(starts.map((start) => start.url)).toEqual([`${ORIGIN}/child.js`, `${ORIGIN}/child.js`, `${ORIGIN}/dist/child.js`, `${ORIGIN}/site/child.js`])
  })

  it('runs with the path as argv[1], as Node\'s fork gives the module\'s own path', async () => {
    const starts = recordStarts()
    const child = fork('/child.js', ['one'], { silent: true })
    await vi.waitFor(() => expect(starts).toHaveLength(1))
    child.kill()
    expect(starts[0]?.argv).toEqual([process.execPath, '/child.js', 'one'])
  })

  it('that cannot be loaded ends the child as an uncaught error does: exit code 1, then close', async () => {
    const failure = new TypeError(`Failed to fetch dynamically imported module: ${ORIGIN}/missing.js`)
    forkModules.set(`${ORIGIN}/missing.js`, () => { throw failure })
    const child = fork('/missing.js', [], { silent: true })
    const closed = new Promise<[number | null, string | null]>((resolve) => child.once('close', (code, signal) => { resolve([code, signal]) }))
    const exited = new Promise<number | null>((resolve) => child.once('exit', resolve))
    expect(await exited).toBe(1)
    expect(await closed).toEqual([1, null])
    expect(child.exitCode).toBe(1)
  })

  it('runs when the module loads, and its code sees a Node-shaped process', async () => {
    forkModules.set(`${ORIGIN}/ok.js`, (scope) => {
      const proc = scope.process as unknown as { send: (message: unknown) => void, argv: string[] }
      proc.send({ argv: proc.argv })
    })
    const child = fork('/ok.js', ['x'])
    const message = await new Promise((resolve) => child.once('message', resolve))
    expect(message).toEqual({ argv: [process.execPath, '/ok.js', 'x'] })
    child.kill()
  })
})

describe('the Worker made for a fork', () => {
  it('is a module Worker, so what it imports must be an ES module', async () => {
    const created: Array<{ url: string, options: Record<string, unknown> }> = []
    vi.stubGlobal('Worker', class { constructor (url: string, options: Record<string, unknown>) { created.push({ url, options }) } addEventListener (): void {} })
    const { createChildWorker } = await vi.importActual<typeof import('../../worker/launch.js')>('../../worker/launch.js')
    createChildWorker('child process')
    expect(created).toHaveLength(1)
    expect(created[0]?.options).toEqual({ type: 'module', name: 'child process' })
    expect(created[0]?.url).toMatch(/^blob:/)
  })
})

describe('the synchronous forms', () => {
  it('say they work in a forked child or a worker_threads.Worker of a cross-origin isolated app, and name the asynchronous form to use', () => {
    const refusal = (run: () => unknown): Error => { try { run() } catch (error) { return error as Error } throw new Error('did not throw') }
    expect(refusal(() => spawnSync('/bin/echo')).message).toContain('child_process.spawnSync works in a page of an app tab once the shim\'s synchronous helper has started, which the plugin\'s hold before an entry waits for, and in a forked child or a worker_threads.Worker of a cross-origin isolated app -- use child_process.spawn and its callback')
    expect(refusal(() => execSync('echo')).message).toContain('child_process.execSync works in a page of an app tab')
    expect(refusal(() => execFileSync('/bin/echo')).message).toContain('child_process.execFileSync works in a page of an app tab')
    for (const run of [() => spawnSync('/bin/echo'), () => execSync('echo'), () => execFileSync('/bin/echo')]) {
      expect(run).toThrow(expect.objectContaining({ name: 'OrivonShimError', reason: 'not-applicable' }))
    }
  })
})
