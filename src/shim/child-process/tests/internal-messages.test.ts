// A message whose `cmd` starts with `NODE_` is Node's own, and reaches `internalMessage` listeners, never `message`
// ones, on both ends of a fork's channel; the exchange (support/internal-messages.cjs) runs against a real Node child
// beside the forked Worker, and each side hears the same lists.

import { fork as realFork } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isInternalMessage } from '../../worker/protocol.js'
import { hasJspi } from '../../wasi/tests/support/jspi.js'
import { fork } from '../index.js'
import { forkModules } from './support/in-process-worker.js'

vi.mock('../../worker/launch.js', async () => ({ createChildWorker: (await import('./support/in-process-worker.js')).createInProcessWorker, loadChildRuntime: () => undefined }))

const ORIGIN = 'https://app.test'
const fixture = fileURLToPath(new URL('./support/internal-messages.cjs', import.meta.url))
const exchange = createRequire(import.meta.url)(fixture) as {
  child (proc: unknown): void
  parent (forked: unknown, done: (heard: Heard) => void): void
}
interface Heard { heard: unknown[], childSaw: unknown[] }

beforeEach(() => {
  vi.stubGlobal('location', { origin: ORIGIN })
  vi.stubGlobal('orivon', {})
})
afterEach(() => {
  vi.unstubAllGlobals()
  forkModules.clear()
})

describe('isInternalMessage', () => {
  it('is an object whose cmd starts with NODE_ and is longer than it', () => {
    expect([{ cmd: 'NODE_A' }, { cmd: 'NODE_' }, { cmd: 'NODE' }, { cmd: 'node_a' }, { cmd: 5 }, {}, null, undefined, 'NODE_A', ['NODE_A']].map(isInternalMessage))
      .toEqual([true, false, false, false, false, false, false, false, false, false])
  })
})

describe.skipIf(!hasJspi)('the messages of a fork\'s channel', () => {
  it('reach internalMessage or message as they do in Node, on both ends', async () => {
    const real = await new Promise<Heard>((resolve, reject) => {
      const child = realFork(fixture)
      child.once('error', reject)
      exchange.parent(child, (heard) => { child.kill(); resolve(heard) })
    })
    forkModules.set(`${ORIGIN}/child.js`, (scope) => { exchange.child(scope.process) })
    const shim = await new Promise<Heard>((resolve) => {
      const child = fork('/child.js')
      exchange.parent(child, (heard) => { child.kill(); resolve(heard) })
    })
    expect(shim).toEqual(real)
    // The internal ones are held apart in what the child heard, as in what the parent heard.
    expect(real.heard.filter((entry) => (entry as [string, unknown])[0] === 'internalMessage')).toHaveLength(3)
    expect(real.childSaw.filter((entry) => (entry as [string, unknown])[0] === 'internalMessage')).toHaveLength(3)
  })
})
