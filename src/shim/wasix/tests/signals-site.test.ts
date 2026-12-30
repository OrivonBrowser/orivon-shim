// `child.kill` on a child that takes signals, against a stand-in for its Worker: the signal is sent as a message and the
// child ends only when the program does. SIGKILL goes to its kernel, and the Worker is terminated if it does not
// answer; any signal to a child that takes none ends it now.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { ChildProcess } from '../../child-process/child.js'
import { KILLED_WORKER_MS } from '../../worker/end-later.js'
import type { FromWorker, ToWorker, WorkerLike } from '../../worker/protocol.js'

function child (takesSignals: boolean): { child: ChildProcess, sent: ToWorker[], say: (message: FromWorker) => void, terminated: () => boolean } {
  const made = new ChildProcess({ spawnfile: 'p', spawnargs: ['p'], stdio: ['pipe', 'pipe', 'pipe'], ipc: false, serialization: 'json' })
  const sent: ToWorker[] = []
  let terminated = false
  const worker = {
    onmessage: null,
    onerror: null,
    postMessage: (message: ToWorker) => { sent.push(message) },
    terminate: () => { terminated = true }
  } as unknown as WorkerLike
  made.attach(worker, { dispose: async () => {} })
  const say = (message: FromWorker): void => { worker.onmessage?.({ data: message } as MessageEvent<FromWorker>) }
  say({ type: 'started', ...(takesSignals ? { takesSignals: true } : {}) })
  return { child: made, sent, say, terminated: () => terminated }
}

const exitOf = async (made: ChildProcess): Promise<unknown> => await new Promise((resolve) => made.once('exit', (code, signal) => resolve([code, signal])))

afterEach(() => { vi.useRealTimers() })

describe('kill on a child that takes signals', () => {
  it('sends the signal, and the child ends when the program does', async () => {
    const made = child(true)
    expect(made.child.kill()).toBe(true)
    expect(made.child.kill('SIGUSR1')).toBe(true)
    expect(made.child.kill(2)).toBe(true)
    expect(made.sent).toEqual([{ type: 'signal', signal: 15 }, { type: 'signal', signal: 10 }, { type: 'signal', signal: 2 }])
    expect(made.child.killed).toBe(true)
    expect(made.terminated()).toBe(false)
    const exit = exitOf(made.child)
    made.say({ type: 'exit', code: null, signal: 'SIGTERM' })
    expect(await exit).toEqual([null, 'SIGTERM'])
    expect(made.child.kill()).toBe(false)
  })

  it('sends SIGKILL to the kernel and ends when it answers', async () => {
    const made = child(true)
    const exit = exitOf(made.child)
    expect(made.child.kill('SIGKILL')).toBe(true)
    expect(made.sent).toEqual([{ type: 'signal', signal: 9 }])
    expect(made.terminated()).toBe(false)
    expect(made.child.kill()).toBe(false)
    made.say({ type: 'exit', code: null, signal: 'SIGKILL' })
    expect(await exit).toEqual([null, 'SIGKILL'])
  })

  it('ends a child whose Worker does not answer SIGKILL within a second, and terminates that Worker once its threads had their time to go', async () => {
    vi.useFakeTimers()
    const made = child(true)
    let ended: unknown
    void exitOf(made.child).then((status) => { ended = status })
    made.child.kill('SIGKILL')
    await vi.advanceTimersByTimeAsync(900)
    expect(ended).toBeUndefined()
    await vi.advanceTimersByTimeAsync(200)
    expect([ended, made.terminated()]).toEqual([[null, 'SIGKILL'], false])
    await vi.advanceTimersByTimeAsync(KILLED_WORKER_MS)
    expect(made.terminated()).toBe(true)
  })

  it('refuses a name or a number that is no signal', () => {
    const made = child(true)
    expect(() => made.child.kill('SIGFOO')).toThrow(expect.objectContaining({ code: 'ERR_UNKNOWN_SIGNAL' }))
    expect(() => made.child.kill(99)).toThrow(expect.objectContaining({ code: 'ERR_UNKNOWN_SIGNAL' }))
  })

  it('gives a new size to its terminal', () => {
    const made = child(true)
    made.child.resize(120, 40)
    expect(made.sent).toEqual([{ type: 'resize', columns: 120, rows: 40 }])
  })

  it('leaves a child that takes none as it was: any signal ends it', () => {
    const made = child(false)
    expect(made.child.kill('SIGTERM')).toBe(true)
    made.child.resize(1, 1)
    expect(made.sent).toEqual([])
    expect(made.terminated()).toBe(true)
  })
})
