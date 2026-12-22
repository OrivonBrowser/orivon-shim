// What the parts of the kernel share. One kernel runs one program a site started and every program that one starts: a
// family. It holds their processes, open files, signals and working folders, and answers the calls their threads make.
// It holds no authority: a file, a socket or a program reaches the world through the orivon.* calls and the site's own
// files its options hand it, and a process number or a signal reaches only a process of the same family.

import type { WasiFs } from '../../wasi/context.js'
import type { Filestat, GuestMemory } from '../../wasi/memory.js'
import type { Sink } from '../../wasi/stdio.js'
import type { SocketNet } from '../../wasi-p2/addresses.js'
import type { KernelChannel } from '../channel.js'
import type { Entry, GuestWorker, PlacedLibrary } from '../messages.js'
import type { ModuleInfo } from '../module-info.js'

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
  /** Opens at the lowest free number from `minimum` up. A full table fails with MFILE. */
  add (file: OpenFile, options?: { readonly closeOnExec?: boolean, readonly minimum?: number, readonly preopenName?: string }): number
  /** Opens at exactly `fd`, closing what was there. */
  set (fd: number, file: OpenFile, options?: { readonly closeOnExec?: boolean }): Promise<void>
  close (fd: number): Promise<void>
  /** Moves a descriptor, closing what was at `to`. */
  move (from: number, to: number): Promise<void>
  /** The table of a child: the same open files, each with one more descriptor. */
  copy (): DescriptorTable
  /** Closes every descriptor for good: what is added afterwards is released and fails with `Gone`. */
  closeAll (): Promise<void>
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
}

/** How a process ended: by returning or calling exit, or by a signal. */
export type ExitStatus =
  | { readonly code: number }
  | { readonly signal: number }

export interface Process extends Waitable {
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
  /** The program's memory: shared by its threads, new after an `exec`. */
  readonly memory: GuestMemory
  rawMemory: WebAssembly.Memory
  readonly threads: Map<number, Thread>
  libraries: PlacedLibrary[]
  readonly signals: ProcessSignals
  /** How many of its threads wait for a child to end: a signal from a program then goes to the children. */
  joining?: number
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
  /** The moment to stop waiting, on `performance.now()`'s clock. */
  readonly until?: number
  /** Check once and answer `undefined` rather than wait. */
  readonly once?: boolean
}

/** One call a thread makes, handed to the function that answers it. */
export interface Call {
  readonly kernel: Kernel
  readonly process: Process
  readonly thread: Thread
  /**
   * The descriptors of the program that made the call, as its memory is: a call still under way when the process execs
   * or ends finds them closed, and adds nothing to the program that came after.
   */
  readonly fds: DescriptorTable
  /** The program's memory. Never hold a view of it across an await: another thread may grow it. */
  readonly memory: GuestMemory
  /**
   * Waits until `check` answers something other than undefined, asking it now and after each change of a source. Answers
   * undefined when the time is up. A signal for the thread fails it with INTR, the end of the process stops it for good.
   */
  wait<T> (sources: Iterable<Waitable>, check: () => T | undefined, options?: WaitOptions): Promise<T | undefined>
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
  readonly fs: WasiFs
  /** Undefined where the site has no network: every socket call then fails as with no network interface. */
  readonly net: SocketNet | undefined
  readonly createWorker: () => GuestWorker
  /** The bytes the site serves at an absolute path, or undefined where it serves none. */
  readonly fetchFile: (path: string) => Promise<Uint8Array | undefined>
  readonly input: InputSource
  readonly output: Sink
  readonly errors: Sink
  /** Set when the site shows the program in a terminal: descriptors 0, 1 and 2 are then that terminal. */
  readonly terminal: TerminalSize | undefined
  /** The number the site knows the program by. */
  readonly pid: number
  /** The WebAssembly namespace to compile with: a test passes one with the features its engine keeps behind a flag. */
  readonly wasm: typeof WebAssembly
  /** Hears each call a thread makes, with its arguments and what it answered: for finding out what a program did. */
  readonly trace?: (line: string) => void
}

export interface NewProcess {
  readonly program: Program
  readonly args: readonly string[]
  readonly env: readonly string[]
  readonly cwd: string
  readonly fds: DescriptorTable
  readonly parent: Process | undefined
  readonly ignoredSignals?: ReadonlySet<number>
  /** Given by `fork`: a copy of the parent's memory, and where the child goes on. A new memory and `main` otherwise. */
  readonly memory?: WebAssembly.Memory
  readonly entry?: Entry
  /** A child that has no thread of its own until it starts a program (vfork): another thread answers for it meanwhile. */
  readonly threadless?: boolean
}

export interface Kernel {
  readonly options: KernelOptions
  readonly processes: ReadonlyMap<number, Process>
  /** Starts a process. Past the most a family may have, fails with AGAIN. */
  startProcess (start: NewProcess): Process
  /** Starts a thread of a process. Past the most a family may have, fails with AGAIN. */
  startThread (process: Process, entry: Entry): Thread
  /** Ends one thread; the last one to end takes the process with it, with code 0. */
  endThread (thread: Thread): void
  /** Ends a process and its threads. Its files close, its children lose their parent, its parent hears of it. */
  endProcess (process: Process, status: ExitStatus): void
  /** Takes an ended child out of the family once its parent has read how it ended. */
  collect (process: Process): void
  /** `exec`: the same process, number, folder and files (less those marked close-on-exec) with another program in a new memory. */
  replaceProgram (process: Process, program: Program, args: readonly string[], env: readonly string[]): Promise<void>
  /** Sends a signal to a process, or to one thread of it: as `kill` and `pthread_kill`. 0 only asks whether it is there. */
  sendSignal (process: Process, signal: number, thread?: Thread): void
  /** Finds a program by path or, with `searchPath`, by name in those folders. Fails with NOENT, ACCES or NOEXEC. */
  loadProgram (name: string, options: { readonly cwd: string, readonly searchPath?: string | undefined, readonly args: readonly string[], readonly call?: Call | undefined }): Promise<{ readonly program: Program, readonly args: readonly string[] }>
}
