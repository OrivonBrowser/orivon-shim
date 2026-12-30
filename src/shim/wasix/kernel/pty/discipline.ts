// Linux's `n_tty`: what typed bytes become before a program reads them. It edits lines (`ICANON`), echoes, sends the
// terminal's signals and holds what is waiting to be read. The page's terminal and every pseudo terminal have one.

import { CFLAG, CC, IFLAG, LFLAG, copyTermios, defaultTermios, type Termios } from './termios.js'
import { Output } from './output.js'

export const SIG = { INT: 2, QUIT: 3, TSTP: 20 } as const

/** The bytes of one line, the most line mode holds. */
export const LINE_MOST = 4095
/** Bytes that wait for a read before input is left with whoever writes it. */
export const QUEUE_MOST = 1 << 16

export interface Wire {
  /** Bytes to send to whoever watches the terminal, already processed. */
  echo (bytes: Uint8Array): void
  signal (signal: number): void
  /** Output that was stopped may go again. */
  resumed? (): void
  /** `IXOFF`: a byte to send toward the other end. */
  send (bytes: Uint8Array): void
}

const NEWLINE = 10
const RETURN = 13
const TAB = 9
const SPACE = 32
const DEL = 0x7f
const WORD = (byte: number): boolean => (byte >= 48 && byte <= 57) || (byte >= 65 && byte <= 90) || (byte >= 97 && byte <= 122) || byte === 95 || byte >= 0x80

export class LineDiscipline {
  modes: Termios = defaultTermios()
  readonly output = new Output()
  #stopped = false
  /** No more will ever be typed: the site's input ended, or the other end hung up. */
  ended = false
  /** The line being typed. */
  #line: number[] = []
  /** The column the line began in, for erasing a tab. */
  #start = 0
  readonly #queue: Array<Uint8Array | undefined> = []
  #queued = 0
  /** The ends of file that wait: they hold room as a byte does. */
  #ends = 0
  #literal = false
  readonly #wire: Wire

  constructor (wire: Wire) {
    this.#wire = wire
  }

  /** `VSTOP` was typed, or `tcflow(TCOOFF)`: output waits. */
  get stopped (): boolean { return this.#stopped }
  set stopped (stopped: boolean) {
    const was = this.#stopped
    this.#stopped = stopped
    if (was && !stopped) this.#wire.resumed?.()
  }

  get canonical (): boolean { return (this.modes.lflag & LFLAG.ICANON) !== 0 }
  /** A whole line, or an end of file, waits (line mode), or any byte (otherwise). */
  get waiting (): boolean { return this.#queue.length > 0 }
  /** Bytes a read could take at once. */
  get available (): number { return this.canonical ? this.#queue[0]?.length ?? 0 : this.#queued }
  get queued (): number { return this.#queued }
  get full (): boolean { return this.room <= 0 }
  get room (): number { return QUEUE_MOST - this.#queued - this.#ends }
  get partial (): boolean { return this.#line.length > 0 }

  /** Takes one typed byte; true when there is something new to read. */
  receive (typed: number): boolean {
    const { iflag, lflag } = this.modes
    const echo: number[] = []
    let byte = (iflag & IFLAG.ISTRIP) !== 0 ? typed & 0x7f : typed
    if ((iflag & IFLAG.IUCLC) !== 0 && (lflag & LFLAG.IEXTEN) !== 0 && byte >= 65 && byte <= 90) byte += 32
    let changed = this.#receive(byte, echo)
    // As Linux, a typed 0xff is doubled under PARMRK, so that it is not read as the start of a mark.
    if (byte === 0xff && (iflag & (IFLAG.PARMRK | IFLAG.ISTRIP)) === IFLAG.PARMRK) changed = this.#add(byte, echo, false) || changed
    if (echo.length > 0) this.#wire.echo(this.output.process(echo, this.modes))
    return changed
  }

  #receive (byte: number, echo: number[]): boolean {
    const { iflag, lflag, cc } = this.modes
    const is = (index: number): boolean => byte === cc[index] && byte !== 0
    if (this.#literal) {
      this.#literal = false
      // A newline taken as it is shows as the control character it is, where control characters are shown.
      const both = LFLAG.ECHO | LFLAG.ECHOCTL
      if (byte === NEWLINE && (lflag & both) === both) {
        echo.push(0x5e, 0x4a)
        return this.#add(byte, echo, false)
      }
      return this.#add(byte, echo)
    }
    if ((iflag & IFLAG.IXON) !== 0) {
      if (is(CC.START)) { this.stopped = false; return false }
      if (is(CC.STOP)) { this.stopped = true; return false }
      if ((iflag & IFLAG.IXANY) !== 0) this.stopped = false
    }
    if ((lflag & LFLAG.ISIG) !== 0) {
      const signal = is(CC.INTR) ? SIG.INT : is(CC.QUIT) ? SIG.QUIT : is(CC.SUSP) ? SIG.TSTP : undefined
      if (signal !== undefined) {
        // A signal discards what was typed and not yet read.
        if ((lflag & LFLAG.NOFLSH) === 0) this.flushInput()
        if ((iflag & IFLAG.IXON) !== 0) this.stopped = false
        if ((lflag & LFLAG.ECHO) !== 0) this.#show(byte, echo)
        this.#wire.signal(signal)
        return false
      }
    }
    if (byte === RETURN) {
      if ((iflag & IFLAG.IGNCR) !== 0) return false
      if ((iflag & IFLAG.ICRNL) !== 0) byte = NEWLINE
    } else if (byte === NEWLINE && (iflag & IFLAG.INLCR) !== 0) byte = RETURN
    if (!this.canonical) return this.#add(byte, echo)
    const extended = (lflag & LFLAG.IEXTEN) !== 0
    if (is(CC.ERASE)) { this.#erase(echo); return false }
    if (is(CC.KILL)) { this.#kill(byte, echo); return false }
    if (is(CC.WERASE) && extended) { this.#wordErase(echo); return false }
    if (is(CC.LNEXT) && extended) {
      this.#literal = true
      if ((lflag & LFLAG.ECHO) !== 0 && (lflag & LFLAG.ECHOCTL) !== 0) echo.push(0x5e, 8)
      return false
    }
    if (is(CC.REPRINT) && extended && (lflag & LFLAG.ECHO) !== 0) {
      this.#show(byte, echo)
      echo.push(NEWLINE)
      for (const typed of this.#line) this.#show(typed, echo)
      return false
    }
    if (byte === NEWLINE) {
      if ((lflag & (LFLAG.ECHO | LFLAG.ECHONL)) !== 0) echo.push(NEWLINE)
      this.#line.push(byte)
      this.#finishLine()
      return true
    }
    if (is(CC.EOF)) {
      if (this.#line.length === 0) {
        this.#queue.push(undefined)
        this.#ends++
      }
      else this.#finishLine()
      return true
    }
    if (is(CC.EOL) || (is(CC.EOL2) && extended)) {
      if ((lflag & LFLAG.ECHO) !== 0) this.#show(byte, echo)
      this.#line.push(byte)
      this.#finishLine()
      return true
    }
    return this.#add(byte, echo)
  }

  #add (byte: number, echo: number[], shown = true): boolean {
    if (this.canonical) {
      if (this.#line.length >= LINE_MOST) return false
      if (this.#line.length === 0) this.#start = this.output.column
    } else if (this.full) return false
    if (shown && (this.modes.lflag & LFLAG.ECHO) !== 0) this.#show(byte, echo)
    if (this.canonical) { this.#line.push(byte); return false }
    this.#push(new Uint8Array([byte]))
    return true
  }

  /** The echo of one byte: `^X` for a control character where `ECHOCTL`. */
  #show (byte: number, echo: number[]): void {
    const control = (byte < SPACE && byte !== TAB && byte !== NEWLINE) || byte === DEL
    if (control && (this.modes.lflag & LFLAG.ECHOCTL) !== 0) echo.push(0x5e, byte === DEL ? 0x3f : byte + 64)
    else echo.push(byte)
  }

  /** Removes the last character, a whole one in UTF-8, and takes its echo back. */
  #erase (echo: number[]): boolean {
    let byte = this.#line.pop()
    if (byte === undefined) return false
    if ((this.modes.iflag & IFLAG.IUTF8) !== 0) while ((byte & 0xc0) === 0x80 && this.#line.length > 0) byte = this.#line.pop() as number
    const { lflag } = this.modes
    if ((lflag & LFLAG.ECHO) === 0) return true
    if ((lflag & LFLAG.ECHOE) === 0) { this.#show(this.modes.cc[CC.ERASE] as number, echo); return true }
    if (byte === TAB) {
      // Back to where the tab began: the line's start, and what was typed after it.
      let column = this.#start
      for (const typed of this.#line) column += this.#width(typed, column)
      for (let back = 8 - (column % 8); back > 0; back--) echo.push(8)
      return true
    }
    const control = byte < SPACE || byte === DEL
    if (control && (lflag & LFLAG.ECHOCTL) === 0) return true
    for (let column = control ? 2 : 1; column > 0; column--) echo.push(8, SPACE, 8)
    return true
  }

  #width (byte: number, column: number): number {
    if (byte === TAB) return 8 - (column % 8)
    if (byte < SPACE || byte === DEL) return (this.modes.lflag & LFLAG.ECHOCTL) !== 0 ? 2 : 0
    return (this.modes.iflag & IFLAG.IUTF8) !== 0 && (byte & 0xc0) === 0x80 ? 0 : 1
  }

  #wordErase (echo: number[]): void {
    let seen = false
    while (this.#line.length > 0) {
      const word = WORD(this.#line.at(-1) as number)
      if (seen && !word) return
      seen ||= word
      this.#erase(echo)
    }
  }

  #kill (byte: number, echo: number[]): void {
    const { lflag } = this.modes
    if ((lflag & LFLAG.ECHO) !== 0 && (lflag & LFLAG.ECHOK) !== 0 && (lflag & LFLAG.ECHOKE) !== 0 && (lflag & LFLAG.ECHOE) !== 0) {
      while (this.#erase(echo)) continue
      return
    }
    this.#line = []
    if ((lflag & LFLAG.ECHO) === 0) return
    this.#show(byte, echo)
    if ((lflag & LFLAG.ECHOK) !== 0) echo.push(NEWLINE)
  }

  #finishLine (): void {
    this.#push(new Uint8Array(this.#line))
    this.#line = []
  }

  #push (bytes: Uint8Array): void {
    this.#queue.push(bytes)
    this.#queued += bytes.length
  }

  /** No more will be typed: a last line without a newline is readable. */
  end (): void {
    if (this.#line.length > 0) this.#finishLine()
    this.ended = true
  }

  /** At most `max` bytes: one line in line mode, all that waits otherwise. An empty array is the end of file. */
  take (max: number): Uint8Array {
    const parts: Uint8Array[] = []
    let length = 0
    // What was taken leaves the queue at once: out of line mode it holds a chunk for each byte, and a shift for each is slow.
    let used = 0
    while (used < this.#queue.length && length < max) {
      const head = this.#queue[used]
      if (head === undefined) {
        if (length === 0) {
          used++
          this.#ends--
        }
        break
      }
      const part = head.subarray(0, max - length)
      if (part.length === head.length) used++
      else this.#queue[used] = head.subarray(part.length)
      parts.push(part)
      length += part.length
      if (this.canonical) break
    }
    this.#queue.splice(0, used)
    this.#queued -= length
    const out = new Uint8Array(length)
    let at = 0
    for (const part of parts) { out.set(part, at); at += part.length }
    return out
  }

  flushInput (): void {
    this.#line = []
    this.#literal = false
    this.#queue.length = 0
    this.#queued = 0
    this.#ends = 0
  }

  setModes (modes: Termios): void {
    const wasCanonical = this.canonical
    this.modes = copyTermios(modes)
    // Linux's pseudo terminals carry eight bits without parity, whatever is asked: a program sees that it was not taken.
    this.modes.cflag = (this.modes.cflag & ~(CFLAG.CSIZE | CFLAG.PARENB)) | CFLAG.CS8 | CFLAG.CREAD
    // An end of file typed ahead is a NUL byte once lines are off, as on Linux.
    if (wasCanonical && !this.canonical) {
      for (const [index, chunk] of this.#queue.entries()) if (chunk === undefined) this.#queue[index] = new Uint8Array(1)
      this.#queued += this.#ends
      this.#ends = 0
    }
    // What was typed of a line is there to read once lines are over, and what waits is one line once they begin.
    if (wasCanonical && !this.canonical && this.#line.length > 0) this.#finishLine()
    if (!wasCanonical && this.canonical && this.#queue.length > 1) {
      // Raw mode holds no end of file, so every entry is bytes, and they keep their order.
      const all = new Uint8Array(this.#queued)
      let at = 0
      for (const part of this.#queue as Uint8Array[]) { all.set(part, at); at += part.length }
      this.#queue.length = 0
      this.#queue.push(all)
    }
    if ((modes.iflag & IFLAG.IXON) === 0) this.stopped = false
  }

  /** `tcflow`: `TCIOFF` and `TCION` send the stop and start characters. */
  sendControl (start: boolean): void {
    const byte = this.modes.cc[start ? CC.START : CC.STOP] as number
    if (byte !== 0) this.#wire.send(new Uint8Array([byte]))
  }
}
