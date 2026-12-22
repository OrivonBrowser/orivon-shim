// Unwinding and rewinding the program's stack with asyncify: fork, vfork, setjmp and longjmp. Each import unwinds, leaves
// in `guest.onUnwound` what to do with the frames, and answers when the rewind brings the program back to it. A program
// built with exceptions has none of this: its vfork forks only the environment (proc_fork_env, the kernel's) and its C
// library jumps back by itself.

import { Errno } from '../../../wasi/errno.js'
import { beginRewind, beginUnwind, endUnwind, framesEnd, restoreGlobals, saveGlobals, stackRoom, State, type Asyncify, type StackRoom } from '../asyncify.js'
import type { SavedStack } from '../../messages.js'
import { contextStack, inFirstContext } from './contexts.js'
import { deliverSignals, stackState, switcher } from '../reentry.js'
import { decodeState, encodeState } from '../saved.js'
import { SNAPSHOT_STRUCT } from '../snapshots.js'
import type { Guest, LocalFamily } from '../types.js'

/** Errno numbers the shared table does not name. */
const NOEXEC = 45
const NOMEM = 48
const OVERFLOW = 61
/** What Wasmer ends a program with when it restores a stack it does not hold. */
const UNKNOWN_SNAPSHOT = 79

/** The program's own memory. */
function memoryOf (guest: Guest): WebAssembly.Memory {
  return guest.run.memory
}

function room (guest: Guest): StackRoom {
  const found = stackRoom(guest.instance, memoryOf(guest), guest.run.entry)
  // A context has its own stack, so the frames go in its free part and not the first one's.
  const own = contextStack(guest)
  return own === undefined ? found : { low: own.low, pointer: found.pointer }
}

/** Writes a value in the program's memory, which may have grown since the last look. */
function view (guest: Guest): DataView {
  // The engine may not have told this thread yet.
  memoryOf(guest).grow(0)
  return new DataView(memoryOf(guest).buffer)
}

/** Unwinds the program and runs `then` with the frames; false when the stack has no room even to begin. */
function unwind (guest: Guest, asyncify: Asyncify, then: (frames: Uint8Array, room: StackRoom) => 'again' | 'left'): boolean {
  const at = room(guest)
  if (!beginUnwind(asyncify, memoryOf(guest), at)) return false
  guest.onUnwound = () => then(endUnwind(asyncify, memoryOf(guest), at), at)
  return true
}

/** Puts frames back for the next call of the entry. */
function rewind (guest: Guest, asyncify: Asyncify, frames: Uint8Array): 'again' {
  beginRewind(asyncify, memoryOf(guest), room(guest).low, frames)
  return 'again'
}

/** The rewind has reached the import it left: the stack is back, and signals that waited for it run. */
function landed (guest: Guest, asyncify: Asyncify): void {
  asyncify.stopRewind()
  const { deferred } = stackState(guest)
  if (deferred.length > 0) deliverSignals(guest, deferred.splice(0))
}

/** Puts a child's stack back, before the entry that rewinds to the fork is called. */
export function resumeStack (guest: Guest, stack: SavedStack, value: number): void {
  const asyncify = switcher(guest)
  if (asyncify === undefined) throw new Error('a program with a saved stack is built with asyncify')
  const saved = decodeState(stack.frames)
  const state = stackState(guest)
  state.handlers = [...saved.handlers]
  state.snapshots = saved.snapshots
  state.answer = BigInt(value)
  restoreGlobals(guest.instance, saved.globals)
  rewind(guest, asyncify, saved.frames)
}

export const stackFunctions: LocalFamily = (guest) => {
  const state = stackState(guest)
  // A forked child begins by putting its parent's stack back.
  guest.onRewind = (entry) => { resumeStack(guest, entry.stack, entry.value) }

  const stackCheckpoint = (at: number, valueAt: number): number => {
    const asyncify = switcher(guest)
    if (asyncify === undefined) return guest.call('proc_exit', NOEXEC)
    if (asyncify.state() === State.REWINDING) {
      landed(guest, asyncify)
      view(guest).setBigUint64(valueAt >>> 0, state.answer, true)
      return Errno.SUCCESS
    }
    // A jmp_buf outside memory is a fault before any frame moves.
    view(guest).getUint8((at >>> 0) + SNAPSHOT_STRUCT - 1)
    const started = unwind(guest, asyncify, (frames) => {
      const snapshot = { frames, globals: saveGlobals(guest.instance, guest.run.info), handlers: [...state.handlers] }
      const kept = state.snapshots.take(memoryOf(guest), at >>> 0, valueAt >>> 0, snapshot)
      state.answer = 0n
      if (!kept) guest.call('proc_exit', NOMEM)
      return rewind(guest, asyncify, frames)
    })
    return started ? Errno.SUCCESS : OVERFLOW
  }

  const stackRestore = (at: number, value: bigint): void => {
    const asyncify = switcher(guest)
    const snapshot = state.snapshots.find(memoryOf(guest), at >>> 0)
    if (asyncify === undefined || snapshot === undefined) {
      guest.call('proc_exit', asyncify === undefined ? NOEXEC : UNKNOWN_SNAPSHOT)
      return
    }
    unwind(guest, asyncify, () => {
      // The stack the jump leaves is dropped, the handlers that ran on it with it.
      state.handlers = [...snapshot.handlers]
      state.answer = value
      restoreGlobals(guest.instance, snapshot.globals)
      return rewind(guest, asyncify, snapshot.frames)
    })
  }

  const forkCopy = (asyncify: Asyncify, pidAt: number): number => {
    const started = unwind(guest, asyncify, (frames, at) => {
      const saved = encodeState({ frames, globals: saveGlobals(guest.instance, guest.run.info), handlers: state.handlers, snapshots: state.snapshots })
      // The child's memory is a copy of this one, so the stack travels in the free room above the frames.
      const from = framesEnd(at, frames)
      let errno: number = NOMEM
      if (from + saved.length <= at.pointer) {
        new Uint8Array(memoryOf(guest).buffer).set(saved, from)
        state.busy = true
        errno = guest.call('$fork_copy', pidAt, from, saved.length)
        state.busy = false
      }
      state.answer = BigInt(errno)
      return rewind(guest, asyncify, frames)
    })
    return started ? Errno.SUCCESS : OVERFLOW
  }

  const forkBorrow = (asyncify: Asyncify, pidAt: number): number => {
    const started = unwind(guest, asyncify, (frames) => {
      const globals = saveGlobals(guest.instance, guest.run.info)
      state.busy = true
      const errno = guest.call('$fork_borrow', pidAt)
      state.busy = false
      if (errno === Errno.SUCCESS) {
        const pid = view(guest).getUint32(pidAt, true)
        view(guest).setUint32(pidAt, 0, true)
        state.borrowed = { frames, globals, handlers: [...state.handlers], pidAt, pid }
      }
      state.answer = BigInt(errno)
      return rewind(guest, asyncify, frames)
    })
    return started ? Errno.SUCCESS : OVERFLOW
  }

  const fork = (copyMemory: number, pidAt: number): number => {
    const asyncify = switcher(guest)
    if (asyncify === undefined) return guest.call('proc_exit', NOEXEC)
    if (asyncify.state() === State.REWINDING) {
      landed(guest, asyncify)
      return Number(state.answer)
    }
    if (guest.run.info.dynamic !== undefined || state.borrowed !== undefined || !inFirstContext(guest)) return Errno.NOTSUP
    return copyMemory === 0 ? forkBorrow(asyncify, pidAt >>> 0) : forkCopy(asyncify, pidAt >>> 0)
  }

  /** The child of a vfork has gone: drops its stack and takes the parent's up again, at the fork it answers. */
  const backToParent = (): void => {
    const asyncify = switcher(guest)
    const borrowed = state.borrowed
    if (asyncify === undefined || borrowed === undefined) return
    unwind(guest, asyncify, () => {
      state.borrowed = undefined
      state.handlers = [...borrowed.handlers]
      state.answer = 0n
      restoreGlobals(guest.instance, borrowed.globals)
      view(guest).setUint32(borrowed.pidAt, borrowed.pid, true)
      return rewind(guest, asyncify, borrowed.frames)
    })
  }

  /** An exit that `abort` made of a signal ends the program by that signal. */
  const ending = (name: 'proc_exit' | 'proc_exit2', code: number): void => {
    const signal = guest.endedBy?.(code)
    if (signal === undefined) guest.call(name, code)
    else guest.call('$signal_exit', signal)
  }

  const leave = (code: number): void => {
    if (state.borrowed === undefined) { ending('proc_exit2', code); return }
    guest.call('proc_exit2', code)
    backToParent()
  }

  const exec = (name: 'proc_exec' | 'proc_exec2' | 'proc_exec3' | 'proc_exec4') => (...args: number[]): number => {
    const errno = guest.call(name, ...args)
    if (errno === Errno.SUCCESS) backToParent()
    return errno
  }

  return {
    stack_checkpoint: stackCheckpoint,
    stack_restore: stackRestore,
    proc_fork: fork,
    proc_exit2: leave,
    proc_exit: (code: number): void => {
      // A vfork child that calls exit leaves like one that calls _exit; in any other program this ends it.
      if (state.borrowed !== undefined) leave(code)
      else ending('proc_exit', code)
    },
    proc_exec: exec('proc_exec'),
    proc_exec2: exec('proc_exec2'),
    proc_exec3: exec('proc_exec3'),
    proc_exec4: exec('proc_exec4')
  }
}
