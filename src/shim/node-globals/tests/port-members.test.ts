// The members added to a page's port, beside Node's own port running the same steps. The page's port here is an
// EventTarget with `start` and `close`, which is what a page's `MessagePort` has of them.
import { describe, expect, it } from 'vitest'
import { addPortMembers } from '../port-members.js'

class PagePort extends EventTarget {
  other: PagePort | undefined
  started = false
  closed = false
  start (): void { this.started = true }
  close (): void { this.closed = true }
  postMessage (value: unknown): void { const to = this.other!; setTimeout(() => { to.dispatchEvent(new MessageEvent('message', { data: value })) }, 0) }
}
class PageChannel { readonly port1 = new PagePort(); readonly port2 = new PagePort(); constructor () { this.port1.other = this.port2; this.port2.other = this.port1 } }
class PageBroadcast extends EventTarget {}
addPortMembers(PagePort, PageBroadcast)

type Channel = () => { port1: any, port2: any }
const NODE: Channel = () => new (globalThis.MessageChannel as any)()
const SHIM: Channel = () => new PageChannel()
const later = async (): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, 30)) }

const CASES: Record<string, (make: Channel, log: (...values: unknown[]) => void) => Promise<void> | void> = {
  'on hands the value, starts the port, and adds one listener once': async (make, log) => {
    const { port1, port2 } = make()
    const listener = function (this: unknown, ...args: unknown[]): void { log(args, this === port2) }
    log(port2.on('message', listener) === port2, port2.on('message', listener) === port2, port2.listenerCount('message'))
    port1.postMessage(1)
    await later()
    log(port2.off('message', listener) === port2, port2.listenerCount('message'))
    port1.postMessage(2)
    await later()
    port1.close()
  },
  'once runs once, and a listener may be an object': async (make, log) => {
    const { port1, port2 } = make()
    port2.once('message', (value: unknown) => { log('once', value) })
    port2.addListener('message', { handleEvent: (value: unknown) => { log('object', value) } })
    port1.postMessage({ a: 1 })
    port1.postMessage('b')
    await later()
    log(port2.listenerCount('message'))
    port1.close()
  },
  'emit hands its argument, answers whether someone listened, and removeAllListeners empties': (make, log) => {
    const { port1, port2 } = make()
    log(port2.emit('foo', 1))
    port2.on('foo', (value: unknown) => { log('foo', value) })
    log(port2.emit('foo', 5))
    port2.addEventListener('message', (event: MessageEvent) => { log('event', event.data) })
    port2.emit('message', 'x')
    log(port2.eventNames().filter((name: string) => name === 'foo'), port2.removeAllListeners('foo') === port2, port2.listenerCount('foo'))
    port1.close()
  },
  'listeners that are not functions are refused or ignored as Node does': (make, log) => {
    const { port1, port2 } = make()
    try { port2.on('message', 5) } catch (error) { log((error as { code?: string }).code, (error as Error).message) }
    log(port2.on('message', null) === port2, port2.listenerCount('message'))
    log(port2.getMaxListeners(), port2.setMaxListeners(20), port2.getMaxListeners())
    port1.close()
  },
  'ref, unref and hasRef': async (make, log) => {
    const { port1, port2 } = make()
    log(port2.hasRef(), port2.ref(), port2.hasRef(), port2.unref(), port2.hasRef())
    port2.ref()
    port2.close()
    await later()
    log(port2.hasRef())
    port1.close()
  },
  'close tells the closer and calls the callback': async (make, log) => {
    const { port1 } = make()
    port1.on('close', () => { log('close') })
    port1.close(() => { log('callback') })
    await later()
  }
}

async function run (make: Channel, steps: (make: Channel, log: (...values: unknown[]) => void) => Promise<void> | void): Promise<unknown[]> {
  const logged: unknown[] = []
  await steps(make, (...values) => { logged.push(values) })
  return logged
}

describe('the members of a page MessagePort, beside Node\'s', () => {
  for (const [name, steps] of Object.entries(CASES)) {
    it(name, async () => {
      expect(await run(SHIM, steps)).toEqual(await run(NODE, steps))
    })
  }

  it('gives a BroadcastChannel ref and unref, which answer the channel', () => {
    const channel = new PageBroadcast() as any
    expect([channel.ref() === channel, channel.unref() === channel, channel.on]).toEqual([true, true, undefined])
  })

  it('adds each member not enumerable, and replaces none', () => {
    class Has extends EventTarget { on (): string { return 'own' } }
    addPortMembers(Has, undefined)
    expect((new Has() as any).on()).toBe('own')
    expect(Object.getOwnPropertyDescriptor(Has.prototype, 'once')).toMatchObject({ enumerable: false, writable: true, configurable: true })
  })
})
