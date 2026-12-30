// The site's input and output as open files: stdin read from an `InputSource`, stdout and stderr written to a `Sink`
// (site-output.ts), which holds a pipe's worth, so that a slow reader slows the program. They are a program's pipes: no
// terminal, and a "named pipe" to libuv.

import type { Filestat } from '../../wasi/memory.js'
import type { Sink } from '../../wasi/stdio.js'
import { msToNs } from '../../wasi/time.js'
import { anonymousInode } from './anonymous.js'
import { Changes } from './changes.js'
import { E, fail } from './errno.js'
import { type Order, SiteOutput } from './site-output.js'
import type { Call, InputSource, OpenFile, Readiness } from './types.js'

/** preview1's fdflags. */
export const FDFLAG_APPEND = 1
export const FDFLAG_NONBLOCK = 4

export const RIGHT_FD_READ = 1n << 1n
export const RIGHT_FD_WRITE = 1n << 6n

/** preview1's filetype of a stream socket, which the C library asks of the other end for nothing but its type. */
const SOCKET_STREAM = 6

/** What stdin, stdout and stderr may do: no seek and no tell. */
const INPUT_RIGHTS = 0x820009bn
const OUTPUT_RIGHTS = 0x82000d9n

const NOTHING = { hangup: false, error: 0, available: 0, outputEdge: 0, inputEdge: 0 }

abstract class Stream extends Changes implements OpenFile {
  readonly kind = 'stream' as const
  readonly filetype = SOCKET_STREAM
  flags: number
  readonly rights: { readonly base: bigint, readonly inheriting: bigint }

  constructor (flags: number, rights: bigint) {
    super()
    this.flags = flags
    this.rights = { base: rights, inheriting: 0n }
  }

  abstract readiness (): Readiness
  abstract read (call: Call, max: number): Promise<Uint8Array>
  abstract write (call: Call, data: Uint8Array): Promise<number>

  async stat (): Promise<Filestat> {
    return { ino: anonymousInode(this), filetype: this.filetype, size: 0n, mtimNs: msToNs(Date.now()) }
  }

  release (): void {}
}

export class InputStream extends Stream {
  readonly #source: InputSource
  #edge = 0
  #stop: () => void

  constructor (source: InputSource) {
    super(0, INPUT_RIGHTS)
    this.#source = source
    this.#stop = source.onChange(() => { this.#edge++; this.changed() })
  }

  readiness (): Readiness {
    const { available, ended } = this.#source
    return { ...NOTHING, readable: available > 0 || ended, writable: false, hangup: ended, available, inputEdge: this.#edge }
  }

  async read (call: Call, max: number): Promise<Uint8Array> {
    if (max === 0) return new Uint8Array(0)
    const taken = await call.wait([this], () => {
      if (this.#source.available > 0) return this.#source.take(max)
      if (this.#source.ended) return new Uint8Array(0)
      if ((this.flags & FDFLAG_NONBLOCK) !== 0) throw fail(E.AGAIN)
      return undefined
    })
    return taken as Uint8Array
  }

  async write (): Promise<number> {
    throw fail(E.BADF)
  }

  override release (): void {
    this.#stop()
  }
}

const SIGPIPE = 13

export class OutputStream extends Stream {
  readonly #out: SiteOutput
  readonly #stop: () => void

  constructor (sink: Sink, order?: Order) {
    super(FDFLAG_APPEND, OUTPUT_RIGHTS)
    this.#out = new SiteOutput(sink, order)
    this.#stop = this.#out.onChange(() => { this.changed() })
  }

  readiness (): Readiness {
    const { hasRoom, broken, outputEdge } = this.#out
    return { ...NOTHING, readable: false, writable: hasRoom, hangup: broken, error: broken ? E.PIPE : 0, outputEdge }
  }

  /** The site closed its end: the next write is told so by SIGPIPE and EPIPE, as at any pipe nobody reads. */
  breakOff (): void {
    this.#out.breakOff()
  }

  async read (): Promise<Uint8Array> {
    throw fail(E.BADF)
  }

  async write (call: Call, data: Uint8Array): Promise<number> {
    return await this.writeFrom(call, data.length, (from, to) => data.subarray(from, to))
  }

  async writeFrom (call: Call, length: number, slice: (from: number, to: number) => Uint8Array): Promise<number> {
    try {
      return await this.#out.write(call, length, slice, undefined, (this.flags & FDFLAG_NONBLOCK) !== 0)
    } catch (error) {
      if ((error as { errno?: number }).errno === E.PIPE) call.kernel.sendSignal(call.process, SIGPIPE, call.thread)
      throw error
    }
  }

  async post (data: Uint8Array): Promise<void> {
    await this.#out.post(data)
  }

  flush (): void {
    this.#out.flush()
  }

  /** What it holds leaves before anyone is told that the stream is over. */
  override release (): void {
    this.#out.flush()
    this.#stop()
  }
}
