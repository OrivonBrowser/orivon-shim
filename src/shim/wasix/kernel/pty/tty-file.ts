// The end of a terminal a program reads lines from: the page's terminal, and a pseudo terminal's `/dev/pts/N`.

import { deviceStat } from '../vfs/devices.js'
import { Filetype } from '../../../wasi/memory.js'
import type { FullFilestat } from '../vfs/filestat.js'
import { msToNs } from '../../../wasi/time.js'
import { E, fail } from '../errno.js'
import { jobOf } from '../jobs/groups.js'
import { checkRead } from '../jobs/tty.js'
import { FDFLAG_NONBLOCK } from '../stream.js'
import type { Call, OpenFile, Readiness } from '../types.js'
import { ttyIoctl } from './ioctl.js'
import { CC } from './termios.js'
import type { Tty } from './tty.js'

/** What Wasmer gives a terminal: no seek and no tell, so `isatty` answers yes. */
export const TTY_RIGHTS = 0x82000dbn

export abstract class TtyFile implements OpenFile {
  readonly kind = 'terminal' as const
  readonly filetype = Filetype.CHARACTER_DEVICE
  readonly rights = { base: TTY_RIGHTS, inheriting: 0n }
  flags = 0
  readonly tty: Tty
  readonly #made = msToNs(Date.now())

  constructor (tty: Tty) {
    this.tty = tty
  }

  onChange (listener: () => void): () => void { return this.tty.onChange(listener) }

  get path (): string { return this.tty.path }
  /** The other end is gone: reads drain what waits and then answer the end. */
  protected get hungUp (): boolean { return false }
  abstract readiness (): Readiness
  abstract write (call: Call, data: Uint8Array): Promise<number>
  /** Room may have appeared for whoever types. */
  protected drained (): void {}

  protected get over (): boolean {
    const { discipline } = this.tty
    return (discipline.ended && !discipline.partial) || this.hungUp
  }

  protected inputReadiness (): Pick<Readiness, 'readable' | 'available'> {
    const { discipline } = this.tty
    const min = discipline.modes.cc[CC.MIN] as number
    const time = discipline.modes.cc[CC.TIME] as number
    const wanted = discipline.canonical ? 1 : time === 0 ? Math.max(1, min) : 1
    const ready = discipline.canonical ? discipline.waiting : discipline.queued >= wanted
    return { readable: ready || this.over, available: discipline.available }
  }

  async read (call: Call, max: number): Promise<Uint8Array> {
    if (max === 0) return new Uint8Array(0)
    const { discipline } = this.tty
    const nonBlocking = (this.flags & FDFLAG_NONBLOCK) !== 0
    const empty = new Uint8Array(0)
    const take = (): Uint8Array => {
      const out = discipline.take(max)
      // Room again for what the site still holds.
      queueMicrotask(() => { this.drained() })
      return out
    }
    const got = (need: number): Uint8Array | undefined => {
      if (discipline.canonical ? discipline.waiting : discipline.queued >= need) return take()
      if (this.over) return discipline.waiting ? take() : empty
      if (nonBlocking) throw fail(E.AGAIN)
      return undefined
    }
    // A read from behind raises SIGTTIN, and waits to be in front.
    const front = (): boolean => jobOf(call.process).stopped === 0 && checkRead(call.kernel, this.tty, call.process)
    await call.wait([this.tty, call.process], () => front() ? true : undefined)
    if (discipline.canonical) return await call.wait([this.tty, call.process], () => front() ? got(1) : undefined) as Uint8Array
    const min = discipline.modes.cc[CC.MIN] as number
    const tenth = (discipline.modes.cc[CC.TIME] as number) * 100
    const want = Math.min(min, max)
    if (nonBlocking) return discipline.queued > 0 || (min === 0 && tenth === 0) || this.over ? take() : got(1) as Uint8Array
    if (min === 0 && tenth === 0) return take()
    // A reader that has stopped or gone to the background since takes nothing: each look asks `front` again.
    const sources = [this.tty, call.process]
    const inFront = <T>(look: () => T | undefined) => (): T | undefined => front() ? look() : undefined
    if (min === 0) return await call.wait(sources, inFront(() => discipline.queued > 0 || this.over ? take() : undefined), { until: performance.now() + tenth }) ?? empty
    if (tenth === 0) return await call.wait(sources, inFront(() => got(want))) as Uint8Array
    // VMIN and VTIME: the first byte is waited for without limit, and each one after it for VTIME.
    await call.wait(sources, inFront(() => discipline.queued > 0 || this.over ? true : undefined))
    while (discipline.queued < want && !this.over) {
      const before = discipline.queued
      const more = await call.wait(sources, inFront(() => discipline.queued > before || this.over ? true : undefined), { until: performance.now() + tenth })
      if (more === undefined) break
    }
    await call.wait(sources, inFront(() => true))
    return take()
  }

  async stat (): Promise<FullFilestat> {
    return { ...deviceStat(this.path), mode: this.tty.mode, filetype: this.filetype, mtimNs: this.#made }
  }

  ioctl (call: Call, request: number, argument: number): number | undefined {
    return ttyIoctl(call, this.tty, request, argument)
  }

  release (): void {}
}
