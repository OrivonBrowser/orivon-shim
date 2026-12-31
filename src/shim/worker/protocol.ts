// The messages between a page and a Worker it runs a child in. Two
// channels: the Worker's own postMessage for control, stdio and IPC, and a
// MessagePort that carries the Worker's orivon.* calls to the page
// (orivon-server.ts, orivon-client.ts).

import type { Resources } from '../wasix/kernel/limits.js'
import type { Tab } from '../wasix/tab-share.js'
import type { PickedAnswer, PickedAsk } from './picked-link.js'
import type { OriginCarried, OriginStart } from './origin-link.js'
import type { PickedCall, PickedReply } from './picked-protocol.js'
import type { PageMail } from './page-wait.js'
import type { PortMail } from './node-port.js'
import type { PageDevice } from '../wasix/kernel/input/protocol.js'
import type { PageSocket } from '../wasix/kernel/sockets/page-protocol.js'
import type { NetNews } from '../wasix/kernel/sockets/server-news.js'
import type { RealmsKnown } from './realm-views.js'
import type { Prepared } from '../wasix/kernel/programs/prepare.js'
import type { ThreadIdBlock } from './thread-hub.js'

/** What a Worker is handed to run: a compiled preview1 module, or where a component's jco output is. */
export type SpawnProgram =
  | { readonly kind: 'core', readonly module: WebAssembly.Module }
  /** `glue` is the output's JavaScript, `base` the URL its core modules are named against. */
  | { readonly kind: 'component', readonly glue: string, readonly base: string }
  /** A WASIX program, which imports a shared memory and runs on the kernel (../wasix/); `bytes` are the module's own, or what the `prepare` before this names, whose SHA-256 in hex is `key`; `prepared` is what the kernel would make of them. With `placed` the program is a file at `path` to itself and what it starts. */
  | { readonly kind: 'threaded', readonly bytes?: Uint8Array, readonly path: string, readonly placed?: true, readonly key?: string, readonly prepared?: Prepared }

/** A file of the site a program is given. `path` is from the root of the app's files, or absolute for one the program brings outside them (../wasix/kernel/vfs/made/brought.ts). */
export interface ServedFile { readonly path: string, readonly bytes: Uint8Array, readonly mode?: number }

/** Many of them in one: `bytes` may be shared memory, which the page and every kernel hold once. */
export interface ServedArchive {
  readonly bytes: Uint8Array
  readonly files: ReadonlyArray<{ readonly path: string, readonly offset: number, readonly size: number, readonly mode?: number }>
}

/** A file that is there from the start and fetched when first opened (later-files.ts); the URLs are whole. */
export interface LaterFile {
  readonly path: string
  readonly url?: string
  readonly sha256: string
  readonly size: number
  readonly mtime?: number
  readonly executable?: boolean
  readonly pieces?: { readonly size: number, readonly parts: ReadonlyArray<{ readonly url: string, readonly sha256: string }> }
  /** The site serves gzip copies, of the whole or of each piece; sizes and sums are of what they hold. */
  readonly gzip?: true
  /** The file is bytes of a pack, which is fetched and checked in its place; `sha256` only names it. */
  readonly in?: { readonly pack: LaterFile, readonly offset: number }
}

/** Runs a WASI program: a preview1 module compiled on the page, or a component's jco output the Worker imports. */
export interface SpawnStart {
  readonly type: 'spawn'
  readonly program: SpawnProgram
  readonly args: readonly string[]
  readonly env: Readonly<Record<string, string>>
  readonly preopens: Readonly<Record<string, string>>
  /** The shared-memory pipe descriptor 0 reads (stdin-pipe.ts), in a cross-origin isolated app; without one, input comes as messages. */
  readonly stdinPipe?: SharedArrayBuffer
  readonly orivon: MessagePort
  /** The number the page knows the child by, which a WASIX program takes as its own. */
  readonly pid?: number
  /** The number of whoever started it, which a WASIX program's `getppid` answers. */
  readonly ppid?: number
  /** Set by a page in another partition than the child's (origin-link.ts). */
  readonly origin?: OriginStart
  /** The folder of the site that holds the programs this package carries (../wasix/programs/). */
  readonly programs?: string
  /** What the site's `resources` grant lets a WASIX family hold, read by the page (../wasix/kernel/limits.ts). */
  readonly resources?: Resources
  /** When the computer is taken to have started (computer-start.ts), which a WASIX family's steady clocks count from. */
  readonly started?: number
  /** The page answers what a WASIX family asks of the person's picks (../child-process/picked-serve.ts). Unsaid, `orivon.fs` answers for them itself. */
  readonly picks?: true
  /** Set when the page shows the program in a terminal. */
  readonly terminal?: { readonly columns: number, readonly rows: number }
  /** The descriptors past stderr that are pipes to the parent, for a WASIX program (./wasix-descriptors.ts). */
  readonly pipes?: readonly number[]
  /** The descriptor of Node's IPC channel, which a WASIX program speaks as JSON lines. */
  readonly ipc?: number
  /** A WASIX program that leads a session of its own. */
  readonly detached?: true
  /** A WASIX program sent unprepared: 'started' carries what the Worker made of it, now or since a `prepare` before this, for the next start. */
  readonly returnPrepared?: boolean
  /** Files the program sees among the app's, read-only; `path` is from their root. */
  readonly files?: readonly ServedFile[]
  /** Files among the app's too, fetched as they are opened; `ahead` names those to fetch before, `path` or `path#piece`. */
  readonly later?: readonly LaterFile[]
  /** The packs `later` files lie in, so that `ahead` may name one. */
  readonly packs?: readonly LaterFile[]
  readonly ahead?: readonly string[]
  /** Unix socket paths the page serves a WASIX program, each with the kernel's end of its port. */
  readonly sockets?: readonly PageSocket[]
  /** Input devices the page serves a WASIX program, each with the kernel's end of its port. */
  readonly devices?: readonly PageDevice[]
  readonly archives?: readonly ServedArchive[]
  /** The files the `prepare` before this named are among `files` too. */
  readonly filesAhead?: true
}

/** A file a `prepare` names, which nothing reads unless its SHA-256, in hex, is this; `path` as in `files`. */
export interface AheadFile { readonly url: string | readonly string[], readonly sha256: string, readonly path: string, readonly gzip?: true }
export interface AheadArchive { readonly url: string | readonly string[], readonly sha256: string, readonly files: ServedArchive['files'], readonly gzip?: true }

/** What a program is started as before the page asks for it (wasix-held.ts): what the `spawn` it is for will say, but for its command line. */
export interface HeldStart extends Pick<SpawnStart, 'env' | 'preopens' | 'pid' | 'ppid' | 'pipes' | 'started' | 'resources'> {
  /** The program's own, as `SpawnProgram` has them: another is not started. */
  readonly path: string
  readonly key: string
  /** The first of its arguments: its name, the file it is to run, and what else is known before the page asks. */
  readonly args: readonly string[]
}

/** Imports an app module as a child with Node's `process` around it. */
export interface ForkStart {
  readonly type: 'fork'
  /** Absolute URL of the module; a blob Worker has no base URL of the app's. */
  readonly url: string
  readonly argv: readonly string[]
  readonly env: Readonly<Record<string, string>>
  readonly cwd: string
  readonly serialization: 'json' | 'advanced'
  /** The child's own pid and its parent's, as `child.pid` names it there. Without them the Worker keeps its own. */
  readonly pid?: number
  readonly ppid?: number
  /** What `node` was spawned with: `process.argv0`, `process.execArgv`, `process.title`, and what it says on stderr before the program runs. */
  readonly argv0?: string
  readonly execArgv?: readonly string[]
  readonly title?: string
  readonly stderr?: string
  /** The shared-memory pipe descriptor 0 reads (stdin-pipe.ts), in a cross-origin isolated app; without one, input comes as messages. */
  readonly stdinPipe?: SharedArrayBuffer
  /** The descriptors past stderr that are pipes to the parent. */
  readonly pipes?: readonly number[]
  readonly orivon: MessagePort
  /** Set by a page in another partition than the child's (origin-link.ts). */
  readonly origin?: OriginStart
  /** What is known of the site's other realms (realm-views.ts). */
  readonly realms?: RealmsKnown
  /** The child's maker port (child-threads.ts). */
  readonly threadMaker?: MessagePort
  /** Where it says that it made a Worker (makes-workers.ts). */
  readonly workers?: SharedArrayBuffer
  /** Where what it starts is counted (../wasix/tab-share.ts). */
  readonly tab?: Tab
}

/** The four limits Node reports a running thread under (`worker_threads.resourceLimits`). */
export interface ThreadResourceLimits {
  readonly maxYoungGenerationSizeMb: number
  readonly maxOldGenerationSizeMb: number
  readonly codeRangeSizeMb: number
  readonly stackSizeMb: number
}

/** Imports an app module as a `worker_threads` thread: Node's `process`, minus IPC, plus `parentPort` and `workerData`. */
export interface ThreadStart {
  /** The thread's `execArgv`, the creator's where it was given none. */
  readonly execArgv?: readonly string[]
  readonly type: 'thread'
  /** Absolute URL of the module; a blob Worker has no base URL of the app's. */
  readonly url: string
  readonly argv: readonly string[]
  readonly env: Readonly<Record<string, string>>
  readonly cwd: string
  readonly threadId: number
  /** A thread is its parent's process: the same pid and ppid. */
  readonly pid?: number
  readonly ppid?: number
  /** The shared-memory pipe descriptor 0 reads (stdin-pipe.ts), in a cross-origin isolated app; without one, input comes as messages. */
  readonly stdinPipe?: SharedArrayBuffer
  readonly orivon: MessagePort
  /** Memory beside `orivon` for a thread of a page that may wait on it (page-wait.ts). */
  readonly orivonMail?: PageMail
  /** Where what it starts is counted (../wasix/tab-share.ts). */
  readonly tab?: Tab
  /** Whether the matching `Worker` option was set: false routes that stream to the parent's own instead of piping it. */
  readonly stdin: boolean
  readonly stdout: boolean
  readonly stderr: boolean
  /** The code of a thread started with `eval: true`, which runs as a CommonJS script in place of the module at `url`. */
  readonly evalSource?: string
  /** The file `evalSource` is the text of, where it is one: what the script's `require` and `__filename` are read against. */
  readonly evalFile?: string
  /** `evalSource` is an ES module, which is imported and not run as a script. */
  readonly evalModule?: boolean
  /** The thread's end of its control channel to the process's thread hub (`./thread-hub.ts`). */
  readonly control?: MessagePort
  /** What is known of the site's other realms (realm-views.ts). */
  readonly realms?: RealmsKnown
  /** The root makes the threads this thread starts, so one it blocks on after starting does run (hosted-workers.ts). */
  readonly hostsThreads?: boolean
  /** And its children: the programs and forks it starts. */
  readonly hostsChildren?: boolean
  /** The thread's own maker port, set by the realm that makes its Web Worker (hosted-workers.ts). */
  readonly maker?: MessagePort
  /** The ids this thread may give the threads it starts, where the site is not cross-origin isolated. */
  readonly idBlock?: ThreadIdBlock
  /** The counter every thread of the process takes ids from, where the site is cross-origin isolated. */
  readonly idCounter?: SharedArrayBuffer

  readonly workerData: unknown
  /** What `threadName` reads in the thread: the `name` option, trimmed, or `WorkerThread`. */
  readonly name: string
  /** What `resourceLimits` reads in the thread: Node's defaults under the limits the `Worker` was given. Never enforced. */
  readonly resourceLimits: ThreadResourceLimits
  /** A copy of the creator's environment data (`getEnvironmentData`) taken when the `Worker` was constructed. */
  readonly environmentData: ReadonlyMap<unknown, unknown>
  /** The thread's end of a `MessageChannel` whose other end is the `Worker` instance. */
  readonly parentPort: MessagePort
  /** The shared memory beside `parentPort` (port-mailbox.ts), where the site can make it: what a blocked thread reads. */
  readonly parentMail?: PortMail
  /** Asks the runtime to post this token on `parentPort` behind the thread's last message (`./thread-end.ts`). */
  readonly endMark?: string
}

export type StreamName = 'stdout' | 'stderr'

export type ToWorker =
  | SpawnStart
  | ForkStart
  | ThreadStart
  /** Sent before the `spawn` of the WASIX program at `url`, which then names it by its hash: the Worker reads it and makes it ready to run meanwhile, with `held` up to where it would read its command line. */
  | { readonly type: 'prepare', readonly url: string | readonly string[], readonly files?: readonly AheadFile[], readonly archives?: readonly AheadArchive[], readonly held?: HeldStart }
  /** The SHA-256 of bytes in shared memory is asked for, which a page's thread would stand still for; answered with `digest`. */
  | { readonly type: 'digest', readonly id: number, readonly bytes: Uint8Array }
  | { readonly type: 'stdin', readonly data: Uint8Array }
  | { readonly type: 'stdin-end' }
  /** The page has taken the last chunk of `stream`: the Worker may send the next. */
  | { readonly type: 'ack', readonly stream: StreamName }
  /** The page reads no more of `stream` of a WASIX program, whose next write there fails. */
  | { readonly type: 'output-closed', readonly stream: StreamName }
  | { readonly type: 'ipc', readonly message: unknown }
  /** This package's own message on a fork's channel (a handle, its acknowledgement, a signal): the app's messages are all `ipc`, so none can be taken for one. */
  | { readonly type: 'ipc-shim', readonly message: unknown }
  | { readonly type: 'disconnect' }
  /** A signal for a WASIX program, and a new size of the terminal it is shown in. */
  | { readonly type: 'signal', readonly signal: number, readonly group?: true }
  /** The start is given up, or its program, or the forked child, is to be killed with all it started: the Worker says `over` when that is done. */
  | { readonly type: 'leave' }
  | { readonly type: 'resize', readonly columns: number, readonly rows: number }
  | PipeMessage
  | OriginCarried
  | PickedReply
  | PickedAnswer

/** What an end of a pipe past stderr tells the other (../child-process/extra-pipe.ts). No `data` ends it. */
export type PipeMessage =
  | { readonly type: 'pipe', readonly fd: number, readonly data?: Uint8Array }
  | { readonly type: 'pipe-ack', readonly fd: number, readonly bytes: number }
  /** The end takes no more: what the other writes from now on fails. */
  | { readonly type: 'pipe-closed', readonly fd: number }

export interface WireError {
  readonly name: string
  readonly message: string
  readonly code?: string
  /** `SpawnError`'s own `reason` (../child-process/program.ts): the one other field a caller
   * reads off a spawn failure (`ENOEXEC` for a native program names `'excluded'`) -- carried
   * across the wire so a host-routed spawn's refusal reads the same as a local one's. */
  readonly reason?: string
  /** The code of Orivon's refusal, where it was Orivon that refused. */
  readonly orivonCode?: string
  /** Node's own `errno`, `syscall`, `path` and `spawnargs` (shim finding 14) -- without these a
   * host-routed spawn failure's `catch (e) { e.errno }` reads `undefined` where the local path
   * (and Node) has the real value, and `ChildProcess.#finish` had nothing but a fixed -8 to
   * report as the exit code, where the local path (and Node) reports ENOENT's real -2. */
  readonly errno?: number
  readonly syscall?: string
  readonly path?: string
  readonly spawnargs?: readonly string[]
}

/** A console's methods that say a line. */
export type NoteLevel = 'error' | 'warn' | 'info' | 'log' | 'debug'

export type FromWorker =
  /** Without a `sha256` the Worker could not make it: there was no memory for a copy. */
  | { readonly type: 'digest', readonly id: number, readonly sha256?: string }
  | PickedAsk
  /** `takesSignals` is set when the program can be sent a `signal` message: a WASIX one, which may also be `resize`d. */
  /** `ownSignals`: the child's runtime reports what it listens for as `ipc-shim`, and takes a signal there. */
  | { readonly type: 'started', readonly takesSignals?: boolean, readonly ownSignals?: boolean, readonly prepared?: Prepared }
  | { readonly type: 'output', readonly stream: StreamName, readonly data: Uint8Array }
  /** No program of a WASIX family, or of a shell's, holds `stream` any more: the last of its output came before. */
  | { readonly type: 'output-end', readonly stream: StreamName }
  /** Nor its descriptor 0: what is written to it from now on fails. */
  | { readonly type: 'stdin-closed' }
  /** The child has read `bytes` of its `stdin` messages; sent first with `0`, so the parent knows to wait. */
  | { readonly type: 'stdin-ack', readonly bytes: number }
  /** `signal` is set when the child did not end by returning or calling exit. */
  /** `endMarked`: a thread's runtime posted its end mark, so its last message is still on the way if it has not arrived. */
  /** `orphans`: the child left children running, so its Worker stays until it says `gone`. `heard`: what those write is still told. */
  | { readonly type: 'exit', readonly code: number | null, readonly signal: string | null, readonly endMarked?: true, readonly orphans?: true, readonly heard?: true, readonly saysOver?: true }
  /** `saysOver`, here and of `exit`: the Worker waits for those of the programs it ran, and then says `over`. */
  | { readonly type: 'gone', readonly saysOver?: true }
  /** A line for the console of the page that started the program (notes.ts). */
  | { readonly type: 'note', readonly level: NoteLevel, readonly text: string }
  /** The Worker of a WASIX program has nothing left to do: whoever made it ends it (end-later.ts). */
  | { readonly type: 'over' }
  /** A forked child heard that it is to leave: its code has stopped, and it waits for its programs. */
  | { readonly type: 'leaving' }
  /** A WASIX program's servers, and what of its network was refused. */
  | { readonly type: 'net-news', readonly news: NetNews }
  | { readonly type: 'failed', readonly error: WireError }
  /** An uncaught error or rejection, raw rather than a WireError: Chromium structured-clones an Error, which a worker_threads.Worker's 'error' event wants as itself, not a plain record. */
  | { readonly type: 'crash', readonly error: unknown }
  | { readonly type: 'ipc', readonly message: unknown }
  | { readonly type: 'ipc-shim', readonly message: unknown }
  | { readonly type: 'disconnect' }
  | PipeMessage
  | OriginCarried
  | PickedCall

/**
 * What `ChildProcess` (../child-process/child.ts) needs from whatever is
 * actually running its child: the real, same-process `Worker` `launch.ts`
 * makes, or a remote adapter over a child host's own port (ADR-0046,
 * ../child-process/host-client.ts) -- `ChildProcess` itself never cares
 * which. A real `Worker` already satisfies this structurally; a remote
 * adapter can too, without a cast, since neither implements the rest of
 * `Worker`'s own DOM surface.
 */
export interface WorkerLike {
  onmessage: ((event: MessageEvent<FromWorker>) => void) | null
  onerror: ((event: ErrorEvent) => void) | null
  postMessage (message: ToWorker): void
  terminate (): void
}

const INTERNAL_PREFIX = 'NODE_'

/** A message Node keeps for its own use: an object whose `cmd` is longer than `NODE_` and starts with it reaches `internalMessage` listeners, never `message` ones (cluster talks this way). */
export function isInternalMessage (message: unknown): boolean {
  if (message === null || typeof message !== 'object') return false
  const cmd = (message as { cmd?: unknown }).cmd
  return typeof cmd === 'string' && cmd.length > INTERNAL_PREFIX.length && cmd.startsWith(INTERNAL_PREFIX)
}

export function toWireError (error: unknown): WireError {
  if (typeof error !== 'object' || error === null) return { name: 'Error', message: String(error) }
  const { name, message, code, reason, errno, syscall, path, spawnargs } = error as {
    name?: unknown, message?: unknown, code?: unknown, reason?: unknown
    errno?: unknown, syscall?: unknown, path?: unknown, spawnargs?: unknown
  }
  return {
    name: typeof name === 'string' ? name : 'Error',
    message: typeof message === 'string' ? message : String(error),
    ...(typeof code === 'string' ? { code } : {}),
    ...(typeof reason === 'string' ? { reason } : {}),
    ...(typeof errno === 'number' ? { errno } : {}),
    ...(typeof syscall === 'string' ? { syscall } : {}),
    ...(typeof path === 'string' ? { path } : {}),
    ...(Array.isArray(spawnargs) ? { spawnargs: spawnargs.map(String) } : {})
  }
}