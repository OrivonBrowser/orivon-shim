// When what was read from the site's store may be answered from memory again. A program sees what another writer (the
// page, another program of the site) wrote by hearing from it first: a message on stdin or a socket, a file that appears,
// a signal, a child that ended. So what was read is good only until something from outside reaches the family, or until it
// is a moment old, for a program that goes by the clock alone. The kernel's own writes are counted on the file instead
// (nodes.ts).

import type { Call } from '../types.js'
import { heardOutside, MAX_AGE_MS } from './seen.js'

export { MAX_AGE_MS }

export interface Stamp {
  readonly heard: number
  readonly changes: number
  readonly at: number
}

export class Freshness {
  #heard = 0

  /** Something from outside what a file already holds reached a program. */
  heard (): void { this.#heard++ }

  /** Taken as a request leaves: what is heard while it is on its way makes its answer old. */
  stamp (changes: number): Stamp {
    return { heard: this.#heard, changes, at: performance.now() }
  }

  /** The answer to the request that left at `left` is here: news to all that was read before it, and not to itself. */
  arrived (left: Stamp): Stamp {
    const alone = left.heard === this.#heard
    this.#heard++
    return alone ? { ...left, heard: this.#heard } : left
  }

  /** Nothing was heard or written since, whatever the age. */
  unbroken (stamp: Stamp, changes: number): boolean {
    return stamp.heard === this.#heard && stamp.changes === changes
  }

  holds (stamp: Stamp, changes: number): boolean {
    return this.unbroken(stamp, changes) && performance.now() - stamp.at < MAX_AGE_MS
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
  'proc_exec4', 'proc_spawn3', '$fork_copy', '$fork_borrow'
])

/** The Linux numbers of the same (core/include/bits/syscall.h): attributes, names, metadata, ids and signal masks. */
const LOCAL_NUMBERS: ReadonlySet<number> = new Set([
  5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 23, 24, 25, 32, 33, 34, 35, 36, 37, 38, 43, 44, 45, 46, 47, 48, 49, 50,
  52, 53, 54, 55, 56, 57, 62, 78, 79, 80, 81, 82, 83, 88, 134, 135, 160, 166, 172, 173, 174, 175, 176, 177, 178, 276, 291,
  157, 260, 285, 436, 437, 439, 452, 10002, 10005, 10006, 10160
])

/** Called as each call is answered. A read of a regular file is quiet; one of a pipe, a socket or the terminal is not. */
export function answered (fresh: Freshness, call: Call, name: string, args: readonly unknown[], errno: number): void {
  if (!keepsSeen(call, name, args)) heardOutside()
  // An open that succeeds tells the others itself (open.ts), and keeps what it saw; one that fails is news too.
  if (QUIET.has(name) || (errno === 0 && (name === 'path_open' || name === 'path_open2'))) return
  if ((name === 'fd_read' || name === 'fd_pread') && call.fds.get(args[0] as number)?.file.kind === 'file') return
  fresh.heard()
}

function keepsSeen (call: Call, name: string, args: readonly unknown[]): boolean {
  if (LOCAL.has(name)) return true
  if (name === 'syscall') return LOCAL_NUMBERS.has(Number(args[0]))
  if (name !== 'fd_read' && name !== 'fd_pread') return false
  const kind = call.fds.get(args[0] as number)?.file.kind
  return kind === 'file' || kind === 'directory' || kind === 'pipe'
}
