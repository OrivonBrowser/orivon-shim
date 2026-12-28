// Inside the Worker of an Electron utility process: gives a listed file of the app the Node process a forked child
// has (../worker/runtime-fork.ts's setupChildProcess: argv, env, stdio, process.exit, an uncaught error ending it
// with 1 after its stack went to stderr), then what Electron adds to it, then runs the file's bundle.
//
// - `process.type` is `'utility'`, and `process.versions` names Electron and Chrome, unless the app is built not to
//   identify as Electron. `process.env` is the Worker's own directory variables with the start's laid over them.
// - `process.parentPort`: `postMessage(message, transfer?)` reaches the parent's `message` listeners, in order with
//   the output and the exit of the process, since all three travel the Worker's own channel. `on('message', ...)`
//   hears `{ data, ports }`, the ports as `MessagePortMain`s. What the parent posted waits in the port until the
//   first `message` listener, and waits again while there is none.
// - The Worker's own address is that of the site's script, though it started from a blob (utility-address.ts): its
//   `location`, and what a relative address given to `fetch` or `importScripts` resolves against.
// - `globalThis.__orivonElectron` is what a bundle built with the modules shared asks for its built-ins, its
//   `process` and its `__dirname`. `electron` answers what a utility process has of it.
// - `require`, the global one and the runtime's, also answers a listed file by the absolute path the app has for it
//   (`listedProcesses`, the rule `fork` uses): its bundle, run once. An `import()` reaches it too, since the build
//   lowers one whose argument it cannot read to a call of `require`. An `iife` bundle answers its exports, which it
//   left at `globalThis.__orivonElectronProcess`; an `esm` bundle answers a promise of its namespace, since a module
//   loads in a later task, and an `import()` of it resolves to that namespace.
//
// The process runs until it calls `process.exit`, its parent kills it, or an error nobody caught ends it: one with
// nothing pending keeps waiting for a message.

import { EventEmitter } from '../../shim-electron/emitter.js'
import { MessagePortMain } from '../../shim-electron/ipc.js'
import { unimplementedMember } from '../../shim-electron/unimplemented.js'
import { PROCESS_EXPORTS_GLOBAL, listedProcesses, unlistedProcess, type UtilityStart } from '../../shim-electron/utility-process.js'
import { registerBuiltin } from '../polyfills/cjs-builtins.js'
import { createRequire } from '../polyfills/module.js'
import type { ParentChannel } from '../worker/parent.js'
import type { RealmsKnown } from '../worker/realm-views.js'
import { type ForkScope, routeConsole, setupChildProcess } from '../worker/runtime-fork.js'
import { takeSiteAddress } from './utility-address.js'
import { fileURLToPath } from '../polyfills/url-file.js'

/** What the page posts to start a process: the launch's own start, and the two ports of the Worker. */
export interface UtilityProcessStart extends UtilityStart {
  readonly type: 'utility'
  readonly realms?: RealmsKnown
  readonly cwd: string
  /** The process's end of the channel its parent posts on. */
  readonly port: MessagePort
  readonly orivon: MessagePort
}

export interface UtilityScope extends ForkScope {
  [name: string]: unknown
}

/** How the Worker runs a script of the site. */
export interface UtilityLoaders {
  /** Runs a classic script to its end: `importScripts`, which only a classic Worker has. */
  classic (url: string): void
  /** `import(url)`. */
  module (url: string): Promise<unknown>
}

const ELECTRON_SPECIFIERS = ['electron', 'electron/main', 'electron/common', 'electron/renderer', 'electron/utility']

type Post = (message: unknown, transfer: Transferable[]) => void

/** Electron's `process.parentPort`. */
export class ParentPort extends EventEmitter {
  readonly #post: Post
  readonly #port: MessagePort
  readonly #crash: (error: unknown) => void
  #waiting: MessageEvent[] = []
  #open = false
  #started = false

  constructor (port: MessagePort, post: Post, crash: (error: unknown) => void) {
    super()
    this.#port = port
    this.#post = post
    this.#crash = crash
    port.addEventListener('message', (event) => {
      if (this.#open) this.#deliver(event)
      else this.#waiting.push(event)
    })
    this.on('newListener', (event: unknown) => { if (event === 'message' && this.listenerCount('message') === 0) this.start() })
    this.on('removeListener', (event: unknown) => { if (event === 'message' && this.listenerCount('message') === 0) this.pause() })
  }

  /** Lets the messages through. Called as the first `message` listener is added; what waited reaches it on the next tick, once it is in place. */
  start (): void {
    if (this.#open) return
    this.#open = true
    if (!this.#started) {
      this.#started = true
      this.#port.start()
    }
    process.nextTick(() => {
      while (this.#open && this.#waiting.length > 0) this.#deliver(this.#waiting.shift() as MessageEvent)
    })
  }

  /** Keeps the messages again. Called as the last `message` listener is removed. */
  pause (): void {
    this.#open = false
  }

  /** Electron's takes the message alone. Here a `MessagePort` of the process named in `transfer` moves with a message that holds it, and the parent finds it there. */
  postMessage (message: unknown, transfer: readonly unknown[] = []): void {
    this.#post(message, [...transfer] as Transferable[])
  }

  #deliver (event: MessageEvent): void {
    try {
      this.emit('message', { data: event.data as unknown, ports: event.ports.map((port) => new MessagePortMain(port)) })
    } catch (error) {
      this.#crash(error)
    }
  }
}

/** `import()` of a CommonJS file names each member of its `module.exports` beside `default`; a bundle of one as an ES module exports `default` alone. */
function nodeNamespace (namespace: unknown): unknown {
  if (typeof namespace !== 'object' || namespace === null) return namespace
  const exported = (namespace as { default?: unknown }).default
  const names = Object.keys(namespace)
  if (names.length !== 1 || names[0] !== 'default' || exported === null || (typeof exported !== 'object' && typeof exported !== 'function')) return namespace
  // As Node names them: the members as they are once the file has run. `then` is left out, or awaiting the namespace would call it.
  const { then: _then, ...members } = exported as Record<string, unknown>
  return { ...members, default: exported }
}

/** The path of a `require` or `import()` argument that names a file by where it is: an absolute path, or its `file:` URL. */
function absolutePath (id: unknown): string | undefined {
  if (typeof id !== 'string') return undefined
  if (id.startsWith('/')) return id
  if (!id.startsWith('file:')) return undefined
  try {
    return fileURLToPath(id, { windows: false })
  } catch {
    return undefined
  }
}

export async function runUtility (start: UtilityProcessStart, parent: ParentChannel, scope: UtilityScope, loaders: UtilityLoaders): Promise<void> {
  // Before anything reads an address: the Worker started from a blob, and its own script is the site's.
  takeSiteAddress(scope, start.runtime)
  const own = (scope.process as { env?: Record<string, string | undefined> } | undefined)?.env ?? {}
  const env = Object.fromEntries(Object.entries({ ...own, ...start.env }).filter((entry): entry is [string, string] => entry[1] !== undefined))
  const { proc, liveness, crash } = setupChildProcess(scope, parent, { type: 'fork', argv: start.argv, execArgv: start.execArgv, env, cwd: start.cwd, orivon: start.orivon, ...(start.realms === undefined ? {} : { realms: start.realms }) })
  routeConsole(scope.console as Record<string, unknown> | undefined, proc)
  liveness.ref()

  const process = proc as unknown as Record<string, unknown>
  process.execArgv = [...start.execArgv]
  if (start.identity.identify) {
    process.type = 'utility'
    process.versions = { ...proc.versions, electron: start.identity.electron, chrome: start.identity.chrome }
  }
  const appPath = start.appPath.replace(/\/+$/, '')
  process.resourcesPath = appPath.slice(0, appPath.lastIndexOf('/'))
  process.parentPort = new ParentPort(start.port, (message, transfer) => { parent.post({ type: 'ipc', message }, transfer) }, crash)

  const electron = { net: unimplementedMember('net'), systemPreferences: unimplementedMember('systemPreferences') }
  for (const specifier of ELECTRON_SPECIFIERS) registerBuiltin(specifier, electron)

  const files = createRequire(`${start.cwd}/`)
  const loaded = new Map<string, unknown>()
  const load = (key: string): unknown => {
    if (loaded.has(key)) return loaded.get(key)
    const bundle = start.processes[key] as UtilityStart['entry']
    let exports: unknown
    if (bundle.format === 'esm') {
      const namespace = loaders.module(bundle.url).then(nodeNamespace)
      namespace.catch(() => { loaded.delete(key) })
      // An object of its own with `then`, not the promise: the helper a bundle wraps a lowered `import()` in copies
      // the own members of what `require` answered, and this one makes the `import()` resolve to the namespace.
      exports = { then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => namespace.then(resolve, reject) }
    } else {
      if (start.entry.format === 'esm') {
        throw new Error(`'${key}' is built as a classic script, which the module Worker of '${start.key}' cannot run: a process built as an ES module loads only listed files built as ES modules.`)
      }
      scope[PROCESS_EXPORTS_GLOBAL] = undefined
      loaders.classic(bundle.url)
      exports = scope[PROCESS_EXPORTS_GLOBAL] ?? {}
      scope[PROCESS_EXPORTS_GLOBAL] = undefined
    }
    loaded.set(key, exports)
    return exports
  }
  const require = Object.assign((id: string): unknown => {
    const path = absolutePath(id)
    if (path === undefined) return files(id)
    const found = listedProcesses(start, path)
    if (found.length > 1) throw new Error(unlistedProcess('require', path, start, found))
    if (found[0] !== undefined) return load(found[0])
    try {
      return files(path)
    } catch (error) {
      // Not a bundle of the build, so it was looked for among the app's installed files. Where it is not there, or
      // this Worker cannot read a file synchronously, the reader is told the other way to have it.
      const { code, name } = error as { code?: unknown, name?: unknown }
      if (error instanceof Error && (code === 'MODULE_NOT_FOUND' || name === 'OrivonShimError')) error.message += `\n${unlistedProcess('require', path, start, [])}`
      throw error
    }
  }, { resolve: files.resolve, cache: files.cache, main: files.main })
  scope.require = require
  scope.__orivonElectron = {
    env: { config: { appPath: start.appPath, mainDirname: start.mainDirname, processes: start.processes, identity: start.identity } },
    runtime: { require, process: () => proc }
  }

  parent.post({ type: 'started' })
  try {
    await (load(start.key) as PromiseLike<unknown> | undefined)
  } catch (error) {
    crash(error)
  }
}
