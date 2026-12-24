// The terminals of a family, and who hears each: a terminal controls the processes of one session, and its keys signal
// the group in front (jobs/tty.ts).

import { jobOf, living, signalGroup } from '../jobs/groups.js'
import { SIGWINCH } from '../signals.js'
import type { Kernel, OpenFile, Process } from '../types.js'
import type { Pty } from './pair.js'
import type { Tty } from './tty.js'

/** `si_code` of a signal the terminal raises. */
const SI_KERNEL = 0x80

interface Family {
  /** The page's terminal, which the program the site started has as its own. */
  page: Tty | undefined
  pageFile: OpenFile | undefined
  /** The pseudo terminals, by their number in `/dev/pts`. */
  readonly ptys: Map<number, Pty>
}

const families = new WeakMap<Kernel, Family>()

export function familyOf (kernel: Kernel): Family {
  let family = families.get(kernel)
  if (family === undefined) families.set(kernel, family = { page: undefined, pageFile: undefined, ptys: new Map() })
  return family
}

export function ttysOf (kernel: Kernel): Tty[] {
  const { page, ptys } = familyOf(kernel)
  return [...(page === undefined ? [] : [page]), ...[...ptys.values()].map((pty) => pty.tty)]
}

export function controllingOf (kernel: Kernel, process: Process): Tty | undefined {
  const { sid } = jobOf(process)
  return ttysOf(kernel).find((tty) => tty.session === sid)
}

export function attachedTo (kernel: Kernel, tty: Tty): Process[] {
  return living(kernel).filter((process) => jobOf(process).sid === tty.session)
}

/** A signal from the keyboard, to the group in front. */
export function signalForeground (kernel: Kernel, tty: Tty, signal: number): void {
  if (tty.foreground > 0) signalGroup(kernel, tty.foreground, signal, undefined, { signal, code: SI_KERNEL })
}

/** A new size: the group in front hears SIGWINCH. */
export function signalResized (kernel: Kernel, tty: Tty): void {
  signalForeground(kernel, tty, SIGWINCH)
}
