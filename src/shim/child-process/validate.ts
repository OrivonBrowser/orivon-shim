// What Node refuses at the call of `spawn`, `fork` and `execFile`, with its errors.

import { inspectedString, invalidArgType, invalidOption, invalidProperty, receivedText, outOfRangeError } from '../arg-errors.js'
import { codedError } from '../node-errors.js'
import { signalName } from './signals.js'

function noNulls (value: string, subject: string): void {
  if (value.includes('\0')) throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `${subject} must be a string without null bytes. Received ${inspectedString(value)}`)
}

/** The command of `spawn` and `execFile`. */
export function validateCommand (command: unknown): asserts command is string {
  if (typeof command !== 'string') throw invalidArgType('file', 'of type string', command)
  noNulls(command, "The argument 'file'")
  if (command.length === 0) throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', "The argument 'file' cannot be empty. Received ''")
}

/** `(args, options)` as Node reads them: an object that is no array is the options. */
export function argsAndOptions<T> (args: unknown, options: unknown, arrayOnly = false): { args: string[], options: T } {
  let list: unknown[] = []
  let given = options
  if (Array.isArray(args)) list = args
  else if (args !== undefined && args !== null) {
    if (typeof args !== 'object') throw invalidArgType('args', arrayOnly ? 'an instance of Array' : 'of type object', args)
    given = args
  }
  if (given !== undefined && (given === null || typeof given !== 'object' || Array.isArray(given))) throw invalidArgType('options', 'of type object', given)
  return { args: list.map(String), options: (given ?? {}) as T }
}

export function validateArguments (args: readonly string[]): void {
  args.forEach((arg, index) => { noNulls(arg, `The argument 'args[${index}]'`) })
}

interface Checked {
  readonly cwd?: unknown
  readonly env?: unknown
  readonly argv0?: unknown
  readonly shell?: unknown
  readonly timeout?: unknown
  readonly killSignal?: unknown
  readonly signal?: unknown
  readonly detached?: unknown
  readonly windowsHide?: unknown
  readonly windowsVerbatimArguments?: unknown
  readonly serialization?: unknown
}

/** Linux's longest name of a file, and its longest path with the byte that ends it. */
const [NAME_MAX, PATH_MAX] = [255, 4096]

/** What no system call takes is thrown at the call, as Node's `spawn` throws every failure but a few. */
export function checkCommandLength (command: string): void {
  const bytes = (text: string): number => new TextEncoder().encode(text).length
  if (bytes(command) < PATH_MAX && command.split('/').every((name) => name.length <= NAME_MAX && bytes(name) <= NAME_MAX)) return
  throw Object.assign(new Error('spawn ENAMETOOLONG'), { code: 'ENAMETOOLONG', errno: -36, syscall: 'spawn' })
}

export function validateSpawnOptions (options: Checked): void {
  const { cwd, env, argv0, shell, timeout, killSignal } = options
  if (cwd !== undefined && cwd !== null) {
    if (typeof cwd !== 'string' && !(cwd instanceof URL) && !(cwd instanceof Uint8Array)) throw invalidOption('cwd', 'of type string or an instance of Buffer or URL', cwd)
    if (cwd instanceof URL && cwd.protocol !== 'file:') throw codedError(TypeError, 'ERR_INVALID_URL_SCHEME', 'The URL must be of scheme file')
    if (typeof cwd === 'string' && cwd.includes('\0')) throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The property 'options.cwd' must be a string, Uint8Array, or URL without null bytes. Received ${inspectedString(cwd)}`)
  }
  if (argv0 !== undefined && argv0 !== null) {
    if (typeof argv0 !== 'string') throw invalidOption('argv0', 'of type string', argv0)
    noNulls(argv0, "The property 'options.argv0'")
  }
  if (shell !== undefined && shell !== null) {
    if (typeof shell !== 'boolean' && typeof shell !== 'string') throw invalidProperty('options.shell', 'one of type boolean or string', shell)
    if (typeof shell === 'string') noNulls(shell, "The property 'options.shell'")
  }
  if (typeof env === 'object' && env !== null) {
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) continue
      for (const text of [key, String(value)]) noNulls(text, `The property 'options.env['${key}']'`)
    }
  }
  if (timeout !== undefined && timeout !== null && !(Number.isInteger(timeout) && (timeout as number) >= 0)) {
    throw codedError(RangeError, 'ERR_OUT_OF_RANGE', `The value of "timeout" is out of range. It must be an unsigned integer. ${receivedValue(timeout)}`)
  }
  if (killSignal !== undefined && killSignal !== null && killSignal !== 0) {
    if (typeof killSignal !== 'string' && typeof killSignal !== 'number') throw invalidOption('killSignal', 'one of type string or number', killSignal)
    signalName(killSignal)
  }
  const { signal } = options
  if (signal !== undefined && (signal === null || typeof signal !== 'object' || !('aborted' in signal))) throw invalidOption('signal', 'an instance of AbortSignal', signal)
  for (const name of ['detached', 'windowsHide', 'windowsVerbatimArguments'] as const) {
    const value = options[name]
    if (value !== undefined && value !== null && typeof value !== 'boolean') throw invalidOption(name, 'of type boolean', value)
  }
  const { serialization } = options
  if (serialization !== undefined && serialization !== null && serialization !== 'json' && serialization !== 'advanced') {
    throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The property 'options.serialization' must be one of: undefined, 'json', 'advanced'. Received ${inspectedString(String(serialization))}`)
  }
}

/** Linux's `MAX_ARG_STRLEN`, one argument or variable with its NUL, and the room all of them have under an 8 MiB stack. */
const LONGEST_STRING = 128 * 1024
const ALL_STRINGS = 2 * 1024 * 1024

/** `E2BIG` at the call, as Node's `spawn` throws it. */
export function checkArgumentSize (argv: readonly string[], env: Readonly<Record<string, string>>): void {
  const encoder = new TextEncoder()
  let total = 0
  for (const text of [...argv, ...Object.entries(env).map(([key, value]) => `${key}=${value}`)]) {
    // UTF-8 takes at most three bytes for a UTF-16 unit, so a short string needs no encoding.
    const bytes = 1 + (text.length * 3 < LONGEST_STRING ? text.length : encoder.encode(text).length)
    total += bytes + 8
    if (bytes > LONGEST_STRING || total > ALL_STRINGS) throw Object.assign(new Error('spawn E2BIG'), { code: 'E2BIG', errno: -7, syscall: 'spawn' })
  }
}

/** `Received 'x'`, `Received -1`: what ERR_OUT_OF_RANGE says of a value. */
function receivedValue (value: unknown): string {
  return typeof value === 'number' ? outOfRangeError('', '', value).message.slice(outOfRangeError('', '', value).message.indexOf('Received')) : typeof value === 'string' ? `Received ${inspectedString(value)}` : receivedText(value)
}

/** `maxBuffer` of `exec` and `execFile`. */
export function validateMaxBuffer (value: unknown): void {
  if (value === undefined || value === null || (typeof value === 'number' && value >= 0)) return
  throw codedError(RangeError, 'ERR_OUT_OF_RANGE', `The value of "options.maxBuffer" is out of range. It must be a positive number. ${receivedValue(value)}`)
}
