// `console.Console`: Node 24.11.1's lib/internal/console/constructor.js. A console over a pair of writable streams: callable
// with or without `new`, the global console is an `instanceof` it, every method sits on `Console.prototype` and is bound to
// its instance (so a subclass may override it from the prototype chain), and each write looks the stream up as it happens.
// What it formats comes from `formatWithOptions` and `inspect` (util-format.ts, util-inspect.ts), and `table` draws through
// console-table.ts.
//
// What differs from Node:
// - A stream with no `once`, `listenerCount` or `removeListener` (the `process.stdout` of a page, a bare `{ write }`) is
//   written to without Node's error handler on it: Node throws `stream.removeListener is not a function` from `log`.
// - `table` of a Map or Set iterator prints a table with no rows: Node reads the entries the iterator has left, and a
//   script cannot without consuming it.
// - Node also writes a trace event for each `count` and `time` call, which a page has no sink for.
//
// Copyright Joyent, Inc. and other Node contributors.
//
// Permission is hereby granted, free of charge, to any person obtaining a
// copy of this software and associated documentation files (the
// "Software"), to deal in the Software without restriction, including
// without limitation the rights to use, copy, modify, merge, publish,
// distribute, sublicense, and/or sell copies of the Software, and to permit
// persons to whom the Software is furnished to do so, subject to the
// following conditions:
//
// The above copyright notice and this permission notice shall be included
// in all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS
// OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
// MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN
// NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
// DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
// OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE
// USE OR OTHER DEALINGS IN THE SOFTWARE.

import { invalidArgType, outOfRangeError } from '../arg-errors.js'
import { codedError } from '../node-errors.js'
import { cliTable } from './console-table.js'
import { time, timeEnd, timeLog } from './console-time.js'
import { channel } from './diagnostics-channel.js'
import { validateObject } from './util-argument-checks.js'
import { formatWithOptions } from './util-format.js'
import { inspect } from './util-inspect.js'
import { isMap, isMapIterator, isSet, isSetIterator, isTypedArray } from './util-inspect-bindings.js'
import { shouldColorize } from './util-style.js'

export interface WritableLike { write: (chunk: string, callback?: (error?: Error | null) => void) => unknown }

export interface ConsoleOptions {
  stdout: WritableLike
  stderr?: WritableLike
  ignoreErrors?: boolean
  colorMode?: 'auto' | boolean
  inspectOptions?: object
  groupIndentation?: number
}

/** The methods of a console, as `Console.prototype` holds them. */
export interface ConsoleMethods {
  log: (...args: unknown[]) => void
  info: (...args: unknown[]) => void
  debug: (...args: unknown[]) => void
  warn: (...args: unknown[]) => void
  error: (...args: unknown[]) => void
  dir: (value?: unknown, options?: object) => void
  time: (label?: unknown) => void
  timeEnd: (label?: unknown) => void
  timeLog: (label?: unknown, ...data: unknown[]) => void
  trace: (...args: unknown[]) => void
  assert: (condition?: unknown, ...args: unknown[]) => void
  clear: () => void
  count: (label?: unknown) => void
  countReset: (label?: unknown) => void
  group: (...labels: unknown[]) => void
  groupEnd: () => void
  table: (data?: unknown, properties?: readonly string[]) => void
  dirxml: (...args: unknown[]) => void
  groupCollapsed: (...labels: unknown[]) => void
}

export interface Console extends ConsoleMethods {
  readonly _stdout: WritableLike
  readonly _stderr: WritableLike
  readonly _ignoreErrors: boolean
  readonly _times: Map<string, [number, number]>
}

export interface ConsoleConstructor {
  new (options: ConsoleOptions | WritableLike, stderr?: WritableLike, ignoreErrors?: boolean): Console
  (options: ConsoleOptions | WritableLike, stderr?: WritableLike, ignoreErrors?: boolean): Console
  readonly prototype: Console
}

// Any of these properties of an instance or of the prototype is one of Node's own, none is a page global.
function define (owner: object, key: PropertyKey, descriptor: PropertyDescriptor): void {
  // orivon:locked-global -- the hidden members of Console.prototype and of an instance, which Node defines as these; the owner is never a page global
  Object.defineProperty(owner, key, descriptor)
}

const kMaxGroupIndentation = 1000
const kCounts = Symbol('counts')
const kGroupIndentationWidth = Symbol('kGroupIndentWidth')
const kFormatForStderr = Symbol('kFormatForStderr')
const kFormatForStdout = Symbol('kFormatForStdout')
const kGetInspectOptions = Symbol('kGetInspectOptions')
const kColorMode = Symbol('kColorMode')
const kIsConsole = Symbol('kIsConsole')
const kWriteToConsole = Symbol('kWriteToConsole')
const kBindProperties = Symbol('kBindProperties')
const kBindStreamsEager = Symbol('kBindStreamsEager')
const kUseStdout = Symbol('kUseStdout')
const kUseStderr = Symbol('kUseStderr')

const onLog = channel('console.log')
const onWarn = channel('console.warn')
const onError = channel('console.error')
const onInfo = channel('console.info')
const onDebug = channel('console.debug')

const optionsMap = new WeakMap<object, Map<unknown, Record<string, unknown>>>()
const internalIndentationMap = new WeakMap<object, string>()

const keyKey = 'Key'
const valuesKey = 'Values'
const indexKey = '(index)'
const iterKey = '(iteration index)'

function noop (): void {}

/** What a call that overflows the stack throws in this engine, found out once by overflowing it. */
let stackOverflow: { name: string, message: string } | undefined
function isStackOverflowError (error: unknown): boolean {
  if (stackOverflow === undefined) {
    try {
      const overflowStack = (): void => { overflowStack() }
      overflowStack()
    } catch (caught) {
      stackOverflow = { name: (caught as Error).name, message: (caught as Error).message }
    }
  }
  return error !== null && typeof error === 'object' && (error as Error).name === stackOverflow?.name && (error as Error).message === stackOverflow?.message
}

function consoleStreamError (name: string): TypeError & { code: string } {
  return codedError(TypeError, 'ERR_CONSOLE_WRITABLE_STREAM', `Console expects a writable stream instance for ${name}`)
}

/** Node's `ERR_INVALID_ARG_VALUE` for a `name` whose `value` is not one of `oneOf`. */
function validateOneOf (value: unknown, name: string, oneOf: readonly unknown[]): void {
  if (oneOf.includes(value)) return
  const allowed = oneOf.map((v) => typeof v === 'string' ? `'${v}'` : String(v)).join(', ')
  let inspected = inspect(value)
  if (inspected.length > 128) inspected = `${inspected.slice(0, 128)}...`
  throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The argument '${name}' must be one of: ${allowed}. Received ${inspected}`)
}

function validateInteger (value: unknown, name: string, min: number, max: number): void {
  if (typeof value !== 'number') throw invalidArgType(name, 'of type number', value)
  if (!Number.isInteger(value)) throw outOfRangeError(name, 'an integer', value)
  if (value < min || value > max) throw outOfRangeError(name, `>= ${min} && <= ${max}`, value)
}

/** Whether `stream` takes colour, as Node answers: `undefined` for a stream that says nothing of being a terminal. */
function shouldColorizeStream (stream: any): boolean | undefined {
  if (globalThis.process.env.FORCE_COLOR !== undefined) return shouldColorize(stream)
  return stream?.isTTY && (typeof stream.getColorDepth === 'function' ? stream.getColorDepth() > 2 : true)
}

const isArray = (value: unknown): boolean => Array.isArray(value) || isTypedArray(value)

const hasEvents = (stream: Record<string, unknown>): boolean =>
  typeof stream.listenerCount === 'function' && typeof stream.once === 'function' && typeof stream.removeListener === 'function'

/** The callback `write` gets: an error that was not emitted gets a no-op listener, so it does not become an uncaught one. */
function createWriteErrorHandler (instance: Record<string, any>, streamSymbol: symbol): (error?: unknown) => void {
  return (err) => {
    // This conditional evaluates to true if and only if there was an error
    // that was not already emitted (which happens when the _write callback
    // is invoked asynchronously).
    const stream = streamSymbol === kUseStdout ? instance._stdout : instance._stderr
    if (err !== null && err !== undefined && stream._writableState?.errorEmitted !== true) {
      // If there was an error, it will be emitted on `stream` as
      // an `error` event. Adding a `once` listener will keep that error
      // from becoming an uncaught exception, but since the handler is
      // removed after the event, non-console.* writes won't be affected.
      // we are only adding noop if there is no one else listening for 'error'
      if (hasEvents(stream) && stream.listenerCount('error') === 0) {
        stream.once('error', noop)
      }
    }
  }
}

function timeLogImpl (consoleRef: Record<string, any>, label: string, formatted: string, args?: unknown[]): void {
  if (args === undefined) consoleRef.log('%s: %s', label, formatted)
  else consoleRef.log('%s: %s', label, formatted, ...args)
}

const consolePropAttributes = { writable: true, enumerable: false, configurable: true }

const colorInspectOptions = { colors: true }
const noColorInspectOptions = {}

/** The methods Node's `consoleMethods` holds, in its order. `this` is the console. */
const consoleMethods = {
  log (this: any, ...args: unknown[]) {
    if (onLog.hasSubscribers) onLog.publish(args)
    this[kWriteToConsole](kUseStdout, this[kFormatForStdout](args))
  },

  info (this: any, ...args: unknown[]) {
    if (onInfo.hasSubscribers) onInfo.publish(args)
    this[kWriteToConsole](kUseStdout, this[kFormatForStdout](args))
  },

  debug (this: any, ...args: unknown[]) {
    if (onDebug.hasSubscribers) onDebug.publish(args)
    this[kWriteToConsole](kUseStdout, this[kFormatForStdout](args))
  },

  warn (this: any, ...args: unknown[]) {
    if (onWarn.hasSubscribers) onWarn.publish(args)
    this[kWriteToConsole](kUseStderr, this[kFormatForStderr](args))
  },

  error (this: any, ...args: unknown[]) {
    if (onError.hasSubscribers) onError.publish(args)
    this[kWriteToConsole](kUseStderr, this[kFormatForStderr](args))
  },

  dir (this: any, object: unknown, options: object) {
    this[kWriteToConsole](kUseStdout, inspect(object, {
      customInspect: false,
      ...this[kGetInspectOptions](this._stdout),
      ...options
    } as never))
  },

  time (this: any, label: unknown = 'default') {
    time(this._times, 'console.time()', label)
  },

  timeEnd (this: any, label: unknown = 'default') {
    timeEnd(this._times, 'console.timeEnd()', (label, formatted, args) => { timeLogImpl(this, label, formatted, args) }, label)
  },

  timeLog (this: any, label: unknown = 'default', ...data: unknown[]) {
    timeLog(this._times, 'console.timeLog()', (label, formatted, args) => { timeLogImpl(this, label, formatted, args) }, label, data)
  },

  trace: function trace (this: any, ...args: unknown[]) {
    const err: { name: string, message: string, stack?: string } = {
      name: 'Trace',
      message: this[kFormatForStderr](args)
    }
    const capture = (Error as { captureStackTrace?: (target: object, constructor?: unknown) => void }).captureStackTrace
    if (typeof capture === 'function') {
      capture(err, trace)
    } else {
      const frames = (new Error().stack ?? '').split('\n').filter((line) => /^\s+at /.test(line)).slice(1)
      err.stack = [`Trace${err.message === '' ? '' : `: ${err.message}`}`, ...frames].join('\n')
    }
    this.error(err.stack)
  },

  // Defined by: https://console.spec.whatwg.org/#assert
  assert (this: any, expression: unknown, ...args: unknown[]) {
    if (!expression) {
      if (args.length > 0 && typeof args[0] === 'string') {
        args[0] = `Assertion failed: ${args[0]}`
      } else {
        args.unshift('Assertion failed')
      }
      // The arguments will be formatted in warn() again
      Reflect.apply(this.warn, this, args)
    }
  },

  // Defined by: https://console.spec.whatwg.org/#clear
  clear (this: any) {
    // It only makes sense to clear if _stdout is a TTY.
    // Otherwise, do nothing.
    // The process through a local: a bundler's define of `globalThis.process.env` would match one optional chain from
    // `globalThis` and drop its `?.` (util-debuglog.ts).
    const current = globalThis.process as { env?: Record<string, string | undefined> } | undefined
    if (this._stdout.isTTY === true && current?.env?.TERM !== 'dumb') {
      // Move the cursor to the top left and clear everything below it, as readline's cursorTo and clearScreenDown do.
      this._stdout.write('\x1b[1;1H')
      this._stdout.write('\x1b[0J')
    }
  },

  // Defined by: https://console.spec.whatwg.org/#count
  count (this: any, label: unknown = 'default') {
    // Ensures that label is a string, and only things that can be
    // coerced to strings. e.g. Symbol is not allowed
    label = `${label as string}`
    const counts: Map<string, number> = this[kCounts]
    let count = counts.get(label as string)
    if (count === undefined) count = 1
    else count++
    counts.set(label as string, count)
    this.log(`${label as string}: ${count}`)
  },

  // Defined by: https://console.spec.whatwg.org/#countreset
  countReset (this: any, label: unknown = 'default') {
    const counts: Map<unknown, number> = this[kCounts]
    if (!counts.has(label)) {
      globalThis.process.emitWarning(`Count for '${label as string}' does not exist`)
      return
    }
    counts.delete(`${label as string}`)
  },

  group (this: any, ...data: unknown[]) {
    if (data.length > 0) Reflect.apply(this.log, this, data)

    let currentIndentation = internalIndentationMap.get(this) ?? ''
    currentIndentation += ' '.repeat(this[kGroupIndentationWidth])

    internalIndentationMap.set(this, currentIndentation)
  },

  groupEnd (this: any) {
    const currentIndentation = internalIndentationMap.get(this) ?? ''
    const newIndentation = currentIndentation.slice(0, currentIndentation.length - this[kGroupIndentationWidth])

    internalIndentationMap.set(this, newIndentation)
  },

  // https://console.spec.whatwg.org/#table
  table (this: any, tabularData: any, properties: any) {
    if (properties !== undefined && !Array.isArray(properties)) throw invalidArgType('properties', 'an instance of Array', properties)

    if (tabularData === null || typeof tabularData !== 'object') return this.log(tabularData)

    const final = (k: string[], v: Array<readonly unknown[]>): void => { this.log(cliTable(k, v as never)) }

    const _inspect = (v: unknown): string => {
      const depth = v !== null &&
                    typeof v === 'object' &&
                    !isArray(v) &&
                    Object.keys(v).length > 2
        ? -1
        : 0
      const opt = {
        depth,
        maxArrayLength: 3,
        breakLength: Infinity,
        ...this[kGetInspectOptions](this._stdout)
      }
      return inspect(v, opt)
    }
    const getIndexArray = (length: number): string[] => Array.from({ length }, (_, i) => _inspect(i))

    // A Map or Set iterator's entries cannot be read without consuming it: it prints a table with no rows.
    const mapIter = isMapIterator(tabularData)
    const setIter = isSetIterator(tabularData)
    if (mapIter || setIter) tabularData = []

    if (isMap(tabularData)) {
      const keys: string[] = []
      const values: string[] = []
      let length = 0
      for (const { 0: k, 1: v } of tabularData) {
        keys.push(_inspect(k))
        values.push(_inspect(v))
        length++
      }
      return final([
        iterKey, keyKey, valuesKey
      ], [
        getIndexArray(length),
        keys,
        values
      ])
    }

    const setlike = setIter || mapIter || isSet(tabularData)
    if (setlike) {
      const values: string[] = []
      let length = 0
      for (const v of tabularData) {
        values.push(_inspect(v))
        length++
      }
      return final([iterKey, valuesKey], [getIndexArray(length), values])
    }

    const map: Record<string, string[]> = Object.create(null)
    let hasPrimitives = false
    const valuesKeyArray: string[] = []
    const indexKeyArray = Object.keys(tabularData)

    for (let i = 0; i < indexKeyArray.length; i++) {
      const item = tabularData[indexKeyArray[i] as string]
      const primitive = item === null ||
          (typeof item !== 'function' && typeof item !== 'object')
      if (properties === undefined && primitive) {
        hasPrimitives = true
        valuesKeyArray[i] = _inspect(item)
      } else {
        const keys: string[] = properties ?? Object.keys(item)
        for (const key of keys) {
          const column = map[key] ?? (map[key] = [])
          if ((primitive && properties !== undefined) ||
               !Object.prototype.hasOwnProperty.call(item, key)) {
            column[i] = ''
          } else {
            column[i] = _inspect(item[key])
          }
        }
      }
    }

    const keys = Object.keys(map)
    const values: Array<readonly unknown[]> = Object.values(map)
    if (hasPrimitives) {
      keys.push(valuesKey)
      values.push(valuesKeyArray)
    }
    keys.unshift(indexKey)
    values.unshift(indexKeyArray)

    return final(keys, values)
  }
}

// `this[key]` of an instance is bound by the constructor, so `Console` reads its own prototype's keys at that time.
const ConsoleFunction = function Console (this: any, options?: any): any {
  // We have to test new.target here to see if this function is called
  // with new, because we need to define a custom instanceof to accommodate
  // the global console.
  if (new.target === undefined) {
    // eslint-disable-next-line prefer-rest-params
    return Reflect.construct(ConsoleFunction, arguments)
  }

  if (!options || typeof options.write === 'function') {
    options = {
      stdout: options,
      // eslint-disable-next-line prefer-rest-params
      stderr: arguments[1],
      // eslint-disable-next-line prefer-rest-params
      ignoreErrors: arguments[2]
    }
  }

  const {
    stdout,
    stderr = stdout,
    ignoreErrors = true,
    colorMode = 'auto',
    inspectOptions,
    groupIndentation
  } = options

  if (!stdout || typeof stdout.write !== 'function') {
    throw consoleStreamError('stdout')
  }
  if (!stderr || typeof stderr.write !== 'function') {
    throw consoleStreamError('stderr')
  }

  validateOneOf(colorMode, 'colorMode', ['auto', true, false])

  if (groupIndentation !== undefined) {
    validateInteger(groupIndentation, 'groupIndentation', 0, kMaxGroupIndentation)
  }

  if (inspectOptions !== undefined) {
    validateObject(inspectOptions, 'options.inspectOptions')

    const inspectOptionsMap: Map<unknown, Record<string, unknown>> = isMap(inspectOptions)
      ? inspectOptions as Map<unknown, Record<string, unknown>>
      : new Map<unknown, Record<string, unknown>>([
        [stdout, inspectOptions as Record<string, unknown>],
        [stderr, inspectOptions as Record<string, unknown>]
      ])

    for (const inspectOptions of inspectOptionsMap.values()) {
      if (inspectOptions.colors !== undefined &&
          options.colorMode !== undefined) {
        throw codedError(TypeError, 'ERR_INCOMPATIBLE_OPTION_PAIR', 'Option "options.inspectOptions.color" cannot be used in combination with option "colorMode"')
      }
    }
    optionsMap.set(this, inspectOptionsMap)
  }

  // Bind the prototype functions to this Console instance
  Object.keys(ConsoleFunction.prototype).forEach((key) => {
    // We have to bind the methods grabbed from the instance instead of from
    // the prototype so that users extending the Console can override them
    // from the prototype chain of the subclass.
    this[key] = this[key].bind(this)
    define(this[key], 'name', { value: key })
  })

  this[kBindStreamsEager](stdout, stderr)
  this[kBindProperties](ignoreErrors, colorMode, groupIndentation)
} as unknown as ConsoleConstructor

// A bundler renames the function expression above when `Console` is also an export of this module, so the name is set.
define(ConsoleFunction, 'name', { value: 'Console' })

// Fixup global.console instanceof global.console.Console
define(ConsoleFunction, Symbol.hasInstance, {
  value (instance: any) {
    // The page's own console is the global one here, which Node's is by the same brand.
    return instance === globalThis.console ? true : instance[kIsConsole]
  }
})

const prototype = ConsoleFunction.prototype as unknown as Record<PropertyKey, any>

define(prototype, kBindStreamsEager, {
  ...consolePropAttributes,
  // Eager version for the Console constructor
  value: function (this: object, stdout: WritableLike, stderr: WritableLike) {
    define(this, '_stdout', { ...consolePropAttributes, value: stdout })
    define(this, '_stderr', { ...consolePropAttributes, value: stderr })
  }
})

define(prototype, kBindProperties, {
  ...consolePropAttributes,
  value: function (this: any, ignoreErrors: unknown, colorMode: unknown, groupIndentation = 2) {
    define(this, '_stdoutErrorHandler', { ...consolePropAttributes, value: createWriteErrorHandler(this, kUseStdout) })
    define(this, '_stderrErrorHandler', { ...consolePropAttributes, value: createWriteErrorHandler(this, kUseStderr) })
    define(this, '_ignoreErrors', { ...consolePropAttributes, value: Boolean(ignoreErrors) })
    define(this, '_times', { ...consolePropAttributes, value: new Map() })
    // Corresponds to https://console.spec.whatwg.org/#count-map
    define(this, kCounts, { ...consolePropAttributes, value: new Map() })
    define(this, kColorMode, { ...consolePropAttributes, value: colorMode })
    define(this, kIsConsole, { ...consolePropAttributes, value: true })
    define(this, kGroupIndentationWidth, { ...consolePropAttributes, value: groupIndentation })
    define(this, Symbol.toStringTag, { writable: false, enumerable: false, configurable: true, value: 'console' })
  }
})

define(prototype, kWriteToConsole, {
  ...consolePropAttributes,
  value: function (this: any, streamSymbol: symbol, string: string) {
    const ignoreErrors = this._ignoreErrors
    const groupIndent = internalIndentationMap.get(this) ?? ''

    const useStdout = streamSymbol === kUseStdout
    const stream = useStdout ? this._stdout : this._stderr
    const errorHandler = useStdout ? this._stdoutErrorHandler : this._stderrErrorHandler

    if (groupIndent.length !== 0) {
      if (string.includes('\n')) {
        string = string.replace(/\n/g, `\n${groupIndent}`)
      }
      string = groupIndent + string
    }
    string += '\n'

    if (ignoreErrors === false) return stream.write(string)

    // There may be an error occurring synchronously (e.g. for files or TTYs
    // on POSIX systems) or asynchronously (e.g. pipes on POSIX systems), so
    // handle both situations.
    const listens = hasEvents(stream)
    try {
      // Add and later remove a noop error handler to catch synchronous
      // errors.
      if (listens && stream.listenerCount('error') === 0) stream.once('error', noop)

      stream.write(string, errorHandler)
    } catch (e) {
      // Console is a debugging utility, so it swallowing errors is not
      // desirable even in edge cases such as low stack space.
      if (isStackOverflowError(e)) throw e
      // Sorry, there's no proper way to pass along the error here.
    } finally {
      if (listens) stream.removeListener('error', noop)
    }
  }
})

define(prototype, kGetInspectOptions, {
  ...consolePropAttributes,
  value: function (this: any, stream: unknown) {
    let color = this[kColorMode]
    if (color === 'auto') {
      color = shouldColorizeStream(stream)
    }

    const inspectOptionsMap = optionsMap.get(this)
    const options = inspectOptionsMap !== undefined ? inspectOptionsMap.get(stream) : undefined
    if (options) {
      if (options.colors === undefined) {
        options.colors = color
      }
      return options
    }

    return Boolean(color) ? colorInspectOptions : noColorInspectOptions
  }
})

define(prototype, kFormatForStdout, {
  ...consolePropAttributes,
  value: function (this: any, args: unknown[]) {
    const opts = this[kGetInspectOptions](this._stdout)
    args.unshift(opts)
    return Reflect.apply(formatWithOptions, null, args)
  }
})

define(prototype, kFormatForStderr, {
  ...consolePropAttributes,
  value: function (this: any, args: unknown[]) {
    const opts = this[kGetInspectOptions](this._stderr)
    args.unshift(opts)
    return Reflect.apply(formatWithOptions, null, args)
  }
})

for (const method of Reflect.ownKeys(consoleMethods) as Array<keyof typeof consoleMethods>) {
  prototype[method] = consoleMethods[method]
}

prototype.dirxml = prototype.log
prototype.groupCollapsed = prototype.group

export const Console = ConsoleFunction
