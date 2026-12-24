// What a family holds of programs that have ended: a page may hold only some hundred shared memories, so neither the
// kernel nor a guest's Worker may keep them as garbage, and Workers may not add up.

import { readFileSync } from 'node:fs'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { gunzipSync } from 'node:zlib'
import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { LIMITS } from '../kernel/limits.js'
import type { GuestWorker, ToGuest } from '../messages.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { InputQueue, runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) })

const dash = (): Uint8Array => new Uint8Array(gunzipSync(readFileSync(new URL('../programs/dash.wasm.gz', import.meta.url))))

describe('a family that has started two hundred programs', () => {
  it('holds no memory of the ended ones, asks its Workers to drop them, and keeps few Workers', async () => {
    setFlagsFromString('--expose-gc')
    const gc = runInNewContext('gc') as () => void
    let made = 0
    let gone = 0
    const registry = new FinalizationRegistry(() => { gone++ })
    class Counted extends WebAssembly.Memory {
      constructor (descriptor: WebAssembly.MemoryDescriptor) {
        super(descriptor)
        made++
        registry.register(this, 0)
      }
    }
    // Every Worker still alive, with the ended programs it has run since it was last asked to collect.
    const workers = new Map<GuestWorker, number>()
    let most = 0
    const input = new InputQueue()
    let held = -1
    let alive = -1
    let unasked = -1
    const result = await runProgram(dash(), {
      guestSource,
      wasm: { ...WebAssembly, Memory: Counted } as unknown as typeof WebAssembly,
      args: ['sh', '-c', 'i=0; while [ $i -lt 200 ]; do (exit 0) || echo failed; i=$((i+1)); done; echo ready; read x'],
      stdin: input,
      onWorker: (worker) => {
        workers.set(worker, 0)
        const post = worker.postMessage.bind(worker)
        const terminate = worker.terminate.bind(worker)
        worker.postMessage = (message: ToGuest) => {
          if (message.type === 'collect') workers.set(worker, 0)
          else workers.set(worker, (workers.get(worker) ?? 0) + 1)
          post(message)
        }
        worker.terminate = () => { workers.delete(worker); terminate() }
        most = Math.max(most, workers.size)
      },
      stdout: async (data) => {
        expect(new TextDecoder().decode(data)).toBe('ready\n')
        for (let round = 0; round < 5; round++) {
          gc()
          await new Promise((resolve) => setTimeout(resolve, 20))
        }
        held = made - gone
        alive = workers.size
        unasked = Math.max(...workers.values())
        input.end()
      }
    })
    expect(result.signal).toBe(null)
    expect(made).toBeGreaterThan(200)
    // The shell's own memory, and what has not been let go of yet.
    expect(held).toBeLessThan(5)
    expect(alive).toBeLessThanOrEqual(LIMITS.idleWorkers + 1)
    expect(most).toBeLessThanOrEqual(LIMITS.idleWorkers + 2)
    // The one the shell runs on, and at most three ended programs, or a fourth whose end is still being told.
    expect(unasked).toBeLessThanOrEqual(5)
  })
})
