// A pseudo terminal: the master end a program drives (`/dev/ptmx`), and the `/dev/pts/N` end that looks like a terminal
// to whatever it starts. What the master writes goes through the line discipline; what the other end writes, and what
// the discipline echoes, waits for the master.

import { deviceStat } from '../vfs/devices.js'
import { Filetype, type Filestat } from '../../../wasi/memory.js'
import { msToNs } from '../../../wasi/time.js'
import { E, fail } from '../errno.js'
import { FDFLAG_NONBLOCK } from '../stream.js'
import { deliver } from '../signals.js'
import type { Call, Kernel, OpenFile, Readiness } from '../types.js'
import { checkChange } from '../jobs/tty.js'
import { attachedTo } from './control.js'
import { REQUEST, readInt, ttyIoctl, writeInt } from './ioctl.js'
import { LFLAG } from './termios.js'
import { TTY_RIGHTS, TtyFile } from './tty-file.js'
import { Tty } from './tty.js'

/** What the program's end has written and the master has not read before a write waits. */
const OUTPUT_MOST = 1 << 16
const SIGHUP = 1
const SIGCONT = 18
/** `TIOCPKT`: what the first byte of a master's read says. */
const PACKET = { DATA: 0, FLUSHREAD: 1, FLUSHWRITE: 2, STOP: 4, START: 8 } as const

export class Pty {
  readonly tty: Tty
  locked = true
  packet = false
  masterOpen = true
  /** Open files of `/dev/pts/N`, and whether there was ever one. */
  slaves = 0
  opened = false
  /** Rises when room for output appears. */
  outputEdge = 0
  readonly #chunks: Uint8Array[] = []
  buffered = 0
  /** What was written while output was stopped: it goes to the master when output starts again. */
  readonly #held: Uint8Array[] = []
  #holding = 0
  /** The status byte packet mode owes the master. */
  status = 0
  readonly #closed: () => void

  constructor (kernel: Kernel, number: number, closed: () => void) {
    this.#closed = closed
    this.tty = new Tty(kernel, number, { columns: 0, rows: 0 }, {
      // Nobody waits for an echo to fit: one there is no room for is dropped.
      echo: (bytes) => { if (this.room) this.output(bytes) },
      send: (bytes) => { this.#deliver(bytes) },
      resumed: () => { this.#release() }
    })
    this.tty.onFlush = (input, output) => {
      if (output) {
        this.#chunks.length = 0
        this.#held.length = 0
        this.buffered = 0
        this.#holding = 0
        this.outputEdge++
      }
      if (this.packet) this.status |= (input ? PACKET.FLUSHREAD : 0) | (output ? PACKET.FLUSHWRITE : 0)
    }
  }

  /** Bytes for the master to read. */
  output (bytes: Uint8Array): void {
    if (!this.tty.discipline.stopped) { this.#deliver(bytes); return }
    this.#held.push(bytes)
    this.#holding += bytes.length
  }

  #release (): void {
    this.#holding = 0
    for (const bytes of this.#held.splice(0)) this.#deliver(bytes)
  }

  #deliver (bytes: Uint8Array): void {
    if (!this.masterOpen || bytes.length === 0) return
    this.#chunks.push(bytes)
    this.buffered += bytes.length
    this.tty.arrived()
  }

  take (max: number): Uint8Array {
    const out = new Uint8Array(Math.min(max, this.buffered))
    let at = 0
    while (at < out.length) {
      const head = this.#chunks[0] as Uint8Array
      const part = head.subarray(0, out.length - at)
      out.set(part, at)
      at += part.length
      if (part.length === head.length) this.#chunks.shift()
      else this.#chunks[0] = head.subarray(part.length)
    }
    this.buffered -= out.length
    this.outputEdge++
    this.tty.changed()
    return out
  }

  get slaveGone (): boolean { return this.opened && this.slaves === 0 }
  get room (): boolean { return this.buffered + this.#holding < OUTPUT_MOST }

  closeMaster (): void {
    if (!this.masterOpen) return
    this.masterOpen = false
    this.#chunks.length = 0
    this.buffered = 0
    this.tty.discipline.ended = true
    this.#closed()
    const { kernel } = this.tty
    for (const process of attachedTo(kernel, this.tty)) {
      deliver(kernel, process, SIGHUP)
      deliver(kernel, process, SIGCONT)
    }
    this.tty.changed()
  }
}

export class SlaveFile extends TtyFile {
  readonly #pty: Pty

  constructor (pty: Pty, flags: number) {
    super(pty.tty)
    this.#pty = pty
    this.flags = flags
    pty.slaves++
    pty.opened = true
  }

  protected override get hungUp (): boolean { return !this.#pty.masterOpen }

  readiness (): Readiness {
    const gone = !this.#pty.masterOpen
    return {
      ...this.inputReadiness(),
      writable: gone || (this.#pty.room && !this.tty.discipline.stopped),
      hangup: gone,
      error: 0,
      inputEdge: this.tty.inputEdge,
      outputEdge: this.#pty.outputEdge
    }
  }

  protected override drained (): void { this.tty.changed() }

  async write (call: Call, data: Uint8Array): Promise<number> {
    return await this.writeFrom(call, data.length, (from, to) => data.subarray(from, to))
  }

  async writeFrom (call: Call, length: number, slice: (from: number, to: number) => Uint8Array): Promise<number> {
    const pty = this.#pty
    // TOSTOP: a writer behind is stopped by SIGTTOU until it is in front.
    if ((this.tty.discipline.modes.lflag & LFLAG.TOSTOP) !== 0) await call.wait([this.tty, call.process], () => checkChange(call.kernel, this.tty, call.process) ? true : undefined)
    let done = 0
    try {
      while (done < length) {
        await call.wait([this.tty], () => {
          if (!pty.masterOpen) throw fail(E.IO)
          // Stopped output takes nothing: the write waits for the start character.
          if (pty.room && !this.tty.discipline.stopped) return true
          if ((this.flags & FDFLAG_NONBLOCK) !== 0) throw fail(E.AGAIN)
          return undefined
        })
        const to = Math.min(length, done + Math.max(1, OUTPUT_MOST - pty.buffered))
        pty.output(this.tty.discipline.output.process(slice(done, to), this.tty.discipline.modes))
        done = to
      }
    } catch (error) {
      if (done > 0) return done
      throw error
    }
    return done
  }

  override release (): void {
    this.#pty.slaves--
    if (this.#pty.slaves === 0) this.tty.changed()
  }
}

export class MasterFile implements OpenFile {
  readonly kind = 'terminal' as const
  readonly filetype = Filetype.CHARACTER_DEVICE
  readonly rights = { base: TTY_RIGHTS, inheriting: 0n }
  flags: number
  readonly pty: Pty
  readonly #made = msToNs(Date.now())

  constructor (pty: Pty, flags: number) {
    this.pty = pty
    this.flags = flags
  }

  onChange (listener: () => void): () => void { return this.pty.tty.onChange(listener) }

  get #readable (): boolean { return this.pty.buffered > 0 || (this.pty.packet && this.pty.status !== 0) }

  readiness (): Readiness {
    const gone = this.pty.slaveGone
    return {
      readable: this.#readable,
      writable: !this.pty.tty.discipline.full,
      hangup: gone,
      error: 0,
      available: this.pty.buffered,
      inputEdge: this.pty.tty.inputEdge,
      outputEdge: this.pty.outputEdge
    }
  }

  async read (call: Call, max: number): Promise<Uint8Array> {
    if (max === 0) return new Uint8Array(0)
    const { pty } = this
    return await call.wait([pty.tty], () => {
      if (pty.packet && pty.status !== 0) {
        const status = pty.status
        pty.status = 0
        return new Uint8Array([status])
      }
      if (pty.buffered > 0) {
        if (!pty.packet) return pty.take(max)
        const data = pty.take(max - 1)
        const out = new Uint8Array(data.length + 1)
        out.set(data, 1)
        return out
      }
      if (pty.slaveGone) throw fail(E.IO)
      if ((this.flags & FDFLAG_NONBLOCK) !== 0) throw fail(E.AGAIN)
      return undefined
    }) as Uint8Array
  }

  async write (call: Call, data: Uint8Array): Promise<number> {
    const { discipline } = this.pty.tty
    let done = 0
    try {
      while (done < data.length) {
        await call.wait([this.pty.tty], () => {
          if (!discipline.full) return true
          if ((this.flags & FDFLAG_NONBLOCK) !== 0) throw fail(E.AGAIN)
          return undefined
        })
        let changed = false
        const stopped = discipline.stopped
        while (done < data.length && !discipline.full) changed = discipline.receive(data[done++] as number) || changed
        if (stopped !== discipline.stopped) this.#note(discipline.stopped ? PACKET.STOP : PACKET.START)
        if (changed) this.pty.tty.arrived()
        else this.pty.tty.changed()
      }
    } catch (error) {
      if (done > 0) return done
      throw error
    }
    return done
  }

  #note (status: number): void {
    this.pty.status = status === PACKET.STOP ? (this.pty.status & ~PACKET.START) | status : (this.pty.status & ~PACKET.STOP) | status
  }

  async stat (): Promise<Filestat> {
    return { ...deviceStat('/dev/ptmx'), filetype: this.filetype, mtimNs: this.#made }
  }

  ioctl (call: Call, request: number, argument: number): number | undefined {
    const at = argument >>> 0
    switch (request >>> 0) {
      case REQUEST.TIOCGPTN: return writeInt(call, at, this.pty.tty.number)
      case REQUEST.TIOCSPTLCK: this.pty.locked = readInt(call, at) !== 0; return E.SUCCESS
      case REQUEST.TIOCGPTLCK: return writeInt(call, at, Number(this.pty.locked))
      case REQUEST.TIOCPKT: this.pty.packet = readInt(call, at) !== 0; return E.SUCCESS
      case REQUEST.TIOCGPKT: return writeInt(call, at, Number(this.pty.packet))
      case REQUEST.TIOCGPTPEER: {
        // open()'s flags, in Linux's numbers or in those the C library's plain `open` takes.
        const flags = (argument & (FDFLAG_NONBLOCK | 0o4000)) !== 0 ? FDFLAG_NONBLOCK : 0
        return call.fds.add(new SlaveFile(this.pty, flags), { closeOnExec: (argument & ((1 << 30) | 0o2000000)) !== 0 })
      }
      case REQUEST.FIONREAD:
      case REQUEST.FIONREAD_WASI: return writeInt(call, at, this.pty.buffered)
      case REQUEST.TCFLSH:
        // The master's input is the program's output.
        if (at === 0 || at === 2) this.pty.take(this.pty.buffered)
        if (at === 2 || at === 1) this.pty.tty.discipline.flushInput()
        if (at > 2) throw fail(E.INVAL)
        if (at !== 0) this.#note(PACKET.FLUSHREAD)
        return E.SUCCESS
      default: return ttyIoctl(call, this.pty.tty, request, argument, true)
    }
  }

  release (): void { this.pty.closeMaster() }
}
