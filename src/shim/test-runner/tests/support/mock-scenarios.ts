// What a `MockTracker` does, as a log each scenario returns: the same function runs on Node's `mock` (record-mock.mjs,
// Node 24.11.1, writing `fixtures/mock-<name>.json`) and on the shim's, and `mock-fn.test.ts` and `mock-method.test.ts`
// hold the shim's log to Node's. Every scenario leaves its tracker clean (`mock.reset()`), so one tracker serves them all.
// Loadable by Node as it is: type annotations only.

/** The `timers` and `timers/promises` modules the scenario's tracker replaces members of: Node's own, or the shim's. */
export interface TimerModules {
  timers: any
  timersPromises: any
}

export type MockScenario = (mock: any, test: any, modules: TimerModules) => unknown

/** The page's timer functions and Date, to check that a scenario put every one back. */
export function pageTimerState (modules: TimerModules): unknown[] {
  return [
    globalThis.setTimeout, globalThis.clearTimeout, globalThis.setInterval, globalThis.clearInterval,
    globalThis.setImmediate, globalThis.clearImmediate, Date,
    modules.timers.setTimeout, modules.timers.setImmediate, modules.timersPromises.setTimeout, modules.timersPromises.setImmediate
  ]
}

/** `{ name, code, message }` of a thrown value; never its stack. */
export function reduceThrown (error: any): unknown {
  if (error === undefined) return undefined
  if (error === null || typeof error !== 'object') return { primitive: String(error) }
  return { name: error.name, code: error.code, message: error.message }
}

/** Runs `fn` and says whether it returned or threw, and what. */
export function attempt (fn: () => unknown): unknown {
  try {
    const value = fn()
    return { returned: value instanceof Promise ? 'promise' : value }
  } catch (error) {
    return { threw: reduceThrown(error) }
  }
}

/** One recorded call without its stack and without values that cannot be compared. */
export function reduceCall (call: any, this_: Record<string, unknown> = {}): unknown {
  return {
    keys: Object.keys(call),
    plainObject: Object.getPrototypeOf(call) === null,
    arguments: call.arguments,
    error: reduceThrown(call.error),
    result: call.result,
    stackIsError: call.stack instanceof Error,
    stackName: call.stack?.name,
    target: call.target === undefined ? undefined : call.target.name,
    thisIs: Object.entries(this_).find(([, value]) => value === call.this)?.[0] ?? typeof call.this
  }
}

export const mockScenarios: Record<string, MockScenario> = {
  'tracker-shape' (mock) {
    const proto = Object.getPrototypeOf(mock)
    const log = {
      className: proto.constructor.name,
      keys: Object.keys(mock),
      protoNames: Object.getOwnPropertyNames(proto),
      lengths: Object.fromEntries(['fn', 'method', 'getter', 'setter', 'property', 'reset', 'restoreAll'].map((name) => [name, [mock[name].length, mock[name].name]])),
      timersIsGetter: typeof Object.getOwnPropertyDescriptor(proto, 'timers')?.get,
      timersStable: mock.timers === mock.timers,
      timersClass: Object.getPrototypeOf(mock.timers).constructor.name
    }
    mock.reset()
    return log
  },

  'fn-basics' (mock) {
    const bare = mock.fn()
    const ctx = bare.mock
    const log: Record<string, unknown> = {
      type: typeof bare,
      name: bare.name,
      length: bare.length,
      ctxClass: Object.getPrototypeOf(ctx).constructor.name,
      ctxKeys: Object.keys(ctx),
      ctxProto: Object.getOwnPropertyNames(Object.getPrototypeOf(ctx)),
      ctxStable: bare.mock === bare.mock,
      callsIsGetter: typeof Object.getOwnPropertyDescriptor(Object.getPrototypeOf(ctx), 'calls')?.get,
      callsFresh: ctx.calls !== ctx.calls,
      before: ctx.callCount()
    }
    const thisArg = { tag: 'this' }
    log.result = bare.call(thisArg, 1, 'two', { three: 3 })
    log.afterOne = ctx.callCount()
    log.recorded = ctx.calls.map((call: any) => reduceCall(call, { thisArg }))
    log.callsAreCopies = (() => { ctx.calls.push('x'); return ctx.calls.length })()
    mock.reset()
    return log
  },

  'fn-original' (mock) {
    const original = (a: number, b: number): number => a + b
    const spy = mock.fn(original)
    const log: Record<string, unknown> = {
      spyName: spy.name,
      spyLength: spy.length,
      sum: spy(1, 2),
      sameFunction: spy === original,
      recorded: spy.mock.calls.map((call: any) => reduceCall(call))
    }
    const replaced = mock.fn(original, (a: number, b: number) => a * b)
    log.product = replaced(3, 4)
    log.replacedName = replaced.name
    log.recordedReplaced = replaced.mock.calls.map((call: any) => reduceCall(call))
    mock.reset()
    return log
  },

  'fn-options-arguments' (mock) {
    const log: Record<string, unknown> = {}
    // The options object may stand where the original or the implementation would be.
    const a = mock.fn({ times: 1 })
    a()
    log.optionsFirstCalls = a.mock.callCount()
    const original = () => 'original'
    const b = mock.fn(original, { times: 1 })
    log.optionsSecond = [b(), b.mock.callCount()]
    const c = mock.fn(original, () => 'impl', { times: 2 })
    log.optionsThird = [c(), c(), c(), c.mock.callCount()]
    log.errors = {
      string: attempt(() => mock.fn('x')),
      nullFirst: attempt(() => mock.fn(null)),
      implString: attempt(() => mock.fn(() => {}, 'x')),
      implNull: attempt(() => mock.fn(() => {}, null)),
      optionsString: attempt(() => mock.fn(() => {}, () => {}, 'x')),
      optionsNull: attempt(() => mock.fn(() => {}, () => {}, null)),
      timesZero: attempt(() => mock.fn(() => {}, () => {}, { times: 0 })),
      timesFraction: attempt(() => mock.fn(() => {}, () => {}, { times: 1.5 })),
      timesString: attempt(() => mock.fn(() => {}, () => {}, { times: '1' })),
      timesNegative: attempt(() => mock.fn(() => {}, () => {}, { times: -1 })),
      timesInfinity: attempt(() => mock.fn(() => {}, () => {}, { times: Infinity }) !== undefined)
    }
    mock.reset()
    return log
  },

  'fn-times' (mock) {
    // After `times` calls the mock calls the original again.
    const original = () => 'original'
    const spy = mock.fn(original, () => 'mocked', { times: 2 })
    const log = { results: [spy(), spy(), spy(), spy()], count: spy.mock.callCount() }
    mock.reset()
    return log
  },

  'fn-implementation' (mock) {
    const spy = mock.fn(() => 'first')
    const log: Record<string, unknown> = {}
    log.one = spy()
    spy.mock.mockImplementation(() => 'second')
    log.two = spy()
    spy.mock.mockImplementationOnce(() => 'once')
    log.three = [spy(), spy()]
    // `onCall` counts calls made so far, so index 6 is the third call from here.
    spy.mock.mockImplementationOnce(() => 'sixth', 6)
    log.four = [spy(), spy(), spy(), spy()]
    spy.mock.mockImplementationOnce(() => 'a', 20)
    spy.mock.mockImplementationOnce(() => 'b', 20)
    log.replacedOnce = (() => { for (let i = 0; i < 14; i++) spy(); return spy() })()
    log.errors = {
      implNotFunction: attempt(() => spy.mock.mockImplementation('x')),
      implMissing: attempt(() => spy.mock.mockImplementation()),
      onceNotFunction: attempt(() => spy.mock.mockImplementationOnce(1)),
      onCallPast: attempt(() => spy.mock.mockImplementationOnce(() => {}, 0)),
      onCallFraction: attempt(() => spy.mock.mockImplementationOnce(() => {}, 100.5)),
      onCallString: attempt(() => spy.mock.mockImplementationOnce(() => {}, '100'))
    }
    mock.reset()
    return log
  },

  'fn-reset-restore' (mock) {
    const original = () => 'original'
    const spy = mock.fn(original, () => 'mocked')
    const log: Record<string, unknown> = {}
    log.first = spy()
    spy.mock.resetCalls()
    log.afterResetCalls = [spy.mock.callCount(), spy()]
    spy.mock.restore()
    log.afterRestore = [spy(), spy.mock.callCount()]
    // Restoring a bare function only points it at the original: another mockImplementation takes over again.
    spy.mock.mockImplementation(() => 'again')
    log.afterImplementation = spy()
    // `mock.restoreAll()` and `mock.reset()` run the same restore.
    const other = mock.fn(original, () => 'other')
    other()
    mock.restoreAll()
    log.afterRestoreAll = [other(), other.mock.callCount()]
    const third = mock.fn(original, () => 'third')
    third()
    mock.reset()
    log.afterReset = [third(), third.mock.callCount()]
    mock.reset()
    return log
  },

  'fn-throws' (mock) {
    const failing = mock.fn(() => { throw new RangeError('nope') })
    const log: Record<string, unknown> = { thrown: attempt(() => failing(1)) }
    log.recorded = failing.mock.calls.map((call: any) => reduceCall(call))
    mock.reset()
    return log
  },

  'fn-construct' (mock) {
    class Thing {
      value: number
      constructor (value: number) { this.value = value }
    }
    const Spy = mock.fn(Thing)
    const made = new Spy(5)
    const log: Record<string, unknown> = {
      isThing: made instanceof Thing,
      isSpy: made instanceof Spy,
      value: made.value,
      recorded: Spy.mock.calls.map((call: any) => reduceCall(call)),
      resultIsMade: Spy.mock.calls[0].result === made,
      thisIsMade: Spy.mock.calls[0].this === made
    }
    // Calling a class without `new` throws, and the call is recorded with that error.
    log.callWithoutNew = attempt(() => Spy(1))
    log.recordedAfter = Spy.mock.calls.map((call: any) => reduceCall(call))
    mock.reset()
    return log
  },

  'fn-proxy' (mock) {
    const original = function named (a: unknown, b: unknown) { return [a, b] }
    ;(original as any).extra = 'property'
    const spy = mock.fn(original)
    const log = {
      name: spy.name,
      length: spy.length,
      extra: spy.extra,
      mockIsContext: Object.getPrototypeOf(spy.mock).constructor.name,
      prototypeIsOriginal: spy.prototype === original.prototype,
      toString: String(spy) === String(original),
      isFunction: typeof spy === 'function',
      // `mock` is read off the proxy, never off the original.
      originalHasMock: 'mock' in original,
      hasMock: 'mock' in spy,
      ownKeys: Reflect.ownKeys(spy)
    }
    mock.reset()
    return log
  },

  'method-basics' (mock) {
    const object = {
      value: 10,
      add (this: { value: number }, n: number) { return this.value + n }
    }
    const original = object.add
    const log: Record<string, unknown> = {}
    const spy = mock.method(object, 'add')
    log.returnsInstalled = spy === object.add
    log.differsFromOriginal = spy !== original
    log.result = object.add(5)
    log.recorded = spy.mock.calls.map((call: any) => reduceCall(call, { object }))
    log.descriptor = (({ writable, enumerable, configurable }) => ({ writable, enumerable, configurable }))(Object.getOwnPropertyDescriptor(object, 'add') as PropertyDescriptor)
    spy.mock.restore()
    log.restored = object.add === original
    log.afterRestore = object.add(1)
    mock.reset()
    return log
  },

  'method-implementation' (mock) {
    const object = { add (a: number, b: number) { return a + b } }
    const log: Record<string, unknown> = {}
    const spy = mock.method(object, 'add', (a: number, b: number) => a * b)
    log.mocked = object.add(3, 4)
    spy.mock.mockImplementationOnce(() => 'once')
    log.once = [object.add(1, 1), object.add(1, 1)]
    const limited = mock.method(object, 'add', () => 'limited', { times: 1 })
    log.times = [object.add(1, 1), object.add(1, 1), limited.mock.callCount()]
    mock.restoreAll()
    log.restoredAll = object.add(2, 2)
    // The options object stands where the implementation would be.
    const withOptions = mock.method(object, 'add', { times: 1 })
    log.optionsInPlace = [object.add(2, 3), object.add(2, 3), withOptions.mock.callCount()]
    mock.reset()
    return log
  },

  'method-prototype-chain' (mock) {
    class Base { greet () { return 'base' } }
    class Derived extends Base {}
    const instance = new Derived()
    const log: Record<string, unknown> = {
      before: [Object.hasOwn(instance, 'greet'), Object.hasOwn(Base.prototype, 'greet')]
    }
    const spy = mock.method(instance, 'greet', () => 'mocked')
    log.during = [instance.greet(), Object.hasOwn(instance, 'greet'), new Derived().greet(), spy.mock.callCount()]
    spy.mock.restore()
    // Restoring puts the descriptor found on the prototype chain onto the object itself.
    log.after = [instance.greet(), Object.hasOwn(instance, 'greet'), Object.hasOwn(Base.prototype, 'greet')]
    // A function's own method.
    const fnMethod = mock.method(Math, 'max', () => 'no max')
    log.builtin = [Math.max(1, 2), fnMethod.mock.callCount()]
    mock.reset()
    log.builtinRestored = Math.max(1, 2)
    // A function can hold the method.
    function holder () {}
    holder.helper = () => 'helper'
    const onFunction = mock.method(holder, 'helper', () => 'mocked helper')
    log.onFunction = [holder.helper(), onFunction.mock.callCount()]
    mock.reset()
    return log
  },

  'method-symbol-and-accessors' (mock) {
    const key = Symbol('key')
    const object: Record<symbol, unknown> = { [key] () { return 'symbol' } }
    const log: Record<string, unknown> = {}
    const spy = mock.method(object, key, () => 'mocked symbol')
    log.symbol = [(object[key] as () => string)(), spy.mock.callCount()]

    const accessor = {
      _value: 1,
      get value () { return this._value },
      set value (next: number) { this._value = next }
    }
    const getterSpy = mock.getter(accessor, 'value', function (this: { _value: number }) { return this._value * 100 })
    log.getter = [accessor.value, getterSpy.mock.callCount()]
    const setterSpy = mock.setter(accessor, 'value', function (this: { _value: number }, next: number) { this._value = next + 1 })
    accessor.value = 5
    log.setter = [accessor._value, setterSpy.mock.callCount(), setterSpy.mock.calls.map((call: any) => reduceCall(call, { accessor }))]
    getterSpy.mock.restore()
    setterSpy.mock.restore()
    accessor.value = 7
    log.restored = [accessor.value, accessor._value]

    // `method` with the getter and setter options.
    const viaOption = mock.method(accessor, 'value', () => 'viaOption', { getter: true })
    log.viaOption = [accessor.value, viaOption.mock.callCount()]
    mock.reset()

    const defaults = mock.getter(accessor, 'value')
    log.defaultGetter = [accessor.value, defaults.mock.callCount()]
    mock.reset()
    const descriptor = Object.getOwnPropertyDescriptor(accessor, 'value') as PropertyDescriptor
    log.descriptorAfterReset = [typeof descriptor.get, typeof descriptor.set, descriptor.enumerable, descriptor.configurable]
    return log
  },

  'method-errors' (mock) {
    const object = { method () {}, value: 1, get accessor () { return 1 }, set accessor (_next: number) {} }
    const frozen = Object.freeze({ method () {} })
    const log: Record<string, unknown> = {
      nameNumber: attempt(() => mock.method(object, 1)),
      nameMissing: attempt(() => mock.method(object)),
      objectString: attempt(() => mock.method('text', 'method')),
      objectNull: attempt(() => mock.method(null, 'method')),
      objectUndefined: attempt(() => mock.method(undefined, 'method')),
      objectArray: attempt(() => mock.method([], 'push')),
      notAMethod: attempt(() => mock.method(object, 'value')),
      missing: attempt(() => mock.method(object, 'missing')),
      getterOnData: attempt(() => mock.method(object, 'value', () => 1, { getter: true })),
      setterOnMethod: attempt(() => mock.method(object, 'method', () => 1, { setter: true })),
      getterAndSetter: attempt(() => mock.method(object, 'accessor', () => 1, { getter: true, setter: true })),
      implNotFunction: attempt(() => mock.method(object, 'method', 'x')),
      implNull: attempt(() => mock.method(object, 'method', null)),
      optionsNull: attempt(() => mock.method(object, 'method', () => {}, null)),
      optionsString: attempt(() => mock.method(object, 'method', () => {}, 'x')),
      getterBoolean: attempt(() => mock.method(object, 'accessor', () => 1, { getter: 'yes' })),
      setterBoolean: attempt(() => mock.method(object, 'accessor', () => 1, { setter: 1 })),
      timesZero: attempt(() => mock.method(object, 'method', () => {}, { times: 0 })),
      frozen: attempt(() => mock.method(frozen, 'method')),
      getterFalse: attempt(() => mock.getter(object, 'accessor', () => 1, { getter: false })),
      setterFalse: attempt(() => mock.setter(object, 'accessor', () => 1, { setter: false })),
      getterOptionsNull: attempt(() => mock.getter(object, 'accessor', () => 1, null)),
      getterOnMethod: attempt(() => mock.getter(object, 'method')),
      setterOnData: attempt(() => mock.setter(object, 'value')),
      getterImplNull: attempt(() => mock.getter(object, 'accessor', null))
    }
    mock.reset()
    return log
  },

  'property-basics' (mock) {
    const object = { value: 1, text: 'a' }
    const log: Record<string, unknown> = {}
    const proxy = mock.property(object, 'value', 42)
    log.proxyIsObject = [proxy === object, Object.getPrototypeOf(proxy) === Object.prototype]
    log.ctxClass = Object.getPrototypeOf(proxy.mock).constructor.name
    log.ctxProto = Object.getOwnPropertyNames(Object.getPrototypeOf(proxy.mock))
    log.ctxKeys = Object.keys(proxy.mock)
    log.reads = [object.value, proxy.value, proxy.text]
    object.value = 7
    log.afterSet = [object.value, proxy.mock.accessCount()]
    log.accesses = proxy.mock.accesses.map((access: any) => ({
      keys: Object.keys(access),
      plain: Object.getPrototypeOf(access) === null,
      type: access.type,
      value: access.value,
      stack: access.stack instanceof Error
    }))
    log.accessesAreCopies = (() => { proxy.mock.accesses.push('x'); return proxy.mock.accesses.length })()
    proxy.mock.resetAccesses()
    log.afterResetAccesses = proxy.mock.accessCount()
    proxy.mock.restore()
    log.restored = [object.value, Object.getOwnPropertyDescriptor(object, 'value')]
    mock.reset()
    return log
  },

  'property-value-kept' (mock) {
    const object = { value: 5 }
    const proxy = mock.property(object, 'value')
    const log: Record<string, unknown> = { keepsValue: object.value }
    object.value = 6
    log.afterSet = [object.value, proxy.mock.accessCount()]
    mock.reset()
    log.afterReset = object.value
    // The mocked value is the original at the time `restore` runs.
    return log
  },

  'property-implementation' (mock) {
    const object = { value: 'original' }
    const proxy = mock.property(object, 'value', 'mocked')
    const log: Record<string, unknown> = {}
    proxy.mock.mockImplementation('replaced')
    log.replaced = [object.value]
    proxy.mock.mockImplementationOnce('once')
    log.once = [object.value, object.value]
    proxy.mock.mockImplementationOnce('later', proxy.mock.accessCount() + 2)
    log.later = [object.value, object.value, object.value, object.value]
    log.errors = {
      onAccessPast: attempt(() => proxy.mock.mockImplementationOnce('x', 0)),
      onAccessString: attempt(() => proxy.mock.mockImplementationOnce('x', 'a'))
    }
    log.accessCount = proxy.mock.accessCount()
    mock.reset()
    log.afterReset = object.value
    return log
  },

  'property-errors' (mock) {
    // A tracker of its own: restoring an accessor property throws in Node, and leaves the tracker's list as it was.
    const tracker = new (Object.getPrototypeOf(mock).constructor)()
    // `fixed` has no `writable`, so it is read-only.
    const locked: any = {}
    Object.defineProperty(locked, 'fixed', { value: 1, enumerable: true, configurable: true })
    const accessorOnly: any = {}
    Object.defineProperty(accessorOnly, 'computed', { get () { return 3 }, enumerable: true, configurable: true })
    const log: Record<string, unknown> = {
      objectString: attempt(() => tracker.property('x', 'length')),
      objectNull: attempt(() => tracker.property(null, 'a')),
      objectFunction: attempt(() => tracker.property(() => {}, 'name')),
      nameNumber: attempt(() => tracker.property({}, 1)),
      missing: attempt(() => tracker.property({ a: 1 }, 'b')),
      inherited: attempt(() => tracker.property(Object.create({ a: 1 }), 'a'))
    }
    const proxy = tracker.property(locked, 'fixed', 2)
    log.readOnlyRead = locked.fixed
    log.readOnlyMockImplementation = attempt(() => proxy.mock.mockImplementation(3))
    log.readOnlySet = attempt(() => { (locked as any).fixed = 4 })
    const computed = tracker.property(accessorOnly, 'computed', 9)
    log.computedRead = accessorOnly.computed
    log.computedMock = attempt(() => computed.mock.mockImplementation(1))
    log.computedRestore = attempt(() => computed.mock.restore())
    return log
  },

  'property-symbol-key' (mock) {
    const key = Symbol('k')
    const object: Record<symbol, unknown> = { [key]: 'original' }
    const proxy = mock.property(object, key, 'mocked')
    const log = { read: object[key], count: proxy.mock.accessCount() }
    mock.reset()
    return { ...log, restored: object[key] }
  },

  'tracker-reset' (mock) {
    const object = { a () { return 'a' }, b: 1 }
    mock.method(object, 'a', () => 'mocked a')
    mock.property(object, 'b', 2)
    mock.fn()
    const log: Record<string, unknown> = { during: [object.a(), object.b] }
    mock.restoreAll()
    log.afterRestoreAll = [object.a(), object.b]
    // `restoreAll` leaves the list, so a second `restoreAll` restores them again; `reset` empties it.
    object.a = () => 'replaced after restore'
    mock.restoreAll()
    log.restoreAllAgain = object.a()
    object.a = () => 'replaced again'
    mock.reset()
    log.resetRestores = object.a()
    object.a = () => 'replaced a third time'
    mock.reset()
    log.resetEmpties = object.a()
    return log
  },

  async 'test-context' (_mock, test) {
    // `t.mock` is made on first use for the test, and reset (everything restored) when the test ends.
    const log: Record<string, unknown> = {}
    const object = { run () { return 'original' }, value: 1 }
    const outer = { run: object.run }
    await test('context', async (t: any) => {
      log.sameObject = t.mock === t.mock
      log.className = Object.getPrototypeOf(t.mock).constructor.name
      log.keys = Object.keys(t.mock)
      t.mock.method(object, 'run', () => 'mocked in test')
      log.during = object.run()
      await t.test('subtest', (s: any) => {
        log.subtestOwnTracker = s.mock !== t.mock
        s.mock.method(object, 'run', () => 'mocked in subtest')
        log.inSubtest = object.run()
      })
      log.afterSubtest = object.run()
      t.mock.property(object, 'value', 99)
      log.property = object.value
    })
    log.afterTest = [object.run === outer.run, object.run(), object.value]
    return log
  }
  ,

  'timers-shape' (mock, _test, modules) {
    const timers = mock.timers
    const proto = Object.getPrototypeOf(timers)
    const log = {
      className: proto.constructor.name,
      keys: Object.keys(timers),
      protoNames: Object.getOwnPropertyNames(proto),
      symbols: Object.getOwnPropertySymbols(proto).map((symbol) => symbol.description),
      lengths: Object.fromEntries(['enable', 'tick', 'runAll', 'setTime', 'reset'].map((name) => [name, [timers[name].length, timers[name].name]])),
      disposeIsReset: typeof timers[Symbol.dispose],
      same: mock.timers === mock.timers,
      realTimers: [typeof modules.timers.setTimeout, typeof globalThis.setTimeout]
    }
    mock.reset()
    return log
  },

  'timers-enable-errors' (mock) {
    const timers = mock.timers
    const log: Record<string, unknown> = {
      tickBefore: attempt(() => timers.tick()),
      runAllBefore: attempt(() => timers.runAll()),
      setTimeBefore: attempt(() => timers.setTime(5)),
      resetBefore: attempt(() => timers.reset()),
      nanNow: attempt(() => timers.enable({ now: NaN })),
      negativeNow: attempt(() => timers.enable({ now: -1 })),
      stringNow: attempt(() => timers.enable({ now: 'soon' })),
      objectNow: attempt(() => timers.enable({ now: {} })),
      appsString: attempt(() => timers.enable({ apis: 'setTimeout' })),
      appsNumber: attempt(() => timers.enable({ apis: [1] })),
      appsUnknown: attempt(() => timers.enable({ apis: ['setTimeout', 'queueMicrotask'] })),
      optionsNull: attempt(() => { timers.enable(null); return 'enabled' }),
      enabledAfterNull: undefined as unknown
    }
    try {
      log.secondEnable = attempt(() => timers.enable())
      log.tickNegative = attempt(() => timers.tick(-1))
      log.setTimeNegative = attempt(() => timers.setTime(-1))
      log.setTimeString = attempt(() => timers.setTime('x'))
      log.setTimeNaN = attempt(() => timers.setTime(NaN))
    } finally {
      timers.reset()
    }
    log.enabledAfterNull = attempt(() => { timers.enable({ now: undefined, apis: undefined }); return 'enabled' })
    timers.reset()
    mock.reset()
    return log
  },

  'timers-timeout' (mock, _test, modules) {
    const timers = mock.timers
    const log: Record<string, unknown> = {}
    const realSetTimeout = globalThis.setTimeout
    const realModuleSetTimeout = modules.timers.setTimeout
    try {
      timers.enable({ apis: ['setTimeout'] })
      log.replaced = [
        globalThis.setTimeout !== realSetTimeout,
        globalThis.setTimeout === modules.timers.setTimeout,
        globalThis.clearTimeout === modules.timers.clearTimeout
      ]
      const order: unknown[] = []
      const handle: any = globalThis.setTimeout((...args: unknown[]) => { order.push(['a', args]) }, 100, 'x', 2)
      log.handle = {
        className: handle.constructor.name,
        keys: Object.keys(handle),
        id: handle.id,
        runAt: handle.runAt,
        interval: handle.interval,
        args: handle.args,
        hasRef: handle.hasRef(),
        ref: handle.ref() === handle,
        unref: handle.unref() === handle,
        refresh: handle.refresh() === handle,
        callbackIsFunction: typeof handle.callback
      }
      globalThis.setTimeout(() => { order.push('b') }, 50)
      const cleared = globalThis.setTimeout(() => { order.push('cleared') }, 60)
      globalThis.setTimeout(() => { order.push('same-time-first') }, 70)
      globalThis.setTimeout(() => { order.push('same-time-second') }, 70)
      globalThis.clearTimeout(cleared)
      globalThis.clearTimeout(cleared)
      globalThis.clearTimeout(undefined)
      globalThis.clearTimeout(12345)
      log.positionAfterClear = (cleared as any).priorityQueuePosition
      timers.tick(49)
      log.at49 = [...order]
      timers.tick(1)
      log.at50 = [...order]
      timers.tick()
      log.at51 = [...order]
      timers.tick(19)
      log.at70 = [...order]
      timers.tick(30)
      log.at100 = JSON.parse(JSON.stringify(order))
      // A callback that schedules another runs it within the same tick when it falls due.
      const chain: string[] = []
      globalThis.setTimeout(() => { chain.push('outer'); globalThis.setTimeout(() => { chain.push('inner') }, 5) }, 10)
      timers.tick(20)
      log.chain = chain
      // A callback that clears its own timer.
      const own: string[] = []
      const self: any = globalThis.setTimeout(() => { own.push('ran'); globalThis.clearTimeout(self) }, 1)
      timers.tick(5)
      log.own = own
      // Delays out of the ordinary.
      const odd: string[] = []
      globalThis.setTimeout(() => { odd.push('too long') }, 2 ** 31)
      globalThis.setTimeout(() => { odd.push('zero') }, 0)
      globalThis.setTimeout(() => { odd.push('negative') }, -5)
      globalThis.setTimeout(() => { odd.push('undefined') })
      timers.tick(0)
      log.oddAtZero = [...odd]
      timers.tick(1)
      log.oddAtOne = [...odd]
      // A throw in a callback leaves the rest of the queue as it was.
      const errors: unknown[] = []
      const thrower = globalThis.setTimeout(() => { throw new Error('in timer') }, 1)
      globalThis.setTimeout(() => { errors.push('after') }, 2)
      log.throwing = attempt(() => timers.tick(1))
      // The timer that threw is still at the head of the queue, so the next tick runs it again.
      log.afterThrow = attempt(() => { timers.tick(1); return [...errors] })
      globalThis.clearTimeout(thrower)
      log.afterClearingIt = attempt(() => { timers.tick(1); return [...errors] })
      log.thisInCallback = (() => {
        let seen: unknown = 'unset'
        globalThis.setTimeout(function (this: unknown) { seen = this }, 1)
        timers.tick(1)
        return seen === undefined ? 'undefined' : typeof seen
      })()
    } finally {
      timers.reset()
      mock.reset()
    }
    log.restored = [globalThis.setTimeout === realSetTimeout, modules.timers.setTimeout === realModuleSetTimeout]
    return log
  },

  'timers-interval' (mock) {
    const timers = mock.timers
    const log: Record<string, unknown> = {}
    try {
      timers.enable({ apis: ['setInterval'] })
      const calls: unknown[] = []
      const handle: any = globalThis.setInterval((...args: unknown[]) => { calls.push(args) }, 100, 'tick')
      log.handle = [handle.constructor.name, handle.interval, handle.runAt]
      timers.tick(99)
      log.at99 = calls.length
      timers.tick(1)
      log.at100 = calls.length
      timers.tick(250)
      log.at350 = calls.length
      log.runAtAfter = handle.runAt
      globalThis.clearInterval(handle)
      log.intervalAfterClear = handle.interval
      timers.tick(1000)
      log.afterClear = calls.length
      // Cleared inside its own callback.
      let count = 0
      const self: any = globalThis.setInterval(() => { count++; if (count === 3) globalThis.clearInterval(self) }, 10)
      timers.tick(100)
      log.selfClearing = count
      // `runAll` runs up to the last timer that is due, and an interval makes it run again.
      const ran: string[] = []
      globalThis.setInterval(() => { ran.push('interval') }, 40)
      timers.runAll()
      log.runAllWithInterval = [...ran]
    } finally {
      timers.reset()
      mock.reset()
    }
    return log
  },

  'timers-immediate' (mock, _test, modules) {
    const timers = mock.timers
    const log: Record<string, unknown> = {}
    const realSetImmediate = globalThis.setImmediate
    const realModuleSetImmediate = modules.timers.setImmediate
    try {
      timers.enable({ apis: ['setImmediate'] })
      log.replaced = [globalThis.setImmediate !== realSetImmediate, globalThis.setImmediate === modules.timers.setImmediate, globalThis.clearImmediate === modules.timers.clearImmediate]
      const order: string[] = []
      const handle: any = globalThis.setImmediate((...args: unknown[]) => { order.push(`immediate ${args.join(',')}`) }, 'a', 'b')
      log.handle = [handle.constructor.name, handle.interval, handle.runAt, handle.args]
      globalThis.setTimeout(() => { order.push('real timeout') }, 0)
      const cleared = globalThis.setImmediate(() => { order.push('cleared') })
      globalThis.clearImmediate(cleared)
      timers.tick(0)
      log.afterTick0 = [...order]
      timers.tick(1)
      log.afterTick1 = [...order]
    } finally {
      timers.reset()
      mock.reset()
    }
    log.restored = [globalThis.setImmediate === realSetImmediate, modules.timers.setImmediate === realModuleSetImmediate]
    return log
  },

  'timers-date' (mock) {
    const timers = mock.timers
    const log: Record<string, unknown> = {}
    const NativeDate = Date
    try {
      timers.enable({ apis: ['Date'], now: 1000 })
      const MockDate: any = Date
      log.mockDate = {
        replaced: MockDate !== NativeDate,
        name: MockDate.name,
        length: MockDate.length,
        isMock: MockDate.isMock,
        nativeIsMock: (NativeDate as any).isMock,
        sameProto: MockDate.prototype === NativeDate.prototype,
        ownKeys: Reflect.ownKeys(MockDate).map(String).sort(),
        isMockDescriptor: Object.getOwnPropertyDescriptor(MockDate, 'isMock'),
        printed: String(MockDate) === String(NativeDate),
        parse: MockDate.parse === NativeDate.parse,
        utc: MockDate.UTC === NativeDate.UTC
      }
      log.now = [Date.now(), new Date().getTime(), new Date().toISOString()]
      log.instance = [new Date() instanceof NativeDate, new Date() instanceof MockDate, Object.getPrototypeOf(new Date()) === NativeDate.prototype]
      log.asFunction = Date() === new NativeDate(1000).toString()
      log.arguments = [
        new Date(5).getTime(),
        new Date(2020, 1).toISOString().slice(0, 4),
        new Date(2020, 1, 3).getDate(),
        new Date(2020, 1, 3, 4).getHours(),
        new Date(2020, 1, 3, 4, 5).getMinutes(),
        new Date(2020, 1, 3, 4, 5, 6).getSeconds(),
        new Date(2020, 1, 3, 4, 5, 6, 7).getMilliseconds(),
        new Date('2020-01-02T03:04:05.000Z').toISOString(),
        new Date(undefined as unknown as number).getTime()
      ]
      timers.tick(500)
      log.afterTick = [Date.now(), new Date().getTime()]
      timers.setTime(9000)
      log.afterSetTime = [Date.now(), new Date().getTime()]
      log.setTimeBack = attempt(() => { timers.setTime(1); return Date.now() })
      log.timersUntouched = [setTimeout === globalThis.setTimeout]
    } finally {
      timers.reset()
      mock.reset()
    }
    log.restored = Date === NativeDate
    // The epoch may be given as a Date.
    try {
      timers.enable({ apis: ['Date'], now: new Date(42_000) })
      log.fromDate = [Date.now(), new Date().toISOString()]
    } finally {
      timers.reset()
    }
    // Enabling with no `now`.
    try {
      timers.enable({ apis: ['Date'] })
      log.defaultNow = Date.now()
    } finally {
      timers.reset()
    }
    // Another tracker cannot mock a Date that is already mocked.
    const other = new (Object.getPrototypeOf(mock).constructor)()
    try {
      timers.enable({ apis: ['Date'] })
      log.alreadyMocked = attempt(() => other.timers.enable({ apis: ['Date'] }))
    } finally {
      timers.reset()
      other.reset()
    }
    log.restoredAgain = Date === NativeDate
    return log
  },

  'timers-all-apis' (mock, _test, modules) {
    const timers = mock.timers
    const log: Record<string, unknown> = {}
    const real = {
      setTimeout: globalThis.setTimeout, setInterval: globalThis.setInterval, setImmediate: globalThis.setImmediate,
      clearTimeout: globalThis.clearTimeout, clearInterval: globalThis.clearInterval, clearImmediate: globalThis.clearImmediate, Date
    }
    const realModule = { setTimeout: modules.timers.setTimeout, setImmediate: modules.timers.setImmediate }
    try {
      timers.enable()
      log.replaced = Object.fromEntries(Object.entries(real).map(([name, value]) => [name, (globalThis as any)[name] !== value]))
      log.modules = {
        setTimeout: modules.timers.setTimeout === globalThis.setTimeout,
        setInterval: modules.timers.setInterval === globalThis.setInterval,
        clearInterval: modules.timers.clearInterval === globalThis.clearInterval,
        promisesSetTimeoutIsFunction: typeof modules.timersPromises.setTimeout
      }
      const order: string[] = []
      setTimeout(() => { order.push('timeout 30') }, 30)
      setInterval(() => { order.push('interval 20') }, 20)
      setImmediate(() => { order.push('immediate') })
      timers.tick(60)
      log.order = order
      log.now = Date.now()
      timers.runAll()
    } finally {
      timers.reset()
      mock.reset()
    }
    log.restored = Object.fromEntries(Object.entries(real).map(([name, value]) => [name, (globalThis as any)[name] === value]))
    log.restoredModules = [modules.timers.setTimeout === realModule.setTimeout, modules.timers.setImmediate === realModule.setImmediate]
    return log
  },

  'timers-subset' (mock) {
    const timers = mock.timers
    const log: Record<string, unknown> = {}
    const real = { setTimeout: globalThis.setTimeout, setInterval: globalThis.setInterval, Date }
    try {
      timers.enable({ apis: ['setInterval', 'Date'] })
      log.replaced = [globalThis.setTimeout !== real.setTimeout, globalThis.setInterval !== real.setInterval, Date !== real.Date]
    } finally {
      timers.reset()
    }
    // An empty list is a list: nothing is replaced.
    try {
      timers.enable({ apis: [] })
      log.emptyList = [globalThis.setTimeout !== real.setTimeout, Date !== real.Date]
    } finally {
      timers.reset()
    }
    mock.reset()
    return log
  },

  'timers-lifecycle' (shared) {
    // A tracker of its own, so the timer ids start at 1.
    const mock = new (Object.getPrototypeOf(shared).constructor)()
    const timers = mock.timers
    const log: Record<string, unknown> = {}
    const real = globalThis.setTimeout
    // reset empties the queue and the clock; ids keep counting.
    timers.enable({ apis: ['setTimeout'], now: 500 })
    const first: any = globalThis.setTimeout(() => {}, 10)
    const ids: number[] = [first.id]
    log.firstRunAt = first.runAt
    timers.reset()
    timers.enable({ apis: ['setTimeout'] })
    const second: any = globalThis.setTimeout(() => {}, 10)
    ids.push(second.id)
    log.secondRunAt = second.runAt
    log.ids = ids
    const fired: string[] = []
    globalThis.setTimeout(() => { fired.push('kept?') }, 5)
    timers.reset()
    timers.enable({ apis: ['setTimeout'] })
    timers.tick(100)
    log.droppedByReset = fired
    // The tracker's reset resets its timers.
    mock.reset()
    log.restoredByTrackerReset = globalThis.setTimeout === real
    // A Symbol.dispose call is a reset.
    timers.enable({ apis: ['setTimeout'] })
    timers[Symbol.dispose]()
    log.restoredByDispose = globalThis.setTimeout === real
    // restoreAll leaves the timers alone.
    timers.enable({ apis: ['setTimeout'] })
    mock.restoreAll()
    log.restoreAllKeepsTimers = globalThis.setTimeout !== real
    timers.reset()
    return log
  },

  async 'timers-promises' (mock, _test, modules) {
    const timers = mock.timers
    const log: Record<string, unknown> = {}
    try {
      timers.enable({ apis: ['setTimeout', 'setImmediate'] })
      const order: string[] = []
      const timeout = modules.timersPromises.setTimeout(100, 'value').then((value: unknown) => { order.push(`timeout ${String(value)}`) })
      const immediate = modules.timersPromises.setImmediate('now').then((value: unknown) => { order.push(`immediate ${String(value)}`) })
      timers.tick(0)
      await immediate
      log.afterTick0 = [...order]
      timers.tick(99)
      await Promise.resolve()
      log.at99 = [...order]
      timers.tick(1)
      await timeout
      log.at100 = [...order]

      const controller = new AbortController()
      const aborted = modules.timersPromises.setTimeout(100, undefined, { signal: controller.signal }).then(() => 'resolved', (error: any) => reduceThrown(error))
      controller.abort()
      log.abortedWhilePending = await aborted
      const already = AbortSignal.abort()
      log.abortedBefore = await modules.timersPromises.setTimeout(100, undefined, { signal: already }).then(() => 'resolved', (error: any) => reduceThrown(error))
      log.badSignal = await modules.timersPromises.setTimeout(100, undefined, { signal: {} }).then(() => 'resolved', (error: any) => reduceThrown(error))
      // The aborted timers were cleared: nothing is left to run.
      timers.tick(1000)
      log.queueEmptyAfterAbort = 'ok'
    } finally {
      timers.reset()
      mock.reset()
    }
    return log
  },

  async 'timers-promises-extra' (mock, _test, modules) {
    // `timers/promises.setInterval` and `scheduler.wait` are replaced where `timers/promises` has them.
    const timers = mock.timers
    const log: Record<string, unknown> = {}
    try {
      timers.enable({ apis: ['setInterval', 'scheduler.wait'] })
      const iterator = modules.timersPromises.setInterval(100, 'tick')[Symbol.asyncIterator]()
      const seen: unknown[] = []
      const first = iterator.next().then((step: any) => { seen.push(step) })
      timers.tick(100)
      await first
      timers.tick(200)
      const second = await iterator.next()
      const third = await iterator.next()
      seen.push(second, third)
      log.steps = seen
      const ended = await iterator.return()
      log.ended = ended

      const controller = new AbortController()
      const abortable = modules.timersPromises.setInterval(100, 'x', { signal: controller.signal })[Symbol.asyncIterator]()
      const waiting = abortable.next().then((step: any) => step, (error: any) => reduceThrown(error))
      controller.abort()
      log.abortedWhileWaiting = await waiting
      log.abortedBefore = await modules.timersPromises.setInterval(100, 'x', { signal: AbortSignal.abort() })[Symbol.asyncIterator]().next().then((step: any) => step, (error: any) => reduceThrown(error))

      let waited = false
      const wait = modules.timersPromises.scheduler.wait(50).then(() => { waited = true })
      timers.tick(49)
      await Promise.resolve()
      log.waitedAt49 = waited
      timers.tick(1)
      await wait
      log.waitedAt50 = waited
    } finally {
      timers.reset()
      mock.reset()
    }
    return log
  },

  async 'timers-test-context' (_mock, test, modules) {
    // `t.mock.timers` is reset when the test ends, with the tracker.
    const log: Record<string, unknown> = {}
    const real = globalThis.setTimeout
    const realModule = modules.timers.setTimeout
    await test('timers in a test', async (t: any) => {
      t.mock.timers.enable({ apis: ['setTimeout'] })
      log.during = globalThis.setTimeout !== real
      let fired = false
      globalThis.setTimeout(() => { fired = true }, 10)
      t.mock.timers.tick(10)
      log.fired = fired
      // The runner's own timers keep real time while the page's are mocked.
      await t.test('subtest still runs', { timeout: 1000 }, () => {})
      log.runnerStillRuns = true
    })
    log.afterTest = [globalThis.setTimeout === real, modules.timers.setTimeout === realModule]
    return log
  }

}
