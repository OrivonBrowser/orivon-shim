// Node's argument normalisation and validation for net.connect,
// socket.connect, server.listen and tls.connect, in one place so the four
// accept the same overloads and throw the same ERR_* errors Node does.

import { codedError } from '../node-errors.js'

export interface ConnectTarget {
  readonly port?: unknown
  readonly host?: unknown
  readonly path?: unknown
  readonly [key: string]: unknown
}

/** Node's validatePort: a number or numeric string in 0..65535, whitespace-only strings refused. */
export function validatePort (port: unknown, name = 'Port', allowZero = true): number {
  const numeric = typeof port === 'number' || typeof port === 'string' ? Number(port) : Number.NaN
  const blank = typeof port === 'string' && port.trim() === ''
  if ((typeof port !== 'number' && typeof port !== 'string') || blank ||
      numeric !== (numeric >>> 0) || numeric > 0xffff || (numeric === 0 && !allowZero)) {
    throw codedError(RangeError, 'ERR_SOCKET_BAD_PORT',
      `${name} should be ${allowZero ? '>=' : '>'} 0 and < 65536. Received ${describeReceived(port)}.`)
  }
  return numeric
}

function describeReceived (value: unknown): string {
  if (value === null || value === undefined) return String(value)
  if (typeof value === 'string') return `type string ('${value}')`
  if (typeof value === 'number' || typeof value === 'boolean') return `type ${typeof value} (${String(value)})`
  return `an instance of ${(value as object).constructor?.name ?? 'Object'}`
}

/** What Node's `normalizeArgs` marks its answer with, so `Socket#connect` takes an array that carries it as already normalised. */
export const normalizedArgsSymbol = Symbol('normalizedArgs')

/** The `[options, callback]` pair `normalizeArgs` answers: the callback is `null` when there is none. */
export type NormalizedArgs = [ConnectTarget, (() => void) | null] & { [normalizedArgsSymbol]?: true }

/** Node's `toNumber`: the number a string reads as, or `false` when it is negative or not a number. */
function toNumber (value: unknown): number | false {
  const number = Number(value)
  return number >= 0 ? number : false
}

/** A string that does not read as a port number (a negative one included) names a local IPC endpoint in Node (`connect('/tmp/app.sock')`). */
export function isPipeName (value: unknown): value is string {
  return typeof value === 'string' && toNumber(value) === false
}

/**
 * Node's `net._normalizeArgs`: the arguments of `connect`, `Socket#connect` and `Server#listen` as an
 * `[options, callback]` pair, where `callback` is `null` when the last argument is no function. The three forms are
 * `(options[, cb])`, `(path[, cb])` and `([port][, host][, cb])`. The listener is found by scanning from the end, so
 * one arm covers `(port, cb)` and `(port, host, cb)` alike. `args` is an array or an array-like (`arguments`).
 */
export function normalizeArgs (args: ArrayLike<unknown>): NormalizedArgs {
  let normalized: NormalizedArgs
  if (args.length === 0) {
    normalized = [{}, null]
    normalized[normalizedArgsSymbol] = true
    return normalized
  }
  const first = args[0]
  let options: Record<string, unknown> = {}
  if (typeof first === 'object' && first !== null) {
    options = first as Record<string, unknown>
  } else if (isPipeName(first)) {
    options.path = first
  } else {
    options.port = first
    if (args.length > 1 && typeof args[1] === 'string') options.host = args[1]
  }
  const callback = args[args.length - 1]
  normalized = typeof callback !== 'function' ? [options, null] : [options, callback as () => void]
  normalized[normalizedArgsSymbol] = true
  return normalized
}

/** `normalizeArgs` for a connect call, with the callback as `undefined` when there is none. An array `normalizeArgs` made, given as the first argument, is taken as it is, as Node's `Socket#connect` takes it. */
export function normalizeConnectArgs (args: readonly unknown[]): { options: ConnectTarget, callback: (() => void) | undefined } {
  const first = args[0]
  const made = Array.isArray(first) && Boolean((first as NormalizedArgs)[normalizedArgsSymbol])
  const [options, callback] = made ? first as NormalizedArgs : normalizeArgs(args)
  return { options, callback: callback ?? undefined }
}

/** The port a connect call dials, validated the way Node validates it before any I/O happens. */
export function connectPort (options: ConnectTarget): number {
  for (const name of ['objectMode', 'readableObjectMode', 'writableObjectMode']) {
    if (Boolean(options[name])) {
      throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The property 'options.${name}' is not supported. Received ${String(options[name])}`)
    }
  }
  if (Boolean(options.host) && typeof options.host !== 'string') {
    throw codedError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "options.host" property must be of type string. Received ${describeReceived(options.host)}`)
  }
  if (options.port === undefined) {
    throw codedError(TypeError, 'ERR_MISSING_ARGS', 'The "options" or "port" or "path" argument must be specified')
  }
  if (typeof options.port !== 'number' && typeof options.port !== 'string') {
    throw codedError(TypeError, 'ERR_INVALID_ARG_TYPE',
      `The "options.port" property must be one of type number or string. Received ${describeReceived(options.port)}`)
  }
  return validatePort(options.port)
}
