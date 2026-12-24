// The terminal a site shows a program in. Descriptors 0, 1 and 2 are then one open file over the site's input and output,
// which edits lines and sends signals as a Unix terminal does (pty/discipline.ts). Input is read as it comes, so Ctrl-C
// reaches the program while it reads nothing.
//
// A site wires it to a terminal widget by writing the widget's keys to `child.stdin` and the bytes of `child.stdout` to it
// (xterm.js: `term.onData((keys) => child.stdin.write(keys))`, `child.stdout.on('data', (bytes) => term.write(bytes))`).

import { checkChange } from './jobs/tty.js'
import { SITE_SESSION } from './jobs/state.js'
import { familyOf } from './pty/control.js'
import { LFLAG, IFLAG, copyTermios } from './pty/termios.js'
import { TtyFile } from './pty/tty-file.js'
import { Tty, type PixelSize } from './pty/tty.js'
import { E, fail } from './errno.js'
import { LIMITS } from './limits.js'
import { FDFLAG_NONBLOCK } from './stream.js'
import { providers } from './providers.js'
import { SiteOutput } from './site-output.js'
import type { Call, Kernel, Readiness, TerminalSize } from './types.js'

/** What `tty_get` and `tty_set` see of the terminal's modes. */
export interface TerminalModes {
  echo: boolean
  /** Line mode (`ICANON`). */
  lineBuffered: boolean
  /** Kept and given back, and nothing else: in Wasmer it does not change what output looks like either. */
  lineFeeds: boolean
}

/** Echo that waits for a slow reader before it is dropped. */
const ECHO_MOST = 1 << 16
/** A tab or a newline may go out as this many bytes. */
const MOST_GROWTH = 8

export class Terminal extends TtyFile {
  readonly #kernel: Kernel
  readonly #out: SiteOutput
  #lineFeeds = false
  #pumping = false
  #echoing = 0

  constructor (kernel: Kernel, size: TerminalSize) {
    const out = new SiteOutput(kernel.options.output)
    let echoed: (bytes: Uint8Array) => void = () => {}
    super(new Tty(kernel, 0, size, { echo: (bytes) => { echoed(bytes) }, send: (bytes) => { echoed(bytes) } }))
    this.#kernel = kernel
    this.#out = out
    echoed = (bytes) => { this.#echo(bytes) }
    kernel.options.input.onChange(() => { this.#pump() })
    // After the providers have filed it, so that a signal typed already finds its process.
    queueMicrotask(() => { this.#pump() })
  }

  get size (): TerminalSize { return { columns: this.tty.size.columns, rows: this.tty.size.rows } }
  signalForeground (signal: number): void { this.tty.signalForeground(signal) }

  resize (size: PixelSize): void {
    this.tty.resize(size)
  }

  get modes (): TerminalModes {
    const { lflag } = this.tty.discipline.modes
    return { echo: (lflag & LFLAG.ECHO) !== 0, lineBuffered: (lflag & LFLAG.ICANON) !== 0, lineFeeds: this.#lineFeeds }
  }

  setModes (modes: TerminalModes): void {
    const next = copyTermios(this.tty.discipline.modes)
    const set = (on: boolean, bit: number, field: 'lflag' | 'iflag'): void => { next[field] = on ? next[field] | bit : next[field] & ~bit }
    set(modes.echo, LFLAG.ECHO, 'lflag')
    set(modes.lineBuffered, LFLAG.ICANON, 'lflag')
    // Out of line mode by this older call, every byte reaches the program as it was typed.
    set(modes.lineBuffered, IFLAG.ICRNL, 'iflag')
    this.#lineFeeds = modes.lineFeeds
    this.tty.discipline.setModes(next)
    this.tty.changed()
    this.#pump()
  }

  readiness (): Readiness {
    const { discipline, inputEdge } = this.tty
    return { ...this.inputReadiness(), writable: !discipline.stopped, hangup: this.over, error: 0, inputEdge, outputEdge: 0 }
  }

  protected override drained (): void { this.#pump() }

  async write (call: Call, data: Uint8Array): Promise<number> {
    return await this.writeFrom(call, data.length, (from, to) => data.subarray(from, to))
  }

  async writeFrom (call: Call, length: number, slice: (from: number, to: number) => Uint8Array): Promise<number> {
    const { discipline } = this.tty
    if ((discipline.modes.lflag & LFLAG.TOSTOP) !== 0) await call.wait([this.tty, call.process], () => checkChange(call.kernel, this.tty, call.process) ? true : undefined)
    if (discipline.stopped) {
      await call.wait([this.tty], () => {
        if (!discipline.stopped) return true
        if ((this.flags & FDFLAG_NONBLOCK) !== 0) throw fail(E.AGAIN)
        return undefined
      })
    }
    return await this.#out.write(call, length, (from, to) => discipline.output.process(slice(from, to), discipline.modes), Math.max(1, Math.floor(LIMITS.siteWriteBytes / MOST_GROWTH)))
  }

  async post (data: Uint8Array): Promise<void> {
    await this.#out.post(this.tty.discipline.output.process(data, this.tty.discipline.modes))
  }

  flush (): void {
    this.#out.flush()
  }

  /** The terminal outlives the descriptors: Ctrl-C still works for a program that closed all three. */
  override release (): void {}

  #echo (bytes: Uint8Array): void {
    if (bytes.length === 0 || this.#echoing >= ECHO_MOST) return
    this.#echoing += bytes.length
    void this.#out.post(bytes).finally(() => { this.#echoing -= bytes.length })
  }

  #pump (): void {
    if (this.#pumping) return
    this.#pumping = true
    const { input } = this.#kernel.options
    const { discipline } = this.tty
    let changed = false
    try {
      while (input.available > 0 && !discipline.full) {
        // No more than there is room for: out of line mode what does not fit is lost.
        for (const byte of input.take(Math.min(1024, discipline.room))) changed = discipline.receive(byte) || changed
      }
      // The end of input makes what was typed of a last line readable.
      if (input.ended && input.available === 0 && !discipline.ended) { discipline.end(); changed = true }
    } finally {
      this.#pumping = false
    }
    if (changed) this.tty.arrived()
  }
}

/** The terminal of a family whose site asked for one. */
export function terminalOf (kernel: Kernel): Terminal | undefined {
  const file = familyOf(kernel).pageFile
  return file instanceof Terminal ? file : undefined
}

providers.standardFiles = (kernel) => {
  const size = kernel.options.terminal
  if (size === undefined) return undefined
  const terminal = new Terminal(kernel, size)
  terminal.tty.session = SITE_SESSION
  terminal.tty.foreground = kernel.group
  const family = familyOf(kernel)
  family.page = terminal.tty
  family.pageFile = terminal
  return { input: terminal, output: terminal, error: terminal }
}
