// What a forked child leaves running when it ends, and the group a detached child leads, beside Node.

import { fork as realFork } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installGlobals, NODE_IDENTITY, VIRTUAL_ROOT, VIRTUAL_TMPDIR } from '../../globals.js'
import { hasJspi } from '../../wasi/tests/support/jspi.js'
import { forkModules, workers } from './support/in-process-worker.js'

vi.mock('../../worker/launch.js', async () => ({ createChildWorker: (await import('./support/in-process-worker.js')).createInProcessWorker, loadChildRuntime: () => undefined }))

const fixture = fileURLToPath(new URL('./support/orphan.cjs', import.meta.url))
const { program } = createRequire(import.meta.url)(fixture) as { program (proc: unknown, mods: unknown): void }
const ORIGIN = 'https://app.test'

beforeEach(() => {
  vi.stubGlobal('location', { origin: ORIGIN })
  vi.stubGlobal('orivon', {})
})
afterEach(() => {
  for (const worker of workers.splice(0)) worker.terminate()
  vi.unstubAllGlobals()
  forkModules.clear()
})

const until = async (done: () => boolean): Promise<void> => {
  while (!done()) await new Promise((resolve) => setTimeout(resolve, 10))
}

interface Seen { code: number | null, before: boolean, after: boolean }

const ended = async (child: { once (event: 'exit', listener: (code: number | null) => void): unknown }): Promise<number | null> =>
  await new Promise((resolve) => { child.once('exit', resolve) })

describe.skipIf(!hasJspi)('a detached child of a child that ends', () => {
  it('goes on after its parent has exited, as in Node', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'orphan-'))
    const file = join(folder, 'mark')
    const forked = realFork(fixture, ['child', file])
    forked.on('message', () => { forked.disconnect() })
    const real: Seen = { code: await ended(forked), before: existsSync(file), after: false }
    await until(() => existsSync(file))
    real.after = true
    rmSync(folder, { recursive: true, force: true })

    let marked = false
    forkModules.set(`${ORIGIN}/child.js`, async (scope) => {
      vi.resetModules()
      const own = await import('../index.js')
      // In a Worker the registry is on its own global object.
      const slot = Symbol.for('orivon.process.pids')
      const registry = scope as unknown as Record<symbol, unknown>
      registry[slot] = (globalThis as unknown as Record<symbol, unknown>)[slot]
      program(scope.process, { fork: own.fork, mark: () => { marked = true }, file: '/child.js' })
    })
    const { fork } = await import('../index.js')
    const child = fork('/child.js', ['child'])
    child.on('message', () => { child.disconnect() })
    const shim: Seen = { code: await ended(child), before: marked, after: false }
    await until(() => marked)
    shim.after = true

    expect(shim).toEqual(real)
  })
})

type Kill = (pid: number, signal?: string | number) => unknown

const outcome = (kill: Kill, pid: number): string => {
  try {
    kill(pid, 0)
    return 'sent'
  } catch (error) {
    return (error as { code: string }).code
  }
}

describe.skipIf(!hasJspi)('the group a negative pid names', () => {
  // Windows has no process groups to signal.
  it.skipIf(process.platform === 'win32')('is a detached child\'s, and no other\'s, as in Node', async () => {
    const run = async (fork: (detached: boolean) => { pid?: number | undefined, kill: () => unknown, once: (event: 'exit', listener: () => void) => unknown }, kill: Kill): Promise<string[]> => {
      const seen: string[] = []
      for (const detached of [true, false]) {
        const child = fork(detached)
        seen.push(outcome(kill, -(child.pid as number)))
        const gone = new Promise<void>((resolve) => { child.once('exit', () => { resolve() }) })
        kill(detached ? -(child.pid as number) : child.pid as number)
        await gone
        seen.push(outcome(kill, child.pid as number))
      }
      return seen
    }
    const real = await run((detached) => realFork(fixture, ['grandchild', join(tmpdir(), `group-${process.pid}`)], { detached }), process.kill.bind(process))

    forkModules.set(`${ORIGIN}/child.js`, async () => { await new Promise((resolve) => setTimeout(resolve, 5_000)) })
    const { fork } = await import('../index.js')
    const scope: Record<string, unknown> = {}
    installGlobals({ root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, scope as never)
    const own = scope.process as { kill: Kill }
    const shim = await run((detached) => fork('/child.js', [], { detached }), own.kill.bind(own))

    expect(shim).toEqual(real)
  })
})
