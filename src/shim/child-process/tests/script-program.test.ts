// A script that runs as Node and starts a program: it is over when it has nothing left to do, whatever the host still has to
// do for the program's Worker, and its own Worker stays until that one is gone.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hasJspi } from '../../wasi/tests/support/jspi.js'
import { FORK_LIVENESS_SYMBOL } from '../../worker/symbols.js'
import { useWindowForTests } from '../host-client.js'
import { spawn } from '../index.js'
import { asOrdinaryUser } from './support/ordinary-user.js'
import { childTimers, forkModules, workers } from './support/in-process-worker.js'
import { openSite, ORIGIN, PROGRAM, type Site } from './support/wasix-site.js'

vi.mock('../../worker/launch.js', async () => ({ createChildWorker: (await import('./support/in-process-worker.js')).createInProcessWorker, loadChildRuntime: () => undefined }))
vi.mock('../../wasix/kernel/launch.js', async () => ({ workersGone: async () => {}, createGuestWorker: (await import('./support/wasix-site.js')).createGuestWorker }))

let site: Site
beforeEach(async () => { asOrdinaryUser(); site = await openSite(); childTimers.on = true })
afterEach(async () => {
  childTimers.on = false
  forkModules.clear()
  vi.restoreAllMocks()
  useWindowForTests()
  await site.close()
})

interface Script { process: { stdout: { write: (text: unknown) => void } }, setTimeout: typeof setTimeout, clearTimeout: typeof clearTimeout }

describe.skipIf(!hasJspi)('a script that starts a program', () => {
  it.each([
    ['and hears its end', {}, 'grandchild 0'],
    ['with nothing of it to read', { stdio: 'ignore' as const }, ' 0']
  ])('%s is over at once', async (_, options, expected) => {
    site.served.set('/script.js', new Uint8Array(0))
    forkModules.set(`${ORIGIN}/script.js`, (scope) => {
      const script = scope as unknown as Script
      // What is the realm's own, in a Worker.
      vi.stubGlobal(FORK_LIVENESS_SYMBOL as never, (scope as unknown as Record<symbol, unknown>)[FORK_LIVENESS_SYMBOL])
      vi.stubGlobal('setTimeout', script.setTimeout)
      vi.stubGlobal('clearTimeout', script.clearTimeout)
      const program = spawn(PROGRAM, ['argv0'], { argv0: 'grandchild', ...options })
      let text = ''
      program.stdout?.on('data', (data: Buffer) => { text += data.toString().trim() })
      program.on('close', (code) => { script.process.stdout.write(`${text} ${String(code)}`) })
    })
    const first = workers.length
    const child = spawn('node', ['script.js'])
    let out = ''
    child.stdout?.on('data', (data: Buffer) => { out += data.toString() })
    const end = await new Promise((resolve) => { child.on('close', (code, signal) => { resolve([code, signal]) }) })
    expect([out, end]).toEqual([expected, [0, null]])
    // The Worker of the program never says that it is over here: the script's own waits for it.
    expect(workers[first]?.terminated).toBe(false)
  }, 20_000)
})
