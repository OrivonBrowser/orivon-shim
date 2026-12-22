// The terminal a site shows a program in. Descriptors 0, 1 and 2 are then one open file over the site's input and output,
// which edits lines as a Unix terminal does: what a program under Wasmer sees when Wasmer runs in a host terminal.
//
// - Input is read as it comes, so Ctrl-C (SIGINT) and Ctrl-\ (SIGQUIT) reach the program while it reads nothing. A
//   program cannot turn them off: the C library's terminal modes have no bit for it.
// - In line mode (the start) Enter is a newline, DEL erases, Ctrl-W a word, Ctrl-U the line, Ctrl-D ends input. Out of it
//   every byte reaches the program as it was typed.
// - What the program writes has each `\n` sent as `\r\n`.
//
// A site wires it to a terminal widget by writing the widget's keys to `child.stdin` and the bytes of `child.stdout` to it
// (xterm.js: `term.onData((keys) => child.stdin.write(keys))`, `child.stdout.on('data', (bytes) => term.write(bytes))`).

import { Filetype, type Filestat } from '../../wasi/memory.js'
import { msToNs } from '../../wasi/time.js'
import { Changes } from './changes.js'
import { E, fail } from './errno.js'
import { LIMITS } from './limits.js'
import { providers } from './providers.js'
import { SIGINT, SIGQUIT, SIGWINCH, deliver, signalFromProgram } from './signals.js'
import { SiteOutput } from './site-output.js'
import { FDFLAG_NONBLOCK } from './stream.js'
import type { Call, Kernel, OpenFile, Readiness, TerminalSize } from './types.js'

export interface TerminalModes {
  echo: boolean
  /** Line mode (`ICANON`). */
  lineBuffered: boolean
  /** Kept and given back, and nothing else: in Wasmer it does not change what output looks like either. */
  lineFeeds: boolean
}

/** The bytes of one line, the most a line mode buffers. */
const LINE_MOST = 4095
/** Bytes that wait for a read before input is left with the site. */
const QUEUE_MOST = 1 << 16
/** Echo that waits for a slow reader before it is dropped. */
const ECHO_MOST = 1 << 16

/** What Wasmer gives a terminal: no seek and no tell, so `isatty` answers yes. */
const RIGHTS = 0x82000dbn

const BYTE = { INTERRUPT: 3, END: 4, BACKSPACE: 0x7f, TAB: 9, NEWLINE: 10, RETURN: 13, KILL: 21, WORD: 23, QUIT: 28, SPACE: 32 } as const
const encoder = new TextEncoder()

/** What a program writes, as a terminal sends it: `\r\n` for each `\n`. */
function withReturns (data: Uint8Array): Uint8Array {
  let feeds = 0
  for (const byte of data) if (byte === BYTE.NEWLINE) feeds++
  const out = new Uint8Array(data.length + feeds)
  let at = 0
  for (const byte of data) {
    if (byte === BYTE.NEWLINE) out[at++] = BYTE.RETURN
    out[at++] = byte
  }
  return out
}

/** A queued line, or `undefined` for one end of input (Ctrl-D on an empty line). */
type Queued = Uint8Array | undefined

/** `^C` for a control character, as a terminal echoes it. */
function caret (byte: number): number[] {
  return [0x5e, byte === 0x7f ? 0x3f : byte + 64]
}

/** How many columns a character takes when erased: the echo of a control character took two. */
function columnsOf (byte: number): number {
  return (byte < BYTE.SPACE && byte !== BYTE.TAB) || byte === 0x7f ? 2 : 1
}

export class Terminal extends Changes implements OpenFile {
  readonly kind = 'terminal' as const
  readonly filetype = Filetype.CHARACTER_DEVICE
  readonly rights = { base: RIGHTS, inheriting: 0n }
  flags = 0
  readonly modes: TerminalModes = { echo: true, lineBuffered: true, lineFeeds: false }
  size: TerminalSize
  readonly #kernel: Kernel
  readonly #queue: Queued[] = []
  #queued = 0
  #line: number[] = []
  #edge = 0
  #pumping = false
  readonly #out: SiteOutput
  #echoing = 0

  constructor (kernel: Kernel, size: TerminalSize) {
    super()
    this.#kernel = kernel
    this.#out = new SiteOutput(kernel.options.output)
    this.size = size
    kernel.options.input.onChange(() => { this.#pump() })
    this.#pump()
  }

  resize (size: TerminalSize): void {
    if (size.columns === this.size.columns && size.rows === this.size.rows) return
    this.size = { columns: size.columns, rows: size.rows }
    for (const process of this.#kernel.processes.values()) deliver(this.#kernel, process, SIGWINCH)
  }

  setModes (modes: TerminalModes): void {
    const leftLineMode = this.modes.lineBuffered && !modes.lineBuffered
    Object.assign(this.modes, modes)
    // What was typed of a line is there to read once lines are over.
    if (leftLineMode && this.#line.length > 0) this.#finishLine()
    this.#pump()
  }

  readiness (): Readiness {
    const head = this.#queue[0]
    const ended = this.#ended
    return {
      readable: this.#queue.length > 0 || ended,
      writable: true,
      hangup: ended,
      error: 0,
      available: this.modes.lineBuffered ? head?.length ?? 0 : this.#queued,
      inputEdge: this.#edge,
      outputEdge: 0
    }
  }

  get #ended (): boolean {
    const { input } = this.#kernel.options
    return input.ended && input.available === 0 && this.#line.length === 0
  }

  async read (call: Call, max: number): Promise<Uint8Array> {
    if (max === 0) return new Uint8Array(0)
    const taken = await call.wait([this], () => {
      if (this.#queue.length > 0) return this.#take(max)
      if (this.#ended) return new Uint8Array(0)
      if ((this.flags & FDFLAG_NONBLOCK) !== 0) throw fail(E.AGAIN)
      return undefined
    })
    return taken as Uint8Array
  }

  /** At most one line in line mode, all that waits otherwise. */
  #take (max: number): Uint8Array {
    const parts: Uint8Array[] = []
    let length = 0
    while (this.#queue.length > 0 && length < max) {
      const head = this.#queue[0]
      if (head === undefined) {
        if (length === 0) this.#queue.shift()
        break
      }
      const part = head.subarray(0, max - length)
      if (part.length === head.length) this.#queue.shift()
      else this.#queue[0] = head.subarray(part.length)
      parts.push(part)
      length += part.length
      if (this.modes.lineBuffered) break
    }
    this.#queued -= length
    const out = new Uint8Array(length)
    let at = 0
    for (const part of parts) { out.set(part, at); at += part.length }
    // Room again for what the site still holds.
    queueMicrotask(() => { this.#pump() })
    return out
  }

  async write (call: Call, data: Uint8Array): Promise<number> {
    return await this.writeFrom(call, data.length, (from, to) => data.subarray(from, to))
  }

  async writeFrom (call: Call, length: number, slice: (from: number, to: number) => Uint8Array): Promise<number> {
    // Half a piece at a time: each `\n` goes out as two bytes.
    return await this.#out.write(call, length, (from, to) => withReturns(slice(from, to)), LIMITS.siteWriteBytes >> 1)
  }

  async post (data: Uint8Array): Promise<void> {
    await this.#out.post(withReturns(data))
  }

  flush (): void {
    this.#out.flush()
  }

  async stat (): Promise<Filestat> {
    return { ino: 0n, filetype: this.filetype, size: 0n, mtimNs: msToNs(Date.now()) }
  }

  /** The terminal outlives the descriptors: Ctrl-C still works for a program that closed all three. */
  release (): void {}

  // ---- Input ------------------------------------------------------------------------------------------------------

  #pump (): void {
    if (this.#pumping) return
    this.#pumping = true
    const { input } = this.#kernel.options
    const echo: number[] = []
    const signals: number[] = []
    let changed = false
    try {
      while (input.available > 0 && this.#queued < QUEUE_MOST) {
        for (const byte of input.take(1024)) changed = this.#type(byte, echo, signals) || changed
      }
      // The end of input makes what was typed of a last line readable.
      if (input.ended && input.available === 0 && this.#line.length > 0) { this.#finishLine(); changed = true }
      if (input.ended && input.available === 0) changed = true
    } finally {
      this.#pumping = false
    }
    this.#echo(echo)
    if (changed) { this.#edge++; this.changed() }
    for (const signal of signals) this.#interrupt(signal)
  }

  #interrupt (signal: number): void {
    const first = this.#kernel.processes.get(this.#kernel.options.pid)
    if (first !== undefined) signalFromProgram(this.#kernel, first, signal)
  }

  #echo (bytes: number[]): void {
    if (bytes.length === 0 || this.#echoing >= ECHO_MOST) return
    this.#echoing += bytes.length
    void this.#out.post(new Uint8Array(bytes)).finally(() => { this.#echoing -= bytes.length })
  }

  #finishLine (): void {
    this.#push(new Uint8Array(this.#line))
    this.#line = []
  }

  #push (bytes: Uint8Array): void {
    this.#queue.push(bytes)
    this.#queued += bytes.length
  }

  /** One byte from the site; true when there is something new to read. */
  #type (typed: number, echo: number[], signals: number[]): boolean {
    const { lineBuffered } = this.modes
    const byte = lineBuffered && typed === BYTE.RETURN ? BYTE.NEWLINE : typed
    if (byte === BYTE.INTERRUPT || byte === BYTE.QUIT) {
      // A signal discards what was typed and not yet read.
      this.#line = []
      this.#queue.length = 0
      this.#queued = 0
      if (this.modes.echo) echo.push(...caret(byte))
      signals.push(byte === BYTE.INTERRUPT ? SIGINT : SIGQUIT)
      return false
    }
    return lineBuffered ? this.#edit(byte, echo) : this.#raw(byte, echo)
  }

  #raw (byte: number, echo: number[]): boolean {
    this.#push(new Uint8Array([byte]))
    if (this.modes.echo) this.#show(byte, echo)
    return true
  }

  #show (byte: number, echo: number[]): void {
    if (byte === BYTE.NEWLINE) echo.push(BYTE.RETURN, BYTE.NEWLINE)
    else if (byte === BYTE.TAB || (byte >= BYTE.SPACE && byte !== BYTE.BACKSPACE)) echo.push(byte)
    else echo.push(...caret(byte))
  }

  /** Removes the last character, a whole one in UTF-8, and takes its echo back. */
  #erase (echo: number[]): boolean {
    let byte = this.#line.pop()
    if (byte === undefined) return false
    while ((byte & 0xc0) === 0x80 && this.#line.length > 0) byte = this.#line.pop() as number
    if (this.modes.echo) for (let column = columnsOf(byte); column > 0; column--) echo.push(8, BYTE.SPACE, 8)
    return true
  }

  #edit (byte: number, echo: number[]): boolean {
    switch (byte) {
      case BYTE.BACKSPACE:
        this.#erase(echo)
        return false
      case BYTE.WORD: {
        while (this.#line.at(-1) === BYTE.SPACE && this.#erase(echo)) continue
        while (this.#line.length > 0 && this.#line.at(-1) !== BYTE.SPACE && this.#erase(echo)) continue
        return false
      }
      case BYTE.KILL:
        while (this.#erase(echo)) continue
        return false
      case BYTE.END:
        if (this.#line.length === 0) { this.#queue.push(undefined); return true }
        this.#finishLine()
        return true
      case BYTE.NEWLINE:
        this.#line.push(byte)
        if (this.modes.echo) echo.push(BYTE.RETURN, BYTE.NEWLINE)
        this.#finishLine()
        return true
      default:
        if (this.#line.length >= LINE_MOST) return false
        this.#line.push(byte)
        if (this.modes.echo) this.#show(byte, echo)
        return false
    }
  }
}

const terminals = new WeakMap<Kernel, Terminal>()

/** The terminal of a family whose site asked for one. */
export function terminalOf (kernel: Kernel): Terminal | undefined {
  return terminals.get(kernel)
}

providers.standardFiles = (kernel) => {
  const size = kernel.options.terminal
  if (size === undefined) return undefined
  const terminal = new Terminal(kernel, size)
  terminals.set(kernel, terminal)
  return { input: terminal, output: terminal, error: terminal }
}
