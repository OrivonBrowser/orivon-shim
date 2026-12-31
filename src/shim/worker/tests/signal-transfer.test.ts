// A signal `util.transferableAbortSignal` marked, through the shim's `MessagePort`, `Worker` and `postMessageToThread`,
// held to what Node 24.11.1 does with its own: the same program runs against both and the answers are compared.

import * as nodeUtil from 'node:util'
import * as nodeWorkerThreads from 'node:worker_threads'
import { afterEach, describe, expect, it } from 'vitest'
import { transferableAbortController, transferableAbortSignal } from '../../polyfills/util-abort.js'
import { markAsUntransferable } from '../../untransferable.js'
import { createMessageChannel, receiveMessageOnPort, wrapPort } from '../node-port.js'

const sleep = async (ms = 30): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, ms)) }

interface Port {
  postMessage: (value: unknown, list?: unknown[]) => void
  close: () => void
}

interface Side {
  channel: () => { port1: Port, port2: Port }
  read: (port: Port) => Promise<unknown>
  controller: () => AbortController
  mark: (signal: AbortSignal) => AbortSignal
}

const node: Side = {
  channel: () => new nodeWorkerThreads.MessageChannel() as never,
  read: async (port) => { await sleep(); return nodeWorkerThreads.receiveMessageOnPort(port as never)?.message },
  controller: () => (nodeUtil as unknown as { transferableAbortController: () => AbortController }).transferableAbortController(),
  mark: (signal) => (nodeUtil as unknown as { transferableAbortSignal: (s: AbortSignal) => AbortSignal }).transferableAbortSignal(signal)
}

/** Waits for the message, which a web channel delivers in its own turn. */
async function readShim (port: Port): Promise<unknown> {
  for (let turn = 0; turn < 100; turn++) {
    const read = receiveMessageOnPort(port)
    if (read !== undefined) return read.message
    await sleep(5)
  }
  return undefined
}

/** Ends that stay in this realm (the message is cloned at once). */
const inRealm: Side = { channel: createMessageChannel as never, read: readShim, controller: transferableAbortController, mark: transferableAbortSignal }

/** Ends over a web channel, as between two threads. */
const overWeb: Side = {
  ...inRealm,
  channel: () => {
    const { port1, port2 } = new nodeWorkerThreads.MessageChannel()
    return { port1: wrapPort(port1 as unknown as MessagePort) as never, port2: wrapPort(port2 as unknown as MessagePort) as never }
  }
}

const opened: Port[] = []
afterEach(() => { for (const port of opened.splice(0)) port.close() })

function channel (side: Side): { port1: Port, port2: Port } {
  const made = side.channel()
  opened.push(made.port1, made.port2)
  return made
}

const thrown = (run: () => unknown): unknown[] => {
  try {
    run()
  } catch (error) {
    const { name, code, message } = error as DOMException
    return [name, code, message]
  }
  return ['did not throw']
}

async function arrival (side: Side): Promise<unknown> {
  const controller = side.controller()
  const { port1, port2 } = channel(side)
  const { signal } = controller
  port1.postMessage({ signal, again: [signal], map: new Map([['k', signal]]) }, [signal])
  const received = await side.read(port2) as { signal: AbortSignal, again: AbortSignal[], map: Map<string, AbortSignal> }
  const far = received.signal
  const events: unknown[] = []
  far.addEventListener('abort', (event) => { events.push(['listener', event.type, event.isTrusted, far.aborted]) })
  far.onabort = () => { events.push(['onabort']) }
  const shape = [
    far instanceof AbortSignal, Object.getPrototypeOf(far) === AbortSignal.prototype, far === received.again[0], far === received.map.get('k'),
    far === signal, far.aborted, Object.keys(far)
  ]
  controller.abort(new TypeError('boom'))
  const atOnce = far.aborted
  await sleep()
  return { shape, atOnce, events, reason: String(far.reason), type: far.reason.constructor.name }
}

async function reasons (side: Side): Promise<unknown[]> {
  const out: unknown[] = []
  for (const reason of [undefined, null, 0, 'why', { a: 1 }, new DOMException('d', 'Custom'), new RangeError('r')]) {
    for (const early of [true, false]) {
      const controller = side.controller()
      const { port1, port2 } = channel(side)
      if (early) controller.abort(reason)
      port1.postMessage(controller.signal, [controller.signal])
      const far = await side.read(port2) as AbortSignal
      if (!early) controller.abort(reason)
      await sleep()
      const got = far.reason as { name?: string, message?: string } | unknown
      out.push([early, far.aborted, got instanceof Error ? [(got as Error).name, (got as Error).message] : got])
    }
  }
  return out
}

async function onward (side: Side): Promise<unknown> {
  const controller = side.controller()
  const first = channel(side)
  first.port1.postMessage(controller.signal, [controller.signal])
  const middle = await side.read(first.port2) as AbortSignal
  const second = channel(side)
  second.port1.postMessage(middle, [middle])
  const far = await side.read(second.port2) as AbortSignal
  // The same signal can be posted again: each post is told separately.
  second.port1.postMessage(controller.signal, [controller.signal])
  const other = await side.read(second.port2) as AbortSignal
  controller.abort('down')
  await sleep()
  return [middle.reason, far.reason, other.reason, other === far]
}

async function timeouts (side: Side): Promise<unknown> {
  const signal = side.mark(AbortSignal.timeout(5))
  const { port1, port2 } = channel(side)
  port1.postMessage(signal, [signal])
  const far = await side.read(port2) as AbortSignal
  // On a busy computer the news of it takes longer than the time it was given.
  for (let waited = 0; !far.aborted && waited < 5000; waited += 30) await sleep()
  return [far.aborted, (far.reason as Error).name, (far.reason as Error).message]
}

function refusals (side: Side): unknown[] {
  const { port1 } = channel(side)
  const marked = side.controller().signal
  const plain = new AbortController().signal
  return [
    thrown(() => { port1.postMessage(marked) }),
    thrown(() => { port1.postMessage({ deep: [marked] }) }),
    thrown(() => { port1.postMessage(plain, [plain]) }),
    thrown(() => { port1.postMessage(marked, [marked, marked]) })
  ]
}

/** A port and a signal in one message: the port arrives as a port that carries messages, the signal as one that aborts. */
async function withPort (side: Side, signalFirst: boolean): Promise<unknown> {
  const controller = side.controller()
  const { port1, port2 } = channel(side)
  const carried = channel(side)
  const { signal } = controller
  const list = signalFirst ? [signal, carried.port1] : [carried.port1, signal]
  port1.postMessage({ s: signal, deep: [new Map([['p', carried.port1]])] }, list)
  const received = await side.read(port2) as { s: AbortSignal, deep: Array<Map<string, Port>> }
  const port = received.deep[0]!.get('p')!
  opened.push(port)
  const methods = ['on', 'postMessage', 'close'].map((name) => typeof (port as unknown as Record<string, unknown>)[name])
  port.postMessage('through')
  const through = await side.read(carried.port2)
  controller.abort('down')
  await sleep()
  return [methods, through, received.s.aborted, received.s.reason]
}

describe.each([['the same realm', inRealm], ['a web channel', overWeb]])('a transferable signal through a port in %s', (_name, shim) => {
  it('arrives as a signal that aborts with the source and carries its reason, as in Node', async () => {
    expect(await arrival(shim)).toEqual(await arrival(node))
  })

  it('carries each kind of reason, aborted before or after the post', async () => {
    expect(await reasons(shim)).toEqual(await reasons(node))
  })

  it('can be passed on again, and posted more than once', async () => {
    expect(await onward(shim)).toEqual(await onward(node))
  })

  it('carries a timeout signal', async () => {
    expect(await timeouts(shim)).toEqual(await timeouts(node))
  })

  it.each([true, false])('arrives beside a port of the same message, which still works (signal listed first: %s)', async (signalFirst) => {
    expect(await withPort(shim, signalFirst)).toEqual(await withPort(node, signalFirst))
  })

  it('is refused by name as Node refuses it', () => {
    expect(refusals(shim)).toEqual(refusals(node))
  })
})

describe('a signal nothing carries', () => {
  it('is ignored when named in the transfer list and not in the message, as in Node', async () => {
    const read = async (side: Side): Promise<unknown> => {
      const { signal } = side.controller()
      const { port1, port2 } = channel(side)
      port1.postMessage('x', [signal])
      return await side.read(port2)
    }
    expect(await read(inRealm)).toEqual(await read(node))
  })

  it('leaves the source as it was when the post is refused', () => {
    const controller = transferableAbortController()
    const buffer = new ArrayBuffer(1)
    markAsUntransferable(buffer)
    const { port1 } = channel(inRealm)
    expect(thrown(() => { port1.postMessage([controller.signal], [controller.signal, buffer]) })[0]).toBe('DataCloneError')
    expect(() => { controller.abort() }).not.toThrow()
  })
})
