// Small writes joined on their way to the site's store. A program that writes a file a byte at a time (streams
// without a buffer) would otherwise wait for one call to the page for each byte. A write here is answered at once, and goes
// to the store with those that come right after it in the same place.
//
// What a tab closed in the middle leaves stays what it was: the files as some earlier moment of the program had them, as
// if the program had been killed then. For that the writes of the whole family reach the store in the order they were made,
// a run at a time, and nothing the program does that anyone else could notice (a message, another file made, moved or
// synced, its end) is begun before all it wrote is there: the kernel waits for `flush()` before every call but the ones
// `KEEPS` names. A write the store refuses is told by the next call that writes, syncs, cuts or closes the file, as a
// network disk of Linux does.


/** The largest write that may wait for others, and the most one run holds. */
export const SMALL = 1024
const RUN_BYTES = 1 << 16
/** How long a run waits for the next write. */
const WAIT_MS = 5
/** Bytes and runs on their way past which a write waits as it always did. */
const MOST_BYTES = 1 << 20
const MOST_RUNS = 64

/** Writes `data` at `offset`; rejects with what the store answered. */
type Send = (offset: number, data: Uint8Array) => Promise<void>

interface Run {
  /** The open file it goes through: a run is of one. */
  readonly file: object
  readonly send: Send
  readonly from: number
  data: Uint8Array
  length: number
}

/**
 * Calls that show nobody outside the family anything, and need nothing the store has: whatever is not here waits for the
 * writes. A read, a write or an `fstat` of a file sees to it itself (file.ts).
 */
const KEEPS: ReadonlySet<string> = new Set([
  'fd_seek', 'fd_tell', 'fd_fdstat_get', 'fd_filestat_get', 'fd_fdflags_get', 'fd_prestat_get', 'fd_prestat_dir_name', 'clock_time_get', 'clock_res_get',
  'random_get', 'epoll_wait', 'poll_oneoff', 'futex_wait', 'futex_wake', 'futex_wake_all', 'thread_id', 'thread_sleep', 'sched_yield', '$yield', '$clock', 'thread-spawn', 'thread_exit',
  'proc_id', 'proc_parent', 'environ_get', 'environ_sizes_get', 'args_get', 'args_sizes_get', 'getcwd', 'proc_signals_get', 'proc_signals_sizes_get', 'callback_signal'
])
/** The same by Linux number: `fstat`, the signal mask, `uname`, resource use and limits, `sysinfo`, thread names, scheduling. */
const KEEPS_NUMBERS: ReadonlySet<number> = new Set([80, 115, 118, 119, 120, 121, 122, 123, 135, 160, 165, 167, 172, 173, 174, 175, 176, 177, 178, 179, 198, 261, 10002, 10005, 10006])

export class LateWrites {
  #run: Run | undefined
  #sent: Promise<void> = Promise.resolve()
  #timer: ReturnType<typeof setTimeout> | undefined
  #runs = 0
  #bytes = 0
  /** Hears when there is something that is not in the store yet, and when there is nothing any more. */
  told: ((pending: boolean) => void) | undefined

  /** Whether anything written is not in the store yet. */
  get pending (): boolean { return this.#runs > 0 }

  /** Whether the call has to wait for `flush()`. `kind` answers what a descriptor is. */
  holdsBack (name: string, args: readonly unknown[], kind: (fd: number) => string | undefined): boolean {
    if (!this.pending || KEEPS.has(name)) return false
    if (name === 'syscall') return !KEEPS_NUMBERS.has(Number(args[0]))
    if (name === 'fd_read' || name === 'fd_pread') return false
    return !((name === 'fd_write' || name === 'fd_pwrite') && kind(args[0] as number) === 'file')
  }

  /** Takes the bytes to write later, `begins` told where they open a run that `send` ends. False where too much waits already: the caller flushes, and writes itself. */
  take (file: object, offset: number, data: Uint8Array, send: Send, begins: () => void): boolean {
    const run = this.#run
    if (run !== undefined && run.file === file && offset >= run.from && offset <= run.from + run.length && offset + data.length <= run.from + RUN_BYTES) {
      const at = offset - run.from
      if (at + data.length > run.data.length) {
        const wider = new Uint8Array(Math.min(RUN_BYTES, Math.max(run.data.length * 4, at + data.length)))
        wider.set(run.data.subarray(0, run.length))
        run.data = wider
      }
      run.data.set(data, at)
      this.#bytes += Math.max(0, at + data.length - run.length)
      run.length = Math.max(run.length, at + data.length)
      return true
    }
    this.#dispatch()
    if (this.#runs >= MOST_RUNS || this.#bytes >= MOST_BYTES) return false
    const held = new Uint8Array(Math.max(256, data.length))
    held.set(data)
    this.#run = { file, send, from: offset, data: held, length: data.length }
    begins()
    if (this.#runs++ === 0) this.told?.(true)
    this.#bytes += data.length
    this.#timer ??= setTimeout(() => { this.#timer = undefined; this.#dispatch() }, WAIT_MS)
    return true
  }

  /** Whether a write there goes on in the run that waits. */
  continues (file: object, offset: number): boolean {
    const run = this.#run
    return run?.file === file && offset >= run.from && offset <= run.from + run.length
  }

  #dispatch (): void {
    const run = this.#run
    if (run === undefined) return
    this.#run = undefined
    if (this.#timer !== undefined) { clearTimeout(this.#timer); this.#timer = undefined }
    // One after the other: the browser may do two calls it was given at once in either order.
    this.#sent = this.#sent.then(async () => { await run.send(run.from, run.data.subarray(0, run.length)) }).catch(() => {}).then(() => {
      if (--this.#runs === 0) this.told?.(false)
      this.#bytes -= run.length
    })
  }

  /** Resolves once all that was written before is in the store, or was refused; not later writes, which another thread may make without an end. */
  async flush (): Promise<void> {
    this.#dispatch()
    await this.#sent
  }
}
