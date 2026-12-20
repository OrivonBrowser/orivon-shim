// `mock.timers` of `node:test` (Node's `internal/test_runner/mock/mock_timers`): `MockTimers` replaces the page's
// `setTimeout`, `setInterval`, `setImmediate` and `Date` (and the matching members of `timers` and `timers/promises`) with
// versions that run on a clock the test moves: `tick(ms)` advances it and runs every timer that fell due, `runAll()` runs
// the pending ones, `setTime(ms)` sets the epoch `Date` reads. `reset()` puts the real functions back. The `scheduler.wait`
// and `timers/promises.setInterval` members are replaced when `timers/promises` has them.

import nodeTimers from 'timers'
import nodeTimersPromises from 'timers/promises'
import { PriorityQueue } from './priority-queue.js'
import { codedError } from '../node-errors.js'
import { addAbortListener, SymbolDispose, withResolvers } from './utils.js'
import { AbortError } from './errors.js'
import {
  invalidArgValue,
  TIMEOUT_MAX,
  validateAbortSignal,
  validateNumber,
  validateStringArray
} from './validators.js'

const DatePrototypeGetTime = Date.prototype.getTime
const DatePrototypeToString = Date.prototype.toString

// The symbol that leads from the mock `Date` back to the `MockTimers` that made it.
let kMock: symbol | undefined
// The epoch the clock starts at.
const kInitialEpoch = 0

/** Node's ERR_INVALID_STATE. */
function invalidState (message: string): Error & { code: string } {
  return codedError(Error, 'ERR_INVALID_STATE', `Invalid state: ${message}`)
}

interface TimerOptions {
  id: number
  callback: (...args: unknown[]) => unknown
  runAt: number
  interval: number | undefined
  args: unknown[]
}

function compareTimersLists (a: Timeout, b: Timeout): number {
  return (a.runAt - b.runAt) || (a.id - b.id)
}

function setPosition (node: Timeout, pos: number): void {
  node.priorityQueuePosition = pos
}

function abortIt (signal: AbortSignal): AbortError {
  return new AbortError(undefined, { cause: signal.reason })
}

const SUPPORTED_APIS = ['setTimeout', 'setInterval', 'setImmediate', 'Date', 'scheduler.wait']
const TIMERS_DEFAULT_INTERVAL = { __proto__: null, setImmediate: -1 } as unknown as { setImmediate: number }

/** What a mock `setTimeout`, `setInterval` or `setImmediate` returns. */
class Timeout {
  id: number
  callback: (...args: unknown[]) => unknown
  runAt: number
  interval: number | undefined
  args: unknown[]
  declare priorityQueuePosition?: number | undefined

  constructor (opts: TimerOptions) {
    this.id = opts.id
    this.callback = opts.callback
    this.runAt = opts.runAt
    this.interval = opts.interval
    this.args = opts.args
  }

  hasRef (): boolean {
    return true
  }

  ref (): this {
    return this
  }

  unref (): this {
    return this
  }

  refresh (): this {
    return this
  }
}

/** One member of an object as it was before it was replaced: absent members are removed again. */
interface PromisifyArgs {
  timerFn: (callback: () => void, ms: number) => Timeout
  clearFn: (timer: Timeout) => void
  ms: number
  result: unknown
  options?: { signal?: AbortSignal } | undefined
}

interface Original {
  target: any
  name: string
  present: boolean
  value: unknown
}

function remember (target: any, name: string): Original {
  return { target, name, present: Object.hasOwn(target, name), value: target[name] }
}

/** Puts a member back as `remember` found it. */
function putBack ({ target, name, present, value }: Original): void {
  if (present) target[name] = value
  else delete target[name]
}

export class MockTimers {
  #originals: Record<string, Original[]> = { __proto__: null } as unknown as Record<string, Original[]>

  #nativeDate: DateConstructor | undefined

  #timersInContext: string[] = []
  #isEnabled = false
  #currentTimer = 1
  #now = kInitialEpoch

  #executionQueue = new PriorityQueue<Timeout>(compareTimersLists, setPosition)

  #setTimeout = this.#createTimer.bind(this, false)
  #clearTimeout = this.#clearTimer.bind(this)
  #setInterval = this.#createTimer.bind(this, true)
  #clearInterval = this.#clearTimer.bind(this)
  #clearImmediate = this.#clearTimer.bind(this)

  #createTimer (isInterval: boolean, callback: (...args: unknown[]) => unknown, delay: number, ...args: unknown[]): Timeout {
    if (delay > TIMEOUT_MAX) {
      delay = 1
    }

    const timerId = this.#currentTimer++
    const opts: TimerOptions = {
      __proto__: null,
      id: timerId,
      callback,
      runAt: this.#now + delay,
      interval: isInterval ? delay : undefined,
      args
    } as unknown as TimerOptions

    const timer = new Timeout(opts)
    this.#executionQueue.insert(timer)
    return timer
  }

  #clearTimer (timer: Timeout | undefined): void {
    if (timer?.priorityQueuePosition !== undefined) {
      this.#executionQueue.removeAt(timer.priorityQueuePosition)
      timer.priorityQueuePosition = undefined
      timer.interval = undefined
    }
  }

  #createDate (): DateConstructor {
    kMock ??= Symbol('MockTimers')
    const NativeDateConstructor = this.#nativeDate as any
    if (NativeDateConstructor.isMock) {
      throw invalidState('Date is already being mocked!')
    }

    // Called as a function it returns the mocked time as text; called with `new` it makes a native Date, at the mocked
    // time when it is given no arguments (ECMA-262 section 21.4.2.1).
    function MockDate (this: unknown, year?: unknown, month?: unknown, date?: unknown, hours?: unknown, minutes?: unknown, seconds?: unknown, ms?: unknown): any {
      const mockTimersSource = (MockDate as any)[kMock as symbol] as MockTimers
      const nativeDate = mockTimersSource.#nativeDate as any

      if (!new.target) {
        return DatePrototypeToString.call(new nativeDate(mockTimersSource.#now))
      }

      switch (arguments.length) {
        case 0:
          return new nativeDate(mockTimersSource.#now)
        case 1:
          return new nativeDate(year)
        case 2:
          return new nativeDate(year, month)
        case 3:
          return new nativeDate(year, month, date)
        case 4:
          return new nativeDate(year, month, date, hours)
        case 5:
          return new nativeDate(year, month, date, hours, minutes)
        case 6:
          return new nativeDate(year, month, date, hours, minutes, seconds)
        default:
          return new nativeDate(year, month, date, hours, minutes, seconds, ms)
      }
    }

    // The native constructor's own members, except `prototype`, which is read-only here.
    const { prototype, ...dateProps } = Object.getOwnPropertyDescriptors(NativeDateConstructor)
    void prototype

    // orivon:locked-global -- the target is the replacement function this method builds, never a page global; the members it takes are the native Date's own
    Object.defineProperties(MockDate, dateProps)

    ;(MockDate as any).now = function now (): number {
      return ((MockDate as any)[kMock as symbol] as MockTimers).#now
    }

    // Printed, it reads as the native constructor.
    ;(MockDate as any).toString = function toString (): string {
      return Function.prototype.toString.call(((MockDate as any)[kMock as symbol] as MockTimers).#nativeDate)
    }

    // orivon:locked-global -- the target is the replacement function this method builds, never a page global; it carries a symbol key and a flag that the real Date lacks
    Object.defineProperties(MockDate, {
      __proto__: null,
      [kMock]: {
        __proto__: null,
        enumerable: false,
        configurable: false,
        writable: false,
        value: this
      },

      isMock: {
        __proto__: null,
        enumerable: true,
        configurable: false,
        writable: false,
        value: true
      }
    } as unknown as PropertyDescriptorMap)

    ;(MockDate as any).prototype = NativeDateConstructor.prototype
    ;(MockDate as any).parse = NativeDateConstructor.parse
    ;(MockDate as any).UTC = NativeDateConstructor.UTC
    ;(MockDate as any).prototype.toUTCString = NativeDateConstructor.prototype.toUTCString
    return MockDate as unknown as DateConstructor
  }

  async * #setIntervalPromisified (interval: number, result: unknown, options?: { signal?: AbortSignal }): AsyncGenerator<unknown> {
    // `data` events not yet consumed, the error an abort raised, and the wake-up of a consumer that is waiting.
    let pending = 0
    let error: { value: unknown } | undefined
    let wake: (() => void) | undefined
    const notify = (): void => {
      const resume = wake
      wake = undefined
      resume?.()
    }

    let abortListener: { [SymbolDispose]: () => void } | undefined
    if (options?.signal) {
      validateAbortSignal(options.signal, 'options.signal')

      if (options.signal.aborted) {
        throw abortIt(options.signal)
      }

      const { signal } = options
      abortListener = addAbortListener(signal, () => {
        error = { value: abortIt(signal) }
        notify()
      })
    }

    const timer = this.#createTimer(true, () => { pending++; notify() }, interval, options)

    try {
      for (;;) {
        if (pending > 0) {
          pending--
          yield result
        } else if (error !== undefined) {
          throw error.value
        } else {
          await new Promise<void>((resolve) => { wake = resolve })
        }
      }
    } finally {
      abortListener?.[SymbolDispose]()
      this.#clearInterval(timer)
    }
  }

  #setImmediate (callback: (...args: unknown[]) => unknown, ...args: unknown[]): Timeout {
    return this.#createTimer(
      false,
      callback,
      TIMERS_DEFAULT_INTERVAL.setImmediate,
      ...args
    )
  }

  async #promisifyTimer ({ timerFn, clearFn, ms, result, options }: PromisifyArgs): Promise<unknown> {
    const { promise, resolve, reject } = withResolvers<void>()

    let abortListener: { [SymbolDispose]: () => void } | undefined
    if (options?.signal) {
      validateAbortSignal(options.signal, 'options.signal')

      if (options.signal.aborted) {
        throw abortIt(options.signal)
      }

      const { signal } = options
      abortListener = addAbortListener(signal, () => {
        reject(abortIt(signal))
      })
    }

    const timer = timerFn(resolve, ms)

    try {
      await promise
      return result
    } finally {
      abortListener?.[SymbolDispose]()
      clearFn(timer)
    }
  }

  #setImmediatePromisified (result: unknown, options?: { signal?: AbortSignal }): Promise<unknown> {
    return this.#promisifyTimer({
      __proto__: null,
      timerFn: this.#setImmediate.bind(this),
      clearFn: this.#clearImmediate,
      ms: TIMERS_DEFAULT_INTERVAL.setImmediate,
      result,
      options
    } as unknown as PromisifyArgs)
  }

  #setTimeoutPromisified (ms: number, result: unknown, options?: { signal?: AbortSignal }): Promise<unknown> {
    return this.#promisifyTimer({
      __proto__: null,
      timerFn: this.#setTimeout,
      clearFn: this.#clearTimeout,
      ms,
      result,
      options
    } as unknown as PromisifyArgs)
  }

  #assertTimersAreEnabled (): void {
    if (!this.#isEnabled) {
      throw invalidState('You should enable MockTimers first by calling the .enable function')
    }
  }

  #assertTimeArg (time: number): void {
    if (time < 0) {
      throw invalidArgValue('time', 'positive integer', String(time))
    }
  }

  #isValidDateWithGetTime (maybeDate: unknown): boolean {
    // A Date answers `getTime`; anything else throws.
    try {
      DatePrototypeGetTime.call(maybeDate)
      return true
    } catch {
      return false
    }
  }

  /** Replaces the members of one API with the mock ones, remembering what each held. */
  #fake (api: string): void {
    const globals = globalThis as any
    const timersModule = nodeTimers as any
    const promisesModule = nodeTimersPromises as any
    const keep = (target: any, ...names: string[]): void => { (this.#originals[api] as Original[]).push(...names.map((name) => remember(target, name))) }
    this.#originals[api] = []

    switch (api) {
      case 'scheduler.wait':
        // Only where `timers/promises` has a scheduler to replace.
        if (Object.hasOwn(promisesModule, 'scheduler')) {
          keep(promisesModule.scheduler, 'wait')
          promisesModule.scheduler.wait = (delay: number, options?: { signal?: AbortSignal }) =>
            this.#setTimeoutPromisified(delay, undefined, options)
        }
        break
      case 'setTimeout':
        keep(globals, 'setTimeout', 'clearTimeout')
        keep(timersModule, 'setTimeout', 'clearTimeout')
        keep(promisesModule, 'setTimeout')

        globals.setTimeout = this.#setTimeout
        globals.clearTimeout = this.#clearTimeout

        timersModule.setTimeout = this.#setTimeout
        timersModule.clearTimeout = this.#clearTimeout

        promisesModule.setTimeout = this.#setTimeoutPromisified.bind(this)
        break
      case 'setInterval':
        keep(globals, 'setInterval', 'clearInterval')
        keep(timersModule, 'setInterval', 'clearInterval')
        keep(promisesModule, 'setInterval')

        globals.setInterval = this.#setInterval
        globals.clearInterval = this.#clearInterval

        timersModule.setInterval = this.#setInterval
        timersModule.clearInterval = this.#clearInterval

        promisesModule.setInterval = this.#setIntervalPromisified.bind(this)
        break
      case 'setImmediate':
        keep(globals, 'setImmediate', 'clearImmediate')
        keep(timersModule, 'setImmediate', 'clearImmediate')
        keep(promisesModule, 'setImmediate')

        // setImmediate makes its timer through a private method, so it is bound to this MockTimers.
        globals.setImmediate = this.#setImmediate.bind(this)
        globals.clearImmediate = this.#clearImmediate

        timersModule.setImmediate = this.#setImmediate.bind(this)
        timersModule.clearImmediate = this.#clearImmediate
        promisesModule.setImmediate = this.#setImmediatePromisified.bind(this)
        break
      case 'Date':
        this.#nativeDate = globals.Date
        keep(globals, 'Date')
        globals.Date = this.#createDate()
        break
    }
  }

  #toggleEnableTimers (activate: boolean): void {
    // A name given twice is replaced, and put back, once.
    for (const api of new Set(this.#timersInContext)) {
      if (activate) {
        this.#fake(api)
      } else {
        for (const original of this.#originals[api] as Original[]) putBack(original)
        this.#originals[api] = []
      }
    }
    this.#isEnabled = activate
  }

  /**
   * Advances the clock by `time` milliseconds and runs every timer that fell due, oldest first.
   * Throws if the timers are not enabled or `time` is negative.
   */
  tick (time = 1): void {
    this.#assertTimersAreEnabled()
    this.#assertTimeArg(time)

    this.#now += time
    let timer = this.#executionQueue.peek()
    while (timer) {
      if (timer.runAt > this.#now) break
      Reflect.apply(timer.callback, undefined, timer.args)

      // The callback may have cleared its own timer.
      const afterCallback = this.#executionQueue.peek()
      if (afterCallback?.id === timer.id) {
        this.#executionQueue.shift()
        timer.priorityQueuePosition = undefined
      }

      if (timer.interval !== undefined) {
        timer.runAt += timer.interval
        this.#executionQueue.insert(timer)
      }

      timer = this.#executionQueue.peek()
    }
  }

  /**
   * Replaces the page's timers with the mock ones. `options.apis` names which (all of them by default), and `options.now`
   * is the epoch the clock starts at: a number of milliseconds or a `Date`.
   */
  enable (options: { apis?: unknown, now?: unknown } = { __proto__: null, apis: SUPPORTED_APIS, now: 0 } as unknown as { apis: string[], now: number }): void {
    const internalOptions = { __proto__: null, ...options } as { apis?: any, now?: any }
    if (this.#isEnabled) {
      throw invalidState('MockTimers is already enabled!')
    }

    if (Number.isNaN(internalOptions.now)) {
      throw invalidArgValue('now', internalOptions.now, `epoch must be a positive integer received ${String(internalOptions.now)}`)
    }

    internalOptions.now ||= 0

    internalOptions.apis ||= SUPPORTED_APIS

    validateStringArray(internalOptions.apis, 'options.apis')
    // Only the timers MockTimers knows.
    internalOptions.apis.forEach((timer: string) => {
      if (!SUPPORTED_APIS.includes(timer)) {
        throw invalidArgValue('options.apis', timer, `option ${timer} is not supported`)
      }
    })
    this.#timersInContext = internalOptions.apis

    // A Date, or the epoch in milliseconds.
    if (this.#isValidDateWithGetTime(internalOptions.now)) {
      this.#now = DatePrototypeGetTime.call(internalOptions.now)
    } else {
      validateNumber(internalOptions.now, 'initialTime')
      this.#assertTimeArg(internalOptions.now)
      this.#now = internalOptions.now
    }

    this.#toggleEnableTimers(true)
  }

  /** Sets the clock to the epoch `time`, in milliseconds. */
  setTime (time: number = kInitialEpoch): void {
    validateNumber(time, 'time')
    this.#assertTimeArg(time)
    this.#assertTimersAreEnabled()

    this.#now = time
  }

  /** The same as `reset()`, so a `using` declaration disables the timers. */
  [SymbolDispose] (): void {
    this.reset()
  }

  /** Puts the real timers back and drops every pending mock timer. Does nothing when the timers are not enabled. */
  reset (): void {
    if (!this.#isEnabled) return

    this.#toggleEnableTimers(false)
    this.#timersInContext = []
    this.#now = kInitialEpoch

    let timer = this.#executionQueue.peek()
    while (timer) {
      this.#executionQueue.shift()
      timer = this.#executionQueue.peek()
    }
  }

  /** Runs every pending timer, in time order, until the longest one has run. */
  runAll (): void {
    this.#assertTimersAreEnabled()
    const longestTimer = this.#executionQueue.peekBottom()
    if (!longestTimer) return
    this.tick(longestTimer.runAt - this.#now)
  }
}
