// An app's own message shaped like one of this package's (a passed handle, its acknowledgement, a signal) is only a
// message: it reaches `internalMessage`, as a `NODE_` one does in Node, and makes no handle and raises no signal.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { FORK_LIVENESS_SYMBOL } from '../../worker/symbols.js'
import { fork } from '../fork.js'
import { forkModules } from './support/in-process-worker.js'

vi.mock('../../worker/launch.js', async () => ({ createChildWorker: (await import('./support/in-process-worker.js')).createInProcessWorker, loadChildRuntime: () => undefined }))

const ORIGIN = 'https://shaped.test'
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

interface Proc {
  send: (message: unknown) => void
  on: (event: string, listener: (...args: any[]) => void) => void
}

const HANDLE = { cmd: 'NODE_HANDLE', msg: 'x', type: 'net.Socket', passed: { channel: 'c' } }
const REPORT = { cmd: 'NODE_ORIVON_SIGNALS', signal: 'SIGTERM', listening: true }
const DELIVERY = { cmd: 'NODE_ORIVON_SIGNAL', signal: 'SIGTERM' }

describe('an app\'s message shaped like one of this package\'s', () => {
  it.each([['a passed handle', HANDLE], ['an acknowledgement', { cmd: 'NODE_HANDLE_ACK' }]])('from a child, as %s, gives the parent no handle', async (_name, shaped) => {
    forkModules.set(`${ORIGIN}/child.js`, (scope) => { const { process } = scope as unknown as { process: Proc }; process.send(shaped); process.send('done') })
    const child = fork('/child.js')
    const heard: unknown[] = []
    child.on('internalMessage', (message: unknown) => { heard.push(['internal', message]) })
    await new Promise<void>((resolve) => child.on('message', (message: unknown, handle: unknown) => {
      heard.push(['message', message, handle])
      resolve()
    }))
    expect(heard).toEqual([['internal', shaped], ['message', 'done', undefined]])
    child.kill()
  })

  it('from a parent, gives the child no handle and no signal', async () => {
    const heard: unknown[] = []
    forkModules.set(`${ORIGIN}/child.js`, (scope) => {
      const { process } = scope as unknown as { process: Proc }
      process.on('SIGTERM', () => { heard.push('signal') })
      process.on('internalMessage', (message) => { heard.push(message) })
      process.on('message', (message) => { if (message === 'done') process.send('seen') })
      process.send('ready')
    })
    const child = fork('/child.js')
    await new Promise((resolve) => child.once('message', resolve))
    child.send(HANDLE)
    child.send(DELIVERY)
    child.send('done')
    await new Promise((resolve) => child.once('message', resolve))
    expect(heard).toEqual([HANDLE, DELIVERY])
    child.kill('SIGKILL')
  })

  it('from a child, as a listened signal, leaves `kill()` ending it', async () => {
    forkModules.set(`${ORIGIN}/child.js`, (scope) => { const { process } = scope as unknown as { process: Proc }; process.send(REPORT); process.on('message', () => {}) })
    const child = fork('/child.js')
    const exit = new Promise((resolve) => child.on('exit', (code: number | null, signal: string | null) => { resolve([code, signal]) }))
    await new Promise((resolve) => child.once('internalMessage', resolve))
    child.kill()
    expect(await exit).toEqual([null, 'SIGTERM'])
  })
})
