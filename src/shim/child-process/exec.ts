// `execFile` and `exec` over `spawn`: output buffered up to `maxBuffer`, the
// callback given Node's error shape, and a promise form through
// util.promisify, as Node's own carry. As in Node, a command that cannot run
// is no throw at the call: only an argument Node itself refuses throws there,
// and every other failure reaches the callback, then the child's 'error'
// event. `exec`'s line is run by the shell (../shell/).

import { Buffer } from 'buffer'
import { codedError } from '../node-errors.js'
import { ChildProcess } from './child.js'
import { type SpawnOptions, spawn, validateCommand } from './spawn.js'
import { argsAndOptions, validateMaxBuffer, validateSpawnOptions } from './validate.js'

export interface ExecOptions extends SpawnOptions {
  readonly encoding?: BufferEncoding | 'buffer' | null
  readonly maxBuffer?: number
}

type Output = string | Buffer
export type ExecCallback = (error: ExecError | null, stdout: Output, stderr: Output) => void

export interface ExecError extends Error {
  code?: number | string | null
  killed?: boolean
  signal?: string | null
  cmd?: string
  stdout?: Output
  stderr?: Output
}

const PROMISIFY_CUSTOM = Symbol.for('nodejs.util.promisify.custom')
/** Also spawnSync/execSync/execFileSync's own default (child-process/index.ts): one number, shared rather than reinvented per surface. */
export const DEFAULT_MAX_BUFFER = 1024 * 1024

function parseArguments (rest: unknown[]): { args: string[], options: ExecOptions, callback: ExecCallback | undefined } {
  const callback = typeof rest[rest.length - 1] === 'function' ? rest.pop() as ExecCallback : undefined
  // `args` may be an array, or undefined or null standing in for one before `options`.
  const { args, options } = argsAndOptions<ExecOptions>(rest[0], rest[1] ?? undefined)
  validateMaxBuffer(options.maxBuffer)
  return { args, options, callback }
}

/** What `spawn` is handed: the time limit is `collect`'s own, which closes the streams too. */
function untimed<T extends ExecOptions> (options: T): Omit<T, 'timeout'> {
  const { timeout, ...others } = options
  validateSpawnOptions({ timeout })
  return others
}

function collect (child: ChildProcess, options: ExecOptions, command: string, callback: ExecCallback | undefined): void {
  const maxBuffer = options.maxBuffer ?? DEFAULT_MAX_BUFFER
  const encoding = options.encoding === undefined ? 'utf8' : options.encoding
  // As Node's: the limit counts bytes, and what came up to it is kept (of text, that many characters of the last chunk).
  const text = encoding !== 'buffer' && encoding !== null && Buffer.isEncoding(encoding)
  const chunks: Record<'stdout' | 'stderr', Array<Buffer | string>> = { stdout: [], stderr: [] }
  const size = { stdout: 0, stderr: 0 }
  let failure: ExecError | undefined
  let done = false
  let killed = false
  // As Node's: the streams are closed with the kill, so what the command itself started and left holds nothing back. The
  // signal goes first, so that the command ends by it and not by the write that finds nobody reading.
  const kill = (): void => {
    killed = true
    child.kill(options.killSignal ?? 'SIGTERM')
    child.stdout?.destroy()
    child.stderr?.destroy()
  }
  const timer = options.timeout !== undefined && options.timeout > 0 ? setTimeout(kill, options.timeout) : undefined
  const joined = (parts: Array<Buffer | string>): Output => text ? parts.join('') : Buffer.concat(parts as Buffer[])
  const finish = (error: ExecError | null): void => {
    clearTimeout(timer)
    if (done) return
    done = true
    const stdout = joined(chunks.stdout)
    const stderr = joined(chunks.stderr)
    callback?.(error === null ? null : Object.assign(error, { stdout, stderr }), stdout, stderr)
  }
  for (const name of ['stdout', 'stderr'] as const) {
    // As Node's: the stream itself decodes, so the program's own listeners get text too.
    if (text) child[name]?.setEncoding(encoding)
    child[name]?.on('data', (chunk: Buffer | string) => {
      if (failure !== undefined) return
      const room = maxBuffer - size[name]
      const length = typeof chunk === 'string' ? Buffer.byteLength(chunk, encoding as BufferEncoding) : chunk.length
      size[name] += length
      if (length > room) {
        chunks[name].push(chunk.slice(0, room))
        failure = Object.assign(codedError(RangeError, 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER', `${name} maxBuffer length exceeded`), { cmd: command })
        kill()
        return
      }
      chunks[name].push(chunk)
    })
  }
  // As Node's: the error says which command it was, and a second one is heard too.
  child.on('error', (error: ExecError) => { finish(Object.assign(error, { cmd: command })) })
  child.once('close', (code: number | null, signal: string | null) => {
    if (failure !== undefined) { finish(failure); return }
    if (code === 0 && signal === null) { finish(null); return }
    const stderr = joined(chunks.stderr).toString()
    finish(Object.assign(new Error(`Command failed: ${command}\n${stderr}`), { code, killed: child.killed || killed, signal, cmd: command }))
  })
}

function promiseForm (run: (callback: ExecCallback) => ChildProcess): Promise<{ stdout: Output, stderr: Output }> & { child: ChildProcess } {
  let child: ChildProcess | undefined
  const promise = new Promise<{ stdout: Output, stderr: Output }>((resolve, reject) => {
    child = run((error, stdout, stderr) => { if (error === null) resolve({ stdout, stderr }); else reject(error) })
  })
  return Object.assign(promise, { child: child as ChildProcess })
}

export function execFile (file: string, callback?: ExecCallback): ChildProcess
export function execFile (file: string, args: readonly string[] | undefined, callback?: ExecCallback): ChildProcess
export function execFile (file: string, options: ExecOptions, callback?: ExecCallback): ChildProcess
export function execFile (file: string, args: readonly string[] | undefined, options: ExecOptions | undefined, callback?: ExecCallback): ChildProcess
export function execFile (file: string, ...rest: unknown[]): ChildProcess {
  const { args, options, callback } = parseArguments(rest)
  // As Node's: `execFile` hands on neither `argv0` nor `detached`.
  const { argv0: _argv0, detached: _detached, ...handed } = untimed(options) as typeof options & { argv0?: string, detached?: boolean }
  const child = spawn(file, args, { ...handed, stdio: 'pipe' })
  collect(child, options, [file, ...args].join(' '), callback)
  return child
}

export function exec (command: string, callback?: ExecCallback): ChildProcess
export function exec (command: string, options: ExecOptions | undefined, callback?: ExecCallback): ChildProcess
export function exec (command: string, ...rest: unknown[]): ChildProcess {
  const callback = typeof rest[rest.length - 1] === 'function' ? rest.pop() as ExecCallback : undefined
  const options = (rest[0] ?? {}) as ExecOptions
  validateCommand(command)
  validateMaxBuffer(options.maxBuffer)
  // As Node's: the line goes to a shell, whichever `options.shell` names.
  const child = spawn(command, [], { ...untimed(options), shell: typeof options.shell === 'string' ? options.shell : true, stdio: 'pipe' })
  collect(child, options, command, callback)
  return child
}

type Variadic = (first: string, ...rest: unknown[]) => ChildProcess

// util.promisify reads this symbol; a plain assignment, as Node's own is replaceable.
;(execFile as unknown as Record<symbol, unknown>)[PROMISIFY_CUSTOM] = (file: string, ...rest: unknown[]) =>
  promiseForm((callback) => (execFile as Variadic)(file, ...rest, callback))
;(exec as unknown as Record<symbol, unknown>)[PROMISIFY_CUSTOM] = (command: string, ...rest: unknown[]) =>
  promiseForm((callback) => (exec as Variadic)(command, ...rest, callback))
