// The terminal `ioctl`s, on either end.

import { E, fail } from '../errno.js'
import type { Call } from '../types.js'
import { checkChange, jobIoctl } from '../jobs/tty.js'
import { LFLAG, TERMIOS2_BYTES, TERMIOS_BYTES, copyTermios, readTermios, writeTermios } from './termios.js'
import type { Tty } from './tty.js'

export const REQUEST = {
  TCGETS: 0x5401,
  TCGETA: 0x5405,
  TCSETA: 0x5406,
  TCSETAW: 0x5407,
  TCSETAF: 0x5408,
  TCSETS: 0x5402,
  TCSETSW: 0x5403,
  TCSETSF: 0x5404,
  TCSBRK: 0x5409,
  TCXONC: 0x540a,
  TCFLSH: 0x540b,
  TIOCEXCL: 0x540c,
  TIOCNXCL: 0x540d,
  TIOCSCTTY: 0x540e,
  TIOCGPGRP: 0x540f,
  TIOCSPGRP: 0x5410,
  TIOCOUTQ: 0x5411,
  TIOCSTI: 0x5412,
  TIOCGWINSZ: 0x5413,
  TIOCSWINSZ: 0x5414,
  FIONREAD: 0x541b,
  FIONREAD_WASI: 1,
  TIOCNOTTY: 0x5422,
  TIOCSETD: 0x5423,
  TIOCGETD: 0x5424,
  TCSBRKP: 0x5425,
  TIOCSBRK: 0x5427,
  TIOCCBRK: 0x5428,
  TIOCGSID: 0x5429,
  TCGETS2: 0x802c542a,
  TCSETS2: 0x402c542b,
  TCSETSW2: 0x402c542c,
  TCSETSF2: 0x402c542d,
  TIOCGPTN: 0x80045430,
  TIOCSPTLCK: 0x40045431,
  TIOCGDEV: 0x80045432,
  TIOCSIG: 0x40045436,
  TIOCVHANGUP: 0x5437,
  TIOCGPKT: 0x80045438,
  TIOCGPTLCK: 0x80045439,
  TIOCGEXCL: 0x80045440,
  TIOCPKT: 0x5420,
  TIOCGPTPEER: 0x5441,
  /** The C library's `ttyname`: the terminal's path, NUL ended, into 32 bytes. */
  ORIVON_TTYNAME: 0x54f0
} as const

export const TTYNAME_BYTES = 32
/** `struct termio`: four 16-bit flags, `c_line` and 8 control characters. */
const TERMIO_BYTES = 18
const TERMIO_CC = 8

/** The requests whose argument points into the program's memory: a null pointer is a fault, as on Linux. */
const POINTED: ReadonlySet<number> = new Set([
  0x5401, 0x5402, 0x5403, 0x5404, 0x5405, 0x5406, 0x5407, 0x5408, 0x540f, 0x5410, 0x5411, 0x5412, 0x5413, 0x5414, 0x541b,
  0x5423, 0x5424, 0x5429, 0x802c542a, 0x402c542b, 0x402c542c, 0x402c542d, 0x80045430, 0x40045431, 0x80045432, 0x80045438,
  0x80045439, 0x80045440, 0x5420
])

/** The requests that change the terminal: TCSETS and its kind, TCSBRK, TCXONC and TCFLSH. */
const CHANGING: ReadonlySet<number> = new Set([
  0x5402, 0x5403, 0x5404, 0x5406, 0x5407, 0x5408, 0x5409, 0x540a, 0x540b, 0x402c542b, 0x402c542c, 0x402c542d
])

/** The old `termio` requests: the low halves of the flags, and the first 8 control characters. */
function termio (call: Call, tty: Tty, code: number, at: number): number {
  const bytes = call.memory.bytes(at, TERMIO_BYTES)
  const view = new DataView(bytes.buffer, bytes.byteOffset, TERMIO_BYTES)
  const modes = copyTermios(tty.discipline.modes)
  const words = ['iflag', 'oflag', 'cflag', 'lflag'] as const
  if (code === REQUEST.TCGETA) {
    words.forEach((word, index) => { view.setUint16(index * 2, modes[word] & 0xffff, true) })
    bytes[8] = modes.line
    bytes.set(modes.cc.subarray(0, TERMIO_CC), 9)
    return E.SUCCESS
  }
  words.forEach((word, index) => { modes[word] = ((modes[word] & ~0xffff) | view.getUint16(index * 2, true)) >>> 0 })
  modes.cc.set(bytes.subarray(9, 9 + TERMIO_CC))
  if (code === REQUEST.TCSETAF) tty.discipline.flushInput()
  tty.discipline.setModes(modes)
  tty.arrived()
  return E.SUCCESS
}

export function writeInt (call: Call, at: number, value: number): number {
  call.memory.u32(at, value)
  return E.SUCCESS
}

export function readInt (call: Call, at: number): number {
  return call.memory.readU32(at) | 0
}

function setModes (call: Call, tty: Tty, at: number, bytes: number, flush: boolean): number {
  const modes = readTermios(call.memory.bytes(at, bytes), tty.discipline.modes)
  if (flush) tty.discipline.flushInput()
  tty.discipline.setModes(modes)
  tty.arrived()
  return E.SUCCESS
}

/** `pty`: asked on the master end, which may see and set what the program's end has, whatever controls it. */
export function ttyIoctl (call: Call, tty: Tty, request: number, argument: number, master = false): number | undefined {
  const at = argument >>> 0
  const code = request >>> 0
  const { discipline } = tty
  if (at === 0 && POINTED.has(code)) throw fail(E.FAULT)
  // Changing the terminal from behind raises SIGTTOU; the program asks again once that has been dealt with.
  if (!master && CHANGING.has(code) && !checkChange(call.kernel, tty, call.process)) throw fail(E.INTR)
  const job = jobIoctl(call, tty, code, at, master)
  if (job !== undefined) return job
  switch (code) {
    case REQUEST.TCGETA:
    case REQUEST.TCSETA:
    case REQUEST.TCSETAW:
    case REQUEST.TCSETAF: return termio(call, tty, code, at)
    case REQUEST.TCGETS: writeTermios(call.memory.bytes(at, TERMIOS_BYTES), discipline.modes); return E.SUCCESS
    case REQUEST.TCGETS2: writeTermios(call.memory.bytes(at, TERMIOS2_BYTES), discipline.modes); return E.SUCCESS
    case REQUEST.TCSETS:
    case REQUEST.TCSETSW: return setModes(call, tty, at, TERMIOS_BYTES, false)
    case REQUEST.TCSETSF: return setModes(call, tty, at, TERMIOS_BYTES, true)
    case REQUEST.TCSETS2:
    case REQUEST.TCSETSW2: return setModes(call, tty, at, TERMIOS2_BYTES, false)
    case REQUEST.TCSETSF2: return setModes(call, tty, at, TERMIOS2_BYTES, true)
    // Output is taken as it is written, so there is nothing to wait for and no line to break.
    case REQUEST.TCSBRK:
    case REQUEST.TCSBRKP:
    case REQUEST.TIOCSBRK:
    case REQUEST.TIOCCBRK: return E.SUCCESS
    case REQUEST.TCXONC:
      if (at > 3) throw fail(E.INVAL)
      if (at < 2) discipline.stopped = at === 0
      else discipline.sendControl(at === 3)
      tty.changed()
      return E.SUCCESS
    case REQUEST.TCFLSH:
      if (at > 2) throw fail(E.INVAL)
      if (at !== 1) discipline.flushInput()
      tty.onFlush?.(at !== 1, at !== 0)
      tty.changed()
      return E.SUCCESS
    case REQUEST.TIOCEXCL: tty.exclusive = true; return E.SUCCESS
    case REQUEST.TIOCNXCL: tty.exclusive = false; return E.SUCCESS
    case REQUEST.TIOCGEXCL: return writeInt(call, at, Number(tty.exclusive))
    case REQUEST.TIOCOUTQ: return writeInt(call, at, 0)
    case REQUEST.TIOCSTI: throw fail(E.IO)
    case REQUEST.TIOCGWINSZ: {
      const view = call.memory.bytes(at, 8)
      const data = new DataView(view.buffer, view.byteOffset, 8)
      data.setUint16(0, tty.size.rows, true)
      data.setUint16(2, tty.size.columns, true)
      data.setUint16(4, tty.size.width, true)
      data.setUint16(6, tty.size.height, true)
      return E.SUCCESS
    }
    case REQUEST.TIOCSWINSZ: {
      const view = call.memory.bytes(at, 8)
      const data = new DataView(view.buffer, view.byteOffset, 8)
      tty.resize({ rows: data.getUint16(0, true), columns: data.getUint16(2, true), width: data.getUint16(4, true), height: data.getUint16(6, true) })
      return E.SUCCESS
    }
    case REQUEST.FIONREAD:
    case REQUEST.FIONREAD_WASI: return writeInt(call, at, discipline.canonical ? discipline.queued : discipline.available)
    case REQUEST.TIOCGETD: return writeInt(call, at, 0)
    case REQUEST.TIOCSETD:
      if (readInt(call, at) !== 0) throw fail(E.INVAL)
      return E.SUCCESS
    case REQUEST.TIOCSIG: {
      if (!master) throw fail(E.NOTTY)
      const signal = argument | 0
      if (signal !== 2 && signal !== 3 && signal !== 20) throw fail(E.INVAL)
      if ((discipline.modes.lflag & LFLAG.NOFLSH) === 0) discipline.flushInput()
      tty.signalForeground(signal)
      return E.SUCCESS
    }
    case REQUEST.TIOCVHANGUP: throw fail(E.PERM)
    case REQUEST.TIOCGDEV: return writeInt(call, at, (136 << 8) | tty.number)
    case REQUEST.ORIVON_TTYNAME: {
      const bytes = call.memory.bytes(at, TTYNAME_BYTES)
      bytes.fill(0)
      bytes.set(new TextEncoder().encode(tty.path).subarray(0, TTYNAME_BYTES - 1))
      return E.SUCCESS
    }
    // Not a terminal's own: what every file has is tried next (calls/linux-ioctl.ts).
    default: return undefined
  }
}
