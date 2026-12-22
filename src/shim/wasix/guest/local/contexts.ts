// Several stacks in one thread, switched by the program. Each context is one WebAssembly.promising call of its function;
// a switch is a WebAssembly.Suspending import that wakes the other and waits to be woken. Every context but the first
// has its own part of the program's memory for its stack, so one may not write over what another left.

import { direct } from '../direct.js'
import { reentrant, stackState, unwinding } from '../reentry.js'
import type { Guest, ImportFunction, LocalFamily } from '../types.js'
import { guardedImport } from '../trampoline.js'
import { trapValue } from '../trap.js'
import { Errno } from './errnos.js'
import { signaturesOf, stackPointerOf } from './functions.js'

const MAIN = 0n
const PAGE = 65536
/** The first stacks are this large; past them, each is what a new thread gets by default, so thousands still fit. */
const LARGE_STACK = 1 << 20
const SMALL_STACK = 128 * 1024
const LARGE_STACKS = 32
const MOST_CONTEXTS = 1 << 16
/** The guard's answer for a switch that must suspend (trampoline.ts). */
const SWITCH = -1
/** What Wasmer exits with when a context's function returns. */
const RETURNED_STATUS = 129

interface Stack { readonly low: number, readonly high: number }

interface Wake {
  readonly resume: (value: number) => void
  readonly fail: (error: unknown) => void
}

interface Context {
  readonly id: bigint
  /** Undefined for the first context, which the thread's own entry is. */
  readonly entry: (() => void) | undefined
  started: boolean
  destroyed: boolean
  /** The stack pointer it had when it last switched away. */
  pointer: number
  stack: Stack | undefined
  /** Set while it waits in a switch. */
  wake: Wake | undefined
}

const context = (id: bigint, entry: (() => void) | undefined): Context =>
  ({ id, entry, started: entry === undefined, destroyed: false, pointer: 0, stack: undefined, wake: undefined })

class Contexts {
  readonly guest: Guest
  readonly all = new Map<bigint, Context>()
  current = MAIN
  #next = MAIN + 1n
  readonly #free: Stack[] = []
  #allocated = 0

  constructor (guest: Guest) {
    this.guest = guest
    this.all.set(MAIN, context(MAIN, undefined))
  }

  get supported (): boolean {
    // A vfork's child borrows this thread and has no contexts of its own, as in Wasmer.
    if (stackState(this.guest).borrowed !== undefined) return false
    const wasm = this.guest.wasm as unknown as { Suspending?: unknown, promising?: unknown }
    return typeof wasm.Suspending === 'function' && typeof wasm.promising === 'function'
  }

  create (entry: () => void): bigint | undefined {
    if (this.all.size > MOST_CONTEXTS) return undefined
    const id = this.#next++
    this.all.set(id, context(id, entry))
    return id
  }

  destroy (target: Context): void {
    target.destroyed = true
    this.all.delete(target.id)
    // A suspended call is failed with a trap, so it unwinds and its stack is freed without running code again.
    target.wake?.fail(trapValue(this.guest.wasm))
    this.#release(target)
  }

  /** Wakes `target`, and answers when something switches back. */
  switchTo (target: Context): Promise<number> | number {
    const from = this.all.get(this.current) as Context
    const pointer = stackPointerOf(this.guest)
    if (!target.started && pointer !== undefined && target.stack === undefined) {
      target.stack = this.#allocate()
      if (target.stack === undefined) return Errno.NOMEM
      target.pointer = target.stack.high
    }
    if (pointer !== undefined) {
      from.pointer = pointer.value as number
      pointer.value = target.pointer
    }
    const woken = new Promise<number>((resolve, reject) => { from.wake = { resume: resolve, fail: reject } })
    this.current = target.id
    if (target.started) {
      const wake = target.wake as Wake
      target.wake = undefined
      wake.resume(Errno.SUCCESS)
    } else {
      target.started = true
      // Not now: a chain of contexts that each start the next would otherwise nest JavaScript calls without end.
      queueMicrotask(() => { void this.#run(target) })
    }
    return woken
  }

  async #run (target: Context): Promise<void> {
    let failure: { readonly error: unknown } | undefined
    try {
      const { promising } = this.guest.wasm as unknown as { promising: (fn: () => void) => () => Promise<void> }
      const entry = promising(target.entry as () => void)
      for (;;) {
        await entry()
        // A stack that asyncify unwound (setjmp, longjmp) returns here to be called again.
        const unwound = this.guest.onUnwound
        if (unwound === undefined) break
        this.guest.onUnwound = undefined
        unwound()
      }
    } catch (error) {
      failure = { error }
    }
    if (target.destroyed) return
    // A context that returns or traps takes the program's first context with it, as in Wasmer.
    this.all.delete(target.id)
    this.#release(target)
    const main = this.all.get(MAIN) as Context
    this.current = MAIN
    const pointer = stackPointerOf(this.guest)
    if (pointer !== undefined) pointer.value = main.pointer
    const wake = main.wake as Wake
    main.wake = undefined
    wake.fail(failure === undefined ? this.#exitAfterReturn() : failure.error)
  }

  /** The error that ends the program when a context's function returns, with the status Wasmer ends with. */
  #exitAfterReturn (): unknown {
    try {
      this.guest.call('proc_exit', RETURNED_STATUS)
      return this.guest.end()
    } catch (error) {
      return error
    }
  }

  /** Pages of the program's own memory, grown here: its allocator asks for pages the same way and takes what it is given. */
  #allocate (): Stack | undefined {
    const reused = this.#free.pop()
    if (reused !== undefined) return reused
    const size = this.#allocated < LARGE_STACKS ? LARGE_STACK : SMALL_STACK
    try {
      const low = this.guest.run.memory.grow(size / PAGE) * PAGE
      this.#allocated++
      return { low, high: low + size }
    } catch {
      return undefined
    }
  }

  #release (target: Context): void {
    if (target.stack !== undefined) this.#free.push(target.stack)
    target.stack = undefined
  }
}

const all = new WeakMap<Guest, Contexts>()

function contextsOf (guest: Guest): Contexts {
  let contexts = all.get(guest)
  if (contexts === undefined) all.set(guest, contexts = new Contexts(guest))
  return contexts
}

/** A program may `fork` or `vfork` only from its first context. */
export function inFirstContext (guest: Guest): boolean {
  return (all.get(guest)?.current ?? MAIN) === MAIN
}

/** The part of memory the running context keeps its stack in; undefined in the first context, which has the program's own. */
export function contextStack (guest: Guest): { readonly low: number, readonly high: number } | undefined {
  const contexts = all.get(guest)
  return contexts?.all.get(contexts.current)?.stack
}

/** True while the running stack has a JavaScript frame on it, which no switch can suspend past. */
export function cannotSuspend (guest: Guest): boolean {
  return stackState(guest).inHandlers > 0
}

export const contextsFunctions: LocalFamily = (guest) => {
  const create = (idPointer: number, slot: number): number => {
    guest.attend()
    const contexts = contextsOf(guest)
    if (!contexts.supported) return Errno.NOTSUP
    const found = signaturesOf(guest).of(slot >>> 0)
    if (found.state !== 'found' || found.type.parameters.length > 0 || found.type.results.length > 0) return Errno.INVAL
    const at = idPointer >>> 0
    // Asked of GuestMemory, which looks again when another thread may have grown the memory.
    try { guest.memory.bytes(at, 8) } catch { return Errno.MEMVIOLATION }
    const id = contexts.create(found.fn as () => void)
    if (id === undefined) return Errno.NOMEM
    guest.memory.view.setBigUint64(at, id, true)
    return Errno.SUCCESS
  }

  const destroy = (id: bigint): number => {
    guest.attend()
    const contexts = contextsOf(guest)
    if (!contexts.supported) return Errno.NOTSUP
    const wanted = BigInt.asUintN(64, id)
    if (wanted === contexts.current || wanted === MAIN) return Errno.INVAL
    const target = contexts.all.get(wanted)
    if (target !== undefined) contexts.destroy(target)
    return Errno.SUCCESS
  }

  /** Answers what needs no switch, or -1: the guard then calls `wait`. */
  const ask = (id: bigint): number => {
    guest.attend()
    // A handler that unwound the stack left no switch to make; the rewind asks again.
    if (unwinding(guest)) return Errno.SUCCESS
    const contexts = contextsOf(guest)
    if (!contexts.supported) return Errno.NOTSUP
    const wanted = BigInt.asUintN(64, id)
    if (wanted === contexts.current) return Errno.SUCCESS
    if (!contexts.all.has(wanted)) return Errno.INVAL
    return cannotSuspend(guest) ? Errno.NOTSUP : SWITCH
  }

  const wait = (id: bigint): number | Promise<number> => {
    const contexts = contextsOf(guest)
    return contexts.switchTo(contexts.all.get(BigInt.asUintN(64, id)) as Context)
  }

  const { Suspending } = guest.wasm as unknown as { Suspending?: new (fn: (...args: never[]) => unknown) => object }
  let change: Function = () => Errno.NOTSUP
  if (Suspending !== undefined) {
    change = guardedImport(guest.wasm, ['i64'], reentrant(guest, ask as ImportFunction), new Suspending(wait))
    direct.add(change)
  }
  return { context_create: create, context_destroy: destroy, context_switch: change as ImportFunction }
}
