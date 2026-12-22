// `mock` of `node:test` (Node's `internal/test_runner/mock/mock`): `MockTracker`, which makes mock functions, replaces a
// method, a getter, a setter or a property of an object, and puts every one of them back on `reset()` or `restoreAll()`.
// The tracker of a test context is reset when the test ends. `mock.module()` (mock-module.ts) is there only with
// `--experimental-test-module-mocks`, as in Node. Every mock function is a `Proxy` over the function it stands for and
// reads `mock` as its `MockFunctionContext`, the record of its calls.

import { readTestFlags } from './flags.js'
import { mockModule } from './mock-module.js'
import { MockTimers } from './mock-timers.js'
import { kEmptyObject, pinName } from './utils.js'
import { invalidArgType, invalidArgValue, validateBoolean, validateFunction, validateInteger, validateObject } from './validators.js'

function kDefaultFunction (): void {}

/** What a mock function remembers of one call: `arguments`, the `error` it threw or the `result` it returned, `this`, and for `new` the `target`. */
export interface MockCall {
  arguments: unknown[]
  error: unknown
  result: unknown
  stack: Error
  target: unknown
  this: unknown
}

interface RestoreInfo {
  descriptor?: PropertyDescriptor
  object?: object
  original?: (...args: any[]) => unknown
  methodName?: string | symbol
}

interface Restorable {
  ctx: object
  restore: (this: any) => void
}

class MockFunctionContext {
  #calls: MockCall[]
  #mocks: Map<number, (...args: any[]) => unknown>
  #implementation: (...args: any[]) => unknown
  #restore: RestoreInfo
  #times: number

  constructor (implementation: (...args: any[]) => unknown, restore: RestoreInfo, times: number) {
    this.#calls = []
    this.#mocks = new Map()
    this.#implementation = implementation
    this.#restore = restore
    this.#times = times
  }

  /** The recorded calls, as a copy. */
  get calls (): MockCall[] {
    return this.#calls.slice(0)
  }

  /** How many times the mock function has been called. */
  callCount (): number {
    return this.#calls.length
  }

  /** Sets what the mock function does from now on. */
  mockImplementation (implementation: unknown): void {
    validateFunction(implementation, 'implementation')
    this.#implementation = implementation as (...args: any[]) => unknown
  }

  /** Sets what the mock function does for one call: the next one, or call number `onCall` (counted from the first). */
  mockImplementationOnce (implementation: unknown, onCall?: number): void {
    validateFunction(implementation, 'implementation')
    const nextCall = this.#calls.length
    const call = onCall ?? nextCall
    validateInteger(call, 'onCall', nextCall)
    this.#mocks.set(call, implementation as (...args: any[]) => unknown)
  }

  /** Puts a mocked method back; a bare mock function goes back to calling the function it was made from. */
  restore (): void {
    const { descriptor, object, original, methodName } = this.#restore

    if (typeof methodName === 'string' || typeof methodName === 'symbol') {
      // orivon:locked-global -- the target is the object the app asked to mock, never a page global; the key and the descriptor are the ones the method had before it was mocked
      Object.defineProperty(object as object, methodName, descriptor as PropertyDescriptor)
    } else {
      this.#implementation = original as (...args: any[]) => unknown
    }
  }

  /** Forgets the recorded calls. */
  resetCalls (): void {
    this.#calls = []
  }

  /** Records a call; the mock function's proxy calls it, and it is not on the prototype an app sees. */
  trackCall (call: MockCall): void {
    this.#calls.push(call)
  }

  /** The function the next call runs: its own implementation, or the one set for this call number. */
  nextImpl (): (...args: any[]) => unknown {
    const nextCall = this.#calls.length
    const mock = this.#mocks.get(nextCall)
    const impl = mock ?? this.#implementation

    if (nextCall + 1 === this.#times) {
      this.restore()
    }

    this.#mocks.delete(nextCall)
    return impl
  }
}

const { nextImpl, restore: restoreFn, trackCall } = MockFunctionContext.prototype
delete (MockFunctionContext.prototype as Partial<MockFunctionContext>).trackCall
delete (MockFunctionContext.prototype as Partial<MockFunctionContext>).nextImpl

interface PropertyAccess {
  type: 'get' | 'set'
  value: unknown
  stack: Error
}

class MockPropertyContext {
  #object: object
  #propertyName: string | symbol
  #value: unknown
  #originalValue: unknown
  #descriptor: PropertyDescriptor
  #accesses: PropertyAccess[]
  #onceValues: Map<number, unknown>

  constructor (object: object, propertyName: string | symbol, value?: unknown) {
    this.#onceValues = new Map()
    this.#accesses = []
    this.#object = object
    this.#propertyName = propertyName
    this.#originalValue = (object as Record<string | symbol, unknown>)[propertyName]
    this.#value = arguments.length > 2 ? value : this.#originalValue
    const descriptor = Object.getOwnPropertyDescriptor(object, propertyName)
    if (descriptor === undefined) {
      throw invalidArgValue('propertyName', propertyName, 'is not a property of the object')
    }
    this.#descriptor = descriptor

    const { configurable, enumerable } = this.#descriptor
    // orivon:locked-global -- the target is the object the app asked to mock, never a page global; the key is the app's own and the descriptor keeps what the property had
    Object.defineProperty(object, propertyName, {
      __proto__: null,
      configurable,
      enumerable,
      get: () => {
        const nextValue = this.#getAccessValue(this.#value)
        const access: PropertyAccess = { __proto__: null, type: 'get', value: nextValue, stack: new Error() } as unknown as PropertyAccess
        this.#accesses.push(access)
        return nextValue
      },
      set: this.mockImplementation.bind(this)
    } as PropertyDescriptor)
  }

  /** The recorded gets and sets, as a copy. */
  get accesses (): PropertyAccess[] {
    return this.#accesses.slice(0)
  }

  /** How many times the property was read or written. */
  accessCount (): number {
    return this.#accesses.length
  }

  /** Sets the value the property reads, and records a `set`. */
  mockImplementation (value: unknown): void {
    if (this.#descriptor.writable !== true) {
      throw invalidArgValue('propertyName', this.#propertyName, 'cannot be set')
    }
    const nextValue = this.#getAccessValue(value)
    const access: PropertyAccess = { __proto__: null, type: 'set', value: nextValue, stack: new Error() } as unknown as PropertyAccess
    this.#accesses.push(access)
    this.#value = nextValue
  }

  #getAccessValue (value: unknown): unknown {
    const accessIndex = this.#accesses.length
    let accessValue: unknown
    if (this.#onceValues.has(accessIndex)) {
      accessValue = this.#onceValues.get(accessIndex)
      this.#onceValues.delete(accessIndex)
    } else {
      accessValue = value
    }
    return accessValue
  }

  /** Sets the value for one access: the next one, or access number `onAccess`. */
  mockImplementationOnce (value: unknown, onAccess?: number): void {
    const nextAccess = this.#accesses.length
    const accessIndex = onAccess ?? nextAccess
    validateInteger(accessIndex, 'onAccess', nextAccess)
    this.#onceValues.set(accessIndex, value)
  }

  /** Forgets the recorded accesses. */
  resetAccesses (): void {
    this.#accesses = []
  }

  /** Puts the property back with its first value. */
  restore (): void {
    // orivon:locked-global -- the target is the object the app asked to mock, never a page global; the key and the descriptor are the property's own before it was mocked
    Object.defineProperty(this.#object, this.#propertyName, {
      __proto__: null,
      ...this.#descriptor,
      value: this.#originalValue
    } as PropertyDescriptor)
  }
}

const { restore: restoreProperty } = MockPropertyContext.prototype

function validateStringOrSymbol (value: unknown, name: string): asserts value is string | symbol {
  if (typeof value !== 'string' && typeof value !== 'symbol') {
    throw invalidArgType(name, ['string', 'symbol'], value)
  }
}

function validateTimes (value: unknown, name: string): asserts value is number {
  if (value === Infinity) {
    return
  }

  validateInteger(value, name, 1)
}

function findMethodOnPrototypeChain (instance: object, methodName: string | symbol): PropertyDescriptor | undefined {
  let host: object | null = instance
  let descriptor: PropertyDescriptor | undefined

  while (host !== null) {
    descriptor = Object.getOwnPropertyDescriptor(host, methodName)

    if (descriptor !== undefined) {
      break
    }

    host = Object.getPrototypeOf(host)
  }

  return descriptor
}

let track: (tracker: MockTracker, ctx: object, restore: () => void) => void

export class MockTracker {
  #mocks: Restorable[] = []

  constructor () {
    showModuleMocking(readTestFlags(globalThis.process).moduleMocks)
  }
  #timers: MockTimers | undefined

  /** The mock timers of this tracker, made on first use. */
  get timers (): MockTimers {
    this.#timers ??= new MockTimers()
    return this.#timers
  }

  /** A function that records its calls and runs `implementation`, or `original` when there is none. */
  fn (original: any = function () {}, implementation: any = original, options: any = kEmptyObject): any {
    if (original !== null && typeof original === 'object') {
      options = original
      original = function () {}
      implementation = original
    } else if (implementation !== null && typeof implementation === 'object') {
      options = implementation
      implementation = original
    }

    validateFunction(original, 'original')
    validateFunction(implementation, 'implementation')
    validateObject(options, 'options')
    const { times = Infinity } = options
    validateTimes(times, 'options.times')
    const ctx = new MockFunctionContext(implementation, { __proto__: null, original } as RestoreInfo, times)
    return this.#setupMock(ctx, original)
  }

  /** Replaces a method of an object, or of a function, with a mock function that records its calls. */
  method (objectOrFunction: any, methodName: any, implementation: any = kDefaultFunction, options: any = kEmptyObject): any {
    validateStringOrSymbol(methodName, 'methodName')
    if (typeof objectOrFunction !== 'function') {
      validateObject(objectOrFunction, 'object')
    }

    if (implementation !== null && typeof implementation === 'object') {
      options = implementation
      implementation = kDefaultFunction
    }

    validateFunction(implementation, 'implementation')
    validateObject(options, 'options')

    const {
      getter = false,
      setter = false,
      times = Infinity
    } = options

    validateBoolean(getter, 'options.getter')
    validateBoolean(setter, 'options.setter')
    validateTimes(times, 'options.times')

    if (setter && getter) {
      throw invalidArgValue('options.setter', setter, "cannot be used with 'options.getter'")
    }
    const descriptor = findMethodOnPrototypeChain(objectOrFunction, methodName) as PropertyDescriptor

    let original: unknown

    if (getter) {
      original = descriptor?.get
    } else if (setter) {
      original = descriptor?.set
    } else {
      original = descriptor?.value
    }

    if (typeof original !== 'function') {
      throw invalidArgValue('methodName', original, 'must be a method')
    }

    const restore: RestoreInfo = { __proto__: null, descriptor, object: objectOrFunction, methodName } as unknown as RestoreInfo
    const impl = (implementation === kDefaultFunction ? original : implementation) as (...args: any[]) => unknown
    const ctx = new MockFunctionContext(impl, restore, times)
    const mock = this.#setupMock(ctx, original as (...args: any[]) => unknown)
    const mockDescriptor: Record<string, unknown> = {
      __proto__: null,
      configurable: descriptor.configurable,
      enumerable: descriptor.enumerable
    }

    if (getter) {
      mockDescriptor.get = mock
      mockDescriptor.set = descriptor.set
    } else if (setter) {
      mockDescriptor.get = descriptor.get
      mockDescriptor.set = mock
    } else {
      mockDescriptor.writable = descriptor.writable
      mockDescriptor.value = mock
    }

    // orivon:locked-global -- the target is the object the app asked to mock, never a page global; the key is the app's own and the descriptor keeps what the method had
    Object.defineProperty(objectOrFunction, methodName, mockDescriptor as PropertyDescriptor)

    return mock
  }

  /** `method(object, name, implementation, { getter: true })`. */
  getter (object: any, methodName: any, implementation: any = kDefaultFunction, options: any = kEmptyObject): any {
    if (implementation !== null && typeof implementation === 'object') {
      options = implementation
      implementation = kDefaultFunction
    } else {
      validateObject(options, 'options')
    }

    const { getter = true } = options

    if (getter === false) {
      throw invalidArgValue('options.getter', getter, 'cannot be false')
    }

    return this.method(object, methodName, implementation, {
      __proto__: null,
      ...options,
      getter
    })
  }

  /** `method(object, name, implementation, { setter: true })`. */
  setter (object: any, methodName: any, implementation: any = kDefaultFunction, options: any = kEmptyObject): any {
    if (implementation !== null && typeof implementation === 'object') {
      options = implementation
      implementation = kDefaultFunction
    } else {
      validateObject(options, 'options')
    }

    const { setter = true } = options

    if (setter === false) {
      throw invalidArgValue('options.setter', setter, 'cannot be false')
    }

    return this.method(object, methodName, implementation, {
      __proto__: null,
      ...options,
      setter
    })
  }

  // Keeps what `mock.module` made with the rest, to be restored with them. Not a method: the class has Node's members.
  static {
    track = (tracker, ctx, restore) => { tracker.#mocks.push({ __proto__: null, ctx, restore } as unknown as Restorable) }
  }

  /** Replaces a property of an object with one that records its reads and writes; the object comes back as a proxy whose `mock` is the record. */
  property (object: any, propertyName: any, value?: unknown): any {
    validateObject(object, 'object')
    validateStringOrSymbol(propertyName, 'propertyName')

    const ctx = arguments.length > 2
      ? new MockPropertyContext(object, propertyName, value)
      : new MockPropertyContext(object, propertyName)
    this.#mocks.push({
      __proto__: null,
      ctx,
      restore: restoreProperty
    } as unknown as Restorable)

    return new Proxy(object, {
      __proto__: null,
      get (target, property, receiver) {
        if (property === 'mock') {
          return ctx
        }
        return Reflect.get(target, property, receiver)
      }
    } as ProxyHandler<object>)
  }

  /** Restores every mock this tracker made, stops its timers and forgets them all. */
  reset (): void {
    this.restoreAll()
    this.#timers?.reset()
    this.#mocks = []
  }

  /** Restores every mock this tracker made. */
  restoreAll (): void {
    for (let i = 0; i < this.#mocks.length; i++) {
      const { ctx, restore } = this.#mocks[i] as Restorable

      Reflect.apply(restore, ctx, [])
    }
  }

  #setupMock (ctx: MockFunctionContext, fnToMatch: (...args: any[]) => unknown): any {
    const mock = new Proxy(fnToMatch, {
      __proto__: null,
      apply (_fn, thisArg, argList) {
        const fn = Reflect.apply(nextImpl, ctx, [])
        let result: unknown
        let error: unknown

        try {
          result = Reflect.apply(fn, thisArg, argList)
        } catch (err) {
          error = err
          throw err
        } finally {
          Reflect.apply(trackCall, ctx, [{
            __proto__: null,
            arguments: argList,
            error,
            result,
            stack: new Error(),
            target: undefined,
            this: thisArg
          }])
        }

        return result
      },
      construct (target, argList, newTarget) {
        const realTarget = Reflect.apply(nextImpl, ctx, [])
        let result: unknown
        let error: unknown

        try {
          result = Reflect.construct(realTarget, argList, newTarget)
        } catch (err) {
          error = err
          throw err
        } finally {
          Reflect.apply(trackCall, ctx, [{
            __proto__: null,
            arguments: argList,
            error,
            result,
            stack: new Error(),
            target,
            this: result
          }])
        }

        return result
      },
      get (target, property, receiver) {
        if (property === 'mock') {
          return ctx
        }

        return Reflect.get(target, property, receiver)
      }
    } as ProxyHandler<(...args: any[]) => unknown>)

    this.#mocks.push({
      __proto__: null,
      ctx,
      restore: restoreFn
    } as unknown as Restorable)
    return mock
  }
}
pinName(MockTracker, 'MockTracker')
pinName(MockFunctionContext, 'MockFunctionContext')
pinName(MockPropertyContext, 'MockPropertyContext')

/** Node takes `module` off the class when the flag is not set; here the flag may be set after the module is evaluated. */
function showModuleMocking (on: boolean): void {
  const prototype = MockTracker.prototype as unknown as { module?: (specifier: unknown, options?: unknown) => object }
  if (!on) {
    delete prototype.module
    return
  }
  if (prototype.module !== undefined) return
  const module = function module (this: MockTracker, specifier: unknown, options: unknown = kEmptyObject): object {
    const context = mockModule(specifier, options)
    track(this, context, context.restore)
    return context
  }
  Object.defineProperty(prototype, 'module', { configurable: true, writable: true, value: module })
}
