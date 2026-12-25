// `execFile` and `exec` over `spawn`: output buffered up to `maxBuffer`, the
// callback given Node's error shape, and a promise form through
// util.promisify, as Node's own carry. As in Node, a command that cannot run
// is no throw at the call: only an argument Node itself refuses throws there,
// and every other failure reaches the callback, then the child's 'error'
// event. `exec`'s line is run by the shell (../shell/).

import { Buffer } from 'buffer'
import { StringDecoder } from 'string_decoder'
import { codedError } from '../node-errors.js'
import { ChildProcess } from './child.js'
import { type SpawnOptions, spawn, validateCommand } from './spawn.js'
import { argsAndOptions, validateMaxBuffer } from './validate.js'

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

function collect (child: ChildProcess, options: ExecOptions, command: string, callback: ExecCallback | undefined): void {
  const maxBuffer = options.maxBuffer ?? DEFAULT_MAX_BUFFER
  const encoding = options.encoding === undefined ? 'utf8' : options.encoding
  // As Node's: with an encoding the limit counts characters, without one bytes, and what came up to it is kept.
  const text = encoding !== 'buffer' && encoding !== null && Buffer.isEncoding(encoding)
  const chunks: Record<'stdout' | 'stderr', Array<Buffer | string>> = { stdout: [], stderr: [] }
  const size = { stdout: 0, stderr: 0 }
  let failure: ExecError | undefined
  let done = false
  const joined = (parts: Array<Buffer | string>): Output => text ? parts.join('') : Buffer.concat(parts as Buffer[])
  const decoders = text ? { stdout: new StringDecoder(encoding), stderr: new StringDecoder(encoding) } : undefined
  const finish = (error: ExecError | null): void => {
    if (done) return
    done = true
    const stdout = joined(chunks.stdout)
    const stderr = joined(chunks.stderr)
    callback?.(error === null ? null : Object.assign(error, { stdout, stderr }), stdout, stderr)
  }
  for (const name of ['stdout', 'stderr'] as const) {
    child[name]?.on('data', (data: Buffer) => {
      if (failure !== undefined) return
      const chunk = decoders === undefined ? data : decoders[name].write(data)
      const room = maxBuffer - size[name]
      size[name] += chunk.length
      if (chunk.length > room) {
        chunks[name].push(chunk.slice(0, room))
        failure = Object.assign(codedError(RangeError, 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER', `${name} maxBuffer length exceeded`), { cmd: command })
        child.kill(options.killSignal ?? 'SIGTERM')
        return
      }
      chunks[name].push(chunk)
    })
  }
  const flush = (): void => {
    if (failure !== undefined || decoders === undefined) return
    for (const name of ['stdout', 'stderr'] as const) chunks[name].push(decoders[name].end())
  }
  // As Node's: the error says which command it was, and a second one is heard too.
  child.on('error', (error: ExecError) => { flush(); finish(Object.assign(error, { cmd: command })) })
  child.once('close', (code: number | null, signal: string | null) => {
    flush()
    if (failure !== undefined) { finish(failure); return }
    if (code === 0 && signal === null) { finish(null); return }
    const stderr = joined(chunks.stderr).toString()
    finish(Object.assign(new Error(`Command failed: ${command}\n${stderr}`), { code, killed: child.killed, signal, cmd: command }))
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
  const child = spawn(file, args, { ...options, stdio: 'pipe' })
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
  const child = spawn(command, [], { ...options, shell: typeof options.shell === 'string' ? options.shell : true, stdio: 'pipe' })
  collect(child, options, command, callback)
  return child
}

type Variadic = (first: string, ...rest: unknown[]) => ChildProcess

// util.promisify reads this symbol; a plain assignment, as Node's own is replaceable.
;(execFile as unknown as Record<symbol, unknown>)[PROMISIFY_CUSTOM] = (file: string, ...rest: unknown[]) =>
  promiseForm((callback) => (execFile as Variadic)(file, ...rest, callback))
;(exec as unknown as Record<symbol, unknown>)[PROMISIFY_CUSTOM] = (command: string, ...rest: unknown[]) =>
  promiseForm((callback) => (exec as Variadic)(command, ...rest, callback))
