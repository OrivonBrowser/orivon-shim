// `O_ASYNC`: a signal to whoever owns an open file each time new input or new room arrives on it, and the other signals
// an open file may send its owner (`F_NOTIFY`, a broken lease).

import { signalGroup } from '../jobs/groups.js'
import { deliver, SIGNAL_MOST } from '../signals.js'
import type { Kernel, OpenFile } from '../types.js'
import { onReleased } from '../descriptors.js'

export const O_ASYNC = 0x20
export const SIGIO = 29
/** `F_OWNER_TID`, `F_OWNER_PID` and `F_OWNER_PGRP`. */
export const OWNER = { TID: 0, PID: 1, PGRP: 2 } as const
/** The `si_code` of a file's signal, and the `si_band` Linux gives with it. */
export const POLL = { IN: 1, OUT: 2, MSG: 3 } as const
const BAND: Readonly<Record<number, number>> = { 1: 0x41, 2: 0x304, 3: 0x441 }

export interface Owner { readonly type: number, readonly id: number }

interface Async {
  owner: Owner
  /** 0 for SIGIO. */
  signal: number
  /** The descriptor `O_ASYNC` or a lease was last asked for on, which `si_fd` names. */
  fd: number
  stop: (() => void) | undefined
}

const states = new WeakMap<OpenFile, Async>()

export function asyncOf (file: OpenFile): Async {
  let state = states.get(file)
  if (state === undefined) states.set(file, state = { owner: { type: OWNER.PID, id: 0 }, signal: 0, fd: -1, stop: undefined })
  return state
}

/** Sends the file's owner its signal, or `signal`; nothing where no owner was set. */
export function signalOwner (kernel: Kernel, file: OpenFile, signal?: number, code: number = POLL.IN): void {
  const { owner, signal: chosen, fd } = asyncOf(file)
  if (owner.id <= 0) return
  const sent = signal ?? (chosen === 0 ? SIGIO : chosen)
  if (sent > SIGNAL_MOST) return
  // Linux says which file only where the program chose the signal.
  const source = chosen === 0 || signal !== undefined ? { signal: sent, code } : { signal: sent, code, band: BAND[code] as number, fd }
  if (owner.type === OWNER.PGRP) {
    signalGroup(kernel, owner.id, sent, undefined, source)
    return
  }
  const thread = owner.type === OWNER.TID ? [...kernel.processes.values()].flatMap((process) => [...process.threads.values()]).find((one) => one.tid === owner.id) : undefined
  const process = thread?.process ?? kernel.processes.get(owner.id)
  if (process !== undefined) deliver(kernel, process, sent, thread, true, source)
}

/** The files whose listening ends with their last descriptor. */
const cleared = new WeakSet<OpenFile>()

/** Follows `file.flags`: called after they change. */
export function asyncChanged (kernel: Kernel, file: OpenFile, fd?: number): void {
  const state = asyncOf(file)
  if (fd !== undefined && (file.flags & O_ASYNC) !== 0) state.fd = fd
  if ((file.flags & O_ASYNC) === 0) {
    state.stop?.()
    state.stop = undefined
    return
  }
  if (state.stop !== undefined) return
  let { inputEdge, outputEdge } = file.readiness()
  const stop = file.onChange(() => {
    const now = file.readiness()
    const input = now.inputEdge > inputEdge && now.readable
    const arrived = input || (now.outputEdge > outputEdge && now.writable)
    inputEdge = now.inputEdge
    outputEdge = now.outputEdge
    if (arrived) signalOwner(kernel, file, undefined, input ? POLL.IN : POLL.OUT)
  })
  state.stop = stop
  // Once for each file, however often O_ASYNC is set again.
  if (!cleared.has(file)) {
    cleared.add(file)
    onReleased(file, () => { state.stop?.() })
  }
}
