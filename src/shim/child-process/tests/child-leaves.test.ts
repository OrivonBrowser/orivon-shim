// How a forked child is ended: what it is sent, and when its Worker goes. And what of a realm's children lets its own code stop.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FromWorker, ToWorker } from '../../worker/protocol.js'
import { mayMake, workersCell } from '../../worker/makes-workers.js'
import { SIGNAL_REPORT } from '../../child-signals.js'
import { ChildProcess, type ChildOptions } from '../child.js'
import type { Redirect } from '../stdio.js'

class FakeWorker extends EventTarget {
  onmessage: ((event: MessageEvent<FromWorker>) => void) | null = null
  onerror = null
  readonly posted: ToWorker[] = []
  ended = 0
  postMessage (message: ToWorker): void { this.posted.push(message) }
  terminate (): void { this.ended++ }
  say (data: FromWorker): void {
    const event = new MessageEvent('message', { data })
    this.onmessage?.(event)
    this.dispatchEvent(event)
  }

  get kinds (): string[] { return this.posted.map(({ type }) => type) }
}

interface Registry { abandon: (done: () => void, stop?: () => void) => false | readonly string[], endAll: () => void }
const registry = (): Registry => (globalThis as unknown as Record<symbol, Registry>)[Symbol.for('orivon.process.pids')]!

const live: FakeWorker[] = []
function start (options: Partial<ChildOptions> = {}): { child: ChildProcess, worker: FakeWorker, cell: SharedArrayBuffer | undefined } {
  const child = new ChildProcess({ spawnfile: 'node', spawnargs: ['node'], stdio: ['ignore', 'ignore', 'ignore'], ipc: true, serialization: 'json', ...options })
  const worker = new FakeWorker()
  const cell = workersCell()
  child.attach(worker, { dispose: async () => {} }, false, cell)
  live.push(worker)
  return { child, worker, cell }
}
const program = (options: Partial<ChildOptions> = {}): { child: ChildProcess, worker: FakeWorker } => {
  const made = start({ ipc: false, ...options })
  made.worker.say({ type: 'started', takesSignals: true })
  return made
}
const settled = async (): Promise<void> => { await vi.advanceTimersByTimeAsync(0) }

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
afterEach(async () => {
  for (const worker of live.splice(0)) worker.say({ type: 'exit', code: 0, signal: null })
  await settled()
  vi.useRealTimers()
})

describe('a forked child', () => {
  it('hears a signal sent as it was disconnected before the disconnect, of which alone it may end', async () => {
    const { child, worker } = start()
    worker.say({ type: 'started', ownSignals: true })
    worker.say({ type: 'ipc-shim', message: { cmd: SIGNAL_REPORT, signal: 'SIGTERM', listening: true } })
    child.disconnect()
    expect(child.connected).toBe(false)
    expect(child.kill('SIGTERM')).toBe(true)
    await settled()
    expect(worker.kinds).toEqual(['ipc-shim', 'disconnect'])
  })

  it('that has no Workers of its own is ended at once', async () => {
    const { child, worker } = start()
    worker.say({ type: 'started' })
    child.kill('SIGKILL')
    expect(worker.ended).toBe(1)
    expect(worker.kinds).not.toContain('leave')
    await settled()
    expect(child.signalCode).toBe('SIGKILL')
  })

  it('that has some leaves first: it is over for whoever started it, and its Worker is ended at its own word or after two seconds', async () => {
    const [said, silent] = [start(), start()]
    for (const { child, worker, cell } of [said, silent]) {
      expect(mayMake(cell)).toBe(true)
      worker.say({ type: 'started' })
      child.kill('SIGKILL')
      await settled()
      expect(child.signalCode).toBe('SIGKILL')
      expect(worker.kinds).toEqual(['leave'])
      expect(worker.ended).toBe(0)
    }
    said.worker.say({ type: 'leaving' })
    await vi.advanceTimersByTimeAsync(1999)
    expect(silent.worker.ended).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(silent.worker.ended).toBeGreaterThan(0)
    // What it started may still be starting.
    expect(said.worker.ended).toBe(0)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(said.worker.ended).toBe(1)
  })
})

describe('the code of a realm that is over', () => {
  it('stops once what it left running only needs its calls passed on', async () => {
    const [starting, killed] = [start({ ipc: false }), start({ ipc: false })]
    const stop = vi.fn()
    expect(registry().abandon(() => {}, stop)).toEqual(['stdout', 'stderr'])
    expect(stop).not.toHaveBeenCalled()
    killed.child.kill('SIGKILL')
    starting.worker.say({ type: 'started', takesSignals: true })
    await settled()
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it('stops at once where it killed what still runs', () => {
    const { child } = program()
    child.kill('SIGKILL')
    const stop = vi.fn()
    expect(registry().abandon(() => {}, stop)).not.toBe(false)
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it('goes on while a program writes into a file it opened', () => {
    const redirect = { kind: 'stream', stream: { write: () => true, once: () => {}, on: () => {} } } as unknown as Redirect
    program({ redirects: [undefined, redirect, undefined] })
    const stop = vi.fn()
    registry().abandon(() => {}, stop)
    expect(stop).not.toHaveBeenCalled()
  })

  it('takes every child with it where it is killed, and what those left running', async () => {
    const [runs, left] = [program(), program()]
    left.worker.say({ type: 'exit', code: 0, signal: null, orphans: true })
    const heard = vi.fn()
    runs.child.on('exit', heard)
    registry().endAll()
    for (const { worker } of [runs, left]) expect(worker.kinds).toContain('leave')
    await settled()
    expect(heard).not.toHaveBeenCalled()
    expect(registry().abandon(() => {})).toBe(false)
  })
})
