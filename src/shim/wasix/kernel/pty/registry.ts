// The pseudo terminals of a family, by their number in `/dev/pts`. The page's terminal is `/dev/pts/0`.

import { E, fail } from '../errno.js'
import { LIMITS } from '../limits.js'
import type { Call, Kernel, OpenFile } from '../types.js'
import { controllingOf, familyOf } from './control.js'
import { MasterFile, Pty, SlaveFile } from './pair.js'
import type { Tty } from './tty.js'

export function openMaster (call: Call, flags: number): MasterFile {
  const { kernel } = call
  const table = familyOf(kernel).ptys
  if (table.size >= LIMITS.pseudoTerminals) throw fail(E.NOSPC)
  let number = familyOf(kernel).page === undefined ? 0 : 1
  while (table.has(number)) number++
  const pty = new Pty(kernel, number, () => { table.delete(number) })
  table.set(number, pty)
  return new MasterFile(pty, flags)
}

/** The numbers there are, for listing `/dev/pts`. */
export function ptyNumbers (kernel: Kernel): number[] {
  const page = familyOf(kernel).page
  return [...(page === undefined ? [] : [page.number]), ...familyOf(kernel).ptys.keys()].sort((a, b) => a - b)
}

/** The terminal of `/dev/pts/N`; undefined when there is none. */
export function ptyTty (kernel: Kernel, number: number): Tty | undefined {
  const page = familyOf(kernel).page
  return page?.number === number ? page : familyOf(kernel).ptys.get(number)?.tty
}

export function hasPty (kernel: Kernel, number: number): boolean {
  return ptyNumbers(kernel).includes(number)
}

export function openSlave (call: Call, number: number, flags: number): OpenFile {
  const { kernel } = call
  if (familyOf(kernel).page?.number === number) {
    const file = familyOf(kernel).pageFile
    if (file === undefined) throw fail(E.NXIO)
    return file
  }
  const pty = familyOf(kernel).ptys.get(number)
  if (pty === undefined) throw fail(E.NOENT)
  if (pty.locked) throw fail(E.IO)
  if (pty.tty.exclusive) throw fail(E.BUSY)
  return new SlaveFile(pty, flags)
}

/** `/dev/tty`: the calling process's controlling terminal, where it has a pseudo one or the page's. */
export function openControlling (call: Call, flags: number): OpenFile | undefined {
  const tty = controllingOf(call.kernel, call.process)
  if (tty === undefined) return undefined
  const pty = [...familyOf(call.kernel).ptys.values()].find((one) => one.tty === tty)
  if (pty !== undefined) return new SlaveFile(pty, flags)
  return familyOf(call.kernel).pageFile
}
