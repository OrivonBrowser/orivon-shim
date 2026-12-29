// Unwinding and rewinding the program's stack with asyncify: fork, vfork, setjmp and longjmp. Each import unwinds, leaves
// in `guest.onUnwound` what to do with the frames, and answers when the rewind brings the program back to it. A program
// built with exceptions has none of this: its vfork forks only the environment (proc_fork_env, the kernel's) and its C
// library jumps back by itself.

import { Errno } from '../../../wasi/errno.js'
import { beginRewind, beginUnwind, endUnwind, framesEnd, restoreGlobals, saveGlobals, State, type Asyncify, type Globals, type StackRoom } from '../asyncify.js'
import { growMemory } from '../../memory-size.js'
import type { SavedStack } from '../../messages.js'
import { restoreContexts, saveContexts, type SavedContexts } from './context-fork.js'
import { linkedStack, madeContexts, stackRoomNow } from './contexts.js'
import { deliverSignals, stackState, switcher } from '../reentry.js'
import { sessionOf } from '../dynamic/index.js'
import { decodeState, encodeState } from '../saved.js'
import { SNAPSHOT_STRUCT } from '../snapshots.js'
import type { Guest, LocalFamily } from '../types.js'

/** Errno numbers the shared table does not name. */
const NOEXEC = 45
const NOMEM = 48
const OVERFLOW = 61
/** What Wasmer ends a program with when it restores a stack it does not hold. */
const UNKNOWN_SNAPSHOT = 79
/** `proc_fork`'s "copy the memory" argument that asks for the arena instead: what the C library passes. */
const SHARE_MEMORY = 2
const PAGE = 65536

const save = (guest: Guest): Globals => saveGlobals(guest.instance, guest.run.info, linkedStack(guest))
const restore = (guest: Guest, globals: Globals): void => { restoreGlobals(guest.instance, globals, linkedStack(guest)) }

/** Where the running stack ends: at the innermost handler entered from a loop, else (0) at the thread's entry. */
const bottomNow = (guest: Guest): number => stackState(guest).loops.at(-1)?.id ?? 0

/** Unwinds the program and runs `then` with the frames; false when the stack has no room even to begin. The stack put back ends at `bottom`. */
function unwind (guest: Guest, asyncify: Asyncify, then: (frames: Uint8Array, room: StackRoom) => void | Promise<void>, bottom = bottomNow(guest)): boolean {
  const at = stackRoomNow(guest)
  if (!beginUnwind(asyncify, guest.memory, at)) return false
  stackState(guest).bottom = bottom
  guest.onUnwound = () => then(endUnwind(asyncify, guest.memory, at), at)
  return true
}

/** Puts frames back for the next call of the entry. */
function rewind (guest: Guest, asyncify: Asyncify, frames: Uint8Array): void {
  beginRewind(asyncify, guest.memory, stackRoomNow(guest).low, frames)
}

/** The rewind has reached the import it left: the stack is back, and signals that waited for it run. */
function landed (guest: Guest, asyncify: Asyncify): void {
  asyncify.stopRewind()
  const { deferred } = stackState(guest)
  if (deferred.length > 0) deliverSignals(guest, deferred.splice(0))
}

/**
 * A thread-local reached through the linker's offset table (the compiler's own __THREW__ is) is found by a global that only
 * __wasm_init_tls sets, and a copied program never calls it. So it is called on the thread's own block, whose bytes are
 * put back after: it writes the block's first values over them.
 */
function relocateThreadLocals (guest: Guest): void {
  const exports = guest.instance.exports as Record<string, unknown>
  const { __wasm_init_tls: init, __tls_base: base, __tls_size: size } = exports
  if (linkedStack(guest) !== undefined || typeof init !== 'function' || !(base instanceof WebAssembly.Global) || !(size instanceof WebAssembly.Global)) return
  const at = Number(base.value) >>> 0
  const length = Number(size.value) >>> 0
  if (at === 0 || length === 0) return
  const kept = guest.memory.bytes(at, length).slice()
  ;(init as (at: number) => void)(at)
  guest.memory.bytes(at, length).set(kept)
}

/** Puts a child's stack back, before the entry that rewinds to the fork is called; answers as restoreContexts does. */
export function resumeStack (guest: Guest, stack: SavedStack, value: number): (() => Promise<unknown>) | undefined {
  const asyncify = switcher(guest)
  if (asyncify === undefined) throw new Error('a program with a saved stack is built with asyncify')
  const saved = decodeState(stack.frames)
  const state = stackState(guest)
  state.handlers = [...saved.handlers]
  state.snapshots = saved.snapshots
  state.answer = BigInt(value)
  state.loopsMade = saved.loopsMade ?? 0
  state.alone = saved.alone
  state.loops = saved.alone === undefined ? [] : [saved.alone]
  state.bottom = saved.alone?.id ?? 0
  const start = saved.contexts === undefined ? undefined : restoreContexts(guest, saved.contexts)
  restore(guest, saved.globals)
  relocateThreadLocals(guest)
  rewind(guest, asyncify, saved.frames)
  return start
}

export const stackFunctions: LocalFamily = (guest) => {
  const state = stackState(guest)
  // A forked child begins by putting its parent's stack back.
  guest.onRewind = (entry) => resumeStack(guest, entry.stack, entry.value)

  const stackCheckpoint = (at: number, valueAt: number): number => {
    const asyncify = switcher(guest)
    if (asyncify === undefined) return guest.call('proc_exit', NOEXEC)
    if (asyncify.state() === State.REWINDING) {
      landed(guest, asyncify)
      guest.memory.u64(valueAt >>> 0, state.answer)
      return Errno.SUCCESS
    }
    // A jmp_buf outside memory is a fault before any frame moves.
    guest.memory.readU8((at >>> 0) + SNAPSHOT_STRUCT - 1)
    const started = unwind(guest, asyncify, (frames) => {
      const snapshot = { frames, globals: save(guest), handlers: [...state.handlers], loop: state.bottom }
      const kept = state.snapshots.take(guest.memory, at >>> 0, valueAt >>> 0, snapshot)
      state.answer = 0n
      if (!kept) guest.call('proc_exit', NOMEM)
      return rewind(guest, asyncify, frames)
    })
    return started ? Errno.SUCCESS : OVERFLOW
  }

  const stackRestore = (at: number, value: bigint): void => {
    const asyncify = switcher(guest)
    const snapshot = state.snapshots.find(guest.memory, at >>> 0)
    // The frames of a handler entered from a loop go when it returns.
    const gone = snapshot === undefined || (snapshot.loop !== 0 && !state.loops.some(({ id }) => id === snapshot.loop))
    if (asyncify === undefined || gone) {
      guest.call('proc_exit', asyncify === undefined ? NOEXEC : UNKNOWN_SNAPSHOT)
      return
    }
    const from = bottomNow(guest)
    unwind(guest, asyncify, () => {
      // The stack the jump leaves is dropped, the handlers that ran on it with it. What they had not yet handled stays pending.
      const left = state.handlers.length - (snapshot.loop === from ? snapshot.handlers.length : 0)
      for (const frame of state.handlers.slice(0, Math.max(0, left))) guest.channel.giveBack(frame.signals.slice(1))
      state.handlers = [...snapshot.handlers]
      state.answer = value
      restore(guest, snapshot.globals)
      return rewind(guest, asyncify, snapshot.frames)
    }, snapshot.loop)
  }

  let spare: { readonly at: number, readonly size: number } | undefined
  /** Room for a stack on its way to the child: the free part above the frames, else pages of its own, kept for the next. */
  const roomFor = (at: StackRoom, frames: Uint8Array, length: number): number | undefined => {
    const above = framesEnd(at, frames)
    if (above + length <= at.pointer) return above
    if (spare === undefined || spare.size < length) {
      const pages = Math.ceil(length / PAGE)
      try {
        spare = { at: growMemory(guest.run.memory, pages, guest.run.info.sizePage) * PAGE, size: pages * PAGE }
      } catch {
        return undefined
      }
    }
    return spare.at
  }

  /** Unwinds the thread, its contexts with it, and hands all of it to the kernel call `ask` makes; `answer` is what the
   *  import then answers. */
  const handOver = (asyncify: Asyncify, ask: (from: number, length: number) => number): number => {
    const started = unwind(guest, asyncify, (frames, at) => {
      const globals = save(guest)
      const send = (contexts: SavedContexts | undefined): void => {
        const copy = (tls: Array<[number, number]>): number => {
          const saved = encodeState({ frames, globals, handlers: state.handlers, snapshots: state.snapshots, tls, contexts, alone: state.loops.at(-1), loopsMade: state.loopsMade })
          // The child's memory is a copy of this one, so the stack travels in it.
          const from = roomFor(at, frames, saved.length)
          if (from === undefined) return NOMEM
          guest.memory.bytes(from, saved.length).set(saved)
          return ask(from, saved.length)
        }
        state.busy = true
        try {
          // A program with libraries is copied while no thread is loading one.
          const session = sessionOf(guest)
          state.answer = BigInt(session === undefined ? copy([]) : session.forking(copy))
        } finally {
          state.busy = false
        }
        rewind(guest, asyncify, frames)
      }
      const finish = (contexts: SavedContexts | undefined): void => {
        state.snapshots.drop(guest.memory)
        send(contexts)
      }
      return saveContexts(guest)?.then(finish) ?? finish(undefined)
    })
    return started ? Errno.SUCCESS : OVERFLOW
  }

  const forkBorrow = (asyncify: Asyncify, pidAt: number): number => {
    const started = unwind(guest, asyncify, (frames) => {
      const globals = save(guest)
      state.busy = true
      const errno = guest.call('$fork_borrow', pidAt)
      state.busy = false
      if (errno === Errno.SUCCESS) {
        const pid = guest.memory.readU32(pidAt)
        guest.memory.u32(pidAt, 0)
        state.borrowed = { frames, globals, handlers: [...state.handlers], pidAt, pid, loop: state.bottom, outer: state.borrowed }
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
    if (guest.constructing > 0) return Errno.NOTSUP
    // From a loop the frames below the handler stay where they are: the thread cannot start again, nor wait for its contexts to be saved.
    if (state.loops.length > 0 && (copyMemory === SHARE_MEMORY || madeContexts(guest) !== undefined)) return Errno.NOTSUP
    // The thread is started again over the same memory with the arena: only a refusal comes back. Not under a vfork's child,
    // whose parent's stack would be lost.
    if (copyMemory === SHARE_MEMORY && state.borrowed !== undefined) return Errno.NOTSUP
    if (copyMemory === SHARE_MEMORY) return handOver(asyncify, (from, length) => guest.call('$share_memory', from, length))
    if (copyMemory === 0) return forkBorrow(asyncify, pidAt >>> 0)
    return handOver(asyncify, (from, length) => guest.call('$fork_copy', pidAt >>> 0, from, length))
  }

  /** The child of a vfork has gone: drops its stack and takes the parent's up again, at the fork it answers. */
  const backToParent = (): void => {
    const asyncify = switcher(guest)
    const borrowed = state.borrowed
    if (asyncify === undefined || borrowed === undefined) return
    unwind(guest, asyncify, () => {
      state.borrowed = borrowed.outer
      state.handlers = [...borrowed.handlers]
      state.answer = 0n
      restore(guest, borrowed.globals)
      guest.memory.u32(borrowed.pidAt, borrowed.pid)
      return rewind(guest, asyncify, borrowed.frames)
    }, borrowed.loop)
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
