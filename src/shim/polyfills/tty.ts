// `tty` module target (module-map.ts): an app has no terminal, so isatty is false for every descriptor, which is what
// libraries read to decide not to colour their output or ask for a prompt. ReadStream and WriteStream have Node's shape
// (function constructors that also answer a call without `new`, over Duplex, the prototype members Node has) and throw
// what Node throws when the descriptor is no terminal, which for a page is every descriptor: SystemError
// ERR_TTY_INIT_FAILED for an integer, RangeError ERR_INVALID_FD for anything else. The prototype members work on any
// stream-like object, as Node's do (`WriteStream.prototype.hasColors.call(fake)`), so a library that borrows them for a
// stream of its own is answered as Node answers it.
//
// getColorDepth and hasColors are Node's own (lib/internal/tty.js, MIT, https://github.com/nodejs/node), read against
// the page's `process.env`, whose terminal variables an app may set.

import { invalidArgType, outOfRangeError } from '../arg-errors.js'
import { otherTtyMember } from './module-refusals.js'
import { nodeModule } from './module-proxy.js'
import { registeredFormat } from './process-slots.js'
import { Duplex } from './stream.js'
import { pinNames } from '../pin-names.js'

export function isatty (_fd?: number): boolean {
  return false
}

interface StreamLike {
  write: (data: string, callback?: unknown) => boolean
  [key: string]: unknown
}

/** The page's `process`, read when a member runs: an app may replace it, and its `env` is the one `getColorDepth` reads. */
const pageProcess = (): { env: Record<string, string | undefined>, platform: string, emitWarning: (message: string, type: string) => void, nextTick: (callback: (error: null) => void, error: null) => void } =>
  (globalThis as unknown as { process: ReturnType<typeof pageProcess> }).process

// ---- errors, in Node's shape: the stack and `String(error)` name the code (`RangeError [ERR_INVALID_FD]: ...`)

function withCodeInName<C extends new (message: string) => Error> (Ctor: C, label: string, code: string, message: string): InstanceType<C> {
  const error = new Ctor(message) as InstanceType<C>
  // V8 writes the stack's header when `stack` is first read, so the label carries the code for that read only. A
  // RangeError then has no name of its own, as in Node; a SystemError has one, which is not enumerable.
  error.name = `${label} [${code}]`
  void error.stack
  delete (error as { name?: string }).name
  if (label === 'SystemError') Object.defineProperty(error, 'name', { value: label, writable: true, configurable: true })
  Object.assign(error, { code })
  Object.defineProperty(error, 'toString', { value (this: Error) { return `${this.name} [${code}]: ${this.message}` }, writable: true, configurable: true })
  return error
}

/** An error of `arg-errors.ts`, made again with Node's header (`TypeError [ERR_INVALID_ARG_TYPE]: ...`) in its stack and `String()`. */
function withNodeHeader (error: Error & { code: string }): Error {
  return withCodeInName(error.constructor as new (message: string) => Error, error.name, error.code, error.message)
}

/** `%s` as Node's message formatter shows a value: objects through `util.format` when the page's `util` is loaded. */
function shown (value: unknown): string {
  const format = registeredFormat()
  if (format !== undefined && typeof value === 'object' && value !== null) return format('%s', value)
  try { return String(value) } catch { return Object.prototype.toString.call(value) }
}

function invalidFd (fd: unknown): RangeError {
  return withCodeInName(RangeError, 'RangeError', 'ERR_INVALID_FD', `"fd" must be a positive integer: ${shown(fd)}`)
}

/** What libuv answers for a descriptor that is no terminal, as Node's `SystemError` carries it. A page has no descriptor that is one. */
function ttyInitFailed (): Error {
  const info = { errno: -22, code: 'EINVAL', message: 'invalid argument', syscall: 'uv_tty_init' }
  const error = withCodeInName(Error, 'SystemError', 'ERR_TTY_INIT_FAILED', 'TTY initialization failed: uv_tty_init returned EINVAL (invalid argument)')
  Object.assign(error, { info })
  Object.defineProperty(error, 'errno', { get (this: { info: typeof info }) { return this.info.errno }, set (this: { info: typeof info }, value: number) { this.info.errno = value }, enumerable: true, configurable: true })
  Object.defineProperty(error, 'syscall', { get (this: { info: typeof info }) { return this.info.syscall }, set (this: { info: typeof info }, value: string) { this.info.syscall = value }, enumerable: true, configurable: true })
  return error
}

/** The names of the few errnos a terminal's handle answers; any other is Node's `UNKNOWN`. */
const ERRNO_NAMES: Readonly<Record<number, string>> = { [-1]: 'EPERM', [-5]: 'EIO', [-9]: 'EBADF', [-22]: 'EINVAL', [-25]: 'ENOTTY', [-4095]: 'EOF' }

function errnoException (errno: number, syscall: string): Error {
  const code = ERRNO_NAMES[errno] ?? 'UNKNOWN'
  return Object.assign(new Error(`${syscall} ${code}`), { errno, code, syscall })
}

// ---- getColorDepth and hasColors (lib/internal/tty.js)

const COLORS_2 = 1
const COLORS_16 = 4
const COLORS_256 = 8
const COLORS_16m = 24

// Some entries were taken from `dircolors` (https://linux.die.net/man/1/dircolors). The terminals might support more
// than 16 colors, but this was not tested for.
const TERM_ENVS: Readonly<Record<string, number>> = {
  eterm: COLORS_16,
  cons25: COLORS_16,
  console: COLORS_16,
  cygwin: COLORS_16,
  dtterm: COLORS_16,
  gnome: COLORS_16,
  hurd: COLORS_16,
  jfbterm: COLORS_16,
  konsole: COLORS_16,
  kterm: COLORS_16,
  mlterm: COLORS_16,
  mosh: COLORS_16m,
  putty: COLORS_16,
  st: COLORS_16,
  'rxvt-unicode-24bit': COLORS_16m,
  terminator: COLORS_16m,
  'xterm-kitty': COLORS_16m
}

const CI_ENVS: ReadonlyArray<readonly [string, number]> = [
  ['APPVEYOR', COLORS_256],
  ['BUILDKITE', COLORS_256],
  ['CIRCLECI', COLORS_16m],
  ['DRONE', COLORS_256],
  ['GITEA_ACTIONS', COLORS_16m],
  ['GITHUB_ACTIONS', COLORS_16m],
  ['GITLAB_CI', COLORS_256],
  ['TRAVIS', COLORS_256]
]

const TERM_ENVS_REG_EXP = [/ansi/, /color/, /linux/, /direct/, /^con[0-9]*x[0-9]/, /^rxvt/, /^screen/, /^xterm/, /^vt100/, /^vt220/]

const hasOwn = (object: object, key: string): boolean => Object.prototype.hasOwnProperty.call(object, key)

let warned = false
function warnOnDeactivatedColors (env: Record<string, string | undefined>): void {
  if (warned) return
  let name = ''
  if (env['NODE_DISABLE_COLORS'] !== undefined && env['NODE_DISABLE_COLORS'] !== '') name = 'NODE_DISABLE_COLORS'
  if (env['NO_COLOR'] !== undefined && env['NO_COLOR'] !== '') {
    if (name !== '') name += "' and '"
    name += 'NO_COLOR'
  }
  if (name !== '') {
    pageProcess().emitWarning(`The '${name}' env is ignored due to the 'FORCE_COLOR' env being set.`, 'Warning')
    warned = true
  }
}

/** The number of bits of colour the environment says a terminal shows: 1, 4, 8 or 24. */
function getColorDepth (env: Record<string, string | undefined> = pageProcess().env): number {
  // Levels 0 to 3, as `chalk` has them, for consistency across the ecosystem.
  if (env['FORCE_COLOR'] !== undefined) {
    switch (env['FORCE_COLOR']) {
      case '':
      case '1':
      case 'true':
        warnOnDeactivatedColors(env)
        return COLORS_16
      case '2':
        warnOnDeactivatedColors(env)
        return COLORS_256
      case '3':
        warnOnDeactivatedColors(env)
        return COLORS_16m
      default:
        return COLORS_2
    }
  }

  if ((env['NODE_DISABLE_COLORS'] !== undefined && env['NODE_DISABLE_COLORS'] !== '') ||
      // See https://no-color.org/
      (env['NO_COLOR'] !== undefined && env['NO_COLOR'] !== '') ||
      // The "dumb" special terminal, as defined by terminfo, does not support ANSI colour control codes.
      env['TERM'] === 'dumb') {
    return COLORS_2
  }

  // Node reads the Windows build from os.release() here; the page's `os.release()` is no build number, which Node maps to 16.
  if (pageProcess().platform === 'win32') return COLORS_16

  if (env['TMUX']) return COLORS_16m

  // Azure DevOps
  if (hasOwn(env, 'TF_BUILD') && hasOwn(env, 'AGENT_NAME')) return COLORS_16

  if (hasOwn(env, 'CI')) {
    for (const [name, colors] of CI_ENVS) if (hasOwn(env, name)) return colors
    if (env['CI_NAME'] === 'codeship') return COLORS_256
    return COLORS_2
  }

  if ('TEAMCITY_VERSION' in env) {
    return /^(9\.(0*[1-9]\d*)\.|\d{2,}\.)/.exec(env['TEAMCITY_VERSION'] as string) !== null ? COLORS_16 : COLORS_2
  }

  switch (env['TERM_PROGRAM']) {
    case 'iTerm.app':
      if (!env['TERM_PROGRAM_VERSION'] || /^[0-2]\./.exec(env['TERM_PROGRAM_VERSION']) !== null) return COLORS_256
      return COLORS_16m
    case 'HyperTerm':
    case 'MacTerm':
      return COLORS_16m
    case 'Apple_Terminal':
      return COLORS_256
  }

  if (env['COLORTERM'] === 'truecolor' || env['COLORTERM'] === '24bit') return COLORS_16m

  if (env['TERM']) {
    if (/truecolor/.exec(env['TERM']) !== null) return COLORS_16m
    if (/^xterm-256/.exec(env['TERM']) !== null) return COLORS_256
    const termEnv = env['TERM'].toLowerCase()
    if (TERM_ENVS[termEnv]) return TERM_ENVS[termEnv]
    if (TERM_ENVS_REG_EXP.some((term) => term.exec(termEnv) !== null)) return COLORS_16
  }
  // The 16-colour COLORTERM sits below 16m and 256.
  if (env['COLORTERM']) return COLORS_16
  return COLORS_2
}

/** `validateInteger(value, name, min)` of Node's validators. */
function validateInteger (value: unknown, name: string, min: number): void {
  if (typeof value !== 'number') throw withNodeHeader(invalidArgType(name, 'of type number', value))
  if (!Number.isInteger(value)) throw withNodeHeader(outOfRangeError(name, 'an integer', value))
  if (value < min || value > Number.MAX_SAFE_INTEGER) throw withNodeHeader(outOfRangeError(name, `>= ${min} && <= ${Number.MAX_SAFE_INTEGER}`, value))
}

function hasColors (count?: unknown, env?: Record<string, string | undefined>): boolean {
  if (env === undefined && (count === undefined || (typeof count === 'object' && count !== null))) {
    env = count as Record<string, string | undefined> | undefined
    count = 16
  } else {
    validateInteger(count, 'count', 2)
  }
  return (count as number) <= 2 ** getColorDepth(env)
}

// ---- the cursor and screen writers of `WriteStream.prototype`, as `readline.cursorTo` and its three siblings write them

const CSI = '\x1b['
const CLEAR_LINE = `${CSI}2K`
const CLEAR_TO_LINE_BEGINNING = `${CSI}1K`
const CLEAR_TO_LINE_END = `${CSI}0K`
const CLEAR_SCREEN_DOWN = `${CSI}0J`

function checkedCallback (callback: unknown): void {
  if (callback !== undefined && typeof callback !== 'function') throw withNodeHeader(invalidArgType('callback', 'of type function', callback))
}

function done (callback: unknown): true {
  if (typeof callback === 'function') pageProcess().nextTick(callback as (error: null) => void, null)
  return true
}

function cursorTo (stream: StreamLike | null | undefined, x: unknown, y?: unknown, callback?: unknown): boolean {
  checkedCallback(callback)
  if (typeof y === 'function') {
    callback = y
    y = undefined
  }
  if (Number.isNaN(x)) throw withCodeInName(TypeError, 'TypeError', 'ERR_INVALID_ARG_VALUE', "The argument 'x' is invalid. Received NaN")
  if (Number.isNaN(y)) throw withCodeInName(TypeError, 'TypeError', 'ERR_INVALID_ARG_VALUE', "The argument 'y' is invalid. Received NaN")
  if (stream === null || stream === undefined || (typeof x !== 'number' && typeof y !== 'number')) return done(callback)
  if (typeof x !== 'number') throw withCodeInName(TypeError, 'TypeError', 'ERR_INVALID_CURSOR_POS', 'Cannot set cursor row without setting its column')
  const data = typeof y !== 'number' ? `${CSI}${x + 1}G` : `${CSI}${y + 1};${x + 1}H`
  return stream.write(data, callback)
}

function moveCursor (stream: StreamLike | null | undefined, dx: unknown, dy: unknown, callback?: unknown): boolean {
  checkedCallback(callback)
  if (stream === null || stream === undefined || !(dx || dy)) return done(callback)
  let data = ''
  if ((dx as number) < 0) data += `${CSI}${-(dx as number)}D`
  else if ((dx as number) > 0) data += `${CSI}${dx as number}C`
  if ((dy as number) < 0) data += `${CSI}${-(dy as number)}A`
  else if ((dy as number) > 0) data += `${CSI}${dy as number}B`
  return stream.write(data, callback)
}

function clearLine (stream: StreamLike | null | undefined, dir: unknown, callback?: unknown): boolean {
  checkedCallback(callback)
  if (stream === null || stream === undefined) return done(callback)
  const type = (dir as number) < 0 ? CLEAR_TO_LINE_BEGINNING : (dir as number) > 0 ? CLEAR_TO_LINE_END : CLEAR_LINE
  return stream.write(type, callback)
}

function clearScreenDown (stream: StreamLike | null | undefined, callback?: unknown): boolean {
  checkedCallback(callback)
  if (stream === null || stream === undefined) return done(callback)
  return stream.write(CLEAR_SCREEN_DOWN, callback)
}

// ---- the classes

interface TtyReadStream extends StreamLike { isRaw: boolean, isTTY: boolean, setRawMode: (flag: unknown) => this }
interface TtyWriteStream extends StreamLike {
  columns?: number | undefined
  rows?: number | undefined
  isTTY: boolean
  getColorDepth: typeof getColorDepth
  hasColors: typeof hasColors
  cursorTo: (x: unknown, y?: unknown, callback?: unknown) => boolean
  moveCursor: (dx: unknown, dy: unknown, callback?: unknown) => boolean
  clearLine: (dir: unknown, callback?: unknown) => boolean
  clearScreenDown: (callback?: unknown) => boolean
  getWindowSize: () => [number | undefined, number | undefined]
  _refreshSize: () => void
}

/** Function constructors, as Node's are: `tty.WriteStream(1)` without `new` answers as with it. */
interface ReadStreamConstructor { new (fd: number, options?: object): TtyReadStream, (fd: number, options?: object): TtyReadStream, prototype: TtyReadStream }
interface WriteStreamConstructor { new (fd: number): TtyWriteStream, (fd: number): TtyWriteStream, prototype: TtyWriteStream }

function ReadStream (this: unknown, fd: number, options?: object): TtyReadStream {
  if (!(this instanceof ReadStream)) return new (ReadStream as unknown as ReadStreamConstructor)(fd, options)
  if (fd >> 0 !== fd || fd < 0) throw invalidFd(fd)
  throw ttyInitFailed()
}

Object.setPrototypeOf(ReadStream.prototype, Duplex.prototype)
Object.setPrototypeOf(ReadStream, Duplex)

const ReadStreamClass = ReadStream as unknown as ReadStreamConstructor
ReadStreamClass.prototype.setRawMode = function (this: TtyReadStream & { _handle?: { setRawMode: (flag: boolean) => number }, emit: (event: string, error: Error) => boolean }, flag: unknown) {
  const raw = !!flag
  const err = this._handle?.setRawMode(raw)
  if (err) {
    this.emit('error', errnoException(err, 'setRawMode'))
    return this
  }
  this.isRaw = raw
  return this
}

function WriteStream (this: unknown, fd: number): TtyWriteStream {
  if (!(this instanceof WriteStream)) return new (WriteStream as unknown as WriteStreamConstructor)(fd)
  if (fd >> 0 !== fd || fd < 0) throw invalidFd(fd)
  throw ttyInitFailed()
}

Object.setPrototypeOf(WriteStream.prototype, Duplex.prototype)
Object.setPrototypeOf(WriteStream, Duplex)

const WriteStreamClass = WriteStream as unknown as WriteStreamConstructor

WriteStreamClass.prototype.isTTY = true
WriteStreamClass.prototype.getColorDepth = getColorDepth
WriteStreamClass.prototype.hasColors = hasColors

WriteStreamClass.prototype._refreshSize = function (this: TtyWriteStream & { _handle: { getWindowSize: (size: number[]) => number }, emit: (event: string, error?: Error) => boolean }) {
  const oldCols = this.columns
  const oldRows = this.rows
  const winSize = [0, 0]
  const err = this._handle.getWindowSize(winSize)
  if (err) {
    this.emit('error', errnoException(err, 'getWindowSize'))
    return
  }
  const [newCols, newRows] = winSize
  if (oldCols !== newCols || oldRows !== newRows) {
    this.columns = newCols
    this.rows = newRows
    this.emit('resize')
  }
}

WriteStreamClass.prototype.cursorTo = function (this: TtyWriteStream, x, y, callback) { return cursorTo(this, x, y, callback) }
WriteStreamClass.prototype.moveCursor = function (this: TtyWriteStream, dx, dy, callback) { return moveCursor(this, dx, dy, callback) }
WriteStreamClass.prototype.clearLine = function (this: TtyWriteStream, dir, callback) { return clearLine(this, dir, callback) }
WriteStreamClass.prototype.clearScreenDown = function (this: TtyWriteStream, callback) { return clearScreenDown(this, callback) }
WriteStreamClass.prototype.getWindowSize = function (this: TtyWriteStream) { return [this.columns, this.rows] }

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/tty.js'

export { ReadStreamClass as ReadStream, WriteStreamClass as WriteStream }

// A bundle renames a binding (`ok` becomes `ok2`, a letter when minified), so each name is pinned as Node has it.
export default pinNames(nodeModule('tty', { isatty, ReadStream: ReadStreamClass, WriteStream: WriteStreamClass }, otherTtyMember), {
  ReadStream: 'ReadStream',
  WriteStream: 'WriteStream',
  'WriteStream#getColorDepth': 'getColorDepth',
  'WriteStream#hasColors': 'hasColors',
  isatty: 'isatty'
})
