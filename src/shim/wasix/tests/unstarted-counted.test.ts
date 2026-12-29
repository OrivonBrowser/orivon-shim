// A process that never comes to run, for want of a Worker, leaves nothing of its memory in the page's count (tab-share.ts), nor in the kernel.

import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import esbuild from 'esbuild'
import { afterEach, beforeAll, beforeEach, expect, it } from 'vitest'
import { Descriptors } from '../kernel/descriptors.js'
import type { RunningKernel } from '../kernel/kernel.js'
import { UNDECLARED } from '../kernel/limits.js'
import type { Process } from '../kernel/types.js'
import { type Tab, tabForStart, TabShare } from '../tab-share.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { InputQueue, runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) })
const realm = globalThis as unknown as Record<string | symbol, unknown>
beforeEach(() => { realm['crossOriginIsolated'] = true })
afterEach(() => { delete realm['crossOriginIsolated']; delete realm[Symbol.for('orivon.wasix.tab')] })

it('is out of the count again', async () => {
  const tab = tabForStart(16) as Tab
  const share = new TabShare(tab)
  const input = new InputQueue()
  let kernel: RunningKernel | undefined
  let full = false
  const lost: number[] = []
  await runProgram(new Uint8Array(gunzipSync(readFileSync(new URL('../programs/dash.wasm.gz', import.meta.url)))), {
    guestSource,
    args: ['sh', '-c', 'echo ready; read x'],
    stdin: input,
    resources: { ...UNDECLARED, tab },
    onStart: (made) => { kernel = made },
    onWorker: () => { if (full) throw new Error('no thread can be had') },
    stdout: () => {
      full = true
      const running = kernel as RunningKernel
      const [parent] = running.processes.values() as Iterable<Process> as [Process]
      let room = NaN
      for (let refused = 0; refused < 4;) {
        try {
          running.startProcess({ program: parent.program, args: ['sh', '-c', 'read x'], env: [], cwd: '/', fds: new Descriptors(), parent })
        } catch {
          refused++
          lost.push(Number.isNaN(room) ? 0 : room - share.room)
          room = share.room
        }
      }
      expect([...running.processes.values()].filter(({ threads, status }) => status === undefined && threads.size === 0)).toEqual([])
      running.close()
    }
  })
  expect(lost).toEqual([0, 0, 0, 0])
}, 30_000)
