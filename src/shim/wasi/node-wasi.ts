// `wasi` module target (module-map.ts): Node's WASI class over the host. Where the thread has synchronous files (every
// page, and a Worker of a cross-origin isolated app) `start()` and `initialize()` are synchronous and the imports are
// plain functions, as in Node; elsewhere the program suspends on each file call (JSPI) and they return promises.
// `preopens` values are paths under the app's virtual root, since an app tab has no host paths.

import { join } from 'path/posix'
import { getOrivon } from '../orivon-global.js'
import { VIRTUAL_ROOT } from '../virtual-root.js'
import { codedError } from '../node-errors.js'
import { inspectedString, invalidArgType, invalidProperty, outOfRangeError } from '../arg-errors.js'
import { namedSyncFs } from '../fs/named-fs.js'
import { confineSync, toConfinedPath } from '../fs/paths.js'
import { isRootPath } from '../fs/root.js'
import { syncFsForFiles, trySyncFs } from '../fs/sync-orivon.js'
import { pinNames } from '../pin-names.js'
import { nodeModule } from '../polyfills/module-proxy.js'
import { createWasiHost, type WasiHost } from './host.js'
import { initializeReactor, runCommand } from './instantiate.js'
import { WasiExit } from './termination.js'
import { inputDescriptor, isDescriptor, outputDescriptor } from './node-wasi-stdio.js'
import { nodeWasiImports, type Imports } from './node-wasi-imports.js'
import { isHostFile } from './node-wasi-files.js'
import type { SyncWasiFs } from './effects.js'

export interface WASIOptions {
  readonly version: 'preview1' | 'unstable'
  readonly args?: readonly string[]
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly preopens?: Readonly<Record<string, string>>
  readonly returnOnExit?: boolean
  readonly stdin?: number
  readonly stdout?: number
  readonly stderr?: number
}

function isPlainObject (value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function descriptorOption (options: Record<string, unknown>, name: 'stdin' | 'stdout' | 'stderr', fallback: number): number {
  const value = options[name] === undefined ? fallback : options[name]
  if (typeof value !== 'number') throw invalidProperty(`options.${name}`, 'of type number', value)
  if (!Number.isInteger(value)) throw outOfRangeError(`options.${name}`, 'an integer', value)
  if (value < 0 || value > 0x7fffffff) throw outOfRangeError(`options.${name}`, '>= 0 && <= 2147483647', value)
  return value
}

/** The `uvwasi_init` failure Node throws for a preopen or a standard descriptor it cannot use. */
function initError (errno: string): Error & { code: string } {
  return Object.assign(new Error(`UVWASI_${errno}, uvwasi_init`), { code: `UVWASI_${errno}` })
}

function checkPreopen (fs: SyncWasiFs, path: string): void {
  if (isRootPath(path)) return
  let stat
  try {
    stat = fs.stat(path)
  } catch (error) {
    if ((error as { code?: unknown }).code === 'notFound') throw initError('ENOENT')
    throw error
  }
  if (!stat.isDirectory) throw initError('ENOTDIR')
}

export class WASI {
  readonly wasiImport: Record<string, unknown>
  readonly #host: WasiHost
  readonly #imports: Imports
  readonly #synchronous: boolean
  readonly #namespace: string
  #memory: WebAssembly.Memory | undefined
  #started = false

  constructor (options: WASIOptions = {} as WASIOptions) {
    const given = options as unknown as Record<string, unknown>
    if (!isPlainObject(given)) throw invalidArgType('options', 'of type object', given)
    const { version, args, env, preopens, returnOnExit } = given
    if (typeof version !== 'string') throw invalidProperty('options.version', 'of type string', version)
    if (version !== 'preview1' && version !== 'unstable') {
      throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The property 'options.version' unsupported WASI version. Received ${inspectedString(version)}`)
    }
    this.#namespace = version === 'unstable' ? 'wasi_unstable' : 'wasi_snapshot_preview1'
    if (args !== undefined && !Array.isArray(args)) throw invalidProperty('options.args', 'an instance of Array', args)
    if (env !== undefined && !isPlainObject(env)) throw invalidProperty('options.env', 'of type object', env)
    if (preopens !== undefined && !isPlainObject(preopens)) throw invalidProperty('options.preopens', 'of type object', preopens)
    const stdin = descriptorOption(given, 'stdin', 0)
    const stdout = descriptorOption(given, 'stdout', 1)
    const stderr = descriptorOption(given, 'stderr', 2)

    this.#synchronous = trySyncFs() !== undefined
    const syncFs = this.#synchronous ? namedSyncFs(syncFsForFiles('wasi.WASI')) as SyncWasiFs : undefined
    const mounts: Record<string, string> = {}
    for (const [guest, host] of Object.entries(preopens ?? {})) {
      let path = toConfinedPath(String(host), 'uvwasi_init')
      mounts[String(guest)] = String(host)
      if (syncFs !== undefined) {
        // A preopen through a symbolic link is the folder it leads to.
        const followed = confineSync(String(host), 'uvwasi_init', 'wasi.WASI')
        if (followed !== path) mounts[String(guest)] = join(VIRTUAL_ROOT, followed)
        path = followed
        checkPreopen(syncFs, path)
      }
    }
    for (const fd of [stdin, stdout, stderr]) if (!isDescriptor(fd)) throw initError('EBADF')
    if (returnOnExit !== undefined && typeof returnOnExit !== 'boolean') throw invalidProperty('options.returnOnExit', 'of type boolean', returnOnExit)

    const input = inputDescriptor(stdin)
    const output = outputDescriptor(stdout)
    const errorOutput = outputDescriptor(stderr)
    const environment: Record<string, string> = {}
    for (const [key, value] of Object.entries(env ?? {})) if (value !== undefined) environment[key] = String(value)
    this.#host = createWasiHost({
      // Node's fd_readdir lists neither `.` nor `..`.
      listsItself: false,
      staysAtRoot: true,
      fs: getOrivon().fs,
      args: (args ?? []).map(String),
      env: environment,
      preopens: mounts,
      stdin: { read: async (max) => await input.read(max) },
      stdout: async (bytes) => { await output.write(bytes) },
      stderr: async (bytes) => { await errorOutput.write(bytes) },
      syncStdout: (bytes) => { output.writeSync(bytes) },
      syncStderr: (bytes) => { errorOutput.writeSync(bytes) },
      ...(syncFs === undefined ? {} : { syncFs })
    })
    this.#imports = nodeWasiImports({
      host: this.#host,
      synchronous: this.#synchronous,
      standard: [stdin, stdout, stderr].map((fd, stream) => ({
        ...(this.#synchronous && isHostFile(fd) ? { file: fd } : {}),
        ...(stream === 0 ? { input } : {})
      })),
      returnOnExit: returnOnExit !== false,
      notStarted: () => codedError(Error, 'ERR_WASI_NOT_STARTED', 'wasi.start() has not been called')
    })
    this.wasiImport = this.#imports.table
  }

  getImportObject (): Record<string, Record<string, unknown>> {
    return { [this.#namespace]: this.wasiImport }
  }

  finalizeBindings (instance: WebAssembly.Instance, options: { memory?: WebAssembly.Memory } = {}): void {
    if (this.#started) throw codedError(Error, 'ERR_WASI_ALREADY_STARTED', 'WASI instance has already started')
    if (typeof instance !== 'object' || instance === null) throw invalidArgType('instance', 'of type object', instance)
    if (!isPlainObject(instance.exports)) throw invalidProperty('instance.exports', 'of type object', instance.exports)
    const memory = 'memory' in options ? options.memory : instance.exports['memory'] as WebAssembly.Memory | undefined
    if (Object.prototype.toString.call(memory) !== '[object WebAssembly.Memory]') {
      throw codedError(TypeError, 'ERR_INVALID_ARG_TYPE', '"instance.exports.memory" property must be a WebAssembly.Memory object')
    }
    this.#memory = memory
    this.#imports.bind(memory as WebAssembly.Memory)
    this.#started = true
  }

  /**
   * Runs a command's `_start` and answers its exit code. Without synchronous files the answer is a promise, typed as the
   * number Node's is: `await` reads it either way.
   */
  start (instance: WebAssembly.Instance): number {
    this.finalizeBindings(instance)
    const { _start, _initialize } = instance.exports
    if (typeof _start !== 'function') throw invalidProperty('instance.exports._start', 'of type function', _start)
    if (_initialize !== undefined) throw invalidProperty('instance.exports._initialize', 'undefined', _initialize)
    if (!this.#synchronous) return runCommand(this.#bound(instance), this.#host) as unknown as number
    try {
      (_start as () => void)()
      return 0
    } catch (error) {
      if (error instanceof WasiExit) return error.code
      throw error
    } finally {
      void this.#host.finish()
    }
  }

  /** Runs a reactor's `_initialize`, if it exports one. A promise without synchronous files, as for `start`. */
  initialize (instance: WebAssembly.Instance): void {
    this.finalizeBindings(instance)
    const { _start, _initialize } = instance.exports
    if (_start !== undefined) throw invalidProperty('instance.exports._start', 'undefined', _start)
    if (_initialize !== undefined && typeof _initialize !== 'function') throw invalidProperty('instance.exports._initialize', 'of type function', _initialize)
    if (!this.#synchronous) return initializeReactor(this.#bound(instance), this.#host) as unknown as undefined
    ;(_initialize as (() => void) | undefined)?.()
  }

  /** The instance as runCommand reads it: its memory is the one finalizeBindings bound. */
  #bound (instance: WebAssembly.Instance): WebAssembly.Instance {
    return { exports: { ...instance.exports, memory: this.#memory as WebAssembly.Memory } }
  }
}

Object.defineProperty(WASI, 'name', { value: 'WASI' })

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/wasi.js'

// A bundle renames bindings, so the export carries Node's name as a string.
export default pinNames(nodeModule('wasi', { WASI }), { WASI: 'WASI' })
