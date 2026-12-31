// When what was read from the site's store may be answered from memory again. A program sees what another writer (the
// page, another program of the site) wrote by hearing from it first: a message on stdin or a socket, a file that appears,
// a signal, a child that ended. So what was read is good only until something from outside reaches the family, or until it
// is a moment old, for a program that goes by the clock alone. The kernel's own writes are counted on the file instead
// (nodes.ts).

import { Oflags } from '../../../wasi/preview1/flags.js'
import type { Call } from '../types.js'
import { askNext } from '../../../fs/links.js'
import { othersExist } from '../../../fs/notices.js'
import { heardOutside, LIFE_MS, MAX_AGE_MS, namesTurn, news, newsSoFar, othersWere, shippedOver } from './seen.js'

export { MAX_AGE_MS }

export interface Stamp {
  readonly heard: number
  readonly changes: number
  readonly at: number
  /** What had come from outside the family by then (seen.ts). */
  readonly news: number
  /** The family's writes by then to any file, and to those that may have a second record (`changed`). */
  readonly wrote: number
  readonly strayed: number
}

export class Freshness {
  #heard = 0
  #wrote = 0
  #strayed = 0
  /** When another writer last had its turn (nodes.ts): a file opened before may have another name since, and a second record under it. */
  turned = 0
  /** Told as a program takes its turn with other writers (`takesTurn`), before the call that took it is answered. */
  onTurn: (() => void) | undefined

  /** Something from outside what a file already holds reached a program. */
  heard (): void { this.#heard++ }

  /** The family changed a file that was opened at `opened`: another open file may be the same one, and only the record of one of the two counts it. */
  changed (opened: number): void {
    this.#wrote++
    if (opened < this.turned) this.#strayed++
  }

  /** Taken as a request leaves: what is heard while it is on its way makes its answer old. */
  stamp (changes: number): Stamp {
    return { heard: this.#heard, changes, at: performance.now(), news: newsSoFar(), wrote: this.#wrote, strayed: this.#strayed }
  }

  /** The answer to the request that left at `left` is here: news to all that was read before it, and not to itself. */
  arrived (left: Stamp): Stamp {
    const alone = left.heard === this.#heard
    this.#heard++
    return alone ? { ...left, heard: this.#heard } : left
  }

  /** Nothing was heard or written since, whatever the age, of a file opened at `opened`. */
  unbroken (stamp: Stamp, changes: number, opened = Infinity): boolean {
    return stamp.heard === this.#heard && stamp.changes === changes && stamp.strayed === this.#strayed && (opened >= this.turned || stamp.wrote === this.#wrote)
  }

  holds (stamp: Stamp, changes: number, opened = Infinity): boolean {
    return this.unbroken(stamp, changes, opened) && stamp.news === newsSoFar() && performance.now() - stamp.at < MAX_AGE_MS
  }

  /**
   * The same for the first bytes of a file, asked for as it was opened (open.ts): what the store said of other files since
   * does not make them old, but where that shows another writer at work.
   */
  holdsFirst (stamp: Stamp): boolean {
    return stamp.news === newsSoFar() && performance.now() - stamp.at < LIFE_MS
  }
}

/**
 * Calls that bring a program nothing from outside: they ask what the kernel holds, or move a file's own bytes, which the
 * file tells of itself (file.ts).
 */
const QUIET: ReadonlySet<string> = new Set([
  'fd_seek', 'fd_tell', 'fd_fdstat_get', 'fd_filestat_get', 'fd_write', 'fd_pwrite', 'fd_close'
])

/**
 * Calls after which what was seen of the site's files still holds (seen.ts): they name a path or an open file, or tell of
 * the family's own processes. Any other may be how something outside reaches a program.
 */
const LOCAL: ReadonlySet<string> = new Set([
  'path_open', 'path_open2', 'path_filestat_get', 'path_filestat_set_times', 'path_create_directory', 'path_remove_directory',
  'path_unlink_file', 'path_rename', 'path_link', 'path_symlink', 'path_readlink', 'getcwd', 'chdir',
  'fd_seek', 'fd_tell', 'fd_close', 'fd_write', 'fd_pwrite', 'fd_readdir', 'fd_fdstat_get', 'fd_fdstat_set_flags',
  'fd_fdflags_get', 'fd_fdflags_set', 'fd_filestat_get', 'fd_filestat_set_size', 'fd_filestat_set_times', 'fd_prestat_get',
  'fd_prestat_dir_name', 'fd_advise', 'fd_allocate', 'fd_datasync', 'fd_sync', 'fd_dup', 'fd_dup2', 'fd_renumber', 'fd_pipe',
  'environ_get', 'environ_sizes_get', 'args_get', 'args_sizes_get', 'clock_time_get', 'clock_res_get', 'random_get',
  'proc_id', 'proc_parent', 'proc_exit', 'proc_exit2', 'proc_fork', 'proc_exec', 'proc_exec2', 'proc_exec3', 'proc_spawn',
  'proc_spawn2', 'proc_join', 'thread_id', 'thread_exit', 'callback_signal', 'proc_signals_get', 'proc_signals_sizes_get',
  'proc_exec4', 'proc_spawn3', '$fork_copy', '$fork_borrow', 'thread-spawn', 'epoll_create', 'epoll_ctl', 'fd_event'
])

/**
 * The Linux numbers of the same (core/include/bits/syscall.h): attributes, names, metadata, ids and signal masks; what a
 * thread or a process set of itself; and a socket made, bound, named or sent on, which hears of nobody.
 */
const LOCAL_NUMBERS: ReadonlySet<number> = new Set([
  5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 23, 24, 25, 32, 33, 34, 35, 36, 37, 38, 43, 44, 45, 46, 47, 48, 49, 50,
  52, 53, 54, 55, 56, 57, 62, 78, 79, 80, 81, 82, 83, 88, 134, 135, 160, 166, 172, 173, 174, 175, 176, 177, 178, 276, 291,
  157, 260, 285, 436, 437, 439, 452, 118, 119, 120, 121, 122, 123, 167, 168, 179, 198, 199, 200, 201, 204, 206, 208, 211, 261, 1000000, 10180, 10200, 10002, 10005, 10006, 10160
])

/** `fcntl` and `flock`. */
const LOCKS: ReadonlySet<number> = new Set([25, 32])
/** Changes of a name that one of several programs succeeds in: the others wait for it, as for a lock. */
const TURNS: ReadonlySet<string> = new Set(['path_create_directory', 'path_link', 'path_symlink', 'path_rename', 'path_unlink_file'])

/** How two programs that write one file take turns: by a lock, or by a name that one alone gets to make or take away. */
function takesTurn (name: string, args: readonly unknown[], errno: number): boolean {
  if (name === 'syscall') return LOCKS.has(Number(args[0]))
  if (errno !== 0) return false
  if (name === 'path_open' || name === 'path_open2') return (Number(args[4]) & Oflags.EXCL) !== 0
  return TURNS.has(name)
}

/**
 * Calls that leave every name and what `stat` says of it as they are, which is what threads were told of (../../names-known.ts): the rest of LOCAL may
 * change some, and any other call may be how a change made elsewhere is heard of.
 */
const NAMES_STAY: ReadonlySet<string> = new Set([
  'path_filestat_get', 'path_readlink', 'getcwd', 'fd_read', 'fd_pread', 'fd_seek', 'fd_tell', 'fd_close', 'fd_readdir', 'fd_fdstat_get', 'fd_fdstat_set_flags', 'fd_fdflags_get',
  'fd_fdflags_set', 'fd_filestat_get', 'fd_prestat_get', 'fd_prestat_dir_name', 'fd_event', 'fd_pipe', 'epoll_create', 'epoll_ctl', 'environ_get', 'environ_sizes_get', 'args_get', 'args_sizes_get',
  'clock_time_get', 'clock_res_get', 'random_get', 'proc_id', 'proc_parent', 'thread_id', 'thread-spawn', 'thread_exit', 'callback_signal'
])
/** `readlinkat`, `newfstatat`, `fstat`, `statx`, `faccessat2`, `prlimit64`, the ids, what a thread sets of its signals, name and processors, a line for the console, and the look at what the host has. */
const NAMES_STAY_NUMBERS: ReadonlySet<number> = new Set([78, 79, 80, 291, 439, 261, 172, 173, 174, 175, 176, 177, 178, 122, 123, 134, 135, 167, 10002, 10003, 10006, 10200, 0x4f01, 1000000])

function namesStay (name: string, args: readonly unknown[]): boolean {
  if (name === 'syscall') return NAMES_STAY_NUMBERS.has(Number(args[0]))
  if (name === 'path_open' || name === 'path_open2') return Number(args[4]) === 0 && (BigInt(args[5] as bigint) & FD_WRITE) === 0n
  return NAMES_STAY.has(name)
}
const FD_WRITE = 64n

/** Called as each call begins, and as it is answered: what it changes may be seen, or not, by another thread in between. */
export function begins (name: string, args: readonly unknown[]): void { if (!namesStay(name, args)) namesTurn.over() }

/** Called as each call is answered. A read of a regular file is quiet; one of a pipe, a socket or the terminal is not. */
export function answered (fresh: Freshness, call: Call, name: string, args: readonly unknown[], errno: number): void {
  begins(name, args)
  if (!keepsSeen(call, name, args, errno)) {
    heardOutside()
    if (!fromFamily(call, name, args)) shippedOver()
  }
  // Its turn may have come by what another program did last, and what that one made or took away before is to be found from here on.
  else if (takesTurn(name, args, errno)) {
    const others = othersExist()
    if (others) othersWere(); else news()
    if (others && name === 'syscall') askNext()
    if (others || name === 'syscall') fresh.onTurn?.()
  }
  // An open that succeeds tells the others itself (open.ts), and keeps what it saw; one that fails is news too.
  if (QUIET.has(name) || (errno === 0 && (name === 'path_open' || name === 'path_open2'))) return
  if ((name === 'fd_read' || name === 'fd_pread') && call.fds.get(args[0] as number)?.file.kind === 'file') return
  fresh.heard()
}

/**
 * Whether what a call brought may only be of the family's own doing: a wait that tells which files are ready and none of what is in them, whose arrival from
 * outside was told already (fs/outside.ts), an event counter, or a child's end.
 */
function fromFamily (call: Call, name: string, args: readonly unknown[]): boolean {
  if (name === 'epoll_wait' || name === 'proc_join') return true
  return (name === 'fd_read' || name === 'fd_pread') && call.fds.get(args[0] as number)?.file.kind === 'event'
}

function keepsSeen (call: Call, name: string, args: readonly unknown[], errno: number): boolean {
  if (LOCAL.has(name)) return true
  if (name === 'syscall') {
    const number = Number(args[0])
    // `ioctl` on a file of the site's, such as how much of it is left to read.
    return LOCAL_NUMBERS.has(number) || (number === 29 && call.fds.get(Number(args[1]))?.file.kind === 'file')
  }
  // One that ran out with nothing to tell.
  if (name === 'epoll_wait' && errno === 0) return call.memory.readU32(args[4] as number) === 0
  if (name !== 'fd_read' && name !== 'fd_pread') return false
  const kind = call.fds.get(args[0] as number)?.file.kind
  return kind === 'file' || kind === 'directory' || kind === 'pipe'
}
