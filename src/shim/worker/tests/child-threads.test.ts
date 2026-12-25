// The maker of a forked child's threads (child-threads.ts). What a real Web Worker does while its maker is blocked
// is a browser's, so this holds the protocol: who is asked, what is made, and what ends.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useMaker } from '../child-threads.js'
import { childThreads, serveHostedWorkers } from '../hosted-workers.js'
import { installLinkHub, THREAD_HUB_SYMBOL, threadHub } from '../thread-hub.js'

const made: Array<{ name: string, terminated: boolean, posted: unknown[] }> = []

vi.mock('../launch.js', () => ({
  loadChildRuntime: () => undefined,
  createChildWorker: (name: string) => {
    const worker = { name, terminated: false, posted: [] as unknown[], onmessage: null, onerror: null, postMessage (message: unknown) { worker.posted.push(message) }, terminate () { worker.terminated = true } }
    made.push(worker)
    return worker
  }
}))

const settle = async (): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, 30)) }
const scope = globalThis as unknown as Record<symbol, unknown>
const forget = (): void => { delete scope[THREAD_HUB_SYMBOL] }
const ask = (name: string): MessagePort => {
  const { port1, port2 } = new MessageChannel()
  threadHub().requestWorker!(name, port2)
  return port1
}

beforeEach(() => { made.length = 0; forget(); vi.stubGlobal('crossOriginIsolated', true) })
afterEach(() => { forget(); vi.unstubAllGlobals() })

describe('a forked child\'s maker', () => {
  it('is not made where nothing can block', () => {
    vi.stubGlobal('crossOriginIsolated', false)
    expect(childThreads()).toBeUndefined()
  })

  it('makes the threads the child asks for, forwards what the maker is posted, and ends them with the child', async () => {
    const threads = childThreads()!
    forget()
    useMaker(threads.port)
    const link = ask('worker_threads /a.js')
    await settle()
    expect(made.map((worker) => worker.name)).toEqual(['worker_threads /a.js'])
    link.postMessage({ type: 'post', message: 'start', transfer: [] })
    await settle()
    expect(made[0]!.posted).toEqual(['start'])
    threads.end()
    expect(made[0]!.terminated).toBe(true)
    link.close()
  })

  it('passes a port of the same maker to a child of the child, and ends what that child asked for with the first', async () => {
    const threads = childThreads()!
    forget()
    useMaker(threads.port)
    const grandchild = childThreads()!
    forget()
    useMaker(grandchild.port)
    ask('of a grandchild')
    await settle()
    expect(made.map((worker) => worker.name)).toEqual(['of a grandchild'])
    threads.end()
    expect(made[0]!.terminated).toBe(true)
  })

  it('ends what a child of the child asked for when that child ends, and keeps the rest', async () => {
    const threads = childThreads()!
    forget()
    useMaker(threads.port)
    ask('mine')
    const grandchild = childThreads()!
    forget()
    useMaker(grandchild.port)
    ask('its')
    await settle()
    grandchild.end()
    await settle()
    expect(made.find((worker) => worker.name === 'its')!.terminated).toBe(true)
    expect(made.find((worker) => worker.name === 'mine')!.terminated).toBe(false)
    threads.end()
  })

  it('gives a thread a maker port of its own, and ends its threads when the thread is ended', async () => {
    const threads = childThreads()!
    forget()
    useMaker(threads.port)
    const link = ask('outer')
    await settle()
    link.postMessage({ type: 'post', message: { type: 'thread' }, transfer: [] })
    await settle()
    const start = made[0]!.posted[0] as { maker: MessagePort }
    forget()
    useMaker(start.maker)
    ask('inner')
    await settle()
    expect(made.map((worker) => worker.name)).toEqual(['outer', 'inner'])
    link.postMessage({ type: 'terminate' })
    await settle()
    expect(made.map((worker) => worker.terminated)).toEqual([true, true])
    threads.end()
  })

  it('ends what a thread of the root asked for when the root stops holding the thread', async () => {
    serveHostedWorkers(threadHub())
    const control = new MessageChannel()
    threadHub().register(1, control.port1)
    const thread = installLinkHub({}, control.port2, { hostsThreads: true })
    const { port2 } = new MessageChannel()
    thread.requestWorker!('nested', port2)
    await settle()
    expect(made.map((worker) => worker.name)).toEqual(['nested'])
    expect(made[0]!.terminated).toBe(false)
    threadHub().unregister(1)
    expect(made[0]!.terminated).toBe(true)
    control.port2.close()
  })
})
