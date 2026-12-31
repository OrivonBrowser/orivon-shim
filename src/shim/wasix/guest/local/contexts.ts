// Several stacks in one thread, switched by the program. Each context is one WebAssembly.promising call of its function;
// a switch is a WebAssembly.Suspending import that wakes the other and waits to be woken. Every context but the first
// has its own part of the program's memory for its stack, so one may not write over what another left.

import { beginRewind, beginUnwind, endUnwind, stackRoom, State, type LinkedStack, type StackRoom } from '../asyncify.js'
import { direct } from '../direct.js'
import { growMemory } from '../../memory-size.js'
import { reentrant, stackState, switcher, unwinding } from '../reentry.js'
import { LeftStack } from './preempt.js'
import type { Guest, ImportFunction, LocalFamily } from '../types.js'
import { guardedImport } from '../trampoline.js'
import { Errno } from './errnos.js'
import { signaturesOf, stackPointerOf } from './functions.js'
import { keptStacks } from './kept-stacks.js'
import { type Stack, StackPlaces } from './stack-places.js'

export const MAIN = 0n
const PAGE = 65536
/** The first stacks are this large; past them, each is what a new thread gets by default, so thousands still fit. */
const LARGE_STACK = 1 << 20
const SMALL_STACK = 128 * 1024
const LARGE_STACKS = 32
const MOST_CONTEXTS = 1 << 16
/** Past this many, a context whose own stack another takes over is dropped: nothing can come back to it. */
const KEPT_ON_A_STACK = 256
/** The same where the page is short of room for stacks. */
const KEPT_WHEN_TIGHT = 8
/** The guard's answer for a switch that must suspend (trampoline.ts). */
const SWITCH = -1
/** Wakes a suspended context only to take its stack off the machine and put it back, for a fork (context-fork.ts). */
const FREEZE = -2
/** What Wasmer exits with when a context's function returns. */
const RETURNED_STATUS = 129

export type { Stack }

interface Wake {
  readonly resume: (value: number) => void
  readonly fail: (error: unknown) => void
}

export interface Context {
  readonly id: bigint
  /** Its function's place in the table, which a forked child finds it by; -1 for the first context. */
  readonly slot: number
  /** Undefined for the first context, which the thread's own entry is. */
  readonly entry: (() => void) | undefined
  started: boolean
  destroyed: boolean
  /** The stack pointer it had when it last switched away. */
  pointer: number
  stack: Stack | undefined
  /** The stack the program gave it, which takes no memory of ours: `ownStack` sets it. */
  own: Stack | undefined
  /** Set while it waits in a switch. */
  wake: Wake | undefined
  /** Its stack's frames, off the machine: in a forked child until it is first switched to. */
  frames: Uint8Array | undefined
  /** Set while its function is called: ends that call, and answers what its wait is to fail with. */
  drop: ((catchable: boolean) => unknown) | undefined
}

export const context = (id: bigint, slot: number, entry: (() => void) | undefined): Context =>
  ({ id, slot, entry, started: entry === undefined, destroyed: false, pointer: 0, stack: undefined, own: undefined, wake: undefined, frames: undefined, drop: undefined })

export class Contexts {
  readonly guest: Guest
  readonly all = new Map<bigint, Context>()
  current = MAIN
  next = MAIN + 1n
  /** Where the stacks the program gave lie. */
  readonly #places = new StackPlaces<Context>()
  readonly free: Stack[] = []
  allocated = 0
  /** Set while a context is being frozen: called when it is suspended again. */
  refrozen: (() => void) | undefined
  /** Where the frames of every context on a stack of the program's own are kept while asyncify moves them (stack.ts). */
  scratch: Stack | undefined

  constructor (guest: Guest) {
    this.guest = guest
    this.all.set(MAIN, context(MAIN, -1, undefined))
  }

  get supported (): boolean {
    // A vfork's child borrows this thread and has no contexts of its own, as in Wasmer.
    if (stackState(this.guest).borrowed !== undefined) return false
    const wasm = this.guest.wasm as unknown as { Suspending?: unknown, promising?: unknown }
    return typeof wasm.Suspending === 'function' && typeof wasm.promising === 'function'
  }

  create (slot: number, entry: () => void): bigint | undefined {
    if (this.all.size > MOST_CONTEXTS || (!keptStacks.promise() && !(this.#dropOvertaken() && keptStacks.promise()))) return undefined
    const id = this.next++
    this.all.set(id, context(id, slot, entry))
    return id
  }

  /**
   * `target` runs on the program's memory [low, high). A runtime with fibers hands a finished one's stack to the next
   * and never says so, so the contexts that had it are dropped, or their number would grow without end.
   */
  ownStack (target: Context, low: number, high: number): void {
    this.place(target, { low, high })
    const many = this.all.size > (keptStacks.share.tight ? KEPT_WHEN_TIGHT : KEPT_ON_A_STACK)
    for (const other of this.#places.on({ low, high })) {
      if (other === target || other.id === this.current) continue
      if (many) this.destroy(other); else this.#overtaken.add(other)
    }
  }

  /** Contexts whose stack another has been given since, and that have not run again. */
  readonly #overtaken = new Set<Context>()

  /** For want of room, drops those a program with fibers has most likely left for good; false where there is none. */
  #dropOvertaken (): boolean {
    let dropped = false
    for (const one of this.#overtaken) if (one.id !== this.current) { this.destroy(one); dropped = true }
    return dropped
  }

  /** The program has left the thread: its contexts' stacks are free for the next one's. */
  leave (): void {
    for (const one of this.all.values()) if (one.id !== MAIN) this.destroy(one)
  }

  /** `target` has that stack of the program's. */
  place (target: Context, own: Stack): void {
    target.own = own
    this.#places.set(target, own)
  }

  destroy (target: Context): void {
    target.destroyed = true
    this.all.delete(target.id)
    // A suspended call is failed with what no code of the program's catches, so it unwinds without running any again: an exception
    // only our own loop takes, which goes on on the same stack, or a trap where the program has a `catch_all`.
    const { drop, wake } = target
    target.drop = target.wake = undefined
    if (drop !== undefined) {
      const how = drop(wake !== undefined && this.guest.run.info.catchesAll === false && (this.guest.modules ?? 1) <= 1)
      wake?.fail(how)
    } else if (target.id !== MAIN) keptStacks.unpromise()
    this.#release(target)
  }

  /** Wakes `target`, and answers when something switches back. */
  switchTo (target: Context): Promise<number> | number {
    const from = this.all.get(this.current) as Context
    const pointer = stackPointerOf(this.guest)
    if (!target.started && pointer !== undefined && target.stack === undefined) {
      // One with a stack of its own starts at its top: nothing of ours is touched, and no code of the program's moves
      // the pointer under the frames it has made.
      if (target.own !== undefined) target.pointer = (target.own.high & ~15) >>> 0
      else {
        target.stack = this.#allocate()
        if (target.stack === undefined) return Errno.NOMEM
        target.pointer = target.stack.high
      }
    }
    if (pointer !== undefined) {
      from.pointer = pointer.value as number
      pointer.value = target.pointer
    }
    const woken = this.suspend(from)
    this.current = target.id
    this.#overtaken.delete(target)
    const frozen = target.frames
    if (frozen !== undefined) this.#thaw(target, frozen)
    if (target.wake !== undefined) {
      const wake = target.wake
      target.wake = undefined
      wake.resume(Errno.SUCCESS)
    } else {
      target.started = true
      // Not now: a chain of contexts that each start the next would otherwise nest JavaScript calls without end.
      queueMicrotask(() => { void this.run(target) })
    }
    return woken
  }

  /** What `from` waits on until it is switched back to. */
  suspend (from: Context): Promise<number> {
    return new Promise<number>((resume, reject) => { from.wake = { resume, fail: reject } }).then((value) => {
      if (value !== FREEZE) return value
      this.#freeze(from)
      return Errno.SUCCESS
    })
  }

  /** Wakes `target` to unwind its stack, keep the frames and rewind to the same place: `done` runs once it waits again. */
  freeze (target: Context, done: (frames: Uint8Array) => void): void {
    const wake = target.wake as Wake
    target.wake = undefined
    this.current = target.id
    const pointer = stackPointerOf(this.guest)
    if (pointer !== undefined) pointer.value = target.pointer
    this.#taken = done
    wake.resume(FREEZE)
  }

  #taken: ((frames: Uint8Array) => void) | undefined

  #freeze (from: Context): void {
    const asyncify = switcher(this.guest)
    const room = stackRoomNow(this.guest)
    if (asyncify === undefined || !beginUnwind(asyncify, this.guest.memory, room)) throw new Error('a context has no room to save its stack')
    this.guest.onUnwound = () => {
      const frames = endUnwind(asyncify, this.guest.memory, room)
      beginRewind(asyncify, this.guest.memory, room.low, frames)
      const taken = this.#taken as (frames: Uint8Array) => void
      this.#taken = undefined
      this.refrozen = () => { taken(frames) }
    }
  }

  #thaw (target: Context, frames: Uint8Array): void {
    const asyncify = switcher(this.guest)
    if (asyncify === undefined) return
    target.frames = undefined
    beginRewind(asyncify, this.guest.memory, stackRoomNow(this.guest).low, frames)
  }

  async run (target: Context): Promise<void> {
    let failure: { readonly error: unknown } | undefined
    try {
      for (;;) {
        // A handler that left a computing loop by a jump throws the JavaScript frames away (preempt.ts), not the context.
        try { await keptStacks.run(this.guest.wasm, target.entry as () => void, (drop) => { target.drop = drop }) } catch (error) { if (!(error instanceof LeftStack)) throw error }
        // A stack that asyncify unwound (setjmp, longjmp) returns here to be called again.
        const unwound = this.guest.onUnwound
        if (unwound === undefined) break
        this.guest.onUnwound = undefined
        const rest = unwound()
        if (rest !== undefined) await rest
        keptStacks.promise(true)
      }
    } catch (error) {
      failure = { error }
    }
    if (target.destroyed) return
    target.drop = undefined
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

  /** What `asyncify` may write in while `target` runs; nothing switches between an unwind and its rewind, so one serves all. */
  framesFor (target: Context): Stack | undefined {
    if (target.own === undefined) return target.stack
    return this.scratch ??= this.#allocate()
  }

  /** Pages of the program's own memory, grown here: its allocator asks for pages the same way and takes what it is given. */
  #allocate (): Stack | undefined {
    const reused = this.free.pop()
    if (reused !== undefined) return reused
    const size = this.allocated < LARGE_STACKS ? LARGE_STACK : SMALL_STACK
    try {
      const { memory, info } = this.guest.run
      const low = growMemory(memory, size / PAGE, info.sizePage) * PAGE
      this.allocated++
      return { low, high: low + size }
    } catch {
      return undefined
    }
  }

  #release (target: Context): void {
    this.#places.delete(target)
    this.#overtaken.delete(target)
    if (target.stack !== undefined) this.free.push(target.stack)
    target.stack = undefined
  }
}

const all = new WeakMap<Guest, Contexts>()

export function contextsOf (guest: Guest): Contexts {
  let contexts = all.get(guest)
  if (contexts === undefined) all.set(guest, contexts = new Contexts(guest))
  return contexts
}

/** The thread's contexts, when the program has made any. */
export function madeContexts (guest: Guest): Contexts | undefined {
  return all.get(guest)
}

/** The stack the host placed, of a program that loads libraries. */
export function linkedStack (guest: Guest): LinkedStack | undefined {
  const { stackPointer: pointer, stackLow: low } = guest
  return pointer === undefined || low === undefined ? undefined : { pointer, low }
}

/** Where the frames of the running stack may go. */
export function stackRoomNow (guest: Guest): StackRoom {
  // A handler on an alternate signal stack: the free part is that of the stack it left, which the C library names.
  const left = guest.instance.exports.__orivon_left_stack
  const behind = typeof left === 'function' ? (left as () => number)() >>> 0 : 0
  const { low, pointer } = stackRoom(guest.instance, guest.memory, guest.run.entry, linkedStack(guest), behind)
  // A context has its own stack, so the frames go in its free part and not the first one's. One that moved to a stack the
  // program gave (makecontext) keeps nothing on the one made for it, which then holds the frames alone.
  const contexts = all.get(guest)
  const current = contexts?.all.get(contexts.current)
  const own = current === undefined ? undefined : contexts?.framesFor(current)
  if (own === undefined) return { low, pointer }
  const onOwn = pointer > own.low && pointer <= own.high
  return { low: own.low, pointer: onOwn ? pointer : own.high }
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
    const id = contexts.create(slot >>> 0, found.fn as () => void)
    if (id === undefined) return Errno.NOMEM
    guest.memory.u64(at, id)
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

  const own = (id: bigint, low: number, high: number): void => {
    const contexts = contextsOf(guest)
    const target = contexts.all.get(BigInt.asUintN(64, id))
    if (target !== undefined && target.entry !== undefined && !target.started) contexts.ownStack(target, low >>> 0, high >>> 0)
  }

  /** Answers what needs no switch, or -1: the guard then calls `wait`. */
  const ask = (id: bigint): number => {
    // A stack put back after a fork arrives at the switch it was suspended in, with nothing to decide.
    if (switcher(guest)?.state() === State.REWINDING) return SWITCH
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
    const asyncify = switcher(guest)
    if (asyncify?.state() === State.REWINDING) {
      asyncify.stopRewind()
      const { refrozen } = contexts
      // Switched to in a forked child: the switch is over.
      if (refrozen === undefined) return Errno.SUCCESS
      contexts.refrozen = undefined
      const woken = contexts.suspend(contexts.all.get(contexts.current) as Context)
      refrozen()
      return woken
    }
    return contexts.switchTo(contexts.all.get(BigInt.asUintN(64, id)) as Context)
  }

  /** Whether the thread may wait now for its stacks to be given back. */
  const mayRest = (): number => {
    guest.attend()
    if (unwinding(guest)) return Errno.SUCCESS
    return !contextsOf(guest).supported || cannotSuspend(guest) ? Errno.NOTSUP : SWITCH
  }

  const rest = async (keep: number): Promise<number> => {
    await keptStacks.rest(keep >>> 0)
    return Errno.SUCCESS
  }

  const { Suspending } = guest.wasm as unknown as { Suspending?: new (fn: (...args: never[]) => unknown) => object }
  let change: Function = () => Errno.NOTSUP
  // Made for the program that asks for it: it is a module compiled for each thread.
  const { info } = guest.run
  let rests: Function = () => Errno.NOTSUP
  if (Suspending !== undefined && info.imports.some((entry) => entry.name === 'context_rest')) {
    rests = guardedImport(guest.wasm, ['i32'], reentrant(guest, mayRest as ImportFunction), new Suspending(rest))
    direct.add(rests)
  }
  const asked = info.dynamic !== undefined || info.imports.some((entry) => entry.name === 'context_switch')
  if (asked && Suspending !== undefined) {
    change = guardedImport(guest.wasm, ['i64'], reentrant(guest, ask as ImportFunction), new Suspending(wait))
    direct.add(change)
  }
  return { context_create: create, context_destroy: destroy, context_switch: change as ImportFunction, context_own_stack: own as ImportFunction, context_rest: rests as ImportFunction }
}
