// A forked child that is over while its realm stays for the Workers of its programs: nothing of its own code goes on.

import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { endLater } from '../end-later.js'
import { createOrivonClient } from '../orivon-client.js'
import { serveOrivon } from '../orivon-server.js'
import type { ParentChannel } from '../parent.js'
import type { FromWorker, ToWorker } from '../protocol.js'
import { type ForkScope, runFork } from '../runtime-fork.js'

vi.mock('../sync-channel.js', async (original) => ({ ...await original<typeof import('../sync-channel.js')>(), hasSharedMemory: () => false }))

class ProgramWorker extends EventTarget {
  ended = 0
  terminate (): void { this.ended++ }
  over (): void { this.dispatchEvent(new MessageEvent('message', { data: { type: 'over' } })) }
}

const PIDS = Symbol.for('orivon.process.pids')
const sleep = async (ms: number): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, ms)) }

interface Child {
  readonly posts: FromWorker[]
  readonly written: string[]
  readonly closed: () => boolean
  readonly scope: ForkScope
  send: (message: ToWorker) => void
}

let ports: MessagePort[] = []
beforeEach(() => { ports = [] })
afterEach(() => { for (const port of ports) port.close() })

/** A forked child that runs `program`, over an orivon.fs that notes each write. */
async function child (program: (scope: ForkScope & typeof globalThis, exit: () => void) => void, pids?: object): Promise<Child> {
  const written: string[] = []
  const { port1, port2 } = new MessageChannel()
  ports.push(port1, port2)
  serveOrivon(port1, { fs: { writeFile: async (path: string) => { written.push(path) } } })
  const posts: FromWorker[] = []
  let handler: (message: ToWorker) => void = () => {}
  let closed = false
  const scope = Object.assign(new EventTarget(), {
    close: () => { closed = true }, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout, setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval,
    ...(pids === undefined ? {} : { [PIDS]: pids })
  }) as unknown as ForkScope & typeof globalThis
  const parent: ParentChannel = { post: (message) => { posts.push(message) }, onMessage: (next) => { handler = next } }
  await runFork({ type: 'fork', url: 'https://app.test/child.js', argv: ['node', '/child.js'], env: {}, cwd: '/orivon/app', serialization: 'json', orivon: port2 }, parent, scope, async () => {
    program(scope, () => { (scope.process as unknown as { exit: (code: number) => never }).exit(3) })
  })
  return { posts, written, scope, closed: () => closed, send: (message) => { handler(message) } }
}

const writes = (scope: ForkScope): ((path: string) => Promise<unknown>) => (scope.orivon as { fs: { writeFile: (path: string) => Promise<unknown> } }).fs.writeFile

/** Writes by a timer, by a loop of its own and in a microtask, and exits. */
const busy = (scope: ForkScope & typeof globalThis, exit: () => void): void => {
  scope.setInterval(() => { void writes(scope)('timer') }, 5)
  void (async () => { for (;;) { await writes(scope)('loop'); await new Promise((resolve) => scope.setTimeout(resolve, 5)) } })()
  scope.setTimeout(() => { queueMicrotask(() => { void writes(scope)('late') }); try { exit() } catch { /* what unwinds the code after it */ } }, 60)
}

it('process.exit() ends the timers and the file calls of a child whose realm waits for a program it killed', async () => {
  const program = new ProgramWorker()
  const { posts, written, closed } = await child((scope, exit) => { endLater(program as unknown as Worker); busy(scope, exit) })
  await vi.waitUntil(() => posts.some(({ type }) => type === 'exit'))
  expect(posts.find(({ type }) => type === 'exit')).toEqual({ type: 'exit', code: 3, signal: null, saysOver: true })
  await sleep(10)
  const before = [...written]
  expect(before).toContain('timer')
  await sleep(60)
  expect(written).toEqual(before)
  expect(written).not.toContain('late')
  expect(posts.at(-1)?.type).not.toBe('over')
  expect(closed()).toBe(false)
  program.over()
  await vi.waitUntil(() => posts.at(-1)?.type === 'over')
})

it('it goes on only for as long as something it left needs its realm, whose calls for that are made all the same', async () => {
  let done = (): void => {}
  let stop = (): void => {}
  const { posts, written, scope } = await child(busy, { abandon: (over: () => void, silent: () => void) => { done = over; stop = silent; return ['stdout', 'stderr'] } })
  await vi.waitUntil(() => posts.some(({ type }) => type === 'exit'))
  const at = written.length
  await vi.waitUntil(() => written.length > at)
  stop()
  await sleep(10)
  const before = written.length
  await sleep(40)
  expect(written.length).toBe(before)
  // As a program asks, whose calls this realm serves (orivon-server.ts).
  const { port1, port2 } = new MessageChannel()
  ports.push(port1, port2)
  const served = serveOrivon(port1, scope.orivon as object)
  await writes({ orivon: createOrivonClient(port2) } as unknown as ForkScope)('of the program')
  await served.dispose()
  expect(written.at(-1)).toBe('of the program')
  done()
  expect(posts.at(-1)).toEqual({ type: 'gone' })
})

it('a killed child stops, ends what it started and says that it is over once that is gone', async () => {
  const program = new ProgramWorker()
  const endAll = vi.fn(() => { endLater(program as unknown as Worker) })
  const { posts, written, send } = await child((scope) => { busy(scope, () => {}) }, { endAll })
  await vi.waitUntil(() => written.length > 2)
  send({ type: 'leave' })
  await sleep(10)
  expect(endAll).toHaveBeenCalledTimes(1)
  const before = written.length
  await sleep(40)
  expect(written.length).toBe(before)
  expect(posts.some(({ type }) => type === 'over' || type === 'exit')).toBe(false)
  program.over()
  await vi.waitUntil(() => posts.at(-1)?.type === 'over')
})
