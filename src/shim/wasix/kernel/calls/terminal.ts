// The terminal a site shows a program in: its size and mode, in the 24 bytes of `__wasi_tty_t`.

import { E } from '../errno.js'
import { terminalOf } from '../terminal.js'
import type { Call, CallFamily } from '../types.js'

const TTY = { COLUMNS: 0, ROWS: 4, WIDTH: 8, HEIGHT: 12, STDIN: 16, STDOUT: 17, STDERR: 18, ECHO: 19, LINE_BUFFERED: 20, LINE_FEEDS: 21, SIZE: 24 } as const
/** What Wasmer answers for the size in pixels, and for everything where it runs with no terminal. */
const PIXELS = { WIDTH: 800, HEIGHT: 600 } as const
const NO_TERMINAL = { columns: 80, rows: 25 } as const

function isTerminal (call: Call, fd: number): boolean {
  return call.process.fds.get(fd)?.file.kind === 'terminal'
}

export const terminalCalls: CallFamily = {
  tty_get: (call, statePtr: number) => {
    const terminal = terminalOf(call.kernel)
    const bytes = call.memory.bytes(statePtr, TTY.SIZE)
    bytes.fill(0)
    const view = new DataView(bytes.buffer, bytes.byteOffset, TTY.SIZE)
    const size = terminal?.size ?? NO_TERMINAL
    view.setUint32(TTY.COLUMNS, size.columns, true)
    view.setUint32(TTY.ROWS, size.rows, true)
    view.setUint32(TTY.WIDTH, PIXELS.WIDTH, true)
    view.setUint32(TTY.HEIGHT, PIXELS.HEIGHT, true)
    if (terminal === undefined) return E.SUCCESS
    bytes[TTY.STDIN] = Number(isTerminal(call, 0))
    bytes[TTY.STDOUT] = Number(isTerminal(call, 1))
    bytes[TTY.STDERR] = Number(isTerminal(call, 2))
    bytes[TTY.ECHO] = Number(terminal.modes.echo)
    bytes[TTY.LINE_BUFFERED] = Number(terminal.modes.lineBuffered)
    bytes[TTY.LINE_FEEDS] = Number(terminal.modes.lineFeeds)
    return E.SUCCESS
  },
  // The modes only: the size is the site's, and a program's idea of it is not taken, as in Wasmer.
  tty_set: (call, statePtr: number) => {
    const bytes = call.memory.bytes(statePtr, TTY.SIZE)
    terminalOf(call.kernel)?.setModes({
      echo: bytes[TTY.ECHO] !== 0,
      lineBuffered: bytes[TTY.LINE_BUFFERED] !== 0,
      lineFeeds: bytes[TTY.LINE_FEEDS] !== 0
    })
    return E.SUCCESS
  }
}
