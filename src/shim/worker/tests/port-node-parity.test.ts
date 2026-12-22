// The same steps on Node's own MessageChannel and on the shim's: what each records must be the same.

import * as nodeWorkerThreads from 'node:worker_threads'
import { describe, expect, it } from 'vitest'
import { createMessageChannel, receiveMessageOnPort, wrapPort } from '../node-port.js'

const sleep = async (ms: number): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, ms)) }

interface Port {
  on: (event: string, listener: (...args: any[]) => void) => unknown
  off: (event: string, listener: (...args: any[]) => void) => unknown
  once: (event: string, listener: (...args: any[]) => void) => unknown
  removeAllListeners: (event?: string) => unknown
  addEventListener: (type: string, listener: () => void) => void
  removeEventListener: (type: string, listener: () => void) => void
  onmessage: unknown
  postMessage: (value: unknown, transfer?: any) => void
  start: () => void
  close: () => void
  ref: () => void
  unref: () => void
  hasRef: () => boolean
}
interface Kit { pair: () => { port1: Port, port2: Port }, receive: (port: Port) => unknown }

const node: Kit = {
  pair: () => new nodeWorkerThreads.MessageChannel() as unknown as { port1: Port, port2: Port },
  receive: (port) => nodeWorkerThreads.receiveMessageOnPort(port as unknown as nodeWorkerThreads.MessagePort)
}
/** Two ends in this realm, with no web channel. */
const paired: Kit = { pair: () => createMessageChannel() as unknown as { port1: Port, port2: Port }, receive: (port) => receiveMessageOnPort(port) }
/** Two ends over a platform channel, as a port that came from another thread is. */
const wrapped: Kit = {
  pair: () => {
    const { port1, port2 } = new nodeWorkerThreads.MessageChannel()
    return { port1: wrapPort(port1 as unknown as MessagePort) as unknown as Port, port2: wrapPort(port2 as unknown as MessagePort) as unknown as Port }
  },
  receive: (port) => receiveMessageOnPort(port)
}

const nothing = (): void => {}

const scenarios: Record<string, (kit: Kit, log: unknown[]) => Promise<void> | void> = {
  'hasRef through listeners, ref and unref': ({ pair }, log) => {
    const note = (label: string, port: Port): void => { log.push([label, port.hasRef()]) }
    let port = pair().port1
    note('new', port)
    port.on('message', nothing); note('listening', port)
    port.unref(); note('unref', port)
    port.on('message', () => {}); note('second listener after unref', port)
    port.ref(); note('ref', port)
    port = pair().port1; port.on('message', nothing); port.off('message', nothing); note('off', port)
    port = pair().port1; port.on('message', nothing); port.removeAllListeners('message'); note('removeAll', port)
    port = pair().port1; port.unref(); port.on('message', nothing); note('unref then on', port)
    port = pair().port1; port.addEventListener('message', nothing); note('addEventListener', port)
    port.removeEventListener('message', nothing); note('removeEventListener', port)
    port = pair().port1; port.onmessage = nothing; note('onmessage', port); port.onmessage = null; note('onmessage null', port)
    port = pair().port1; port.on('close', nothing); port.on('messageerror', nothing); port.start(); note('other listeners and start', port)
    port = pair().port1; port.ref(); note('ref unstarted', port)
  },
  'close: when the events come, and what the port answers after': async ({ pair, receive }, log) => {
    const { port1, port2 } = pair()
    port1.on('message', nothing)
    port2.on('close', () => log.push('other end closed'))
    port1.close()
    log.push(['after close()', port1.hasRef()])
    port1.on('close', () => log.push('a listener added after close() hears it'))
    await sleep(40)
    port1.ref()
    log.push(['later', port1.hasRef()], receive(port1) === undefined)
    port1.postMessage('nowhere')
    port1.close()
  },
  'messages waiting when the port is closed': async ({ pair, receive }, log) => {
    const { port1, port2 } = pair()
    receive(port2)
    port1.postMessage('a')
    port1.postMessage('b')
    await sleep(40)
    // A port over a platform channel reads it from the first ask on, so it is asked before it is closed.
    log.push(receive(port2))
    port2.close()
    log.push(receive(port2))
    await sleep(40)
    log.push(receive(port2) === undefined)
    port1.close()
  },
  'the former holder of a port that was transferred': async ({ pair, receive }, log) => {
    const { port1, port2 } = pair()
    const carrier = pair()
    port2.on('close', () => log.push('former close'))
    port2.on('message', (value) => log.push(['former message', value]))
    carrier.port1.postMessage({ p: port2 }, [port2])
    log.push('after post')
    await sleep(40)
    port2.postMessage('nowhere')
    log.push(['hasRef', port2.hasRef()], receive(port2) === undefined)
    port2.close()
    port1.close()
    carrier.port1.close()
  }
}

describe('a MessagePort beside Node', () => {
  for (const [name, run] of Object.entries(scenarios)) {
    for (const [form, kit] of [['a pair in one realm', paired], ['over a platform channel', wrapped]] as const) {
      it(`${name}, ${form}`, async () => {
        const expected: unknown[] = []
        await run(node, expected)
        const actual: unknown[] = []
        await run(kit, actual)
        expect(actual).toEqual(expected)
      })
    }
  }
})
