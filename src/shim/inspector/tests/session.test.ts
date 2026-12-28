// The shim's inspector Session against Node's, one call at a time: every answer and error that the table says the
// page gives, as `node:inspector` gives it for the same message. Ids of objects, scripts and exceptions, positions and
// stacks differ by construction and are taken out of both sides.

import nodeInspector from 'node:inspector'
import { createContext } from 'node:vm'
import { afterEach, describe, expect, it } from 'vitest'
import { Session } from '../session.js'

type Answer = { error?: { code?: string | undefined, message: string }, result?: unknown }
type AnySession = { connect (): void, disconnect (): void, post (...args: unknown[]): void, on (name: string, listener: (message: { method: string, params: Record<string, unknown> }) => void): unknown }

const sessions: AnySession[] = []
afterEach(() => { for (const session of sessions.splice(0)) session.disconnect() })

function open (Kind: new () => AnySession): AnySession {
  const session = new Kind()
  session.connect()
  sessions.push(session)
  return session
}

const UNSTABLE = new Set(['objectId', 'scriptId', 'exceptionId', 'stackTrace', 'lineNumber', 'columnNumber', 'uniqueId', 'timestamp', 'usedSize', 'totalSize', 'backingStorageSize', 'name', 'debuggerId', 'preview'])

/** Takes out what is not the same twice: ids, positions, stacks (a description keeps its first line). */
function stable (value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable)
  if (typeof value !== 'object' || value === null) return value
  const copy: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value)) {
    if (UNSTABLE.has(key)) continue
    copy[key] = key === 'description' && typeof item === 'string' ? item.split('\n')[0] : stable(item)
  }
  return copy
}

function ask (session: AnySession, method: string, params?: Record<string, unknown>): Answer {
  let answer: Answer | undefined
  session.post(method, params ?? null, (error: { code?: string, message: string } | null, result?: unknown) => {
    answer = error === null ? { result: stable(result) } : { error: { code: error.code, message: error.message } }
  })
  if (answer === undefined) throw new Error(`${method} was not answered during post`)
  return answer
}

const both = (run: (session: AnySession) => unknown): { shim: unknown, node: unknown } => ({
  shim: run(open(Session as unknown as new () => AnySession)),
  node: run(open(nodeInspector.Session as unknown as new () => AnySession))
})

describe('Session#post answers as Node does', () => {
  it.each([
    '1+1', '"hi"', 'undefined', 'null', 'true', '10n', 'NaN', '1/0', '-1/0', '-0', '1e21', '({a:1})', '[1,2]', '(function f () {})', 'Symbol("s")',
    '(() => 1)', 'new Date(0)', '/x/g', 'new Map()', 'Promise.resolve(3)', 'new Error("e")'
  ])('Runtime.evaluate %s', (expression) => {
    const { shim, node } = both((session) => ask(session, 'Runtime.evaluate', { expression }))
    expect(shim).toEqual(node)
  })

  it.each([
    '({a:1,b:[1,2]})', '[undefined,1]', '({a:undefined,b:1})', '({n:NaN,i:Infinity})', '({f(){}})', '[()=>1]', '({d:new Date(0)})', 'new Map([[1,2]])',
    'new Uint8Array(2)', '({s:Symbol()})', '({b:10n})', 'Symbol("q")', '10n', '(() => 1)', 'new String("s")', '({toJSON(){return 5}})', 'Object.create(null)'
  ])('Runtime.evaluate %s with returnByValue', (expression) => {
    const { shim, node } = both((session) => ask(session, 'Runtime.evaluate', { expression, returnByValue: true }))
    expect(shim).toEqual(node)
  })

  it.each([
    'throw new Error("boom")', 'throw new TypeError("t")', 'throw "x"', 'throw 5', 'throw null', 'throw undefined', 'let let', 'nothingByThisName', 'await 1'
  ])('Runtime.evaluate of %s gives the thrown value and exceptionDetails', (expression) => {
    const { shim, node } = both((session) => ask(session, 'Runtime.evaluate', { expression }))
    expect(shim).toEqual(node)
    expect((shim as { result: { exceptionDetails?: unknown } }).result.exceptionDetails).toBeDefined()
  })

  it('Runtime.evaluate with awaitPromise answers once the promise settles, as Node does', async () => {
    const run = async (Kind: new () => AnySession): Promise<unknown[]> => {
      const session = open(Kind)
      const got: unknown[] = []
      for (const expression of ['Promise.resolve(7)', 'Promise.reject(new Error("no"))']) {
        session.post('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, (error: Error | null, result: unknown) => { got.push(error === null ? stable(result) : error.message) })
      }
      expect(got).toEqual([])
      await new Promise((resolve) => setTimeout(resolve, 30))
      return got
    }
    expect(await run(Session as unknown as new () => AnySession)).toEqual(await run(nodeInspector.Session as unknown as new () => AnySession))
  })

  it('gives an evaluation that settles after a reconnect to nobody, not to the new command with its id', async () => {
    const run = async (Kind: new () => AnySession): Promise<unknown[]> => {
      const session = open(Kind)
      const got: unknown[] = []
      const evaluate = (expression: string): void => { session.post('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, (error: Error | null, result: unknown) => { got.push(error === null ? stable(result) : error.message) }) }
      evaluate('new Promise((resolve) => setTimeout(resolve, 10, "old"))')
      session.disconnect()
      session.connect()
      evaluate('new Promise((resolve) => setTimeout(resolve, 30, "new"))')
      await new Promise((resolve) => setTimeout(resolve, 60))
      return got
    }
    // What the first command is told as its session closes is worded by each side; the second gets its own answer.
    const answers = async (Kind: new () => AnySession): Promise<unknown[]> => (await run(Kind)).slice(1)
    expect(await answers(Session as unknown as new () => AnySession)).toEqual(await answers(nodeInspector.Session as unknown as new () => AnySession))
  })

  it('answers Runtime.enable, Runtime.disable and Network.enable and disable with an empty result', () => {
    for (const method of ['Runtime.enable', 'Runtime.disable', 'Network.enable', 'Network.disable']) {
      const { shim, node } = both((session) => ask(session, method))
      expect(shim).toEqual(node)
      expect(shim).toEqual({ result: {} })
    }
  })

  it('answers Runtime.getHeapUsage with the four fields Node does', () => {
    const { shim, node } = both((session) => Object.keys((ask(session, 'Runtime.getHeapUsage') as { result: Record<string, number> }).result))
    expect(shim).toEqual(node)
  })

  it.each([['Made.up'], ['Runtime.madeUp'], ['Debugger.enable'], ['Profiler.enable'], ['HeapProfiler.enable'], ['Schema.getDomains']])('%s is a failing command with ERR_INSPECTOR_COMMAND -32601', (method) => {
    const shim = ask(open(Session as unknown as new () => AnySession), method)
    expect(shim).toEqual({ error: { code: 'ERR_INSPECTOR_COMMAND', message: `Inspector error -32601: '${method}' wasn't found` } })
    // V8 answers the methods of Debugger, Profiler, HeapProfiler and Schema, which a page cannot.
    if (method === 'Made.up' || method === 'Runtime.madeUp') expect(ask(open(nodeInspector.Session as unknown as new () => AnySession), method)).toEqual(shim)
  })

  it('answers a Runtime.evaluate with no expression as invalid parameters, as Node does', () => {
    const { shim, node } = both((session) => ask(session, 'Runtime.evaluate', {}))
    expect(shim).toEqual(node)
    expect(shim).toEqual({ error: { code: 'ERR_INSPECTOR_COMMAND', message: 'Inspector error -32602: Invalid parameters' } })
  })

  it('calls the callback during post, before post returns', () => {
    const order: string[] = []
    const session = open(Session as unknown as new () => AnySession)
    session.post('Runtime.enable', () => { order.push('callback') })
    order.push('after')
    expect(order).toEqual(['callback', 'after'])
  })

  it('does not throw for a failing method with no callback, and takes a null params', () => {
    const { shim, node } = both((session) => { session.post('Made.up'); session.post('Runtime.enable', null, () => {}); return 'ok' })
    expect(shim).toBe(node)
  })
})

describe('Session#post checks its arguments as Node does', () => {
  const caught = (run: () => unknown): unknown => { try { run() } catch (error) { const e = error as Error & { code?: string }; return { name: e.name, code: e.code, message: e.message } } return 'returned' }

  it.each([
    ['a number method', (s: AnySession) => s.post(1 as never)],
    ['params as a string', (s: AnySession) => s.post('Runtime.enable', 'x')],
    ['params as a number with a callback', (s: AnySession) => s.post('Runtime.enable', 3, () => {})],
    ['params as an array', (s: AnySession) => s.post('Runtime.enable', [])],
    ['a callback that is a string', (s: AnySession) => s.post('Runtime.enable', {}, 'x')]
  ])('%s', (_name, run) => {
    const { shim, node } = both((session) => caught(() => run(session)))
    expect(shim).toEqual(node)
    expect((shim as { code: string }).code).toBe('ERR_INVALID_ARG_TYPE')
  })

  it('throws ERR_INSPECTOR_NOT_CONNECTED before connect, and ERR_INSPECTOR_ALREADY_CONNECTED on a second connect', () => {
    for (const Kind of [Session, nodeInspector.Session] as unknown as Array<new () => AnySession>) {
      const session = new Kind()
      expect(caught(() => session.post('Runtime.enable'))).toMatchObject({ code: 'ERR_INSPECTOR_NOT_CONNECTED', message: 'Session is not connected' })
      session.connect()
      sessions.push(session)
      expect(caught(() => session.connect())).toMatchObject({ code: 'ERR_INSPECTOR_ALREADY_CONNECTED', message: 'The inspector session is already connected' })
    }
  })

  it('throws ERR_INSPECTOR_NOT_WORKER from connectToMainThread on the main thread', () => {
    const { shim, node } = both(() => caught(() => new (Session as unknown as new () => { connectToMainThread (): void })().connectToMainThread()))
    expect(shim).toEqual(caught(() => new (nodeInspector.Session as unknown as new () => { connectToMainThread (): void })().connectToMainThread()))
    expect(node).toEqual(shim)
    expect(shim).toMatchObject({ code: 'ERR_INSPECTOR_NOT_WORKER', message: 'Current thread is not a worker' })
  })

  it('disconnects twice without an error, and connects again, with ids starting over', () => {
    const { shim, node } = both((session) => {
      session.disconnect()
      session.disconnect()
      session.connect()
      return ask(session, 'Runtime.enable')
    })
    expect(shim).toEqual(node)
  })
})

describe('Session is an EventEmitter that hears notifications', () => {
  /** What a session of `Kind` hears when it enables the Runtime domain, as the method name and as inspectorNotification. */
  function heardOnEnable (Kind: new () => AnySession): string[] {
    const session = open(Kind)
    const seen: string[] = []
    session.on('inspectorNotification', (message) => { seen.push(`n:${message.method}`) })
    session.on('Runtime.executionContextCreated', (message) => { seen.push(`m:${message.method}`) })
    ask(session, 'Runtime.enable')
    return seen
  }
  const created = ['m:Runtime.executionContextCreated', 'n:Runtime.executionContextCreated']

  it('emits Runtime.executionContextCreated on enable, as the method name and as inspectorNotification', () => {
    expect(heardOnEnable(Session as unknown as new () => AnySession)).toEqual(created)
    // Node tells a session of every context its process holds, each in the same two forms: a host's own modules may have made
    // a `vm` context, so the number is the host's, and a page has the one.
    const heard = heardOnEnable(nodeInspector.Session as unknown as new () => AnySession)
    expect(heard.length).toBeGreaterThanOrEqual(created.length)
    expect(heard).toEqual(Array.from({ length: heard.length / created.length }, () => created).flat())
  })

  it('tells a session of the page\'s one context, where Node tells it of every context its process holds', () => {
    createContext({})
    expect(heardOnEnable(Session as unknown as new () => AnySession)).toEqual(created)
    expect(heardOnEnable(nodeInspector.Session as unknown as new () => AnySession).length).toBeGreaterThan(created.length)
  })

  it('has the prototype methods and the own fields Node\'s has', () => {
    expect(Object.getOwnPropertyNames(Session.prototype)).toEqual(Object.getOwnPropertyNames(nodeInspector.Session.prototype))
    expect(Session.length).toBe(nodeInspector.Session.length)
    expect(Session.prototype.post.length).toBe(nodeInspector.Session.prototype.post.length)
    expect(Object.getOwnPropertyNames(new Session())).toEqual(Object.getOwnPropertyNames(new nodeInspector.Session()))
  })
})
