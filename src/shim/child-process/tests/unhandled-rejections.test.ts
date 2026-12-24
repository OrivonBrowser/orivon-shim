// `--unhandled-rejections=<mode>` of a forked child, beside Node: each mode with and without a listener gives the same
// events, warnings and exit code. The test dispatches the rejection a Worker's scope would report.

import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { FORK_LIVENESS_SYMBOL } from '../../worker/symbols.js'
import { rejectionMode } from '../../worker/rejection-mode.js'
import { fork } from '../fork.js'
import { forkModules } from './support/in-process-worker.js'

vi.mock('../../worker/launch.js', async () => ({ createChildWorker: (await import('./support/in-process-worker.js')).createInProcessWorker, loadChildRuntime: () => undefined }))

const ORIGIN = 'https://rejections.test'
let disk: RealDiskFs

beforeEach(async () => {
  disk = await createRealDiskFs()
  vi.stubGlobal('location', { origin: ORIGIN })
  vi.stubGlobal('orivon', disk.orivon as Orivon)
})

afterEach(async () => {
  vi.unstubAllGlobals()
  forkModules.clear()
  delete (globalThis as Record<symbol, unknown>)[FORK_LIVENESS_SYMBOL]
  await disk.cleanup()
})

interface Outcome { readonly lines: string[], readonly code: number | null }

/** The listeners both sides install; `say` is each side's own way out. */
const PROGRAM = `(p, say, heard) => {
  p.on('warning', (w) => say('warning ' + w.name + ' ' + w.message.split('\\n')[0].slice(0, 60)))
  if (heard.includes('U')) p.on('unhandledRejection', (reason) => say('unhandledRejection ' + reason.message))
  if (heard.includes('X')) p.on('uncaughtException', (error, origin) => say('uncaughtException ' + error.message + ' ' + origin))
}`
const install = new Function(`return ${PROGRAM}`)() as (p: unknown, say: (line: string) => void, heard: string) => void

function node (flag: string, heard: string): Outcome {
  const code = `(${PROGRAM})(process, (line) => process.stdout.write(line + '\\n'), '${heard}'); Promise.reject(new Error('boom')); setTimeout(() => {}, 30)`
  const run = spawnSync(process.execPath, [flag, '-e', code], { encoding: 'utf8', env: {} })
  return { lines: run.stdout.split('\n').filter((line) => line !== ''), code: run.status }
}

async function shim (options: { execArgv?: string[], env?: Record<string, string> }, heard: string): Promise<Outcome> {
  forkModules.set(`${ORIGIN}/reject.js`, async (scope) => {
    const proc = (scope as unknown as { process: { stdout: { write: (text: string) => void } } }).process
    install(proc, (line) => { proc.stdout.write(`${line}\n`) }, heard)
    const reason = new Error('boom')
    ;(scope as unknown as EventTarget).dispatchEvent(Object.assign(new Event('unhandledrejection', { cancelable: true }), { reason, promise: Promise.resolve() }))
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  const child = fork('/reject.js', [], { silent: true, ...options })
  let out = ''
  child.stdout?.on('data', (chunk) => { out += String(chunk) })
  const code = await new Promise<number | null>((resolve) => child.once('close', (status: number | null) => { resolve(status) }))
  return { lines: out.split('\n').filter((line) => line !== ''), code }
}

describe('--unhandled-rejections of a forked child', () => {
  const cases = ['throw', 'strict', 'warn', 'none', 'warn-with-error-code'].flatMap((mode) => ['', 'U', 'X', 'UX'].map((heard) => [mode, heard] as const))

  it.each(cases)('%s, listeners "%s"', async (mode, heard) => {
    const flag = `--unhandled-rejections=${mode}`
    expect(await shim({ execArgv: [flag] }, heard)).toEqual(node(flag, heard))
  })

  it('reads NODE_OPTIONS, which the command line overrides, and refuses a mode Node does not have', async () => {
    expect(await shim({ env: { NODE_OPTIONS: '--unhandled-rejections=none' } }, '')).toEqual({ lines: [], code: 0 })
    expect(rejectionMode(['--unhandled_rejections', 'strict'], '--unhandled-rejections=none')).toBe('strict')
    expect((await shim({ execArgv: ['--unhandled-rejections=bogus'] }, '')).code).toBe(9)
  })
})
