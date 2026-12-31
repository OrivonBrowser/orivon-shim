// `struct termios` as the C library's headers lay it out: 32-bit flags, `c_line`, 32 control characters, two speeds, 60
// bytes. `struct termios2` has 19 control characters and is 44. The values are Linux's asm-generic ones.

export const IFLAG = { PARMRK: 0o10, ISTRIP: 0o40, INLCR: 0o100, IGNCR: 0o200, ICRNL: 0o400, IUCLC: 0o1000, IXON: 0o2000, IXANY: 0o4000, IXOFF: 0o10000, IUTF8: 0o40000 } as const
export const OFLAG = { OPOST: 1, OLCUC: 2, ONLCR: 4, OCRNL: 8, ONOCR: 0o20, ONLRET: 0o40, TABDLY: 0o14000, TAB3: 0o14000 } as const
export const CFLAG = { CSIZE: 0o60, CS8: 0o60, CREAD: 0o200, PARENB: 0o400 } as const
export const LFLAG = { ISIG: 1, ICANON: 2, ECHO: 0o10, ECHOE: 0o20, ECHOK: 0o40, ECHONL: 0o100, NOFLSH: 0o200, TOSTOP: 0o400, ECHOCTL: 0o1000, ECHOPRT: 0o2000, ECHOKE: 0o4000, IEXTEN: 0o100000, EXTPROC: 0o200000 } as const
export const CC = { INTR: 0, QUIT: 1, ERASE: 2, KILL: 3, EOF: 4, TIME: 5, MIN: 6, START: 8, STOP: 9, SUSP: 10, EOL: 11, REPRINT: 12, DISCARD: 13, WERASE: 14, LNEXT: 15, EOL2: 16 } as const

export const CC_COUNT = 32
export const TERMIOS_BYTES = 60
export const TERMIOS2_CC = 19
export const TERMIOS2_BYTES = 44
const B38400 = 0o17

export interface Termios {
  iflag: number
  oflag: number
  cflag: number
  lflag: number
  line: number
  readonly cc: Uint8Array
  ispeed: number
  ospeed: number
}

/** What a terminal starts with on Linux. */
export function defaultTermios (): Termios {
  const cc = new Uint8Array(CC_COUNT)
  cc.set([3, 28, 127, 21, 4, 0, 1, 0, 17, 19, 26, 0, 18, 15, 23, 22, 0])
  return {
    iflag: IFLAG.ICRNL | IFLAG.IXON,
    oflag: OFLAG.OPOST | OFLAG.ONLCR,
    cflag: B38400 | CFLAG.CS8 | CFLAG.CREAD,
    lflag: LFLAG.ISIG | LFLAG.ICANON | LFLAG.ECHO | LFLAG.ECHOE | LFLAG.ECHOK | LFLAG.ECHOCTL | LFLAG.ECHOKE | LFLAG.IEXTEN,
    line: 0,
    cc,
    ispeed: B38400,
    ospeed: B38400
  }
}

export function copyTermios (from: Termios): Termios {
  return { ...from, cc: new Uint8Array(from.cc) }
}

/** Writes `modes` into `bytes`: 60 of them, or 44 for `struct termios2`. */
export function writeTermios (bytes: Uint8Array, modes: Termios): void {
  bytes.fill(0)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const short = bytes.length === TERMIOS2_BYTES
  view.setUint32(0, modes.iflag, true)
  view.setUint32(4, modes.oflag, true)
  view.setUint32(8, modes.cflag, true)
  view.setUint32(12, modes.lflag, true)
  bytes[16] = modes.line
  bytes.set(modes.cc.subarray(0, short ? TERMIOS2_CC : CC_COUNT), 17)
  view.setUint32(short ? 36 : 52, modes.ispeed, true)
  view.setUint32(short ? 40 : 56, modes.ospeed, true)
}

export function readTermios (bytes: Uint8Array, before: Termios): Termios {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const short = bytes.length === TERMIOS2_BYTES
  const cc = new Uint8Array(before.cc)
  cc.set(bytes.subarray(17, 17 + (short ? TERMIOS2_CC : CC_COUNT)))
  return {
    iflag: view.getUint32(0, true),
    oflag: view.getUint32(4, true),
    cflag: view.getUint32(8, true),
    lflag: view.getUint32(12, true),
    line: bytes[16] as number,
    cc,
    ispeed: view.getUint32(short ? 36 : 52, true),
    ospeed: view.getUint32(short ? 40 : 56, true)
  }
}
