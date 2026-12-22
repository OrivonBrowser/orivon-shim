// How `child_process.spawn` reaches this host: a module that imports a shared memory is chosen for it, and the Worker's
// half runs it on a kernel whose input and output are the page's ChildProcess streams.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { threadedProgram } from '../../child-process/program-threaded.js'
import { runSpawn } from '../../worker/runtime-spawn.js'
import type { FromWorker, ToWorker } from '../../worker/protocol.js'
import { enableEngineFeatures, guestFile, NodeGuestWorker } from './support/run-program.js'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'

const guest = vi.hoisted(() => ({ file: '' }))
vi.mock('../kernel/launch.js', async () => ({ createGuestWorker: () => new NodeGuestWorker(guest.file) }))

beforeAll(async () => {
  enableEngineFeatures()
  guest.file = guestFile(await buildGuest(esbuild))
  Object.assign(globalThis, { self: { location: { origin: 'https://app.test' } } })
}, 30_000)

const bytes = fixture('base')

/** Spawns the fixture as the page would, answering each chunk of output, and reports what it sent back. */
async function spawned (args: string[], input: string): Promise<{ stdout: string, last: FromWorker }> {
  const module = await WebAssembly.compile(bytes as Uint8Array<ArrayBuffer>)
  const program = threadedProgram('https://app.test/base.wasm', module, bytes)
  if (program === undefined) throw new Error('the fixture was not taken for a threaded program')
  const channel = new MessageChannel()
  let say: (message: ToWorker) => void = () => {}
  let stdout = ''
  let last: FromWorker = { type: 'started' }
  const parent = {
    onMessage: (handler: (message: ToWorker) => void) => { say = handler },
    post: (message: FromWorker) => {
      last = message
      if (message.type === 'output') {
        stdout += new TextDecoder().decode(message.data)
        queueMicrotask(() => { say({ type: 'ack', stream: message.stream }) })
      }
      if (message.type === 'started') {
        say({ type: 'stdin', data: new TextEncoder().encode(input) })
        say({ type: 'stdin-end' })
      }
    }
  }
  await runSpawn({ type: 'spawn', program, args: ['base', ...args], env: {}, preopens: { '.': '/' }, orivon: channel.port2, pid: 2 }, parent)
  channel.port1.close()
  channel.port2.close()
  return { stdout, last }
}

describe('a spawned program that imports a shared memory', () => {
  it('runs on this host, its input and output the page\'s streams', async () => {
    expect(await spawned(['echo'], 'piped\n')).toEqual({ stdout: 'piped\n', last: { type: 'exit', code: 0, signal: null } })
  })

  it('reports the status it exits with, and the signal it aborts with', async () => {
    expect((await spawned(['exit', '5'], '')).last).toEqual({ type: 'exit', code: 5, signal: null })
    expect((await spawned(['trap'], '')).last).toEqual({ type: 'exit', code: null, signal: 'SIGABRT' })
  })

  it('is not this host\'s when its memory is its own', async () => {
    const own = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00])
    expect(threadedProgram('https://app.test/x.wasm', await WebAssembly.compile(own), own)).toBeUndefined()
  })
})
