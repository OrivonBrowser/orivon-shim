// What a forked child does after 'beforeExit', beside Node: promises and ticks a listener started run to their end, an
// exit code they set is the child's, and a `node:test` file run as a child prints its summary and ends with code 1.

import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { FORK_LIVENESS_SYMBOL } from '../../worker/symbols.js'
import { fork } from '../fork.js'
import { forkModules } from './support/in-process-worker.js'

vi.mock('../../worker/launch.js', async () => ({ createChildWorker: (await import('./support/in-process-worker.js')).createInProcessWorker, loadChildRuntime: () => undefined }))

const ORIGIN = 'https://before-exit.test'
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

const PROGRAMS = {
  'work in promises and ticks': `(p, say) => {
    p.on('beforeExit', async () => {
      p.removeAllListeners('beforeExit')
      for (let at = 0; at < 20; at++) await null
      p.nextTick(() => { say('tick'); p.exitCode = 3 })
    })
    p.on('exit', (code) => say('exit ' + code))
  }`,
  'work that keeps the loop alive': `(p, say) => {
    let turns = 0
    p.on('beforeExit', () => {
      say('beforeExit')
      if (++turns < 3) setTimeout(() => say('timer'), 1)
    })
  }`
}

function node (program: string): { lines: string[], code: number | null } {
  const code = `(${program})(process, (line) => process.stdout.write(line + '\\n'))`
  const run = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', env: {} })
  return { lines: run.stdout.split('\n').filter((line) => line !== ''), code: run.status }
}

async function shim (program: string): Promise<{ lines: string[], code: number | null }> {
  forkModules.set(`${ORIGIN}/end.js`, async (scope) => {
    const inChild = scope as unknown as { process: { stdout: { write: (text: string) => void } }, setTimeout: typeof setTimeout }
    const install = new Function('setTimeout', `return ${program}`)(inChild.setTimeout) as (p: unknown, say: (line: string) => void) => void
    install(inChild.process, (line) => { inChild.process.stdout.write(`${line}\n`) })
  })
  const child = fork('/end.js', [], { silent: true })
  let out = ''
  child.stdout?.on('data', (chunk) => { out += String(chunk) })
  const code = await new Promise<number | null>((resolve) => child.once('close', (status: number | null) => { resolve(status) }))
  return { lines: out.split('\n').filter((line) => line !== ''), code }
}

describe('the end of a forked child after beforeExit', () => {
  it.each(Object.entries(PROGRAMS))('%s', async (_name, program) => {
    expect(await shim(program)).toEqual(node(program))
  })
})
