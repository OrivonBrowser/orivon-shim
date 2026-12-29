// `child_process` module target (module-map.ts). A child is WebAssembly or
// JavaScript in a Worker, never an operating-system process (ADR-0040):
// `spawn` runs a WASI program from the app's bundle and `fork` an app
// module. `spawnSync`/`execSync`/`execFileSync` run the child somewhere else
// while this thread waits: in a Worker of a cross-origin isolated app over its
// synchronous channel (SPAWN_SYNC, worker/sync-channel.ts), served by the side
// that started the Worker (spawn-sync.ts's runSpawnSync); on a page in its
// synchronous helper (sync-page.ts). Elsewhere they refuse by name.

import '../child-signals-install.js'
import { Buffer } from 'buffer'
import { SPAWN_SYNC } from '../worker/sync-channel.js'
import { getOrivon } from '../orivon-global.js'
import { refuseShim } from '../errors.js'
import { pinNames } from '../pin-names.js'
import { nodeModule } from '../polyfills/module-proxy.js'
import { invalidOption } from '../arg-errors.js'
import { childDirectory } from './directory.js'
import { validateArguments, validateSpawnOptions } from './validate.js'
import { spawnSyncOnPage } from './sync-page.js'
import { DEFAULT_MAX_BUFFER } from './exec.js'
import { checkUser, environmentOf, validateCommand, type SpawnOptions } from './spawn.js'
import { refuseClosed, refuseFolder } from './start-refusals.js'
import { readStdio, writeTo, type Redirect, type Stdio } from './stdio.js'
import { readSync, writeSync } from '../fs/fs.js'
import { doubtNames } from '../fs/name-lists.js'
import { _forkChild } from './fork-child.js'
import type { SpawnSyncRequest, SpawnSyncWireError, SpawnSyncWireResult } from './spawn-sync.js'
import { ChildProcess } from './child.js'
import { exec, execFile } from './exec.js'
import { fork } from './fork.js'
import { setCommand } from './set-program.js'
import { spawn } from './spawn.js'

type Output = string | Buffer

export interface SpawnSyncOptions extends SpawnOptions {
  readonly input?: string | Uint8Array
  readonly encoding?: BufferEncoding | 'buffer' | null
  readonly maxBuffer?: number
}

export interface SpawnSyncReturns {
  readonly pid: number | undefined
  /** `null`, not an empty buffer, for a child whose `stdio` was not 'pipe' -- Node reports no captured output the same way. */
  readonly output: readonly [null, Output | null, Output | null]
  readonly stdout: Output | null
  readonly stderr: Output | null
  readonly status: number | null
  readonly signal: string | null
  readonly error?: Error & { code?: string, errno?: number, syscall?: string, path?: string, spawnargs?: readonly string[] }
}

/**
 * The synchronous family's `stdio`: a mode for all three streams, or one for each, a descriptor or a stream among
 * them. The other side runs the child with its output captured, and this side hands each stream to where it goes.
 */
function syncStdio (stdio: SpawnSyncOptions['stdio']): Stdio & { readonly whole: 'pipe' | 'ignore' | 'inherit' | undefined } {
  const read = readStdio(stdio, true)
  if (read.refusal !== undefined) throw refuseShim('child_process.spawnSync options.stdio', 'not-applicable', read.refusal)
  const whole = stdio === undefined || stdio === null || stdio === 'overlapped' ? 'pipe' : typeof stdio === 'string' ? stdio as 'pipe' | 'ignore' | 'inherit' : undefined
  return { ...read, whole }
}

/** What a captured stream becomes for its mode: kept, dropped, or written to the parent's stream, a descriptor or a stream. */
function deliver (bytes: Uint8Array | null, index: 1 | 2, stdio: ReturnType<typeof syncStdio>): Uint8Array | null {
  if (bytes === null || stdio.whole !== undefined) return bytes
  const redirect: Redirect | undefined = stdio.redirects[index]
  const mode = stdio.modes[index]
  if (redirect === undefined && mode === 'pipe') return bytes
  if (redirect?.kind === 'fd') writeSync(redirect.fd, bytes)
  else if (redirect !== undefined) void writeTo(redirect, bytes)
  else if (mode === 'inherit') (globalThis as unknown as { process?: Record<string, { write (chunk: Uint8Array): void }> }).process?.[index === 1 ? 'stdout' : 'stderr']?.write(bytes)
  return null
}

/** How a synchronous child is run from here: a Worker's synchronous channel (SPAWN_SYNC), or the page's helper (sync-page.ts). */
function spawnSyncRequest (api: string, asyncApi: string): (payload: SpawnSyncRequest) => SpawnSyncWireResult {
  const fn = (getOrivon() as unknown as Record<symbol, ((payload: unknown) => unknown) | undefined>)[SPAWN_SYNC]
  if (fn !== undefined) return (payload) => fn(payload) as SpawnSyncWireResult
  const page = spawnSyncOnPage()
  if (page !== undefined) return page
  throw refuseShim(
    api, 'not-applicable',
    `${api} works in a page of an app tab once the shim's synchronous helper has started, which the plugin's hold before an entry waits for, ` +
    `and in a forked child or a worker_threads.Worker of a cross-origin isolated app -- use ${asyncApi} and its callback or promise here`
  )
}

/** A wire error as a real Error -- every field Node puts on a spawnSync failure (spawn-sync.ts's own `wireErrorOf` doc says which), not just `name`/`message`/`code`. */
function errorOf (wire: SpawnSyncWireError): Error & { code?: string, errno?: number, syscall?: string, path?: string, spawnargs?: readonly string[] } {
  return Object.assign(new Error(wire.message), {
    name: wire.name,
    ...(wire.code === undefined ? {} : { code: wire.code }),
    ...(wire.errno === undefined ? {} : { errno: wire.errno }),
    ...(wire.syscall === undefined ? {} : { syscall: wire.syscall }),
    ...(wire.path === undefined ? {} : { path: wire.path }),
    ...(wire.spawnargs === undefined ? {} : { spawnargs: wire.spawnargs })
  })
}

function decodeOutput (bytes: Uint8Array | null, encoding: SpawnSyncOptions['encoding']): Output | null {
  if (bytes === null) return null
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return !encoding || encoding === 'buffer' ? Buffer.from(buffer) : buffer.toString(encoding)
}

/** `input` as bytes: a string in the call's `encoding`, as Node reads it. */
function inputBytes (input: unknown, encoding: SpawnSyncOptions['encoding']): Uint8Array | undefined {
  if (input === undefined || input === null) return undefined
  if (typeof input === 'string') return new Uint8Array(Buffer.from(input, !encoding || encoding === 'buffer' ? 'utf8' : encoding))
  if (!ArrayBuffer.isView(input)) throw invalidOption('stdio[0]', 'of type string or an instance of Buffer, TypedArray, or DataView', input)
  return new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
}

/** What is left of the file a descriptor names, as a child reading it gets. */
function readDescriptor (fd: number): Uint8Array {
  const chunks: Buffer[] = []
  const chunk = Buffer.alloc(65536)
  for (let read = readSync(fd, chunk, 0, chunk.length, null); read > 0; read = readSync(fd, chunk, 0, chunk.length, null)) chunks.push(Buffer.from(chunk.subarray(0, read)))
  return new Uint8Array(Buffer.concat(chunks))
}

function spawnSyncCore (
  api: string, asyncApi: string, command: string, args: readonly string[], options: SpawnSyncOptions, forwardStderr: boolean
): SpawnSyncReturns {
  validateCommand(command)
  validateArguments(args)
  validateSpawnOptions(options)
  let read: ReturnType<typeof syncStdio>
  const cwd = childDirectory(options.cwd)
  try {
    checkUser(options)
    read = syncStdio(options.stdio)
    refuseClosed(read)
    if (options.cwd !== undefined) refuseFolder(cwd)
  } catch (error) {
    const { code, errno, syscall } = error as { code?: string, errno?: number, syscall?: string }
    if (syscall !== 'spawn') throw error
    // As Node's: another user, a closed descriptor or a file for a folder is a failed start of the result, not a throw.
    return { pid: 0, output: null, stdout: undefined, stderr: undefined, status: null, signal: null, error: Object.assign(new Error(`spawnSync ${command} ${code}`), { code, errno, syscall: `spawnSync ${command}`, path: command, spawnargs: [...args] }) } as unknown as SpawnSyncReturns
  }
  if ((options as { inPage?: unknown }).inPage !== undefined) throw refuseShim(`${api} options.inPage`, 'not-applicable', `a program in the page answers in turns the page takes, which a synchronous call holds: use ${asyncApi}`)
  const set = setCommand(command, args)
  if (set !== undefined) throw refuseShim(`${api} of ${set.program.name}`, 'not-applicable', `the page has set ${set.program.name} to a program that runs in it, which answers in turns the page takes and a synchronous call holds: use ${asyncApi}`)
  const stdio = read
  const request = spawnSyncRequest(api, asyncApi)
  const from = stdio.redirects[0]
  const input = inputBytes(options.input, options.encoding) ?? (from?.kind === 'fd' ? readDescriptor(from.fd) : undefined)
  const wire = request({
    command,
    args,
    ...(typeof options.argv0 === 'string' ? { argv0: options.argv0 } : {}),
    cwd,
    ppid: (globalThis as { process?: { pid?: number } }).process?.pid ?? 1,
    env: environmentOf(options.env),
    ...(options.timeout === undefined ? {} : { timeout: options.timeout }),
    ...(options.killSignal === undefined ? {} : { killSignal: options.killSignal }),
    maxBuffer: options.maxBuffer ?? DEFAULT_MAX_BUFFER,
    ...(input === undefined ? {} : { input }),
    stdio: stdio.whole ?? 'pipe',
    forwardStderr: forwardStderr && options.stdio == null
  })
  doubtNames()
  // A child that never started has no output, as Node's has none.
  if (wire.unstarted === true) return { pid: wire.pid, output: null, stdout: undefined, stderr: undefined, status: null, signal: null, error: errorOf(wire.error!) } as unknown as SpawnSyncReturns
  const stdout = decodeOutput(deliver(wire.stdout, 1, stdio), options.encoding)
  const stderr = decodeOutput(deliver(wire.stderr, 2, stdio), options.encoding)
  return {
    pid: wire.pid,
    output: [null, stdout, stderr],
    stdout,
    stderr,
    status: wire.status,
    signal: wire.signal,
    ...(wire.error === undefined ? {} : { error: errorOf(wire.error) })
  }
}

/** `options.shell`, as Node applies it: the command and its arguments joined into one line that the shell runs. */
function throughShell (command: string, args: readonly string[], shell: boolean | string | undefined): { command: string, args: string[] } {
  if (!shell) return { command, args: [...args] }
  return { command: typeof shell === 'string' ? shell : '/bin/sh', args: ['-c', [command, ...args].join(' ')] }
}

export function spawnSync (command: string, argsOrOptions?: readonly string[] | SpawnSyncOptions, maybeOptions?: SpawnSyncOptions): SpawnSyncReturns {
  const args = Array.isArray(argsOrOptions) ? argsOrOptions : []
  const options = (Array.isArray(argsOrOptions) || argsOrOptions === undefined || argsOrOptions === null ? maybeOptions : argsOrOptions as SpawnSyncOptions) ?? {}
  validateCommand(command)
  const run = throughShell(command, args.map(String), options.shell)
  return spawnSyncCore('child_process.spawnSync', 'child_process.spawn', run.command, run.args, options, false)
}

export function execFileSync (file: string, argsOrOptions?: readonly string[] | SpawnSyncOptions, maybeOptions?: SpawnSyncOptions): Output | null {
  const args = Array.isArray(argsOrOptions) ? argsOrOptions : []
  const options = (Array.isArray(argsOrOptions) || argsOrOptions === undefined || argsOrOptions === null ? maybeOptions : argsOrOptions as SpawnSyncOptions) ?? {}
  validateCommand(file)
  const run = throughShell(file, args.map(String), options.shell)
  return finishOrThrow(spawnSyncCore('child_process.execFileSync', 'child_process.execFile', run.command, run.args, options, true), [file, ...args.map(String)].join(' '))
}

export function execSync (command: string, options?: SpawnSyncOptions): Output | null {
  validateCommand(command)
  // As Node's: the line goes to a shell, whichever `options.shell` names.
  const run = throughShell(command, [], typeof options?.shell === 'string' ? options.shell : true)
  return finishOrThrow(spawnSyncCore('child_process.execSync', 'child_process.exec', run.command, run.args, options ?? {}, true), command)
}

/** execSync/execFileSync throw on a non-zero status or a signal, as Node's own do; spawnSync itself never throws for either -- only `.error` (a real spawn failure) is exceptional there. Either way the thrown error carries `pid`/`output`/`stdout`/`stderr`/`status`/`signal`, exactly as Node's own does (measured) -- not just a bare message. */
function finishOrThrow (result: SpawnSyncReturns, cmd: string): Output | null {
  const withResult = (error: Error): Error & { code?: string } => Object.assign(error, {
    pid: result.pid, output: result.output, stdout: result.stdout, stderr: result.stderr, status: result.status, signal: result.signal
  })
  if (result.error !== undefined) throw withResult(result.error)
  if (result.status !== 0 || result.signal !== null) {
    const stderrText = result.stderr === null ? '' : result.stderr.toString()
    const message = stderrText.length > 0 ? `Command failed: ${cmd}\n${stderrText}` : `Command failed: ${cmd}`
    throw withResult(new Error(message))
  }
  return result.stdout
}

export { _forkChild, ChildProcess, exec, execFile, fork, spawn }

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/child-process.js'

// A bundle renames bindings, so the exports carry Node's names as strings.
export default pinNames(nodeModule('child_process', { ChildProcess, _forkChild, spawn, fork, exec, execFile, spawnSync, execSync, execFileSync }), {
  ChildProcess: 'ChildProcess',
  _forkChild: '_forkChild',
  exec: 'exec',
  execFile: 'execFile',
  execFileSync: 'execFileSync',
  execSync: 'execSync',
  fork: 'fork',
  spawn: 'spawn',
  spawnSync: 'spawnSync'
})
