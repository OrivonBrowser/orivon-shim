// The maker of a forked child's threads (child-threads.ts). What a real Web Worker does while its maker is blocked
// is a browser's, so this holds the protocol: who is asked, what is made, and what ends.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useMaker } from '../child-threads.js'
import { childLeaves, endLater } from '../end-later.js'
import { childThreads, hostedChild, makesChildren, serveHostedWorkers } from '../hosted-workers.js'
import { installLinkHub, THREAD_HUB_SYMBOL, threadHub } from '../thread-hub.js'

interface Made { name: string, terminated: boolean, posted: unknown[], kind: [boolean, boolean], onmessage: ((event: { data: unknown }) => void) | null, addEventListener: () => void }
const made: Made[] = []

vi.mock('../launch.js', () => ({
  loadChildRuntime: () => undefined,
  createChildWorker: (name: string, wasix = false, window = false) => {
    if (name === 'refused') throw new Error('no Worker here')
    const worker: Made & Record<string, unknown> = { name, kind: [wasix, window], addEventListener () {}, terminated: false, posted: [] as unknown[], onmessage: null, onerror: null, postMessage (message: unknown) { worker.posted.push(message) }, terminate () { worker.terminated = true } }
    made.push(worker)
    return worker
  }
}))

const page = vi.hoisted(() => ({ waits: false }))
vi.mock('../page-wait.js', () => ({ pageWaits: () => page.waits }))

const settle = async (): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, 30)) }
const scope = globalThis as unknown as Record<symbol, unknown>
const forget = (): void => { delete scope[THREAD_HUB_SYMBOL] }
const ask = (name: string): MessagePort => {
  const { port1, port2 } = new MessageChannel()
  threadHub().requestWorker!(name, port2)
  return port1
}

beforeEach(() => { made.length = 0; page.waits = false; forget(); vi.stubGlobal('crossOriginIsolated', true) })
afterEach(() => { forget(); vi.unstubAllGlobals() })

describe('a child of a forked child', () => {
  const PROGRAM = { wasix: true, window: false }
  const inFork = (): { end: () => void } => {
    const threads = childThreads()!
    forget()
    useMaker(threads.port)
    return threads
  }

  it('has its Worker from the root, of the kind asked for, and what is sent before there is one waits', async () => {
    const fork = inFork()
    const child = hostedChild('child_process /p.wasm', { wasix: true, window: true })!
    child.postMessage('start')
    await expect.poll(() => made.map(({ name, kind, posted }) => [name, kind, posted])).toEqual([['child_process /p.wasm', [true, true], ['start']]])
    fork.end()
  })

  it('is asked to leave when the forked child is ended, and not ended with its own Workers still there', async () => {
    const fork = inFork()
    hostedChild('a program', PROGRAM)
    hostedChild('a script', { wasix: false, window: false })
    await settle()
    fork.end()
    expect(made.map(({ terminated, posted }) => [terminated, posted])).toEqual([[false, [{ type: 'leave' }]], [true, []]])
  })

  it('keeps its Worker once it is over, however the forked child ends after it, until that says so', async () => {
    const fork = inFork()
    const child = hostedChild('a program', PROGRAM)!
    const heard: unknown[] = []
    child.onmessage = ({ data }) => { heard.push((data as { type: string }).type) }
    await settle()
    made[0]!.onmessage!({ data: { type: 'exit', code: 0, signal: null, orphans: true } })
    made[0]!.onmessage!({ data: { type: 'gone' } })
    await settle()
    endLater(child)
    fork.end()
    await settle()
    expect([heard, made[0]!.terminated, made[0]!.posted]).toEqual([['exit', 'gone'], false, []])
  })

  it('whose script does not run is ended at once, and is not waited for', async () => {
    const fork = inFork()
    const child = hostedChild('a program', PROGRAM)!
    const heard: string[] = []
    child.onerror = ({ message }) => { heard.push(message); child.terminate() }
    await settle()
    ;(made[0] as unknown as { onerror: (event: unknown) => void }).onerror({ message: 'no script', preventDefault: () => {} })
    await settle()
    expect([heard, made[0]!.terminated, made[0]!.posted]).toEqual([['no script'], true, []])
    fork.end()
  })

  it('is left to the root to end, also where it is told to leave with what it made', async () => {
    const fork = inFork()
    const child = hostedChild('a script', { wasix: false, window: false })!
    await settle()
    childLeaves(child as unknown as Parameters<typeof childLeaves>[0])
    await settle()
    expect(made[0]!.terminated).toBe(true)
    fork.end()
  })

  it('that was asked for as the forked child was ended has no Worker', async () => {
    const fork = inFork()
    hostedChild('a program', PROGRAM)
    fork.end()
    await settle()
    expect(made).toEqual([])
  })
})

it('a program that a thread of the page started is asked to leave when the thread is ended', async () => {
  serveHostedWorkers(threadHub())
  const control = new MessageChannel()
  threadHub().register(1, control.port1)
  const thread = installLinkHub({}, control.port2, { hostsThreads: true, hostsChildren: true })
  thread.requestChild!('a program', new MessageChannel().port2, { wasix: true, window: false })
  await settle()
  threadHub().unregister(1)
  expect(made.map(({ terminated, posted }) => [terminated, posted])).toEqual([[false, [{ type: 'leave' }]]])
  control.port2.close()
})

it('a thread makes its children itself where the page waits, whose loop would be asked for them', () => {
  const thread = (hostsChildren: boolean): boolean => {
    const { port2 } = new MessageChannel()
    try { return makesChildren(installLinkHub({}, port2, { hostsThreads: true, hostsChildren })) } finally { port2.close() }
  }
  expect([makesChildren(threadHub()), thread(true), thread(false)]).toEqual([true, true, false])
  page.waits = true
  forget()
  expect(makesChildren(threadHub())).toBe(false)
})

it('a child whose Worker is refused is told of once, and nothing of it is held', async () => {
  serveHostedWorkers(threadHub())
  const control = new MessageChannel()
  threadHub().register(1, control.port1)
  const thread = installLinkHub({}, control.port2, { hostsThreads: true, hostsChildren: true })
  const { port1, port2 } = new MessageChannel()
  const heard: unknown[] = []
  port1.onmessage = ({ data }) => { heard.push(data) }
  thread.requestChild!('refused', port2, { wasix: false, window: false })
  await settle()
  threadHub().unregister(1)
  await settle()
  expect([heard, made]).toEqual([[{ type: 'error', message: 'no Worker here' }], []])
  port1.close()
  control.port2.close()
})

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
