// The inspector back-end a Session talks to: the sessions that are connected, and the few DevTools protocol methods
// that have an answer in a page. Every other method is not found, as an unknown method is for V8. Module state is
// only the set of connected sessions, so evaluating the module touches nothing.

import { ProtocolError, remoteObject, type RemoteObject } from './remote-object.js'

/** What a connected session gives the back-end: where an answer and a notification go, and which domains it enabled. */
export interface Connection {
  /** The answer to the message with `id`. */
  readonly answer: (id: number, result: unknown, error?: ProtocolError) => void
  readonly notify: (method: string, params: unknown) => void
  runtime: boolean
  network: boolean
}

const connections = new Set<Connection>()

export function attach (connection: Connection): void {
  connections.add(connection)
}

export function detach (connection: Connection): void {
  connections.delete(connection)
}

/** Sends `method` to every session that enabled `domain`. */
export function broadcast (domain: 'runtime' | 'network', method: string, params: unknown): void {
  for (const connection of [...connections]) if (connection[domain]) connection.notify(method, params)
}

let nextExceptionId = 1
let nextScriptId = 1

interface EvaluateResult {
  readonly result: RemoteObject
  readonly exceptionDetails?: unknown
}

/** A thrown value: the result is the value itself, by reference, and the details say where it was uncaught. */
function thrownResult (thrown: unknown, text: string, asValue = false): EvaluateResult {
  return {
    result: remoteObject(thrown, asValue),
    exceptionDetails: { exceptionId: nextExceptionId++, text, lineNumber: 0, columnNumber: 0, scriptId: String(nextScriptId++), exception: remoteObject(thrown) }
  }
}

/** `Runtime.evaluate`: the expression runs as indirect eval, in the page's own context. */
function evaluate (params: Record<string, unknown>, done: (result: EvaluateResult) => void, fail: (error: unknown) => void): void {
  const expression = params.expression
  if (typeof expression !== 'string') throw new ProtocolError(-32602, 'Invalid parameters')
  const asValue = params.returnByValue === true
  let value: unknown
  try {
    value = (0, eval)(expression)
  } catch (error) {
    done(thrownResult(error, 'Uncaught'))
    return
  }
  if (params.awaitPromise === true && value instanceof Promise) {
    const finish = (make: () => EvaluateResult): void => { try { done(make()) } catch (error) { fail(error) } }
    value.then((settled) => { finish(() => ({ result: remoteObject(settled, asValue) })) },
      (reason: unknown) => { finish(() => thrownResult(reason, `Uncaught (in promise) ${String((reason as Error | undefined)?.stack ?? reason).split('\n')[0] ?? ''}`, asValue)) })
    return
  }
  done({ result: remoteObject(value, asValue) })
}

function heapUsage (): Record<string, number> {
  const memory = (globalThis.performance as unknown as { memory?: { usedJSHeapSize?: number, totalJSHeapSize?: number } }).memory
  return { usedSize: memory?.usedJSHeapSize ?? 0, totalSize: memory?.totalJSHeapSize ?? 0, embedderHeapUsedSize: 0, backingStorageSize: 0 }
}

const executionContext = { id: 1, origin: '', name: 'Orivon', uniqueId: 'orivon.1', auxData: { isDefault: true } }

/** Answers one message of `connection`: the result, now or (for `awaitPromise`) later. */
export function dispatch (connection: Connection, id: number, method: string, params: Record<string, unknown> | undefined): void {
  const reply = (result: unknown): void => { connection.answer(id, result) }
  const fail = (error: unknown): void => { connection.answer(id, undefined, error instanceof ProtocolError ? error : new ProtocolError(-32000, String(error))) }
  try {
    switch (method) {
      case 'Runtime.evaluate':
        evaluate(params ?? {}, reply, fail)
        return
      case 'Runtime.enable':
        connection.runtime = true
        reply({})
        connection.notify('Runtime.executionContextCreated', { context: executionContext })
        return
      case 'Runtime.disable':
        connection.runtime = false
        reply({})
        return
      case 'Runtime.getHeapUsage':
        reply(heapUsage())
        return
      case 'Network.enable':
        connection.network = true
        reply({})
        return
      case 'Network.disable':
        connection.network = false
        reply({})
        return
      default:
        throw new ProtocolError(-32601, `'${method}' wasn't found`)
    }
  } catch (error) {
    fail(error)
  }
}

