// What an app's listener or callback throws when a child process emits from a microtask the shim queued: Node's
// uncaught exception (`proc.on('uncaughtException')`), and with no 'error' listener an 'error' that is the same.
// A page reports a throw of a bare microtask to the window's 'error' event alone, so each case holds that the throw
// left through `process.nextTick` (tests/support/uncaught-capture.ts's `windowOnly`, ../../uncaught.ts).

import { describe, it } from 'vitest'
import { ChildProcess, type ChildOptions } from '../child.js'
import { applyLifetime } from '../spawn.js'
import { createRemoteWorker } from '../host-client.js'
import { capturing, expectUncaught } from '../../tests/support/uncaught-capture.js'
import type { FromWorker } from '../../worker/protocol.js'
import type { HostStart } from '../../worker/host-protocol.js'

const thrower = (message: string) => (): never => { throw new Error(message) }

const OPTIONS: ChildOptions = { spawnfile: 'node', spawnargs: ['node', 'app.js'], stdio: ['ignore', 'ignore', 'ignore'], ipc: false, serialization: 'json' }
const child = (options: Partial<ChildOptions> = {}): ChildProcess => new ChildProcess({ ...OPTIONS, ...options })

describe('a child that never started', () => {
  it('emits \'error\' with no listener as the process\'s uncaught exception', async () => {
    const proc = child()
    const capture = await capturing(() => { proc.fail(new Error('the child never started')) })
    expectUncaught(capture, ['the child never started'])
  })

  it('reaches an \'error\' listener first, and what the listener throws is the uncaught exception', async () => {
    const proc = child()
    const heard: string[] = []
    proc.on('error', (error: Error) => { heard.push(error.message); throw new Error('error listener threw') })
    const capture = await capturing(() => { proc.fail(new Error('the child never started')) })
    expectUncaught(capture, ['error listener threw'])
    if (heard.join() !== 'the child never started') throw new Error(`the listener heard ${heard.join()}`)
  })
})

describe('a child that is killed', () => {
  it('an \'exit\' listener that throws is the process\'s uncaught exception', async () => {
    const proc = child()
    proc.on('exit', thrower('exit listener threw'))
    const capture = await capturing(() => { proc.kill() })
    expectUncaught(capture, ['exit listener threw'])
  })

  it('a \'close\' listener of a child with no stdio streams that throws is the process\'s uncaught exception', async () => {
    const proc = child()
    proc.on('close', thrower('close listener threw'))
    const capture = await capturing(() => { proc.kill() })
    expectUncaught(capture, ['close listener threw'])
  })

  it('a \'disconnect\' listener of a child with a channel that throws is the process\'s uncaught exception', async () => {
    const proc = child({ ipc: true })
    proc.on('disconnect', thrower('disconnect listener threw'))
    const capture = await capturing(() => { proc.kill() })
    expectUncaught(capture, ['disconnect listener threw'])
  })
})

describe('a child\'s channel', () => {
  it('disconnect() emits \'disconnect\' to a listener that throws as the process\'s uncaught exception', async () => {
    const proc = child({ ipc: true })
    proc.on('disconnect', thrower('disconnect listener threw'))
    const capture = await capturing(() => { proc.disconnect() })
    expectUncaught(capture, ['disconnect listener threw'])
  })

  it('send() calls its callback, and a callback that throws is the process\'s uncaught exception', async () => {
    const proc = child({ ipc: true })
    const capture = await capturing(() => { proc.send({ hello: 1 }, thrower('send callback threw')) })
    expectUncaught(capture, ['send callback threw'])
  })

  it('send() on a closed channel calls its callback with the error, and a callback that throws is the uncaught exception', async () => {
    const proc = child({ ipc: true })
    proc.disconnect()
    const capture = await capturing(() => { proc.send({ hello: 1 }, thrower('send callback threw')) })
    expectUncaught(capture, ['send callback threw'])
  })

  it('send() on a closed channel with no callback emits \'error\', which with no listener is the uncaught exception', async () => {
    const proc = child({ ipc: true })
    proc.disconnect()
    const capture = await capturing(() => { proc.send({ hello: 1 }) })
    expectUncaught(capture, ['Channel closed'])
  })
})

describe('a spawn whose signal was aborted before it started', () => {
  it('emits \'error\' with no listener as the process\'s uncaught exception', async () => {
    const proc = child()
    const capture = await capturing(() => { applyLifetime(proc, { signal: AbortSignal.abort(new Error('stopped')) } as never) })
    expectUncaught(capture, ['The operation was aborted'])
  })

  it('reaches an \'error\' listener, and what it throws is the uncaught exception', async () => {
    const proc = child()
    proc.on('error', thrower('error listener threw'))
    const capture = await capturing(() => { applyLifetime(proc, { signal: AbortSignal.abort(new Error('stopped')) } as never) })
    expectUncaught(capture, ['error listener threw'])
  })
})

describe('a child the host cannot start because the page has no host', () => {
  it('reaches the child as a failed start, and what its listener throws is the process\'s uncaught exception', async () => {
    const start = { type: 'fork', url: 'https://app.example/app.js', argv: [], env: {}, cwd: '/', serialization: 'json' } as const satisfies HostStart
    const capture = await capturing(() => {
      const worker = createRemoteWorker(start, () => undefined)
      worker.onmessage = (event: MessageEvent<FromWorker>) => { if (event.data.type === 'failed') throw new Error('failed-start listener threw') }
    })
    expectUncaught(capture, ['failed-start listener threw'])
  })
})
