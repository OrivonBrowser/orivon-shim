// What the parts of the kernel share. One kernel runs one program a site started and every program that one starts: a
// family. It holds their processes, open files, signals and working folders, and answers the calls their threads make.
// It holds no authority: a file, a socket or a program reaches the world through the orivon.* calls and the site's own
// files its options hand it, and a process number or a signal reaches only a process of the same family.

import type { Ahead, SharedReads } from '../shared-reads.js'
import type { Resources } from './limits.js'
import type { Copies } from './shared/copies.js'
import type { Followed } from './shared/followed.js'
import type { CpuTimes } from '../cpu-time.js'
import type { StoreFs } from '../../fs/link-store.js'
import type { Filestat, GuestMemory } from '../../wasi/memory.js'
import type { Sink } from '../../wasi/stdio.js'
import type { SocketNet } from '../../wasi-p2/addresses.js'
import type { KernelChannel } from '../channel.js'
import type { Entry, GuestWorker, PlacedLibrary } from '../messages.js'
import type { ModuleInfo } from '../module-info.js'
import type { PageDevice } from './input/protocol.js'
import type { PageSocket } from './sockets/page-protocol.js'
import type { NetNews } from './sockets/server-news.js'
import type { SignalInfo } from './signal-state.js'
import type { Brought } from './vfs/made/brought.js'
import type { Origin } from './vfs/made/opened.js'
import type { Machine } from './vfs/made/machine.js'

// ---- What a call may wait for ------------------------------------------------------------------------------------

/** Something whose state changes: a pipe, a socket, a process, the terminal. */
export interface Waitable {
  /** Calls `listener` after each change, until the function it returns is called. */
  onChange (listener: () => void): () => void
}

/** What an open file would do with a read or a write now; `poll`, `select` and `epoll` are answered from it. */
export interface Readiness {
  /** A read would not wait: there are bytes, a connection to accept, or the end of input. */
  readonly readable: boolean
  /** A write would not wait. */
  readonly writable: boolean
  /** The other end is gone. */
  readonly hangup: boolean
  /** An errno a read or a write would report, or 0. */
  readonly error: number
  /** Bytes a read could take at once, where that is known. */
  readonly available: number
  /** Rises each time new input or new room arrives, so an edge-triggered `epoll` tells a new event from an old one. */
  readonly inputEdge: number
  readonly outputEdge: number
  /** The other end will send no more, though it may still read: EPOLLRDHUP. */
  readonly readClosed?: boolean
  /** An exceptional condition, such as data sent out of band: POLLPRI, and `select`'s third set. */
  readonly priority?: boolean
}

// ---- Open files ----------------------------------------------------------------------------------------------------

/**
 * One open file: what `open`, `pipe`, `socket` or `eventfd` made, shared by every descriptor that is a copy of it, in
 * this process or in a child. The descriptor table counts them, and calls `release` when the last one is closed.
 */
export interface OpenFile extends Waitable {
  readonly kind: 'file' | 'directory' | 'stream' | 'pipe' | 'socket' | 'event' | 'epoll' | 'device' | 'terminal'
  /** preview1's filetype, as `fd_fdstat_get` and `fd_filestat_get` report it. */
  readonly filetype: number
  /** preview1's fdflags (append, non-blocking, synchronous writes): of the open file, so every copy sees a change. */
  flags: number
  readonly rights: { readonly base: bigint, readonly inheriting: bigint }
  readiness (): Readiness
  /** At most `max` bytes; an empty array is the end. Waits unless the file is non-blocking, and then fails with AGAIN. */
  read (call: Call, max: number): Promise<Uint8Array>
  /** How many bytes were taken. */
  write (call: Call, data: Uint8Array): Promise<number>
  /** A write that reads the program's memory a piece at a time, so that the kernel never holds all of a long one. */
  writeFrom? (call: Call, length: number, slice: (from: number, to: number) => Uint8Array): Promise<number>
  /** What the kernel says itself on the file, for whoever reads it: it needs no thread to wait for it. */
  post? (data: Uint8Array): Promise<void>
  /** Hands over what was posted and not yet sent, without waiting: the family is over. */
  flush? (): void
  stat (call: Call): Promise<Filestat>
  /**
   * `ioctl` requests only this kind of file has, the argument as the program passed it (a pointer, or a number). Undefined:
   * not one of them, so the requests every file has are tried, and then it is ENOTTY.
   */
  ioctl? (call: Call, request: number, argument: number): number | Promise<number | undefined> | undefined
  /** Opened with O_PATH: it names and is never read or written, which is EBADF. */
  readonly pathOnly?: true
  /** An event, timer, signal, inotify or epoll descriptor: Linux takes a seek in it, moves nothing and answers 0. */
  readonly seeksNowhere?: true
  /** Settles once the calls under way on the file are done, or have had their time; undefined where there are none. */
  settled? (): Promise<void> | undefined
  /** It says through `onChange` whenever it may have become ready, so an epoll need not ask it at every wait. */
  readonly tellsAll?: true
  /** Its place among the files a program's threads do something with by themselves (shared-reads.ts). */
  placeIn? (reads: SharedReads): number | undefined
  /** Offers the program's threads all there is to read, for the next read to take without a call; undefined where the kernel is to be asked. */
  ahead? (reads: SharedReads, most: number): Ahead | undefined
  release (): void | Promise<void>
}

export interface Descriptor {
  readonly file: OpenFile
  /** `FD_CLOEXEC`: of this descriptor alone. */
  closeOnExec: boolean
  /** Set on a folder the program starts with: the name `fd_prestat_dir_name` reports. */
  readonly preopenName?: string
  /** What `fd_fdstat_set_rights` left of the file's rights, for this descriptor alone. */
  rights?: { readonly base: bigint, readonly inheriting: bigint }
}

/** A folder a program started with, by the number it keeps. */
export interface Preopen {
  /** The name `fd_prestat_dir_name` reports. */
  readonly name: string
  readonly file: OpenFile
}

export interface DescriptorTable {
  /** By number, still there when the program has put something else on the number or closed that. */
  readonly preopens: ReadonlyMap<number, Preopen>
  get (fd: number): Descriptor | undefined
  /** The descriptor, or a failure with BADF. */
  need (fd: number): Descriptor
  /** Fails with MFILE where no number is free: asked before something is taken that cannot be put back. */
  checkRoom (): void
  /** Opens at the lowest free number from `minimum` up. A full table fails with MFILE. */
  add (file: OpenFile, options?: { readonly closeOnExec?: boolean, readonly minimum?: number, readonly preopenName?: string }): number
  /** Opens at exactly `fd`, closing what was there. */
  set (fd: number, file: OpenFile, options?: { readonly closeOnExec?: boolean }): Promise<void>
  /** What is left to be done is a promise: closing a file that only a program read is not waited for. */
  close (fd: number): void | Promise<void>
  /** Moves a descriptor, closing what was at `to`. */
  move (from: number, to: number): Promise<void>
  /** The table of a child: the same open files, each with one more descriptor. */
  copy (): DescriptorTable
  /** Told of each descriptor taken out of the table, with the table, and handed on to the table's copies. */
  onClosed?: ((table: DescriptorTable, file: OpenFile) => void) | undefined
  /** What the program's threads read by themselves; not handed on to copies of the table (shared-reads.ts): `tellIn` sets it. */
  reads?: SharedReads | undefined
  tellIn (reads: SharedReads): void
  /** Has the program's threads read the open files of `node` by themselves, now that there is a copy of it (vfs/thread-copies.ts). */
  shareAll (node: object): void
  /** RLIMIT_NOFILE's soft value: the first number that may not be opened. */
  limit: number
  /** Closes every descriptor for good: what is added afterwards is released and fails with `Gone`. */
  closeAll (): Promise<void>
  /** Moves the folders a program started with out of its sight, for a library that asks. */
  hideFolders (): void
  closeForExec (): Promise<void>
  entries (): Iterable<readonly [number, Descriptor]>
}

// ---- Processes and threads ------------------------------------------------------------------------------------------

export interface Program {
  /** The path it was found at, as the program itself would write it. */
  readonly path: string
  readonly module: WebAssembly.Module
  readonly info: ModuleInfo
  /** The module's own bytes: a library loader and a signature reader go back to them. */
  readonly bytes: Uint8Array
  /** Their digest: a thread that has compiled a library does not ask for its bytes again. */
  readonly contents?: string | undefined
  /** The file at `path`, links followed: what `/proc/self/exe` leads to and `$ORIGIN` is taken from, as on Linux (vfs/started-from.ts). */
  readonly origin?: Origin
  /** A script's path, where this is its interpreter: the process goes by the script's name. */
  readonly script?: string
}

/** How a process ended: by returning or calling exit, or by a signal. */
export type ExitStatus =
  | { readonly code: number }
  | { readonly signal: number }

/** Who a process runs as: the real, effective and saved ids, and the supplementary groups. */
export interface Credentials {
  uid: number
  euid: number
  suid: number
  gid: number
  egid: number
  sgid: number
  groups: readonly number[]
}

export interface Process extends Waitable {
  /** Tells whoever waits on this process to look again. */
  changed (): void
  /** When its program began, in ms since the epoch. */
  readonly startedAt: number
  /** What its threads have used of the processor (`../cpu-time.ts`). */
  readonly cpu: CpuTimes
  /** What `clock_time_set` added to each clock. */
  readonly clockOffsets: SharedArrayBuffer
  readonly pid: number
  /** Undefined once the parent is gone, and for the program the site started. */
  parent: Process | undefined
  readonly children: Set<Process>
  program: Program
  args: readonly string[]
  /** `KEY=value`, in order. */
  env: readonly string[]
  /** An absolute path as the program writes it. */
  cwd: string
  fds: DescriptorTable
  /** A child starts with a copy of its parent's, as with `umask`; `exec` keeps both, and the session and group. */
  readonly credentials: Credentials
  umask: number
  /** The session and process group it is in, by their leaders' numbers (jobs/ moves it). */
  readonly session: number
  readonly group: number
  /** The program's memory: shared by its threads, new after an `exec`. */
  readonly memory: GuestMemory
  rawMemory: WebAssembly.Memory
  readonly threads: Map<number, Thread>
  libraries: PlacedLibrary[]
  readonly signals: ProcessSignals
  /** The files its C library maps as copies in its memory, once it has asked for one. */
  copies?: Copies | undefined
  /** The same, as a library that says what it maps tells of them. */
  followed?: Followed | undefined
  /** Set when it has ended; it stays in the parent's `children` until the parent collects it. */
  status: ExitStatus | undefined
  /** Runs when the process ends or is replaced, before its files are closed: state a part of the kernel keeps for the process goes here. */
  readonly cleanups: Set<() => void>
}

export interface ProcessSignals {
  /** The program told the kernel it handles signals itself (`callback_signal`). */
  handled: boolean
  /** Signals the program starts with ignored, as its parent asked. */
  ignored: ReadonlySet<number>
}

export interface Thread extends Waitable {
  readonly tid: number
  readonly process: Process
  readonly channel: KernelChannel
  readonly worker: GuestWorker
  readonly entry: Entry
  ended: boolean
  /** Set while a child that has no thread of its own runs on this one (vfork): the calls it makes are that child's. */
  borrowed?: Process | undefined
  /** It waits in a call or on a futex, so it takes a signal at once; a thread that computes takes one at its next call. */
  readonly waiting: boolean
  /** Ends the call the thread waits in, if it waits in one, with INTR; true when there was one. */
  interrupt (): boolean
}

// ---- Calls ------------------------------------------------------------------------------------------------------------

export interface WaitOptions {
  /** The moment to stop waiting, on `performance.now()`'s clock; a function where it moves with the computer's clock, asked now and then. */
  readonly until?: number | (() => number)
  /** Check once and answer `undefined` rather than wait. */
  readonly once?: boolean
  /** A line for each thing waited for that is there already, or not yet, for a report of a stalled program. */
  readonly describe?: () => readonly string[]
}

/** Who waits for an open file: a thread in a call, or whoever runs the kernel, who has no thread, no descriptors and no memory. */
export interface Caller {
  readonly kernel: Kernel
  readonly process: Process
  readonly thread?: Thread
  /**
   * Waits until `check` answers something other than undefined, asking it now and after each change of a source. Answers
   * undefined when the time is up. A signal for the thread fails it with INTR, the end of the process stops it for good.
   */
  wait<T> (sources: Iterable<Waitable>, check: () => T | undefined, options?: WaitOptions): Promise<T | undefined>
}

/** One call a thread makes, handed to the function that answers it. */
export interface Call extends Caller {
  readonly thread: Thread
  /**
   * The descriptors of the program that made the call, as its memory is: a call still under way when the process execs
   * or ends finds them closed, and adds nothing to the program that came after.
   */
  readonly fds: DescriptorTable
  /** The program's memory. Never hold a view of it across an await: another thread may grow it. */
  readonly memory: GuestMemory
}

/**
 * Answers one imported function: the errno to return. Throwing a PathError (../../wasi/fds.ts) returns its errno; an
 * orivon.* rejection returns the errno it maps to; NEVER leaves the thread without an answer, for a call that ends it.
 */
export type CallFunction = (call: Call, ...args: never[]) => number | typeof NEVER | Promise<number | typeof NEVER>
export type CallFamily = Readonly<Record<string, CallFunction>>
export const NEVER = Symbol('no answer: the thread that asked is gone')

// ---- The kernel -------------------------------------------------------------------------------------------------------

export interface TerminalSize { readonly columns: number, readonly rows: number }

/** The input a site writes to a program: chunks until it ends the stream. */
export interface InputSource extends Waitable {
  /** Bytes that are waiting. */
  readonly available: number
  readonly ended: boolean
  /** Takes at most `max` of them, none when there are none. */
  take (max: number): Uint8Array
}

export interface KernelOptions {
  /** The site's files: what the programs ask of them, and what the store of links, modes and times asks beside that. */
  readonly fs: StoreFs
  /** Undefined where the site has no network: every socket call then fails as with no network interface. */
  readonly net: SocketNet | undefined
  /** Hears of the TCP servers of the family, and of what of its network was refused. */
  readonly netNews?: ((news: NetNews) => void) | undefined
  /** Unix socket paths the page serves (sockets/page-server.ts). */
  readonly sockets?: readonly PageSocket[] | undefined
  /** Input devices the page serves (input/page-device.ts). */
  readonly devices?: readonly PageDevice[] | undefined
  readonly createWorker: () => GuestWorker
  /** The bytes of stack a program's calls can use here, told as RLIMIT_STACK; where not given, what a page's engine holds. */
  readonly stackLimit?: bigint
  /** The bytes the site serves at an absolute path, or undefined where it serves none. */
  readonly fetchFile: (path: string) => Promise<Uint8Array | undefined>
  /** The files the program brings outside the site's own folder. */
  readonly brought?: Brought | undefined
  /** One of the files this package carries (programs/packaged.ts), compressed as it is or not, or undefined where the site does not serve it. */
  readonly packagedFile?: ((file: string) => Promise<Uint8Array | undefined>) | undefined
  readonly input: InputSource
  /** Hands the site a piece of what the programs write, a buffer of its own; done once the site has taken it. */
  readonly output: Sink
  readonly errors: Sink
  /** Hears that no program holds descriptor 1's or 2's stream any more: nothing comes after. Never of a terminal. */
  readonly outputEnded?: ((stream: 'stdout' | 'stderr') => void) | undefined
  /** Hears that no program holds descriptor 0's stream any more: what the site still sends nobody reads. Never of a terminal. */
  readonly inputEnded?: (() => void) | undefined
  /** Set when the site shows the program in a terminal: descriptors 0, 1 and 2 are then that terminal. */
  readonly terminal: TerminalSize | undefined
  /** Hears of the changes made to the site's files outside this family, by path below the root; returns what stops it. */
  readonly watch?: ((listener: (path: string, kind: 'rename' | 'change' | 'attrib') => void) => () => void) | undefined
  /** The processors the page says there are; `navigator.hardwareConcurrency` where not given. */
  readonly processors?: number
  /** What the computer is, where not to be read from the page. */
  readonly machine?: Partial<Machine>
  /** When the computer is taken to have started, in ms since the epoch: a second before the kernel where not given. */
  readonly started?: number | undefined
  /** The number the site knows the program by. */
  readonly pid: number
  /** The number of the page or child that started it, which its `getppid` answers. */
  readonly parentPid?: number
  /** The WebAssembly namespace to compile with: a test passes one with the features its engine keeps behind a flag. */
  readonly wasm: typeof WebAssembly
  /** The family's calls through a pointer of another type are run, not trapped (`../call-casts.ts`). */
  readonly casts?: boolean
  /** The family's reads and writes near address 0 are SIGSEGV (`../arena/null-checks.ts`). */
  readonly nullChecks?: boolean
  /** Every program's loops look for signals, or none's (`../preempt-checks.ts`); unsaid, those of one that arms timers. */
  readonly preempt?: boolean | undefined
  /** The origin's Web Locks, which a file's locks are held under; `navigator.locks` where not given. */
  readonly locks?: Pick<LockManager, 'request'>
  /** Set where the program starts with a two-way stream to the page at descriptor 3 (ipc.ts). */
  readonly ipc?: boolean
  /** What the family may hold, as the page read it from the site's grants (./limits.ts). */
  readonly resources?: Resources
  /** What `navigator.storage.estimate()` says of the site's room, for `statfs`; the page's own where not given. */
  readonly storage?: () => Promise<{ quota?: number, usage?: number } | undefined>
  /** How often what is stored in a mapped file reaches the file by itself; once a second where not given: a test has it come oftener. */
  readonly writeBackMs?: number
  /** Hears each call a thread makes, with its arguments and what it answered: for finding out what a program did. */
  readonly trace?: (line: string) => void
  /** Takes the report of a stalled family (`ORIVON_WASIX_STALL`); the console without it. */
  readonly stalled?: ((report: string) => void) | undefined
  /** Hears the name of each call a thread makes, by its number where Linux has one: for finding out what a program's time went on. */
  readonly counted?: (name: string) => void
}

export interface NewProcess {
  readonly program: Program
  readonly args: readonly string[]
  readonly env: readonly string[]
  readonly cwd: string
  readonly fds: DescriptorTable
  readonly parent: Process | undefined
  readonly ignoredSignals?: ReadonlySet<number>
  /** A memory made for this process beforehand, where the caller had to wait for one. */
  readonly fresh?: WebAssembly.Memory
  /** Runs on the new process before its thread does, whose first call may be served as soon as it runs. */
  readonly prepare?: ((child: Process) => void) | undefined
  /** Given by `fork`: a copy of the parent's memory, and where the child goes on. A new memory and `main` otherwise. */
  readonly memory?: WebAssembly.Memory
  readonly entry?: Entry
  /** The libraries the parent had loaded, for a copy's first thread. */
  readonly libraries?: PlacedLibrary[] | undefined
  /** A child that has no thread of its own until it starts a program (vfork): another thread answers for it meanwhile. */
  readonly threadless?: boolean
}

export interface Kernel {
  readonly options: KernelOptions
  /** What the family may hold now: the start's `resources`, or what `allow` gave since. Read at each use, never kept. */
  readonly resources: Resources
  readonly processes: ReadonlyMap<number, Process>
  /** The family's process group, numbered by its first program. */
  readonly group: number
  /** Starts a process. Past the most a family may have, fails with AGAIN. */
  startProcess (start: NewProcess): Process
  /** What `make` returns, tried again after ended programs' memories are collected where it throws. */
  withMemory (make: () => WebAssembly.Memory, pages: number): Promise<WebAssembly.Memory>
  /**
   * Whether the family waits for what only the browser can do, a thread but `but` of it: a Worker that has yet to run its thread, or
   * an answer of the site's. `progress` changes when some of it is done.
   */
  owed (but: Thread): boolean
  /** Held while threads wait for some milliseconds at a time. */
  readonly fineClock: { hold: () => void }
  readonly progress: Waitable
  /** Whether the page is about to have room it has not now: Workers of programs that ended are not gone yet. */
  readonly roomSoon: boolean
  /** Starts a thread of a process. Past the most a family may have, fails with AGAIN. */
  startThread (process: Process, entry: Entry): Thread
  /** Ends one thread; the last one to end takes the process with it, with code 0. */
  endThread (thread: Thread): void
  /** Ends a process and its threads. Its files close, its children lose their parent, its parent hears of it. */
  endProcess (process: Process, status: ExitStatus): void
  /** Runs `work` once no stopped thread of `process` can still be running its code; at once where none can. */
  whenStopped (process: Process, work: () => void): void
  /** Takes an ended child out of the family once its parent has read how it ended. */
  collect (process: Process): void
  /** `exec`: the same process, number, folder and files (less those marked close-on-exec) with another program in a new memory. */
  replaceProgram (process: Process, program: Program, args: readonly string[], env: readonly string[], caller?: Thread): Promise<void>
  /** A thread that goes on in another build of its program, over the same memory and from a saved stack. */
  rebuildThread (thread: Thread, program: Program, entry: Entry): void
  /** Sends a signal to a process, or to one thread of it: as `kill` and `pthread_kill`. 0 only asks whether it is there. */
  sendSignal (process: Process, signal: number, thread?: Thread, info?: SignalInfo): void
  /** Finds a program by path or, with `searchPath`, by name in those folders. Fails with NOENT, ACCES or NOEXEC. */
  loadProgram (name: string, options: { readonly cwd: string, readonly searchPath?: string | undefined, readonly args: readonly string[], readonly call?: Call | undefined, readonly library?: boolean | undefined, readonly shares?: boolean | undefined }): Promise<{ readonly program: Program, readonly args: readonly string[] }>
}
