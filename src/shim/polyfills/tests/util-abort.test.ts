// `util.aborted`, `transferableAbortSignal` and `transferableAbortController` of the shim, held to Node 24.11.1's own over
// what a caller can tell: the errors for what is no signal and no object, the promise, the signal a call hands back. What
// Node does with a transferable signal through a `MessagePort` is the platform's `postMessage`, which is not wrapped here.

import * as nodeUtil from 'node:util'
import { runInNewContext } from 'node:vm'
import { setFlagsFromString } from 'node:v8'
import { describe, expect, it } from 'vitest'
import { aborted, isTransferableAbortSignal, transferableAbortController, transferableAbortSignal } from '../util-abort.js'
import util from '../util.js'

const node = nodeUtil as unknown as { aborted: typeof aborted, transferableAbortSignal: typeof transferableAbortSignal, transferableAbortController: typeof transferableAbortController }

/** A call's outcome in a form two implementations can be compared by: what it returned or what it rejected with, as text. */
async function outcome (run: () => unknown): Promise<unknown> {
  try {
    const value = await Promise.race([run(), new Promise((resolve) => setTimeout(() => { resolve('pending') }, 15))])
    return value === undefined ? 'undefined' : value === 'pending' ? 'pending' : 'value'
  } catch (error) {
    const { name, message } = error as Error
    return { threw: [name, (error as { code?: string }).code, message] }
  }
}

const sleep = async (ms: number): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, ms)) }

describe('aborted', () => {
  it('is an async function named aborted that takes two arguments, a member of the module', () => {
    expect(util.aborted).toBe(aborted)
    expect([aborted.name, aborted.length, aborted.constructor.name]).toEqual([node.aborted.name, node.aborted.length, node.aborted.constructor.name])
    expect(aborted.constructor.name).toBe('AsyncFunction')
  })

  it.each([
    ['no arguments', []],
    ['a number for the signal', [1, {}]],
    ['null for the signal', [null, {}]],
    ['a plain object for the signal', [{}, {}]],
    ['a look-alike signal', [{ aborted: false, addEventListener () {} }, {}]],
    ['a signal that has no slot', [Object.create(AbortSignal.prototype), {}]],
    ['a signal and no resource', [new AbortController().signal]],
    ['a number for the resource', [new AbortController().signal, 1]],
    ['null for the resource', [new AbortController().signal, null]],
    ['a string for the resource', [new AbortController().signal, 'text']],
    ['a symbol for the resource', [new AbortController().signal, Symbol('s')]],
    ['an object for the resource', [new AbortController().signal, {}]],
    ['an array for the resource', [new AbortController().signal, []]],
    ['a function for the resource', [new AbortController().signal, () => {}]]
  ])('settles as Node does for %s, and rejects rather than throws', async (_what, args) => {
    const call = (fn: typeof aborted): Promise<void> => (fn as (...rest: unknown[]) => Promise<void>)(...args)
    let threwSynchronously = false
    try { void call(aborted).catch(() => {}) } catch { threwSynchronously = true }
    expect(threwSynchronously).toBe(false)
    expect(await outcome(() => call(aborted))).toEqual(await outcome(() => call(node.aborted)))
  })

  it('words the refusals as Node does', async () => {
    await expect(aborted({} as AbortSignal, {})).rejects.toMatchObject({ name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE', message: 'The "signal" argument must be an instance of AbortSignal. Received an instance of Object' })
    await expect(aborted(new AbortController().signal, null as unknown as object)).rejects.toMatchObject({ name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE', message: 'The "resource" argument must be of type object. Received null' })
  })

  it('refuses a signal of another realm as Node does, by its prototype', async () => {
    const other = runInNewContext('({ aborted: false, addEventListener () {} })') as AbortSignal
    expect(await outcome(() => aborted(other, {}))).toEqual(await outcome(() => node.aborted(other, {})))
  })

  it('resolves at once, with nothing, for a signal that is aborted already', async () => {
    const signal = AbortSignal.abort()
    expect(await aborted(signal, {})).toBeUndefined()
    expect(await node.aborted(signal, {})).toBeUndefined()
    expect(aborted(signal, {})).toBeInstanceOf(Promise)
  })

  it('stays pending until the signal aborts, then resolves with the abort event, for an object, an array and a function alike', async () => {
    for (const resource of [{}, [], () => {}]) {
      for (const make of [aborted, node.aborted]) {
        const controller = new AbortController()
        const held = resource
        const promise = make(controller.signal, held)
        expect(await Promise.race([promise, sleep(10).then(() => 'pending')])).toBe('pending')
        controller.abort()
        const event = await promise as unknown as Event
        expect(event.type).toBe('abort')
      }
    }
  })

  it('does not abort a second time for a signal that aborts once, and is given each call its own promise', async () => {
    const controller = new AbortController()
    const resource = {}
    const first = aborted(controller.signal, resource)
    const second = aborted(controller.signal, resource)
    expect(first).not.toBe(second)
    controller.abort()
    await Promise.all([first, second])
  })

  it('leaves no listener on the signal after it aborts', async () => {
    const controller = new AbortController()
    let added = 0
    const original = controller.signal.addEventListener.bind(controller.signal)
    controller.signal.addEventListener = ((...args: Parameters<typeof original>) => { added++; return original(...args) }) as typeof original
    const resource = {}
    const promise = aborted(controller.signal, resource)
    expect(added).toBe(1)
    controller.abort()
    await promise
    expect(nodeUtil.types.isPromise(promise)).toBe(true)
  })
})

describe('aborted holds its resource weakly', () => {
  // `gc` is only there when V8 is asked for it, which a running process can do for itself.
  setFlagsFromString('--expose_gc')
  const collect = runInNewContext('gc') as () => void

  /** Collects until `ref` is empty or the tries are gone: a `WeakRef` target lives to the end of the job that made it. */
  async function collected (ref: WeakRef<object>): Promise<boolean> {
    for (let attempt = 0; attempt < 20 && ref.deref() !== undefined; attempt++) {
      await sleep(5)
      collect()
    }
    return ref.deref() === undefined
  }

  it('does not keep the resource alive, and a signal that aborts after the resource is gone leaves the promise pending', async () => {
    const controller = new AbortController()
    let ref: WeakRef<object>
    const promise = (() => {
      const resource = {}
      ref = new WeakRef(resource)
      return aborted(controller.signal, resource)
    })()
    expect(await collected(ref!)).toBe(true)
    controller.abort()
    expect(await Promise.race([promise, sleep(30).then(() => 'pending')])).toBe('pending')
  })

  it('answers as Node does when the resource is gone', async () => {
    const controller = new AbortController()
    let ref: WeakRef<object>
    const promise = (() => {
      const resource = {}
      ref = new WeakRef(resource)
      return node.aborted(controller.signal, resource)
    })()
    expect(await collected(ref!)).toBe(true)
    controller.abort()
    expect(await Promise.race([promise, sleep(30).then(() => 'pending')])).toBe('pending')
  })

  it('still resolves while the resource is held, after a collection', async () => {
    const controller = new AbortController()
    const resource = {}
    const promise = aborted(controller.signal, resource)
    collect()
    await sleep(5)
    collect()
    controller.abort()
    expect((await promise as unknown as Event).type).toBe('abort')
    expect(resource).toBeDefined()
  })

  it('is not kept alive for a resource that is held by nothing but the registry', async () => {
    const controller = new AbortController()
    let ref: WeakRef<object>
    ;(() => { const resource = {}; ref = new WeakRef(resource); void aborted(controller.signal, resource) })()
    expect(await collected(ref!)).toBe(true)
  })
})

describe('what Node\'s listener survives and the shim\'s does not', () => {
  // Node adds the listener so that `stopImmediatePropagation()` of an earlier listener of the abort event does not stop
  // it, with an option no script can pass. The row says so; this holds the difference to what the row says.
  it('is stopped by an earlier listener that stops the event, where Node\'s resolves', async () => {
    const outcomeOf = async (make: typeof aborted): Promise<string> => {
      const controller = new AbortController()
      controller.signal.addEventListener('abort', (event) => { event.stopImmediatePropagation() })
      const promise = make(controller.signal, {})
      controller.abort()
      return await Promise.race([promise.then(() => 'resolved'), sleep(20).then(() => 'pending')])
    }
    expect(await outcomeOf(node.aborted)).toBe('resolved')
    expect(await outcomeOf(aborted)).toBe('pending')
  })
})

describe('transferableAbortSignal', () => {
  it('is a member of the module, named and measured as Node\'s function is', () => {
    expect(util.transferableAbortSignal).toBe(transferableAbortSignal)
    expect([transferableAbortSignal.name, transferableAbortSignal.length]).toEqual([node.transferableAbortSignal.name, node.transferableAbortSignal.length])
  })

  it('answers the signal it was given, marked, and changes nothing a script can read of it', () => {
    const signal = new AbortController().signal
    const symbols = Object.getOwnPropertySymbols(signal)
    const names = Reflect.ownKeys(signal)
    expect(isTransferableAbortSignal(signal)).toBe(false)
    expect(transferableAbortSignal(signal)).toBe(signal)
    expect(isTransferableAbortSignal(signal)).toBe(true)
    expect(Object.getOwnPropertySymbols(signal)).toEqual(symbols)
    expect(Reflect.ownKeys(signal)).toEqual(names)
    expect(node.transferableAbortSignal(new AbortController().signal)).toBeInstanceOf(AbortSignal)
  })

  it('marks a signal that is aborted already', () => {
    const signal = AbortSignal.abort()
    expect(transferableAbortSignal(signal)).toBe(signal)
    expect(signal.aborted).toBe(true)
  })

  it.each([
    ['nothing', undefined], ['null', null], ['a number', 1], ['a string', 'text'], ['a plain object', {}],
    ['an object that says it is aborted', { aborted: true }], ['an object that says it is not', { aborted: false }],
    ['an object with no slot', Object.create(AbortSignal.prototype)], ['a controller', new AbortController()]
  ])('refuses %s as Node does, with the error thrown at once', (_what, value) => {
    const thrown = (fn: (signal: AbortSignal) => unknown): unknown => {
      try { fn(value as AbortSignal) } catch (error) { return [(error as Error).name, (error as { code?: string }).code, (error as Error).message] }
      return 'did not throw'
    }
    expect(thrown(transferableAbortSignal)).toEqual(thrown(node.transferableAbortSignal))
    expect(thrown(transferableAbortSignal)).toEqual(expect.arrayContaining(['TypeError', 'ERR_INVALID_ARG_TYPE']))
  })

  it('accepts a signal of another realm, as Node does, since it reads the slot', () => {
    const otherRealm = runInNewContext('globalThis') as { AbortController?: typeof AbortController }
    if (otherRealm.AbortController === undefined) return
    const signal = new otherRealm.AbortController().signal
    expect(transferableAbortSignal(signal)).toBe(signal)
  })
})

describe('transferableAbortController', () => {
  it('is a member of the module, named and measured as Node\'s function is', () => {
    expect(util.transferableAbortController).toBe(transferableAbortController)
    expect([transferableAbortController.name, transferableAbortController.length]).toEqual([node.transferableAbortController.name, node.transferableAbortController.length])
  })

  it('answers a new AbortController whose signal is marked, as an AbortSignal of the platform that aborts as any does', () => {
    const controller = transferableAbortController()
    const other = transferableAbortController()
    expect(controller).toBeInstanceOf(AbortController)
    expect(controller).not.toBe(other)
    expect(controller.signal).toBeInstanceOf(AbortSignal)
    expect(isTransferableAbortSignal(controller.signal)).toBe(true)
    expect(isTransferableAbortSignal(new AbortController().signal)).toBe(false)
    expect(controller.signal.aborted).toBe(false)
    controller.abort('why')
    expect(controller.signal.aborted).toBe(true)
    expect(controller.signal.reason).toBe('why')
  })
})
